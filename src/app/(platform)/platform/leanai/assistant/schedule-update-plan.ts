import "server-only";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import {
  currentMemberHasPermission,
  currentMemberHasGrantPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";
import { SCHEDULE_PERMISSIONS } from "@/modules/operational/permissions";
import { loadShopfloorTemplates } from "@/modules/leanai-context/workspace/shopfloor-start-options";
import {
  buildUpdateScheduleRpcArgs,
  type ScheduleMutationPayload,
} from "@/lib/schedule/rpc-args";
import {
  describeRecurrence,
  parseRecurrenceJson,
  WEEKDAY_OPTIONS,
  type ScheduleRecurrence,
} from "@/lib/schedule/recurrence";
import { mapScheduleMutationError } from "@/lib/schedule/errors";
import type { WorkspaceScheduleUpdateProposal } from "@/platform/ai/workspace-interactive";
import {
  canonical,
  key,
  today,
  visible,
  question,
  resolveOwner,
  requireValid,
  ScheduleRefusal,
} from "./schedule-create-plan";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceScheduleUpdateProposal;
};
type Row = Database["public"]["Tables"]["schedule_definitions"]["Row"];
type Kind = "five_s" | "gemba";
type Operation = "update" | "deactivate" | "reactivate";
type Target = { row: Row; kind: Kind; activity: string; unit: string };
export type ScheduleUpdatePlan = {
  siteId: string;
  scheduleId: string;
  operation: Operation;
  kind: Kind;
  version: number;
  status: string;
  timezone: string;
  before: ScheduleMutationPayload;
  after: ScheduleMutationPayload;
  activityLabel: string;
  unitLabel: string;
  ownerLabel: string;
  preparedAt: number;
};
const route = "/platform/schedule";
const stale =
  "This schedule changed since the proposal was prepared. Request a new proposal before approving.";
const uuid = z.string().uuid();
const fail = (message: string, href = route) => ({
  ok: false as const,
  message,
  href,
});
const safe = (s: string) => s === visible(s) && s.length <= 160;
const choices = (names: string[]) =>
  names
    .filter(
      (s) => safe(s) && names.filter((n) => key(n) === key(s)).length === 1,
    )
    .slice(0, 6)
    .map((s) => ({ label: s, value: s }));
const exception = (e: unknown) =>
  fail(
    e instanceof ScheduleRefusal
      ? e.message
      : "Schedule details could not be verified safely. Open Schedule before trying again.",
  );
