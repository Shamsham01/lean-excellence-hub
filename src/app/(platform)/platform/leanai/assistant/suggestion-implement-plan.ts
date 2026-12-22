import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import {
  currentMemberHasPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";
import { suggestionStatusLabel } from "@/lib/suggestions/status";
import type {
  WorkspaceSuggestionImplementationProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceSuggestionImplementationProposal;
};
type Row = Pick<
  Database["public"]["Tables"]["improvement_suggestions"]["Row"],
  "id" | "suggestion_number" | "title" | "status"
>;
export type SuggestionImplementPlan = {
  siteId: string;
  suggestionId: string;
  label: string;
  status: string;
  updatedAt: string;
  summary: string;
  employeeOutcome: string;
  preparedAt: number;
};
const route = "/platform/suggestions";
const unverifiable =
  "The implementation could not be verified safely. Check the Suggestion before trying again.";
const stale =
  "This Suggestion changed since the proposal was prepared. Request a new proposal before approving.";
const already = "That Suggestion is already marked implemented.";
const notAccepted =
  "That Suggestion must be accepted before it can be marked implemented.";
const denied =
  "You do not have permission to mark this Suggestion implemented.";
const defaultSummary = "Improvement completed on the floor.";
const outcome = "implemented_as_proposed";
const eligible = (status: string) =>
  status === "accepted" || status === "implementing";
const fail = (message: string, href?: string) => ({
  ok: false as const,
  message,
  ...(href ? { href } : {}),
});
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : unverifiable);
const label = (r: Row) =>
  [r.suggestion_number, r.title].filter(Boolean).join(" · ");
