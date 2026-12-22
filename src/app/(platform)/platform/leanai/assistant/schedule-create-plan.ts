import "server-only";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import {
  currentMemberHasPermission,
  currentMemberHasGrantPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";
import { SCHEDULE_PERMISSIONS } from "@/modules/operational/permissions";
import {
  resolveActiveSiteScope,
  withActiveSiteRpcArgs,
} from "@/lib/organisation/portfolio-site-scope";
import { loadShopfloorTemplates } from "@/modules/leanai-context/workspace/shopfloor-start-options";
import { safeFrameworkLabel } from "@/modules/leanai-context/workspace/maturity-assessment-options";
import {
  buildCreateScheduleRpcArgs,
  type ScheduleMutationPayload,
} from "@/lib/schedule/rpc-args";
import {
  describeRecurrence,
  parseRecurrenceJson,
  WEEKDAY_OPTIONS,
  type ScheduleRecurrence,
} from "@/lib/schedule/recurrence";
import { mapScheduleMutationError } from "@/lib/schedule/errors";
import {
  WORKSPACE_SCHEDULE_FREQUENCIES,
  type WorkspaceScheduleProposal,
  type WorkspaceQuestion,
  type WorkspaceQuestionCard,
} from "@/platform/ai/workspace-interactive";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceScheduleProposal;
};
export type ScheduleCreatePlan = ScheduleMutationPayload & {
  siteId: string;
  activityKind: "five_s" | "gemba";
  activityLabel: string;
  unitLabel: string;
  ownerLabel: string;
  timezone: string;
  preparedAt: number;
};
type Failure = {
  ok: false;
  message: string;
  href: string;
  questionCard?: WorkspaceQuestionCard;
};
const href = "/platform/schedule";
const stale =
  "This schedule plan changed. Request a new proposal before approving.";
const uuid = z.string().uuid();
export const key = (v: string) =>
  v.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
const fail = (message: string, route = href): Failure => ({
  ok: false,
  message,
  href: route,
});
export class ScheduleRefusal extends Error {}
export function requireValid(
  condition: unknown,
  message: string,
): asserts condition {
  if (!condition) throw new ScheduleRefusal(message);
}
const safeLabel = (label: string) =>
  label.length <= 120 && safeFrameworkLabel(label);