async function scope(c: Context) {
  const site =
    c.site.mode === "site" &&
    c.site.sites.find((s) => s.id === c.site.activeSiteId);
  requireValid(
    site,
    "Choose a specific site before changing a schedule in chat.",
  );
  const entitlement = await assertPlanModuleWrite("schedule");
  requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  requireValid(
    await currentMemberHasPermission(SCHEDULE_PERMISSIONS.manage),
    "You do not have permission to change schedules.",
  );
  const resolved = await resolveActiveSiteScope(
    c.supabase,
    c.site,
    c.organisationId,
  );
  requireValid(
    resolved.unitIds?.includes(site.id),
    "The active site could not be verified.",
  );
  return { site, unitIds: resolved.unitIds! };
}
async function rows(c: Context, siteId: string) {
  const out: Row[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await c.supabase
      .from("schedule_definitions")
      .select("*")
      .eq("organisation_id", c.organisationId)
      .eq("site_unit_id", siteId)
      .order("id")
      .range(offset, offset + 499);
    requireValid(
      !error && data,
      "Existing schedules could not be checked safely.",
    );
    out.push(...data);
    if (data.length < 500) return out;
  }
}
async function targets(c: Context, siteId: string, unitIds: string[]) {
  const schedules = (await rows(c, siteId)).filter((r) =>
    unitIds.includes(r.unit_id),
  );
  const activities = new Map<string, { kind: Kind; activity: string }>();
  const units = new Map<string, string>();
  const activityIds = [
    ...new Set(schedules.map((r) => r.activity_resource_id)),
  ];
  const ids = [...new Set(schedules.map((r) => r.unit_id))];
  for (let i = 0; i < activityIds.length; i += 100) {
    const batch = activityIds.slice(i, i + 100);
    const [five, gemba] = await Promise.all([
      c.supabase
        .from("five_s_standards")
        .select("id,display_name")
        .eq("organisation_id", c.organisationId)
        .in("id", batch),
      c.supabase
        .from("gemba_definitions")
        .select("id,display_name")
        .eq("organisation_id", c.organisationId)
        .in("id", batch),
    ]);
    requireValid(
      !five.error && !gemba.error,
      "Scheduled activities could not be verified.",
    );
    for (const r of five.data ?? [])
      activities.set(r.id, { kind: "five_s", activity: r.display_name });
    for (const r of gemba.data ?? [])
      activities.set(r.id, { kind: "gemba", activity: r.display_name });
  }
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await c.supabase
      .from("organisation_units")
      .select("id,name")
      .eq("organisation_id", c.organisationId)
      .in("id", ids.slice(i, i + 100));
    requireValid(!error, "Scheduled units could not be verified.");
    for (const r of data ?? []) units.set(r.id, r.name);
  }
  const out: Target[] = [];
  for (const row of schedules) {
    const a = activities.get(row.activity_resource_id),
      unit = units.get(row.unit_id);
    if (a && unit && safe(row.title) && safe(a.activity) && safe(unit))
      out.push({ row, ...a, unit });
  }
  return out;
}
function payload(r: Row): ScheduleMutationPayload {
  const recurrence = parseRecurrenceJson(r.recurrence);
  requireValid(recurrence, "The existing recurrence could not be verified.");
  return {
    activityResourceId: r.activity_resource_id,
    title: r.title,
    description: r.description,
    unitId: r.unit_id,
    ownerMembershipId: r.owner_membership_id,
    recurrence,
    startDate: r.start_date,
    endDate: r.end_date,
    isAllDay: r.is_all_day,
    localTime: r.local_time,
    participantMembershipIds: [],
  };
}
function comparable(p: ScheduleMutationPayload) {
  return JSON.stringify({
    ...p,
    recurrence: canonical(p.recurrence),
    localTime:
      p.localTime?.length === 5 ? p.localTime + ":00" : (p.localTime ?? null),
  });
}
function duplicate(all: Row[], id: string, p: ScheduleMutationPayload) {
  return all.find(
    (r) =>
      r.id !== id &&
      r.status === "active" &&
      r.activity_resource_id === p.activityResourceId &&
      r.unit_id === p.unitId &&
      r.owner_membership_id === p.ownerMembershipId &&
      (!r.end_date || r.end_date >= p.startDate) &&
      (!p.endDate || p.endDate >= r.start_date) &&
      parseRecurrenceJson(r.recurrence) &&
      canonical(parseRecurrenceJson(r.recurrence)!) === canonical(p.recurrence),
  );
}
async function permitted(c: Context, kind: Kind, unitId: string) {
  requireValid(
    (await currentMemberHasGrantPermission(kind + ".read")) &&
      (await currentMemberHasScopedPermission(kind + ".read", unitId)),
    "You do not have permission to read this scheduled activity.",
  );
}
async function applicable(
  c: Context,
  kind: Kind,
  activityId: string,
  unitIds: string[],
) {
  const templates = await loadShopfloorTemplates(
    c.supabase,
    c.organisationId,
    c.site,
    kind === "five_s" ? "fiveS" : "gemba",
    "schedule",
  );
  const template = templates.find((t) => t.id === activityId);
  return (template?.units ?? []).filter((u) => unitIds.includes(u.id));
}
async function activeOwner(c: Context, id: string) {
  const { data, error } = await c.supabase
    .from("organisation_memberships")
    .select("id,status,display_name")
    .eq("organisation_id", c.organisationId)
    .eq("id", id)
    .eq("status", "active")
    .maybeSingle();
  requireValid(
    !error && data?.id === id,
    "The schedule owner is no longer active.",
  );
  return id === c.membershipId ? "Me" : (data.display_name ?? "Current owner");
}
const pending = new Set<string>();
const uncertain = new Map<string, number>();
function recurrenceFor(
  d: WorkspaceScheduleUpdateProposal["schedule"],
  before: ScheduleRecurrence,
  start: string,
): ScheduleRecurrence | null {
  const frequency =
    d.frequency === "biweekly" ? "weekly" : (d.frequency ?? before.frequency);
  const changed = frequency !== before.frequency;
  requireValid(
    !(d.weekdays && frequency !== "weekly") &&
      !(d.monthly_day && frequency !== "monthly") &&
      !(d.interval !== null && frequency === "once"),
    "Those recurrence details do not match the frequency.",
  );
  const weekdays = d.weekdays ?? (!changed ? before.weekdays : undefined);
  if (frequency === "weekly" && !weekdays?.length) return null;
  return {
    frequency,
    interval:
      frequency === "once"
        ? 1
        : d.frequency === "biweekly"
          ? 2
          : (d.interval ?? (changed ? 1 : (before.interval ?? 1))),
    ...(frequency === "weekly"
      ? {
          weekdays: WEEKDAY_OPTIONS.map((o) => o.value).filter((v) =>
            weekdays!.includes(v),
          ),
        }
      : {}),
    ...(frequency === "monthly"
      ? {
          monthly_day:
            d.monthly_day ??
            (!changed ? before.monthly_day : undefined) ??
            Number(start.slice(-2)),
        }
      : {}),
  };
}
export async function prepareWorkspaceScheduleUpdate(c: Context) {
  try {
    const { site, unitIds } = await scope(c);
    const d = c.proposal.schedule;
    const all = await targets(c, site.id, unitIds);
    const labels = all.map((t) =>
      all.filter((o) => key(o.row.title) === key(t.row.title)).length > 1
        ? t.row.title + " · " + t.unit
        : t.row.title,
    );
    const filtered = all.filter(
      (t, i) =>
        (!d.target ||
          key(t.row.title) === key(d.target) ||
          key(labels[i]!) === key(d.target) ||
          key(t.row.title + " · " + t.unit) === key(d.target)) &&
        (!d.target_unit || key(t.unit) === key(d.target_unit)) &&
        (!d.activity_kind || t.kind === d.activity_kind) &&
        (!d.activity || key(t.activity) === key(d.activity)),
    );
    if (!d.target && !d.target_unit && !d.activity)
      return question(
        "schedule_target",
        "Which schedule would you like to change?",
        choices(labels),
      );
    if (!filtered.length)
      return fail(
        "I couldn't find that schedule at this site. Available: " +
          choices(labels)
            .map((o) => o.label)
            .join(", "),
      );
    if (filtered.length !== 1) {
      const names = filtered.map((t) => t.row.title + " · " + t.unit);
      const opts = choices(names);
      return opts.length === 0
        ? fail(
            "That schedule reference is ambiguous. Choose it on the Schedule page.",
          )
        : question("schedule_target", "Which schedule did you mean?", opts);
    }
    const { row, kind, activity, unit } = filtered[0]!;
    await permitted(c, kind, row.unit_id);
    const hasChanges =
      [
        d.unit,
        d.title,
        d.frequency,
        d.interval,
        d.weekdays,
        d.monthly_day,
        d.start_date,
        d.local_time,
        d.all_day,
        d.end_date,
        d.owner,
        d.description,
      ].some((v) => v !== null) ||
      d.clear_end_date ||
      d.clear_description;
    const operation = d.operation ?? (hasChanges ? "update" : null);
    if (!operation)
      return question(
        "schedule_operation",
        "What would you like to do?",
        [
          { label: "Change details", value: "update" },
          { label: "Deactivate", value: "deactivate" },
          { label: "Reactivate", value: "reactivate" },
        ],
        false,
      );
    if (operation === "reactivate" && row.status !== "inactive")
      return fail("That schedule is already active.");
    if (operation !== "reactivate" && row.status !== "active")
      return fail("That schedule is inactive. Reactivate it first.");
    const before = payload(row);
    const after = { ...before };
    let unitLabel = unit,
      ownerLabel = "Current owner";
    const changes = [
      { label: "Schedule", value: row.title },
      {
        label: "Activity",
        value: (kind === "five_s" ? "5S" : "Gemba") + " · " + activity,
      },
    ];
    if (operation === "update") {
      if (!hasChanges)
        return question("schedule_change", "What details should change?");
      const applicableUnits = await applicable(
        c,
        kind,
        row.activity_resource_id,
        unitIds,
      );
      const matching = d.unit
        ? applicableUnits.filter((u) => key(u.name) === key(d.unit!))
        : applicableUnits.filter((u) => u.id === row.unit_id);
      if (!matching.length)
        return fail("That unit is not applicable to this scheduled activity.");
      if (matching.length !== 1)
        return fail(
          "That unit name is ambiguous. Choose it on the Schedule page.",
        );
      after.unitId = matching[0]!.id;
      unitLabel = matching[0]!.name;
      after.title = d.title ?? before.title;
      after.description = d.clear_description
        ? null
        : (d.description ?? before.description ?? null);
      after.startDate = d.start_date ?? before.startDate;
      if (
        after.startDate !== before.startDate &&
        after.startDate < today(row.timezone)
      )
        return fail("The start date is in the past.");
      after.endDate = d.clear_end_date
        ? null
        : (d.end_date ?? before.endDate ?? null);
      if (after.endDate && after.endDate < after.startDate)
        return fail("The end date cannot be before the start date.");
      const recurrence = recurrenceFor(d, before.recurrence, after.startDate);
      if (!recurrence)
        return question(
          "schedule_weekdays",
          "Which weekday(s)? E.g. Monday, Wednesday.",
          WEEKDAY_OPTIONS.slice(0, 6).map((o) => ({ ...o })),
        );
      after.recurrence = recurrence;
      after.isAllDay = d.local_time ? false : (d.all_day ?? before.isAllDay);
      after.localTime = after.isAllDay
        ? null
        : d.local_time
          ? d.local_time + ":00"
          : (before.localTime ?? "09:00:00");
      const oldOwner = d.owner
        ? await activeOwner(c, before.ownerMembershipId).catch(
            () => "Current owner",
          )
        : await activeOwner(c, before.ownerMembershipId);
      ownerLabel = oldOwner;
      if (d.owner) {
        const o = await resolveOwner(c, d.owner);
        after.ownerMembershipId = o.id;
        ownerLabel = o.label;
      }
      if (comparable(before) === comparable(after))
        return fail(
          "That schedule already has these details. Nothing needs changing.",
        );
      const displayTime = (p: ScheduleMutationPayload) =>
        p.isAllDay
          ? "All day"
          : p.localTime?.slice(0, 5) + " (" + row.timezone + ")";
      const add = (label: string, a: string, b: string) => {
        if (a !== b) changes.push({ label, value: a + " → " + b });
      };
      add("Unit", unit, unitLabel);
      add("Title", before.title, after.title);
      if (canonical(before.recurrence) !== canonical(after.recurrence))
        add(
          "Repeats",
          describeRecurrence(before.recurrence),
          describeRecurrence(after.recurrence),
        );
      add("Starts", before.startDate, after.startDate);
      add(
        "Ends",
        before.endDate ?? "No end date",
        after.endDate ?? "No end date",
      );
      add("Time", displayTime(before), displayTime(after));
      if (before.ownerMembershipId !== after.ownerMembershipId)
        add("Owner", oldOwner, ownerLabel);
      add(
        "Description",
        before.description ?? "None",
        after.description ?? "None",
      );
      changes.push({ label: "Participants", value: "Unchanged" });
    } else {
      if (
        operation === "reactivate" &&
        !(await applicable(c, kind, row.activity_resource_id, unitIds)).some(
          (u) => u.id === row.unit_id,
        )
      )
        return fail("That unit is not applicable to this scheduled activity.");
      changes.push(
        {
          label: "Status",
          value:
            operation === "deactivate"
              ? "Active → Inactive"
              : "Inactive → Active",
        },
        {
          label: "Occurrences",
          value:
            operation === "deactivate"
              ? "Future open occurrences will be cancelled"
              : "Upcoming occurrences will be restored",
        },
      );
    }
    if (operation !== "deactivate") {
      const match = duplicate(await rows(c, site.id), row.id, after);
      if (match)
        return fail(
          "An active schedule for this activity, unit and recurrence already exists.",
          uuid.safeParse(match.id).success ? route + "/" + match.id : route,
        );
    }
    const plan: ScheduleUpdatePlan = {
      siteId: site.id,
      scheduleId: row.id,
      operation,
      kind,
      version: row.version_number,
      status: row.status,
      timezone: row.timezone,
      before,
      after,
      activityLabel: activity,
      unitLabel,
      ownerLabel,
      preparedAt: Date.now(),
    };
    return {
      ok: true as const,
      scheduleUpdatePlan: plan,
      preview: {
        title: "Review schedule change for " + visible(site.name),
        target: "Schedule",
        changes: changes.map((r) => ({ ...r, value: visible(r.value) })),
      },
    };
  } catch (e) {
    return exception(e);
  }
}
export async function applyWorkspaceScheduleUpdate(
  c: Context,
  p: ScheduleUpdatePlan,
) {
  const lock = c.organisationId + "/" + p.scheduleId;
  if (pending.has(lock)) return fail("This schedule is still being saved.");
  pending.add(lock);
  for (const [k, v] of uncertain) if (v <= Date.now()) uncertain.delete(k);
  const success = (already = false) => ({
    ok: true as const,
    id: p.scheduleId,
    label: p.after.title,
    href: route + "/" + p.scheduleId,
    scheduleUpdated: (p.operation === "update"
      ? "updated"
      : p.operation === "deactivate"
        ? "deactivated"
        : "reactivated") as "updated" | "deactivated" | "reactivated",
    ...(already ? { alreadyCreated: true as const } : {}),
  });
  try {
    const { site, unitIds } = await scope(c);
    requireValid(
      p.siteId === site.id &&
        uuid.safeParse(p.scheduleId).success &&
        unitIds.includes(p.before.unitId) &&
        unitIds.includes(p.after.unitId),
      stale,
    );
    const read = async () => {
      const { data, error } = await c.supabase
        .from("schedule_definitions")
        .select("*")
        .eq("organisation_id", c.organisationId)
        .eq("site_unit_id", site.id)
        .eq("id", p.scheduleId)
        .maybeSingle();
      requireValid(!error && data, stale);
      return data;
    };
    const r = await read();
    await permitted(c, p.kind, r.unit_id);
    const targetStatus = p.operation === "deactivate" ? "inactive" : "active";
    const recovered = (row: Row) =>
      row.version_number === p.version + 1 &&
      row.status === targetStatus &&
      row.timezone === p.timezone &&
      comparable(payload(row)) === comparable(p.after);
    if (recovered(r)) {
      uncertain.delete(lock);
      return success(true);
    }
    requireValid(
      r.version_number === p.version &&
        r.status === p.status &&
        r.timezone === p.timezone &&
        comparable(payload(r)) === comparable(p.before),
      stale,
    );
    if (p.operation !== "deactivate") {
      const candidates = await applicable(
        c,
        p.kind,
        p.before.activityResourceId,
        unitIds,
      );
      const requestedUnit = c.proposal.schedule.unit;
      const matches = requestedUnit
        ? candidates.filter((u) => key(u.name) === key(requestedUnit))
        : candidates.filter((u) => u.id === p.after.unitId);
      requireValid(
        matches.length === 1 && matches[0]?.id === p.after.unitId,
        stale,
      );
      await permitted(c, p.kind, p.after.unitId);
      if (p.operation === "update") {
        await activeOwner(c, p.after.ownerMembershipId);
        if (c.proposal.schedule.owner)
          requireValid(
            (await resolveOwner(c, c.proposal.schedule.owner)).id ===
              p.after.ownerMembershipId,
            stale,
          );
        requireValid(
          p.after.startDate === p.before.startDate ||
            p.after.startDate >= today(p.timezone),
          "The start date is in the past.",
        );
      }
      requireValid(
        !duplicate(await rows(c, site.id), p.scheduleId, p.after),
        "An active schedule for this activity, unit and recurrence already exists.",
      );
    }
    if (uncertain.has(lock))
      return fail(
        "The previous save could not be confirmed yet. Open Schedule before retrying.",
      );
    uncertain.set(lock, p.preparedAt + 30 * 60 * 1000);
    let error: unknown;
    try {
      const result =
        p.operation === "update"
          ? await c.supabase.rpc(
              "update_schedule_definition",
              buildUpdateScheduleRpcArgs(p.scheduleId, p.after),
            )
          : await c.supabase.rpc(
              p.operation === "deactivate"
                ? "deactivate_schedule_definition"
                : "reactivate_schedule_definition",
              { target_schedule_definition_id: p.scheduleId },
            );
      if (!result.error && result.data === true) {
        uncertain.delete(lock);
        return success();
      }
      if (result.error && /^(22|23|42|55)/.test(result.error.code))
        uncertain.delete(lock);
      error = result.error;
    } catch (e) {
      error = e;
    }
    if (recovered(await read())) {
      uncertain.delete(lock);
      return success(true);
    }
    return fail(
      error && !uncertain.has(lock)
        ? visible(mapScheduleMutationError(error))
        : "The schedule change could not be confirmed. Check Schedule before retrying.",
    );
  } catch (e) {
    return exception(e);
  } finally {
    pending.delete(lock);
  }
}
