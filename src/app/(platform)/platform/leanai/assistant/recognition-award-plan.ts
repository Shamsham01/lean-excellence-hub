import "server-only";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { loadSiteScopedSelectorOptions } from "@/lib/organisation/selector-options";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import {
  currentMemberHasPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";
import {
  type WorkspaceRecognitionProposal,
  type WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceRecognitionProposal;
};
export type RecognitionAwardPlan = {
  siteId: string;
  recipientId: string;
  recipientName: string;
  recipientLabel: string;
  typeId: string;
  typeName: string;
  unitId: string;
  unitName: string;
  title: string;
  message: string;
  preparedAt: number;
};
const route = "/platform/recognition";
const permissionDenied =
  "You do not have permission to award recognition to this colleague at this unit.";
const unverifiable =
  "The recognition could not be verified safely. Check the Recognition page before trying again.";
const stale =
  "This recognition proposal changed. Request a new proposal before approving.";
const fail = (message: string) => ({ ok: false as const, message });
class RecognitionRefusal extends Error {}
function requireValid(value: unknown, message: string): asserts value {
  if (!value) throw new RecognitionRefusal(message);
}
const exception = (e: unknown) =>
  fail(e instanceof RecognitionRefusal ? e.message : unverifiable);
const key = (v: string) =>
  v.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
const normalText = (v: string) => v.trim().replace(/\s+/gu, " ");
const safeLabel = (v: string, max = 120) =>
  v.length > 0 &&
  v.length <= max &&
  !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
  !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v);
const unique = (values: string[]) =>
  values
    .filter(
      (v) =>
        safeLabel(v) && values.filter((o) => key(o) === key(v)).length === 1,
    )
    .slice(0, 6)
    .map((v) => ({ label: v, value: v }));