function options(names: string[]) {
  return names
    .filter(
      (n) =>
        safeLabel(n) && names.filter((o) => key(o) === key(n)).length === 1,
    )
    .slice(0, 6)
    .map((name) => ({ label: name, value: name }));
}
export function question(
  field: WorkspaceQuestion["field_key"],
  prompt: string,
  choices: WorkspaceQuestion["options"] = [],
  custom = true,
): Failure {
  return {
    ...fail(prompt),
    questionCard: {
      questions: [
        {
          id: "schedule_q",
          prompt,
          field_key: field,
          options: choices,
          allow_custom: custom,
        },
      ],
    },
  };
}
export const scheduleFrequencyOptions = WORKSPACE_SCHEDULE_FREQUENCIES.map(
  (value) => ({
    value,
    label: {
      once: "One-off",
      daily: "Daily",
      weekly: "Weekly",
      biweekly: "Every two weeks",
      monthly: "Monthly",
    }[value],
  }),
);
export const scheduleKindOptions = [
  { label: "5S audit", value: "five_s" },
  { label: "Gemba walk", value: "gemba" },
];
export function canonical(recurrence: ScheduleRecurrence) {
  return JSON.stringify({
    frequency: recurrence.frequency,
    interval: recurrence.interval ?? 1,
    ...(recurrence.frequency === "weekly"
      ? { weekdays: [...new Set(recurrence.weekdays ?? [])].sort() }
      : {}),
    ...(recurrence.frequency === "monthly"
      ? { monthly_day: recurrence.monthly_day }
      : {}),
  });
}
export function today(timezone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  return ["year", "month", "day"]
    .map((type) => parts.find((p) => p.type === type)!.value)
    .join("-");
}
type Person = {
  membership_id: string;
  display_name: string | null;
  status: string;
};
export async function resolveOwner(
  c: Omit<Context, "proposal">,
  name: string | null,
) {
  if (!name || key(name) === "me") {
    const { data, error } = await c.supabase
      .from("organisation_memberships")
      .select("id,status")
      .eq("organisation_id", c.organisationId)
      .eq("id", c.membershipId)
      .eq("status", "active")
      .maybeSingle();
    requireValid(
      !error && data?.id === c.membershipId,
      "Your membership is no longer active.",
    );
    return { id: c.membershipId, label: "Me" };
  }
  const matches = new Map<string, Person>();
  for (let page = 1; ; page++) {
    const { data, error } = await c.supabase.rpc(
      "get_people_directory",
      withActiveSiteRpcArgs(
        { target_page: page, target_page_size: 100, target_status: "active" },
        c.site,
      ),
    );
    const payload = data as {
      people?: Person[];
      total_count?: number;
      page_size?: number;
    } | null;
    requireValid(
      !error &&
        payload &&
        Array.isArray(payload.people) &&
        typeof payload.total_count === "number",
      "The site people directory is unavailable.",
    );
    for (const p of payload.people)
      if (
        p.status === "active" &&
        p.display_name &&
        key(p.display_name) === key(name) &&
        uuid.safeParse(p.membership_id).success
      )
        matches.set(p.membership_id, p);
    if (
      page * (payload.page_size ?? 100) >= payload.total_count ||
      !payload.people.length
    )
      break;
  }
  requireValid(
    matches.size > 0,
    `I couldn't find “${name}” in the active site people directory.`,
  );
  requireValid(
    matches.size === 1,
    `“${name}” is ambiguous. Choose a unique owner or use the Schedule page.`,
  );
  const person = [...matches.values()][0]!;
  return {
    id: person.membership_id,
    label: safeLabel(person.display_name!) ? person.display_name! : name,
  };
}
type ScheduleRow = Database["public"]["Tables"]["schedule_definitions"]["Row"];
async function existing(c: Context, p: ScheduleCreatePlan) {
  const rows: ScheduleRow[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await c.supabase
      .from("schedule_definitions")
      .select("*")
      .eq("organisation_id", c.organisationId)
      .eq("site_unit_id", p.siteId)
      .eq("activity_resource_id", p.activityResourceId)
      .eq("unit_id", p.unitId)
      .eq("owner_membership_id", p.ownerMembershipId)
      .order("id")
      .range(offset, offset + 499);
    requireValid(
      !error && data,
      "Existing schedules could not be checked safely. Open Schedule before trying again.",
    );
    rows.push(...data);
    if (data.length < 500) break;
  }
  return rows.filter((r) => {
    const recurrence = parseRecurrenceJson(r.recurrence);
    return recurrence && canonical(recurrence) === canonical(p.recurrence);
  });
}
function overlap(r: ScheduleRow, p: ScheduleCreatePlan) {
  return (
    r.status === "active" &&
    (!r.end_date || r.end_date >= p.startDate) &&
    (!p.endDate || p.endDate >= r.start_date)
  );
}
function recovered(
  r: ScheduleRow,
  p: ScheduleCreatePlan,
  c: Context,
  preparedAfter: number,
) {
  return (
    r.created_by_membership_id === c.membershipId &&
    Date.parse(r.created_at) >= preparedAfter &&
    r.title === p.title &&
    r.start_date === p.startDate &&
    r.end_date === (p.endDate ?? null) &&
    r.is_all_day === p.isAllDay &&
    (r.local_time?.slice(0, 5) ?? null) ===
      (p.localTime?.slice(0, 5) ?? null) &&
    r.description === (p.description ?? null) &&
    r.timezone === p.timezone
  );
}
const comparable = (p: ScheduleCreatePlan) =>
  JSON.stringify({ ...p, preparedAt: 0, recurrence: canonical(p.recurrence) });
