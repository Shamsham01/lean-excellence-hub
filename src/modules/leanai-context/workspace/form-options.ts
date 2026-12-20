import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  resolveActiveSiteScope,
  withActiveSiteRpcArgs,
  type PortfolioSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { currentMemberHasGrantPermission } from "@/modules/platform-shell/permissions";
import type { Database } from "@/platform/supabase/database.types";

import {
  loadRecordDraftOptions,
  type ProblemSolvingDraftOptions,
  type ProjectDraftOptions,
  type DraftUnavailable,
} from "./record-draft-options";

export const WORKSPACE_FORM_OPTIONS_CAP = 2000;
import {
  WORKSPACE_ACTION_PRIORITIES,
  type WorkspaceActionPriority,
} from "@/platform/ai/workspace-interactive";
export type WorkspacePriority = WorkspaceActionPriority;
type NamedOption = { id: string; name: string };
type Unavailable = { unavailable: true };
type SuggestionOptions = {
  programmes: NamedOption[];
  categories: NamedOption[];
  canSubmit: boolean;
  reason?: string;
  primaryUnitName?: string;
};
type ActionOptions = {
  site: string | null;
  priorities: WorkspacePriority[];
  assignees: { membershipId: string; displayName: string }[];
  assigneesUnavailable?: true;
};
export type WorkspaceFormOptions = {
  suggestions?: SuggestionOptions | Unavailable;
  actions?: ActionOptions | Unavailable;
  problemSolving?: ProblemSolvingDraftOptions | DraftUnavailable;
  projects?: ProjectDraftOptions | DraftUnavailable;
  truncated?: true;
};

type Inputs = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId?: string | undefined;
  scope?: PortfolioSiteScope | null;
};
const unavailable = { unavailable: true } as const;
const cleanLabel = (label: string) =>
  label
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .trim()
    .slice(0, 80);

async function loadSuggestions(
  input: Inputs,
): Promise<WorkspaceFormOptions["suggestions"]> {
  const { supabase, site, organisationId } = input;
  if (!(await currentMemberHasGrantPermission("suggestions.submit"))) return;
  const scope =
    input.scope === undefined
      ? await resolveActiveSiteScope(supabase, site, organisationId)
      : input.scope;
  if (site.mode === "site" && (!scope?.unitIds?.length || !site.activeSiteId))
    return unavailable;

  const [configuration, primaryUnit] = await Promise.all([
    supabase.rpc("get_available_suggestion_submission_configuration"),
    supabase.rpc("get_current_membership_primary_unit"),
  ]);
  if (configuration.error || primaryUnit.error) return unavailable;
  const config = configuration.data as {
    programmes?: { programme_version_id: string; programme_name: string }[];
    categories?: { category_id: string; category_name: string }[];
  } | null;
  const unit = primaryUnit.data as {
    has_primary_unit?: boolean;
    unit_name?: string;
  } | null;
  let programmes = (config?.programmes ?? []).map((p) => ({
    id: p.programme_version_id,
    name: cleanLabel(p.programme_name),
  }));
  if (site.mode === "site" && scope?.unitIds && programmes.length) {
    const allowed = new Set(scope.unitIds);
    // A missing row (caller RLS) keeps the authorized RPC result, as on the form.
    // Batch to avoid oversized PostgREST URLs if an organisation has a large catalogue.
    const knownOutside = new Set<string>();
    for (let offset = 0; offset < programmes.length; offset += 100) {
      const { data, error } = await supabase
        .from("suggestion_programme_versions")
        .select("id,applicable_unit_id")
        .eq("organisation_id", organisationId)
        .in(
          "id",
          programmes.slice(offset, offset + 100).map((p) => p.id),
        );
      if (!error)
        for (const row of data ?? []) {
          if (row.applicable_unit_id && !allowed.has(row.applicable_unit_id))
            knownOutside.add(row.id);
        }
    }
    programmes = programmes.filter((p) => !knownOutside.has(p.id));
  }
  return {
    programmes: programmes.slice(0, 10),
    categories: (config?.categories ?? [])
      .slice(0, 10)
      .map((c) => ({ id: c.category_id, name: cleanLabel(c.category_name) })),
    canSubmit: unit?.has_primary_unit === true,
    ...(unit?.unit_name ? { primaryUnitName: cleanLabel(unit.unit_name) } : {}),
    ...(!unit?.has_primary_unit
      ? {
          reason:
            "Your organisation assignment is incomplete. Ask an administrator to assign your primary work area before submitting an idea.",
        }
      : {}),
  };
}

