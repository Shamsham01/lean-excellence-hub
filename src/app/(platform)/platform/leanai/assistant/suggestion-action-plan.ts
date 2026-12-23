import "server-only";
import { z } from "zod";
import { formatActionReference, dateInputToDueAt } from "@/lib/actions/status";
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
import { suggestionStatusLabel } from "@/lib/suggestions/status";
import type {
  WorkspaceSuggestionActionProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceSuggestionActionProposal;
};
type Row = Pick<
  Database["public"]["Tables"]["improvement_suggestions"]["Row"],
  "id" | "suggestion_number" | "title" | "status"
>;
export type SuggestionActionPlan = {
  siteId: string;
  suggestionId: string;
  label: string;
  status: string;
  updatedAt: string;
  jurisdictionUnitId: string;
  title: string;
  description: string | null;
  dueAt: string | null;
  linkedActionIds: string[];
  preparedAt: number;
};
const route = "/platform/suggestions";
const unverifiable =
  "The Action could not be verified safely. Check the Suggestion before trying again.";
const stale =
  "This Suggestion changed since the proposal was prepared. Request a new proposal before approving.";
const already = "That Suggestion already has a linked Action.";
const notAccepted =
  "That Suggestion must be accepted before an Action can be created for it.";
const denied = "You do not have permission to create Actions for Suggestions.";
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
          id: "suggestion_action_q",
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
    "Choose a specific site before creating an Action for a Suggestion in chat.",
  );
  for (const moduleCode of ["actions", "suggestions"] as const) {
    const entitlement = await assertPlanModuleWrite(moduleCode);
    requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  }
  requireValid(
    (await currentMemberHasPermission("suggestions.manage")) &&
      (await currentMemberHasGrantPermission("actions.create")),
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
      "id,suggestion_number,title,status,updated_at,review_jurisdiction_unit_id,proposed_idea",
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
    "That Suggestion is reviewed outside this site, so its Action would belong to another site. Use the Suggestion page instead.",
  );
  for (const permission of ["suggestions.manage", "actions.create"])
    requireValid(
      (await currentMemberHasScopedPermission(permission)) ||
        (await currentMemberHasScopedPermission(permission, jurisdiction)),
      denied,
    );
}
const detailSchema = z.object({
  id: z.string().uuid(),
  linked_actions: z.array(
    z.object({
      id: z.string().uuid(),
      action_number: z.string().nullable(),
      title: z.string(),
      can_open: z.boolean(),
    }),
  ),
});
type Link = z.infer<typeof detailSchema>["linked_actions"][number] & {
  confirmed: boolean;
};
async function links(c: Context, id: string): Promise<Link[]> {
  const { data, error } = await c.supabase.rpc("get_suggestion_detail", {
    target_suggestion_id: id,
  });
  const detail = detailSchema.safeParse(data);
  requireValid(!error && detail.success && detail.data.id === id, unverifiable);
  const existing: Link[] = detail.data.linked_actions.map((link) => ({
    ...link,
    confirmed: true,
  }));
  for (let offset = 0; ; offset += 500) {
    const snapshot = await c.supabase
      .from("actions")
      .select("id,action_number,title")
      .eq("organisation_id", c.organisationId)
      .eq("source_resource_id", id)
      .order("id")
      .range(offset, offset + 499);
    requireValid(!snapshot.error && snapshot.data, unverifiable);
    for (const row of snapshot.data)
      if (!existing.some((l) => l.id === row.id))
        existing.push({ ...row, can_open: true, confirmed: false });
    if (snapshot.data.length < 500) break;
  }
  return existing;
}
function linkedRefusal(link: Link, id: string, preview = false) {
  return fail(
    preview
      ? "That Suggestion already has a linked Action (" +
          formatActionReference(link.action_number, link.title) +
          "). Open it to make changes."
      : already,
    link.can_open ? "/platform/actions/" + link.id : route + "/" + id,
  );
}
async function readAction(c: Context, id: string) {
  const { data, error } = await c.supabase
    .from("actions")
    .select(
      "id,action_number,title,description,due_at,priority,unit_id,site_unit_id,source_resource_id,created_by_membership_id,created_at",
    )
    .eq("organisation_id", c.organisationId)
    .eq("id", id)
    .maybeSingle();
  requireValid(!error, unverifiable);
  return data;
}
export async function prepareWorkspaceSuggestionAction(
  c: Context & { userTexts: readonly string[] },
) {
  try {
    const { site, unitIds } = await scope(c);
    const d = c.proposal.suggestion_action;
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
      return fail("Create an Action for one Suggestion per proposal.");

    if (!d.target)
      return question(
        "suggestion_reference",
        "Which Suggestion would you like to create an Action for?",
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
          ? "Create an Action for one Suggestion per proposal."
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
    const defaultTitle = "Action: " + state.title.trim();
    const title =
      d.title ??
      (defaultTitle.length <= 200
        ? defaultTitle
        : state.title.trim().slice(0, 200).trim());
    const description = d.description ?? (state.proposed_idea?.trim() || null);
    const dueAt = d.due_date ? dateInputToDueAt(d.due_date) : null;
    const plan: SuggestionActionPlan = {
      siteId: site.id,
      suggestionId: state.id,
      label: label(state),
      status: state.status,
      updatedAt: state.updated_at,
      jurisdictionUnitId: state.review_jurisdiction_unit_id,
      title,
      description,
      dueAt,
      linkedActionIds: [],
      preparedAt: Date.now(),
    };
    return {
      ok: true as const,
      suggestionActionPlan: plan,
      preview: {
        title: "Create Action for Suggestion for " + site.name,
        target: "Actions",
        changes: [
          { label: "Suggestion", value: plan.label },
          {
            label: "Suggestion status",
            value: suggestionStatusLabel(state.status) + " (unchanged)",
          },
          { label: "Action title", value: title },
          { label: "Description", value: description ?? "Not specified" },
          { label: "Priority", value: "Normal" },
          {
            label: "Due date",
            value: d.due_date
              ? d.due_date.split("-").reverse().join("/")
              : "No due date",
          },
          { label: "Action unit", value: unit.data.name },
          { label: "Action status", value: "Open" },
          {
            label: "Assignee",
            value: "Not assigned; set it on the Action page",
          },
        ],
        note: "The Action is linked to the Suggestion. Open it to assign an owner, add labels or a checklist.",
      },
    };
  } catch (e) {
    return exception(e);
  }
}
export function mapSuggestionActionError(error: unknown) {
  const code =
    error && typeof error === "object" && "code" in error
      ? error.code
      : undefined;
  if (code === "42501")
    return "You do not have permission to create an Action for this Suggestion, or Actions are not included in your plan.";
  if (code === "55000") return notAccepted;
  if (code === "P0002") return "I couldn't find that Suggestion at this site.";
  if (code === "22023" || code === "23514")
    return "The Action could not be created for this Suggestion.";
  return "The Action could not be created. Try again or use the Suggestion page.";
}
const pending = new Set<string>();
export async function applyWorkspaceSuggestionAction(
  c: Context,
  p: SuggestionActionPlan,
) {
  const lock = JSON.stringify([c.organisationId, p.suggestionId]);
  if (pending.has(lock)) return fail("This Suggestion is already being saved.");
  pending.add(lock);
  try {
    const { site, unitIds } = await scope(c);
    requireValid(site.id === p.siteId && p.linkedActionIds.length === 0, stale);
    const state = await readState(c, p.suggestionId, unitIds);
    await permitted(state.review_jurisdiction_unit_id, unitIds);
    requireValid(
      state.review_jurisdiction_unit_id === p.jurisdictionUnitId,
      stale,
    );
    const success = (
      id: string,
      action: Awaited<ReturnType<typeof readAction>>,
      alreadyCreated = false,
      warning?: string,
    ) => ({
      ok: true as const,
      id,
      label: formatActionReference(
        action?.action_number,
        action?.title ?? p.title,
      ),
      href: action ? "/platform/actions/" + id : "/platform/actions",
      ...(warning
        ? { warning }
        : action && !unitIds.includes(action.site_unit_id ?? "")
          ? {
              warning:
                "The Action was created on the Suggestion's review unit.",
            }
          : {}),
      ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
    });
    const matches = (action: Awaited<ReturnType<typeof readAction>>) =>
      action &&
      action.source_resource_id === p.suggestionId &&
      action.created_by_membership_id === c.membershipId &&
      Date.parse(action.created_at) >= p.preparedAt &&
      action.title === p.title &&
      (action.description ?? null) === p.description &&
      (action.due_at ? Date.parse(action.due_at) : null) ===
        (p.dueAt ? Date.parse(p.dueAt) : null) &&
      action.priority === "normal" &&
      action.unit_id === p.jurisdictionUnitId;
    const recover = async (existing: Link[]) => {
      if (!existing.length) return null;
      if (existing.length !== 1)
        return linkedRefusal(existing[0]!, p.suggestionId);
      const link = existing[0]!;
      const action = await readAction(c, link.id);
      if (
        link.confirmed &&
        !p.linkedActionIds.includes(link.id) &&
        matches(action)
      )
        return success(link.id, action, true);
      return linkedRefusal(link, p.suggestionId);
    };
    const prior = await recover(await links(c, p.suggestionId));
    if (prior) return prior;
    requireValid(
      eligible(state.status) &&
        state.status === p.status &&
        state.updated_at === p.updatedAt,
      stale,
    );
    let error: unknown;
    let returnedId: string | null = null;
    try {
      const r = await c.supabase.rpc("create_suggestion_action", {
        target_suggestion_id: p.suggestionId,
        target_title: p.title,
        target_priority: "normal",
        ...(p.description ? { target_description: p.description } : {}),
        ...(p.dueAt ? { target_due_at: p.dueAt } : {}),
      });
      if (!r.error && z.string().uuid().safeParse(r.data).success)
        returnedId = r.data!;
      else error = r.error;
    } catch (e) {
      error = e;
    }
    // The RPC itself has a stable per-Suggestion DB idempotency key. If a
    // concurrent caller won, do not claim we created or changed their Action.
    const existing = await links(c, p.suggestionId);
    if (returnedId) {
      const link = existing.find((l) => l.id === returnedId && l.confirmed);
      requireValid(link && existing.length === 1, unverifiable);
      const action = await readAction(c, returnedId);
      if (action && !matches(action))
        return linkedRefusal(link, p.suggestionId);
      return success(
        returnedId,
        action,
        false,
        action
          ? undefined
          : "Linked Action returned; its details could not be read. Open Actions to verify.",
      );
    }
    const recovered = await recover(existing);
    if (recovered) return recovered;
    return fail(
      error && typeof error === "object" && "code" in error
        ? mapSuggestionActionError(error)
        : unverifiable,
    );
  } catch (e) {
    return exception(e);
  } finally {
    pending.delete(lock);
  }
}