function duplicate(p: ScheduleCreatePlan, r: ScheduleRow) {
  return fail(
    `An active schedule for ${p.activityLabel} at ${p.unitLabel} with the same recurrence already exists.`,
    uuid.safeParse(r.id).success ? `${href}/${r.id}` : href,
  );
}
async function resolvePlan(
  c: Context,
): Promise<Failure | { ok: true; plan: ScheduleCreatePlan; siteName: string }> {
  const selected =
    c.site.mode === "site" &&
    c.site.sites.find((s) => s.id === c.site.activeSiteId);
  if (!selected)
    return fail("Choose a specific site before creating a schedule in chat.");
  const entitlement = await assertPlanModuleWrite("schedule");
  if (!entitlement.ok) return fail(entitlement.error);
  if (!(await currentMemberHasPermission(SCHEDULE_PERMISSIONS.manage)))
    return fail("You do not have permission to create schedules.");
  const scope = await resolveActiveSiteScope(
    c.supabase,
    c.site,
    c.organisationId,
  );
  if (!scope.unitIds?.includes(selected.id))
    return fail("The active site could not be verified.");
  const d = c.proposal.schedule;
  if (!d.activity_kind) {
    const candidates = await Promise.all(
      scheduleKindOptions.map(async (o) =>
        (await currentMemberHasGrantPermission(o.value + ".read")) ? o : null,
      ),
    );
    const choices = candidates.filter((o) => o !== null);
    return choices.length
      ? question(
          "schedule_activity_kind",
          "Which activity would you like to schedule?",
          choices,
          false,
        )
      : fail("You need 5S or Gemba read permission to schedule an activity.");
  }
  const kind = d.activity_kind;
  if (!(await currentMemberHasGrantPermission(kind + ".read")))
    return fail(
      `You do not have permission to read ${kind === "five_s" ? "5S" : "Gemba"} activities.`,
    );
  const templates = (
    await loadShopfloorTemplates(
      c.supabase,
      c.organisationId,
      c.site,
      kind === "five_s" ? "fiveS" : "gemba",
      "schedule",
    )
  ).filter(
    (t) =>
      safeLabel(t.label) && t.units.some((u) => scope.unitIds!.includes(u.id)),
  );
  const display = kind === "five_s" ? "5S standard" : "Gemba definition";
  if (!templates.length)
    return fail(
      `No published ${display} applies to this site. Set up ${kind === "five_s" ? "5S" : "Gemba"} first.`,
      kind === "five_s" ? "/platform/5s/setup" : "/platform/gemba/setup",
    );
  const matching = d.activity
    ? templates.filter((t) => key(t.label) === key(d.activity!))
    : templates;
  if (!matching.length)
    return fail(
      `Unknown ${display}. Available: ${templates
        .map((t) => t.label)
        .slice(0, 6)
        .join(", ")}.`,
    );
  if (matching.length !== 1)
    return d.activity
      ? fail(
          `That ${display} name is ambiguous. Choose a unique activity on the Schedule page.`,
        )
      : question(
          "schedule_activity",
          `Which ${display}?`,
          options(templates.map((t) => t.label)),
        );
  const activity = matching[0]!;
  const units = activity.units.filter(
    (u) => scope.unitIds!.includes(u.id) && safeLabel(u.name),
  );
  const selectedUnits = d.unit
    ? units.filter((u) => key(u.name) === key(d.unit!))
    : units;
  if (!selectedUnits.length)
    return fail("That unit is not applicable to this scheduled activity.");
  if (selectedUnits.length !== 1)
    return d.unit
      ? fail(
          "That unit name is ambiguous. Choose the unit on the Schedule page.",
        )
      : question(
          "schedule_unit",
          "Which applicable unit should be scheduled?",
          options(units.map((u) => u.name)),
        );
  const unit = selectedUnits[0]!;
  if (
    !(await currentMemberHasScopedPermission(
      SCHEDULE_PERMISSIONS.read,
      unit.id,
    ))
  )
    return fail(
      "You need permission to read schedules at this unit so existing schedules and retries can be verified.",
    );
  if (!d.frequency)
    return question(
      "schedule_frequency",
      "How often should this activity repeat?",
      scheduleFrequencyOptions,
      false,
    );
  if (
    (d.frequency === "weekly" || d.frequency === "biweekly") &&
    !d.weekdays?.length
  )
    return question(
      "schedule_weekdays",
      "Which weekday(s)? E.g. Monday, Wednesday.",
      WEEKDAY_OPTIONS.slice(0, 6).map((o) => ({
        label: o.label,
        value: o.value,
      })),
    );
  if (!d.start_date)
    return question(
      "schedule_start_date",
      "What is the start date (YYYY-MM-DD)?",
    );
  const { data: org, error } = await c.supabase
    .from("organisations")
    .select("time_zone")
    .eq("id", c.organisationId)
    .maybeSingle();
  requireValid(
    !error && org,
    "The organisation timezone could not be checked.",
  );
  const timezone = org.time_zone ?? "UTC";
  if (d.start_date < today(timezone))
    return fail("The start date is in the past.");
  const recurrence: ScheduleRecurrence = {
    frequency: d.frequency === "biweekly" ? "weekly" : d.frequency,
    interval: d.frequency === "biweekly" ? 2 : (d.interval ?? 1),
    ...(d.weekdays
      ? {
          weekdays: WEEKDAY_OPTIONS.map((o) => o.value).filter((v) =>
            d.weekdays!.includes(v),
          ),
        }
      : {}),
    ...(d.frequency === "monthly"
      ? { monthly_day: d.monthly_day ?? Number(d.start_date.slice(-2)) }
      : {}),
  };
  const owner = await resolveOwner(c, d.owner);
  const isAllDay = d.all_day === true || (d.all_day === null && !d.local_time);
  return {
    ok: true,
    siteName: selected.name,
    plan: {
      siteId: selected.id,
      activityKind: kind,
      activityResourceId: activity.id,
      activityLabel: activity.label,
      unitId: unit.id,
      unitLabel: unit.name,
      title:
        d.title ?? `${activity.label} – ${unit.name}`.slice(0, 160).trimEnd(),
      description: d.description,
      ownerMembershipId: owner.id,
      ownerLabel: owner.label,
      recurrence,
      startDate: d.start_date,
      endDate: d.end_date,
      isAllDay,
      localTime: isAllDay ? null : (d.local_time ?? "09:00") + ":00",
      participantMembershipIds: [],
      timezone,
      preparedAt: Date.now(),
    },
  };
}
export const visible = (s: string) =>
  s
    .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/giu, "")
    .replace(/[<>\p{Cc}\p{Cf}]/gu, "")
    .trim();