const normText = (v: string) => v.trim().replace(/\s+/gu, " ");
function choices(rows: Row[]) {
  return rows
    .filter(
      (r) =>
        r.suggestion_number &&
        rows.filter(
          (o) => key(o.suggestion_number ?? "") === key(r.suggestion_number!),
        ).length === 1,
    )
    .slice(0, 6)
    .map((r) => ({
      label: label(r)
        .replace(/[<>\p{Cc}\p{Cf}]/gu, "")
        .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "")
        .trim()
        .slice(0, 160),
      value: r.suggestion_number!,
    }));
}
function question(
  field: WorkspaceQuestion["field_key"],
  prompt: string,
  options: WorkspaceQuestion["options"] = [],
) {
  return {
    ...fail(prompt),
    questionCard: {
      questions: [
        {
          id: "suggestion_implement_q",
          field_key: field,
          prompt,
          options,
          allow_custom: true,
        },
      ],
    },
  };
}
async function scope(c: Context) {
  const site =
    c.site.mode === "site" &&
    c.site.sites.find((s) => s.id === c.site.activeSiteId);
  requireValid(
    site,
    "Choose a specific site before marking a Suggestion implemented in chat.",
  );
  const entitlement = await assertPlanModuleWrite("suggestions");
  requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  requireValid(
    await currentMemberHasPermission("suggestions.manage"),
    "You do not have permission to mark Suggestions implemented.",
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
async function rows(c: Context, unitIds: string[]) {
  const result: Row[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await c.supabase
      .from("improvement_suggestions")
      .select("id,suggestion_number,title,status")
      .eq("organisation_id", c.organisationId)
      .in("site_unit_id", unitIds)
      .neq("status", "draft")
      .order("id")
      .range(offset, offset + 499);
    requireValid(!error && data, unverifiable);
    result.push(...data);
    if (data.length < 500) return result;
  }
}
async function readState(c: Context, id: string, unitIds: string[]) {
  const { data, error } = await c.supabase
    .from("improvement_suggestions")
    .select(
      "id,suggestion_number,title,status,updated_at,review_jurisdiction_unit_id,implementation_summary,implementation_outcome,employee_outcome,implemented_by_membership_id,implemented_at",
    )
    .eq("organisation_id", c.organisationId)
    .eq("id", id)
    .in("site_unit_id", unitIds)
    .maybeSingle();
  requireValid(!error && data, unverifiable);
  return data;
}
async function permitted(jurisdiction: string | null) {
  requireValid(
    (await currentMemberHasScopedPermission("suggestions.manage")) ||
      (!!jurisdiction &&
        (await currentMemberHasScopedPermission(
          "suggestions.manage",
          jurisdiction,
        ))),
    denied,
  );
}
export async function prepareWorkspaceSuggestionImplement(
  c: Context & { userTexts: readonly string[] },
) {
  try {
    const { site, unitIds } = await scope(c);
    const d = c.proposal.suggestion_implementation;
    const all = await rows(c, unitIds);
    const open = all.filter((r) => eligible(r.status));
    // If the current request explicitly names multiple numbers, do not let the
    // model silently pick a single one. Earlier turns may discuss other ideas.
    const requestedNumbers = new Set(
      (c.userTexts.at(-1) ?? "")
        .match(/\bIDEA-(?:[0-9]+-)*[0-9]+\b/giu)
        ?.map(key) ?? [],
    );
    if (requestedNumbers.size > 1)
      return fail("Mark one Suggestion implemented per proposal.");

    if (!d.target)
      return question(
        "suggestion_reference",
        "Which Suggestion would you like to mark implemented?",
        choices(open),
      );
    const numbers = all.filter(
      (r) => key(r.suggestion_number ?? "") === key(d.target!),
    );
    const matches = numbers.length
      ? numbers
      : all.filter(
          (r) =>
            key(r.title) === key(d.target!) || key(label(r)) === key(d.target!),
        );
    if (!matches.length)
      return fail(
        /\bIDEA-[\w-]+\b.*\bIDEA-[\w-]+\b/iu.test(d.target)
          ? "Mark one Suggestion implemented per proposal."
          : "I couldn't find that Suggestion at this site.",
      );
    if (matches.length > 1) {
      const opts = choices(matches.filter((r) => eligible(r.status)));
      return opts.length >= 1
        ? question(
            "suggestion_reference",
            "Which Suggestion did you mean? Please use its Suggestion number.",
            opts,
          )
        : fail(
            "That Suggestion reference is ambiguous. Please use its Suggestion number.",
          );
    }
    const state = await readState(c, matches[0]!.id, unitIds);
    if (state.status === "implemented")
      return fail(already, route + "/" + state.id);
    requireValid(eligible(state.status), notAccepted);
    await permitted(state.review_jurisdiction_unit_id);
    const sources = c.userTexts.map(normText);
    const supplied = (v: string | null): v is string =>
      !!v && sources.some((t) => t.includes(normText(v)));
    if (!supplied(d.employee_outcome))
      return question(
        "suggestion_employee_outcome",
        "What outcome should be shared with the person who submitted this Suggestion?",
      );
    if (
      d.implementation_summary !== null &&
      !supplied(d.implementation_summary)
    )
      return fail(
        "Please provide the internal implementation summary in your own words.",
      );
    const plan: SuggestionImplementPlan = {
      siteId: site.id,
      suggestionId: state.id,
      label: label(state),
      status: state.status,
      updatedAt: state.updated_at,
      summary: (d.implementation_summary ?? defaultSummary).trim(),
      employeeOutcome: d.employee_outcome.trim(),
      preparedAt: Date.now(),
    };
    return {
      ok: true as const,
      suggestionImplementPlan: plan,
      preview: {
        title: "Mark Suggestion implemented for " + site.name,
        target: "Suggestion",
        changes: [
          { label: "Suggestion", value: plan.label },
          {
            label: "Status",
            value: suggestionStatusLabel(plan.status) + " → Implemented",
          },
          { label: "Internal implementation summary", value: plan.summary },
          {
            label: "Outcome for employee (shared with the proposer)",
            value: plan.employeeOutcome,
          },
          { label: "Implementation outcome", value: "Implemented as proposed" },
        ],
        note: "The outcome is shared with the person who submitted the Suggestion.",
      },
    };
  } catch (e) {
    return exception(e);
  }
}
export function mapSuggestionImplementError(error: unknown) {
  const code =
    error && typeof error === "object" && "code" in error
      ? error.code
      : undefined;
  if (code === "42501") return denied;
  if (code === "55000") return notAccepted;
  if (code === "22023" || code === "23514")
    return "The implementation details are not valid.";
  return "The Suggestion could not be marked implemented. Try again or use the Suggestion page.";
}
const pending = new Set<string>();
export async function applyWorkspaceSuggestionImplement(
  c: Context,
  p: SuggestionImplementPlan,
) {
  const lock = JSON.stringify([c.organisationId, p.suggestionId]);
  if (pending.has(lock)) return fail("This Suggestion is already being saved.");
  pending.add(lock);
  try {
    const { site, unitIds } = await scope(c);
    requireValid(site.id === p.siteId, stale);
    const state = await readState(c, p.suggestionId, unitIds);
    await permitted(state.review_jurisdiction_unit_id);
    const matches = (r: typeof state) =>
      r.status === "implemented" &&
      r.implemented_by_membership_id === c.membershipId &&
      !!r.implemented_at &&
      Date.parse(r.implemented_at) >= p.preparedAt &&
      r.implementation_summary === p.summary &&
      r.employee_outcome === p.employeeOutcome &&
      r.implementation_outcome === outcome;
    const success = (readable: boolean, alreadyCreated = false) => ({
      ok: true as const,
      id: p.suggestionId,
      label: p.label,
      href: readable ? route + "/" + p.suggestionId : route,
      suggestionImplemented: true as const,
      ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
    });
    if (matches(state)) return success(true, true);
    if (state.status === "implemented")
      return fail(already, route + "/" + p.suggestionId);
    requireValid(
      eligible(state.status) &&
        state.status === p.status &&
        state.updated_at === p.updatedAt,
      stale,
    );
    let error: unknown;
    try {
      const r = await c.supabase.rpc("mark_suggestion_implemented", {
        target_suggestion_id: p.suggestionId,
        target_implementation_summary: p.summary.trim(),
        target_employee_outcome: p.employeeOutcome.trim(),
        target_implementation_outcome: outcome,
      });
      if (!r.error && r.data === true) {
        // A successful RPC is authoritative; RLS may no longer expose the detail.
        try {
          await readState(c, p.suggestionId, unitIds);
          return success(true);
        } catch {
          return success(false);
        }
      }
      error = r.error;
    } catch (e) {
      error = e;
    }
    const recovered = await readState(c, p.suggestionId, unitIds);
    if (matches(recovered)) return success(true, true);
    if (recovered.status === "implemented")
      return fail(already, route + "/" + p.suggestionId);
    return fail(mapSuggestionImplementError(error));
  } catch (e) {
    return exception(e);
  } finally {
    pending.delete(lock);
  }
}
