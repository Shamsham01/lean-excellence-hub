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

export const WORKSPACE_FORM_OPTIONS_CAP = 8000;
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
  return boundWorkspaceFormOptions(
    {
      ...(suggestions ? { suggestions } : {}),
      ...(actions ? { actions } : {}),
      problemSolving,
      projects,
    },
    { membershipId: input.membershipId, activeSiteId: input.site.activeSiteId },
  );
}

// Budgets cover each serialized property, including the property name and comma.
// The remaining shared room is lent in fixed order to modules with more options.
const MODULE_BUDGETS = {
  suggestions: 1600,
  actions: 1600,
  problemSolving: 2400,
  projects: 2400,
} as const;
type ModuleKey = keyof typeof MODULE_BUDGETS;
const MODULE_KEYS = Object.keys(MODULE_BUDGETS) as ModuleKey[];
const LENDING_ORDER: ModuleKey[] = [
  "problemSolving",
  "projects",
  "suggestions",
  "actions",
];
type ProtectedOptions = {
  membershipId?: string | undefined;
  activeSiteId?: string | null | undefined;
};

function moduleSize(options: WorkspaceFormOptions, key: ModuleKey) {
  const block = options[key];
  return block ? JSON.stringify({ [key]: block }).length - 1 : 0;
}

function trimModule(
  options: WorkspaceFormOptions,
  key: ModuleKey,
  limit: number,
  protectedOptions: ProtectedOptions,
) {
  const { membershipId, activeSiteId } = protectedOptions;
  let remainingSize = moduleSize(options, key);
  const trim = <T>(list: T[], keep?: (item: T) => boolean) => {
    // Preserve a representative option in each non-empty catalogue. Stop at
    // protected entries (Me, active site) even if they were not sorted first.
    for (
      let i = list.length - 1;
      remainingSize > limit && list.length > 1 && i >= 0;
      i--
    ) {
      const item = list[i]!;
      if (keep?.(item)) continue;
      // Removing an entry from an array with at least two entries also removes
      // exactly one comma. Avoid re-serializing the whole busy site per removal.
      remainingSize -= JSON.stringify(item).length + 1;
      list.splice(i, 1);
    }
  };
  const keepMember = (item: { membershipId: string; displayName: string }) =>
    item.membershipId === membershipId || item.displayName === "Me";

  if (key === "suggestions") {
    const block = options.suggestions;
    if (!block || "unavailable" in block) return;
    trim(block.categories);
    trim(block.programmes);
  } else if (key === "actions") {
    const block = options.actions;
    if (!block || "unavailable" in block) return;
    trim(block.assignees, keepMember);
  } else {
    const block = options[key];
    if (!block || "unavailable" in block) return;
    trim(block.owners, keepMember);
    trim(block.units, (unit) => unit.id === activeSiteId);
    if ("methods" in block) trim(block.methods);
    else trim(block.methodologies);
  }
}

function restoreModule(
  options: WorkspaceFormOptions,
  original: WorkspaceFormOptions,
  key: ModuleKey,
) {
  // Keep the discriminated module shapes intact when copying.
  switch (key) {
    case "suggestions":
      if (original.suggestions)
        options.suggestions = structuredClone(original.suggestions);
      break;
    case "actions":
      if (original.actions) options.actions = structuredClone(original.actions);
      break;
    case "problemSolving":
      if (original.problemSolving)
        options.problemSolving = structuredClone(original.problemSolving);
      break;
    case "projects":
      if (original.projects)
        options.projects = structuredClone(original.projects);
      break;
  }
}

export function boundWorkspaceFormOptions(
  original: WorkspaceFormOptions,
  protectedOptions: ProtectedOptions = {},
): WorkspaceFormOptions {
  if (JSON.stringify(original).length <= WORKSPACE_FORM_OPTIONS_CAP)
    return original;

  const options: WorkspaceFormOptions = {
    ...structuredClone(original),
    truncated: true,
  };
  const size = () => JSON.stringify(options).length;
  // Reserve the top-level braces and truncated flag within the hard cap.
  const overhead = JSON.stringify({ truncated: true }).length;
  for (const key of MODULE_KEYS)
    trimModule(
      options,
      key,
      MODULE_BUDGETS[key] - Math.ceil(overhead / MODULE_KEYS.length),
      protectedOptions,
    );

  // Return any unused allowance (including space from modules that are
  // unavailable, absent, or have small catalogues) to larger catalogues.
  // Retry from the original so lower-priority removals don't become permanent
  // merely because the module initially exceeded its budget.
  for (const key of LENDING_ORDER) {
    const spare = WORKSPACE_FORM_OPTIONS_CAP - size();
    const current = moduleSize(options, key);
    if (spare <= 0 || current === moduleSize(original, key)) continue;
    restoreModule(options, original, key);
    trimModule(options, key, current + spare, protectedOptions);
  }

  // The loaders bound labels and catalogue entries, so minimum-size blocks
  // normally fit. If unusually large metadata still puts us over budget, use
  // remaining removable options from every module before omitting any block.
  if (size() > WORKSPACE_FORM_OPTIONS_CAP) {
    for (const key of [...LENDING_ORDER].reverse()) {
      if (size() <= WORKSPACE_FORM_OPTIONS_CAP) break;
      trimModule(
        options,
        key,
        moduleSize(options, key) - (size() - WORKSPACE_FORM_OPTIONS_CAP),
        protectedOptions,
      );
    }
  }
  // Defensive fallback for malformed or very large metadata. Never omit whole
  // modules until all removable options have been exhausted.
  for (const key of [...LENDING_ORDER].reverse()) {
    if (size() <= WORKSPACE_FORM_OPTIONS_CAP) break;
    delete options[key];
  }
  return options;
}