const formatDate = (s: string) => s.split("-").reverse().join("/");
export async function prepareWorkspaceScheduleCreate(c: Context) {
  try {
    const resolved = await resolvePlan(c);
    if (!resolved.ok) return resolved;
    const p = resolved.plan;
    const match = (await existing(c, p)).find((r) => overlap(r, p));
    if (match) return duplicate(p, match);
    const changes = [
      ["Site", resolved.siteName],
      [
        "Activity",
        `${p.activityKind === "five_s" ? "5S" : "Gemba"} · ${p.activityLabel}`,
      ],
      ["Unit", p.unitLabel],
      ["Title", p.title],
      ["Repeats", describeRecurrence(p.recurrence)],
      ["Starts", formatDate(p.startDate)],
      ["Ends", p.endDate ? formatDate(p.endDate) : "No end date"],
      [
        "Time",
        p.isAllDay ? "All day" : `${p.localTime?.slice(0, 5)}, ${p.timezone}`,
      ],
      ["Owner", p.ownerLabel],
      ...(p.description ? [["Description", p.description]] : []),
      ["Participants", "None (add them on the schedule page)"],
    ].map(([label, value]) => ({ label: label!, value: visible(value!) }));
    return {
      ok: true as const,
      scheduleCreatePlan: p,
      preview: {
        title: `Review new schedule for ${visible(resolved.siteName)}`,
        target: "Schedule",
        changes,
      },
    };
  } catch (e) {
    return fail(
      e instanceof ScheduleRefusal
        ? e.message
        : "Schedule options could not be verified. Open Schedule and try again.",
    );
  }
}
const pending = new Set<string>();
// Do not dispatch again when a transport failure may still be committing.
// Bounded to the signed approval lifetime; the database lookup is always first.
const uncertain = new Map<string, number>();
const approvalLifetime = 30 * 60 * 1000;
export async function applyWorkspaceScheduleCreate(
  c: Context,
  p: ScheduleCreatePlan,
  preparedAfter: number,
) {
  const lock = JSON.stringify([
    c.organisationId,
    p.siteId,
    p.activityResourceId,
    p.unitId,
    p.ownerMembershipId,
  ]);
  if (pending.has(lock))
    return fail("A matching schedule is still being saved.");
  pending.add(lock);
  for (const [k, expiry] of uncertain)
    if (expiry <= Date.now()) uncertain.delete(k);
  try {
    const resolved = await resolvePlan(c);
    if (!resolved.ok || comparable(resolved.plan) !== comparable(p))
      return fail(stale);
    const success = (id: string, already = false) => ({
      ok: true as const,
      id,
      label: p.title,
      href: `${href}/${id}`,
      ...(already ? { alreadyCreated: true as const } : {}),
    });
    const recover = async () => {
      const rows = await existing(c, p);
      const matches = rows.filter((r) => recovered(r, p, c, preparedAfter));
      requireValid(
        matches.length <= 1,
        "Several matching schedules exist. Open Schedule to check before trying again.",
      );
      if (matches.length) {
        requireValid(
          uuid.safeParse(matches[0]!.id).success,
          "The saved schedule could not be verified.",
        );
        return { found: success(matches[0]!.id, true), rows };
      }
      return { found: null, rows };
    };
    const before = await recover();
    if (before.found) {
      uncertain.delete(lock);
      return before.found;
    }
    const match = before.rows.find((r) => overlap(r, p));
    if (match) return duplicate(p, match);
    if (uncertain.has(lock))
      return fail(
        "The previous save could not be confirmed yet. Open Schedule before trying again.",
      );
    uncertain.set(lock, preparedAfter + approvalLifetime);
    let error: unknown;
    try {
      const result = await c.supabase.rpc(
        "create_schedule_definition",
        buildCreateScheduleRpcArgs(p),
      );
      if (!result.error && uuid.safeParse(result.data).success) {
        uncertain.delete(lock);
        return success(result.data!);
      }
      // Database validation/permission failures are definite rollbacks.
      if (result.error && /^(22|23|42|55)/.test(result.error.code))
        uncertain.delete(lock);
      error = result.error;
    } catch (e) {
      error = e;
    }
    const after = await recover();
    if (after.found) {
      uncertain.delete(lock);
      return after.found;
    }
    return fail(
      error && !uncertain.has(lock)
        ? visible(mapScheduleMutationError(error))
        : "The schedule could not be confirmed. Check Schedule before retrying.",
    );
  } catch (e) {
    return fail(
      e instanceof ScheduleRefusal
        ? e.message
        : "The schedule could not be verified safely. Open Schedule before trying again.",
    );
  } finally {
    pending.delete(lock);
  }
}
