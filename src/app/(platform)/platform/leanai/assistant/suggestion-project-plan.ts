import "server-only";
import { z } from "zod";
import { formatProjectReference } from "@/lib/projects/status";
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
  WorkspaceSuggestionProjectProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceSuggestionProjectProposal;
};
type Row = Pick<
  Database["public"]["Tables"]["improvement_suggestions"]["Row"],
  "id" | "suggestion_number" | "title" | "status"
>;
export type SuggestionProjectPlan = {
  siteId: string;
  suggestionId: string;
  label: string;
  status: string;
  updatedAt: string;
  jurisdictionUnitId: string;
  linkedProjectIds: string[];
  preparedAt: number;
};
const route = "/platform/suggestions";
const unverifiable =
  "The CI Project could not be verified safely. Check the Suggestion before trying again.";
const stale =
  "This Suggestion changed since the proposal was prepared. Request a new proposal before approving.";
const already = "That Suggestion already has a linked CI Project.";
const notAccepted =
  "That Suggestion must be accepted before a CI Project can be created from it.";
const denied =
  "You do not have permission to create CI Projects from Suggestions.";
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
          id: "suggestion_project_q",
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
    "Choose a specific site before creating a CI Project from a Suggestion in chat.",
  );
  for (const moduleCode of ["projects", "suggestions"] as const) {
    const entitlement = await assertPlanModuleWrite(moduleCode);
    requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  }
  requireValid(
    (await currentMemberHasPermission("suggestions.manage")) &&
      (await currentMemberHasPermission("projects.manage")),
    denied,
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
      "id,suggestion_number,title,status,updated_at,review_jurisdiction_unit_id,problem_or_opportunity,proposed_idea,expected_benefit_summary",
    )
    .eq("organisation_id", c.organisationId)
    .eq("id", id)
    .in("site_unit_id", unitIds)
    .maybeSingle();
  requireValid(!error && data, unverifiable);
  return data;
}
async function permitted(jurisdiction: string, unitIds: string[]) {
  requireValid(
    unitIds.includes(jurisdiction),
    "That Suggestion is reviewed outside this site, so its CI Project would belong to another site. Use the Suggestion page instead.",
  );
  for (const permission of ["suggestions.manage", "projects.manage"])
    requireValid(
      (await currentMemberHasScopedPermission(permission)) ||
        (await currentMemberHasScopedPermission(permission, jurisdiction)),
      denied,
    );
}
const detailSchema = z.object({
  id: z.string().uuid(),
  linked_projects: z.array(
    z.object({
      id: z.string().uuid(),
      project_number: z.string().nullable(),
      title: z.string(),
      can_open: z.boolean(),
    }),
  ),
});
type Link = z.infer<typeof detailSchema>["linked_projects"][number];
async function links(c: Context, id: string) {
  const { data, error } = await c.supabase.rpc("get_suggestion_detail", {
    target_suggestion_id: id,
  });
  const detail = detailSchema.safeParse(data);
  requireValid(!error && detail.success && detail.data.id === id, unverifiable);
  return detail.data.linked_projects;
}
function linkedRefusal(link: Link, id: string, preview = false) {
  return fail(
    preview
      ? "That Suggestion already has a linked CI Project (" +
          formatProjectReference(link.project_number, link.title) +
          "). Open it to continue, or use the Suggestion page to add another."
      : already,
    link.can_open ? "/platform/projects/" + link.id : route + "/" + id,
  );
}
async function readProject(c: Context, id: string) {
  const { data, error } = await c.supabase
    .from("ci_projects")
    .select(
      "id,project_number,title,site_unit_id,created_by_membership_id,created_at",
    )
    .eq("organisation_id", c.organisationId)
    .eq("id", id)
    .maybeSingle();
  requireValid(!error, unverifiable);
  return data;
}
export async function prepareWorkspaceSuggestionProject(
  c: Context & { userTexts: readonly string[] },
) {
  try {
    const { site, unitIds } = await scope(c);
    const d = c.proposal.suggestion_project;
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
      return fail("Create a CI Project from one Suggestion per proposal.");

    if (!d.target)
      return question(
        "suggestion_reference",
        "Which Suggestion would you like to create a CI Project from?",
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
          ? "Create a CI Project from one Suggestion per proposal."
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
    if (!eligible(state.status))
      return fail(notAccepted, route + "/" + state.id);
    await permitted(state.review_jurisdiction_unit_id, unitIds);
    const existing = await links(c, state.id);
    if (existing.length) return linkedRefusal(existing[0]!, state.id, true);
    const unit = await c.supabase
      .from("organisation_units")
      .select("name")
      .eq("organisation_id", c.organisationId)
      .eq("id", state.review_jurisdiction_unit_id)
      .maybeSingle();
    requireValid(!unit.error && unit.data, unverifiable);
    const plan: SuggestionProjectPlan = {
      siteId: site.id,
      suggestionId: state.id,
      label: label(state),
      status: state.status,
      updatedAt: state.updated_at,
      jurisdictionUnitId: state.review_jurisdiction_unit_id,
      linkedProjectIds: [],
      preparedAt: Date.now(),
    };
    return {
      ok: true as const,
      suggestionProjectPlan: plan,
      preview: {
        title: "Create CI Project from Suggestion for " + site.name,
        target: "CI Projects",
        changes: [
          { label: "Suggestion", value: plan.label },
          {
            label: "Suggestion status",
            value: suggestionStatusLabel(state.status) + " (unchanged)",
          },
          { label: "New CI Project title", value: state.title },
          { label: "Project unit", value: unit.data.name },
          { label: "Project status", value: "Draft" },
          {
            label: "Problem statement",
            value: state.problem_or_opportunity?.trim() || "Not specified",
          },
          {
            label: "Objective",
            value: state.proposed_idea?.trim() || "Not specified",
          },
          {
            label: "Expected impact",
            value: state.expected_benefit_summary?.trim() || "Not specified",
          },
        ],
        note: "The Project is created as a draft and linked to the Suggestion. Open it to complete the charter.",
      },
    };
  } catch (e) {
    return exception(e);
  }
}
export function mapSuggestionProjectError(error: unknown) {
  const code =
    error && typeof error === "object" && "code" in error
      ? error.code
      : undefined;
  if (code === "42501")
    return "You do not have permission to create a CI Project from this Suggestion, or CI Projects are not included in your plan.";
  if (code === "55000") return notAccepted;
  if (code === "P0002") return "I couldn't find that Suggestion at this site.";
  if (code === "22023" || code === "23514")
    return "The CI Project could not be created from this Suggestion.";
  return "The CI Project could not be created. Try again or use the Suggestion page.";
}
const pending = new Set<string>();
// A known successful response is retained even when RLS prevents readback.
// Uncertain dispatches are fail-closed for the approval lifetime.
const attempts = new Map<string, { until: number; id?: string }>();
export async function applyWorkspaceSuggestionProject(
  c: Context,
  p: SuggestionProjectPlan,
) {
  const lock = JSON.stringify([c.organisationId, p.suggestionId]);
  const attemptKey = JSON.stringify([lock, c.membershipId, p.preparedAt]);
  if (pending.has(lock)) return fail("This Suggestion is already being saved.");
  pending.add(lock);
  for (const [k, a] of attempts) if (a.until <= Date.now()) attempts.delete(k);
  const remember = (id?: string) =>
    attempts.set(attemptKey, {
      until: p.preparedAt + 31 * 60 * 1000,
      ...(id ? { id } : {}),
    });
  try {
    const { site, unitIds } = await scope(c);
    requireValid(site.id === p.siteId, stale);
    requireValid(p.linkedProjectIds.length === 0, stale);
    const state = await readState(c, p.suggestionId, unitIds);
    await permitted(state.review_jurisdiction_unit_id, unitIds);
    requireValid(
      state.review_jurisdiction_unit_id === p.jurisdictionUnitId,
      stale,
    );
    const success = async (id: string, alreadyCreated = false) => {
      let project: Awaited<ReturnType<typeof readProject>> = null;
      try {
        project = await readProject(c, id);
      } catch {
        /* successful RPC: do not retry */
      }
      return {
        ok: true as const,
        id,
        label: formatProjectReference(
          project?.project_number,
          project?.title ?? state.title,
        ),
        href: project ? "/platform/projects/" + id : "/platform/projects",
        ...(project && !unitIds.includes(project.site_unit_id ?? "")
          ? {
              warning:
                "The Project was created on the Suggestion's review unit.",
            }
          : {}),
        ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
      };
    };
    const recover = async (existing: Link[]) => {
      if (!existing.length) return null;
      if (existing.length !== 1)
        return linkedRefusal(existing[0]!, p.suggestionId);
      const link = existing[0]!;
      if (attempts.get(attemptKey)?.id === link.id)
        return success(link.id, true);
      // Never guess ownership from a link alone. A failed read or an unreadable
      // project does not prove this approval created it.
      const project = await readProject(c, link.id);
      if (
        !p.linkedProjectIds.includes(link.id) &&
        project &&
        project.created_by_membership_id === c.membershipId &&
        Date.parse(project.created_at) >= p.preparedAt
      ) {
        remember(link.id);
        return success(link.id, true);
      }
      return linkedRefusal(link, p.suggestionId);
    };
    const existing = await links(c, p.suggestionId);
    const prior = await recover(existing);
    if (prior) return prior;
    const attempted = attempts.get(attemptKey);
    if (attempted?.id) return success(attempted.id, true);
    if (attempted) return fail(unverifiable);
    requireValid(
      eligible(state.status) &&
        state.status === p.status &&
        state.updated_at === p.updatedAt,
      stale,
    );
    remember();
    let error: unknown;
    try {
      const r = await c.supabase.rpc(
        "create_improvement_project_from_suggestion",
        { target_suggestion_id: p.suggestionId },
      );
      if (!r.error && z.string().uuid().safeParse(r.data).success) {
        const id = r.data!;
        remember(id);
        // The RPC creates and links atomically; verify linkage and retain the
        // known ID even if readback is unavailable, rather than creating again.
        try {
          const confirmed = await links(c, p.suggestionId);
          if (!confirmed.some((l) => l.id === id))
            return {
              ...(await success(id)),
              warning:
                "The Project was created, but its Suggestion link could not be verified. Check the Suggestion page.",
            };
        } catch {
          return {
            ...(await success(id)),
            warning:
              "The Project was created, but its Suggestion link could not be verified. Check the Suggestion page.",
          };
        }
        return success(id);
      }
      error = r.error;
    } catch (e) {
      error = e;
    }
    const recovered = await recover(await links(c, p.suggestionId));
    if (recovered) return recovered;
    const code =
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "";
    if (["42501", "55000", "P0002", "22023", "23514"].includes(code))
      attempts.delete(attemptKey);
    return fail(code ? mapSuggestionProjectError(error) : unverifiable);
  } catch (e) {
    return exception(e);
  } finally {
    pending.delete(lock);
  }
}