function question(
  field: WorkspaceQuestion["field_key"],
  prompt: string,
  options: WorkspaceQuestion["options"] = [],
  custom = true,
) {
  return {
    ...fail(prompt),
    questionCard: {
      questions: [
        {
          id: "recognition_q",
          field_key: field,
          prompt,
          options,
          allow_custom: custom,
        },
      ],
    },
  };
}
async function loadOptions(c: Context) {
  const site =
    c.site.mode === "site" &&
    c.site.sites.find((s) => s.id === c.site.activeSiteId);
  requireValid(
    site,
    "Choose a specific site before awarding recognition in chat.",
  );
  const entitlement = await assertPlanModuleWrite("recognition");
  requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  requireValid(
    await currentMemberHasPermission("recognition.award"),
    "You do not have permission to award recognition.",
  );
  const scope = await resolveActiveSiteScope(
    c.supabase,
    c.site,
    c.organisationId,
  );
  requireValid(
    scope.unitIds?.includes(site.id),
    "The active site could not be verified.",
  );
  const options = await loadSiteScopedSelectorOptions({
    requireConcreteSite: true,
  });
  requireValid(
    options.context.mode === "site" &&
      options.context.activeSiteId === site.id &&
      !options.requiresSiteSelection,
    "Choose a specific site before awarding recognition in chat.",
  );
  const ids = new Set(scope.unitIds);
  const units = options.units.filter((u) => ids.has(u.id));
  const people = options.people.filter(
    (p) => !p.placementUnitId || ids.has(p.placementUnitId),
  );
  const types: { id: string; name: string }[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await c.supabase
      .from("recognition_types")
      .select("id,name")
      .eq("organisation_id", c.organisationId)
      .eq("status", "active")
      .order("id")
      .range(offset, offset + 499);
    requireValid(
      !error && data,
      "Recognition types could not be verified safely.",
    );
    types.push(...data);
    if (data.length < 500) break;
  }
  requireValid(
    types.length,
    "No active recognition types are available. A member who manages Recognition can add one on the Recognition types page.",
  );
  return { site, units, people, types };
}
async function permittedUnit(unitId: string) {
  requireValid(
    (await currentMemberHasScopedPermission("recognition.award")) ||
      (await currentMemberHasScopedPermission("recognition.award", unitId)),
    permissionDenied,
  );
}
export async function prepareWorkspaceRecognitionAward(
  c: Context & { userTexts: readonly string[] },
) {
  try {
    const { site, units, people, types } = await loadOptions(c);
    const d = c.proposal.recognition;
    if (!d.recipient)
      return question(
        "recognition_recipient",
        "Which colleague would you like to recognise?",
      );
    const matched = people.filter(
      (p) =>
        key(p.name) === key(d.recipient!) || key(p.label) === key(d.recipient!),
    );
    if (!matched.length)
      return fail(
        /,|;|\band\b|\s&\s/iu.test(d.recipient)
          ? "Award recognition to one colleague per proposal."
          : "I couldn't find that colleague at this site.",
      );
    if (matched.length !== 1) {
      const opts = unique(matched.map((p) => p.label));
      return opts.length >= 2
        ? question(
            "recognition_recipient",
            "Which colleague did you mean?",
            opts,
            false,
          )
        : fail(
            "That colleague's name is ambiguous. Choose the person on the Recognition page.",
          );
    }
    const recipient = matched[0]!;
    requireValid(
      safeLabel(recipient.name) && safeLabel(recipient.label, 160),
      "That colleague's name could not be verified safely.",
    );
    const matchingTypes = d.recognition_type
      ? types.filter((t) => key(t.name) === key(d.recognition_type!))
      : types;
    if (matchingTypes.length !== 1) {
      const opts = unique(types.map((t) => t.name));
      return opts.length
        ? question(
            "recognition_type",
            "Which recognition type would you like to award?",
            opts,
            true,
          )
        : fail(
            "The recognition type is ambiguous. Choose it on the Recognition page.",
          );
    }
    const type = matchingTypes[0]!;
    requireValid(
      safeLabel(type.name),
      "That recognition type could not be verified safely.",
    );
    const sources = c.userTexts.map(normalText);
    const supplied = (v: string | null): v is string =>
      !!v && sources.some((s) => s.includes(normalText(v)));
    if (!supplied(d.title))
      return question(
        "recognition_title",
        "What title would you like to give this recognition?",
      );
    if (!supplied(d.message))
      return question(
        "recognition_message",
        "What message would you like to share with your colleague?",
      );
    const candidates = d.unit
      ? units.filter((u) => key(u.name) === key(d.unit!))
      : units.filter((u) => u.id === site.id);
    if (!candidates.length && d.unit)
      return fail("That organisational unit is not available at this site.");
    if (candidates.length !== 1) {
      const opts = unique(
        (candidates.length ? candidates : units).map((u) => u.name),
      );
      return opts.length
        ? question(
            "recognition_unit",
            "Which organisational unit should this recognition be visible to?",
            opts,
            true,
          )
        : fail(
            "The organisational unit could not be resolved safely. Choose it on the Recognition page.",
          );
    }
    const unit = candidates[0]!;
    requireValid(
      safeLabel(unit.name),
      "That organisational unit could not be verified safely.",
    );
    await permittedUnit(unit.id);
    const plan: RecognitionAwardPlan = {
      siteId: site.id,
      recipientId: recipient.id,
      recipientName: recipient.name,
      recipientLabel: recipient.label,
      typeId: type.id,
      typeName: type.name,
      unitId: unit.id,
      unitName: unit.name,
      title: d.title,
      message: d.message,
      preparedAt: Date.now(),
    };
    return {
      ok: true as const,
      recognitionAwardPlan: plan,
      preview: {
        title: "Award recognition for " + site.name,
        target: "Recognition",
        changes: [
          { label: "Recipient", value: plan.recipientLabel },
          { label: "Recognition type", value: plan.typeName },
          { label: "Title", value: plan.title },
          { label: "Message", value: plan.message },
          { label: "Organisation unit", value: plan.unitName },
          { label: "Visibility", value: "Unit" },
        ],
        note: "Recognition cannot be edited after it is awarded, and the recipient is notified.",
      },
    };
  } catch (e) {
    return exception(e);
  }
}
export function mapRecognitionAwardError(error: unknown) {
  const e =
    error && typeof error === "object"
      ? (error as { code?: string; message?: string })
      : {};
  if (e.code === "42501")
    return /module is not entitled/i.test(e.message ?? "")
      ? "Recognition is not included in your current plan. Upgrade billing to award recognition."
      : permissionDenied;
  if (e.code === "P0002")
    return "That recognition type is no longer available.";
  if (e.code === "22023" || e.code === "23514")
    return "The recognition details are not valid.";
  return "Recognition could not be awarded. Try again or use the Recognition page.";
}
// RLS-bound readback. Match exactly one immutable award with exactly one
// recipient; never treat source-linked or multi-recipient awards as this plan.
async function lookup(c: Context, p: RecognitionAwardPlan) {
  const ids: string[] = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await c.supabase
      .from("recognition_awards")
      .select("id")
      .eq("organisation_id", c.organisationId)
      .eq("site_unit_id", p.siteId)
      .eq("awarded_by_membership_id", c.membershipId)
      .eq("recognition_type_id", p.typeId)
      .eq("title", p.title.trim())
      .eq("message", p.message.trim())
      .eq("organisational_unit_id", p.unitId)
      .eq("visibility", "unit")
      .is("source_resource_id", null)
      .gte("created_at", new Date(p.preparedAt).toISOString())
      .order("id")
      .range(offset, offset + 99);
    requireValid(!error && data, unverifiable);
    for (const row of data) {
      const recipients = await c.supabase
        .from("recognition_recipients")
        .select("membership_id,contribution_summary")
        .eq("organisation_id", c.organisationId)
        .eq("recognition_award_id", row.id)
        .limit(2);
      requireValid(
        !recipients.error && recipients.data && recipients.data.length > 0,
        unverifiable,
      );
      if (
        recipients.data.length === 1 &&
        recipients.data[0]!.membership_id === p.recipientId &&
        recipients.data[0]!.contribution_summary === null
      )
        ids.push(row.id);
      requireValid(ids.length <= 1, unverifiable);
    }
    if (data.length < 100) break;
  }
  return ids[0] ?? null;
}
const pending = new Set<string>();
// Keep uncertain dispatches and confirmed IDs for the approval lifetime. The
// DB lacks an idempotency key; never dispatch again after an ambiguous outcome
// unless a readback proves the existing award. Readback is always under RLS.
const attempts = new Map<string, { until: number; id?: string }>();
export async function applyWorkspaceRecognitionAward(
  c: Context,
  p: RecognitionAwardPlan,
) {
  const lock = JSON.stringify([
    c.organisationId,
    c.membershipId,
    p.typeId,
    p.recipientId,
    p.unitId,
    p.title,
    p.message,
  ]);
  const attemptKey = JSON.stringify([lock, p.preparedAt]);
  if (pending.has(lock))
    return fail("This recognition is already being saved.");
  pending.add(lock);
  for (const [k, a] of attempts) if (a.until <= Date.now()) attempts.delete(k);
  const remember = (id?: string) =>
    attempts.set(attemptKey, {
      until: p.preparedAt + 31 * 60 * 1000,
      ...(id ? { id } : {}),
    });
  const success = async (id: string, alreadyCreated = false) => {
    let href = route;
    try {
      const { data, error } = await c.supabase
        .from("recognition_awards")
        .select("id")
        .eq("organisation_id", c.organisationId)
        .eq("site_unit_id", p.siteId)
        .eq("id", id)
        .maybeSingle();
      if (!error && data?.id === id) href = route + "/" + id;
    } catch {
      /* Award succeeded; do not expose an unreadable detail URL. */
    }
    return {
      ok: true as const,
      id,
      label: p.title + " · " + p.recipientName,
      href,
      ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
    };
  };
  try {
    const { site, units, people, types } = await loadOptions(c);
    requireValid(site.id === p.siteId, stale);
    requireValid(
      people.some(
        (r) =>
          r.id === p.recipientId &&
          r.name === p.recipientName &&
          r.label === p.recipientLabel,
      ),
      "That colleague is no longer available at this site. Request a new proposal.",
    );
    requireValid(
      types.some((t) => t.id === p.typeId && t.name === p.typeName),
      "That recognition type is no longer available.",
    );
    requireValid(
      units.some((u) => u.id === p.unitId && u.name === p.unitName),
      "That organisational unit is no longer available at this site.",
    );
    await permittedUnit(p.unitId);
    const existing = await lookup(c, p);
    if (existing) {
      remember(existing);
      return success(existing, true);
    }
    const attempted = attempts.get(attemptKey);
    if (attempted?.id) return success(attempted.id, true);
    if (attempted) return fail(unverifiable);
    remember();
    let error: unknown;
    try {
      const r = await c.supabase.rpc("award_recognition", {
        target_recognition_type_id: p.typeId,
        target_title: p.title,
        target_message: p.message,
        target_organisational_unit_id: p.unitId,
        target_visibility: "unit",
        target_recipient_membership_ids: [p.recipientId],
      });
      if (!r.error && z.string().uuid().safeParse(r.data).success) {
        remember(r.data!);
        return success(r.data!);
      }
      error = r.error;
    } catch (e) {
      error = e;
    }
    // Even an RPC error can follow a successful commit, so inspect readback
    // before mapping it. An unavailable read is not evidence of rollback.
    const recovered = await lookup(c, p);
    if (recovered) {
      remember(recovered);
      return success(recovered, true);
    }
    const code =
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "";
    if (["42501", "P0002", "22023", "23514"].includes(code)) {
      attempts.delete(attemptKey);
      return fail(mapRecognitionAwardError(error));
    }
    if (/^[0-9A-Z]{5}$/.test(code))
      return fail(mapRecognitionAwardError(error));
    return fail(unverifiable);
  } catch (e) {
    return exception(e);
  } finally {
    pending.delete(lock);
  }
}