async function loadActions({
  supabase,
  site,
  membershipId,
}: Inputs): Promise<WorkspaceFormOptions["actions"]> {
  if (!(await currentMemberHasGrantPermission("actions.create"))) return;
  const active = site.sites.find((entry) => entry.id === site.activeSiteId);
  if (site.mode === "site" && !active) return unavailable;
  const result: ActionOptions = {
    site: site.mode === "site" && active ? cleanLabel(active.name) : null,
    priorities: [...WORKSPACE_ACTION_PRIORITIES],
    assignees: membershipId ? [{ membershipId, displayName: "Me" }] : [],
  };
  if (!(await currentMemberHasGrantPermission("actions.assign"))) return result;
  const { data, error } = await supabase.rpc(
    "get_people_directory",
    withActiveSiteRpcArgs({ target_page: 1, target_page_size: 20 }, site),
  );
  if (error) return { ...result, assigneesUnavailable: true };
  const { people = [] } =
    (data as {
      people?: { membership_id: string; display_name: string | null }[];
    } | null) ?? {};
  const seen = new Set(result.assignees.map((person) => person.membershipId));
  for (const person of people) {
    if (result.assignees.length === 15) break;
    if (seen.has(person.membership_id)) continue;
    seen.add(person.membership_id);
    result.assignees.push({
      membershipId: person.membership_id,
      displayName: cleanLabel(person.display_name || "") || "Team member",
    });
  }
  return result;
}

export async function loadWorkspaceFormOptions(
  input: Inputs,
): Promise<WorkspaceFormOptions> {
  const [suggestions, actions, problemSolving, projects] = await Promise.all([
    loadSuggestions(input).catch(() => unavailable),
    loadActions(input).catch(() => unavailable),
    loadRecordDraftOptions(input, "problem_solving").catch(() => unavailable),
    loadRecordDraftOptions(input, "projects").catch(() => unavailable),
  ]);
  const options: WorkspaceFormOptions = {
    ...(suggestions ? { suggestions } : {}),
    ...(actions ? { actions } : {}),
    problemSolving,
    projects,
  };
  if (JSON.stringify(options).length <= WORKSPACE_FORM_OPTIONS_CAP)
    return options;
  options.truncated = true;
  const fits = () =>
    JSON.stringify(options).length <= WORKSPACE_FORM_OPTIONS_CAP;
  for (const block of [problemSolving, projects]) {
    if ("unavailable" in block) continue;
    const catalogue = "methods" in block ? block.methods : block.methodologies;
    while (!fits() && block.owners.length > 1) block.owners.pop();
    while (!fits() && block.units.length > 1) block.units.pop();
    while (!fits() && catalogue.length > 1) catalogue.pop();
  }
  if (actions && !("unavailable" in actions)) {
    while (!fits() && actions.assignees.length > (input.membershipId ? 1 : 0))
      actions.assignees.pop();
  }
  if (suggestions && !("unavailable" in suggestions)) {
    while (!fits() && suggestions.categories.length > 1)
      suggestions.categories.pop();
    while (!fits() && suggestions.programmes.length > 1)
      suggestions.programmes.pop();
  }
  // Keep at least one option per available catalogue when possible. If not,
  // omit the least relevant catalogue block rather than exceed the hard cap.
  for (const key of ["projects", "problemSolving"] as const) {
    if (!fits()) delete options[key];
  }
  return options;
}
