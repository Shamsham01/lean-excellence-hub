import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { loadSiteScopedSelectorOptions } from "@/lib/organisation/selector-options";
import { callProblemSolvingRpc } from "@/lib/problem-solving/supabase-untyped";
import type { ProblemSolvingMethodsResponse } from "@/lib/problem-solving/types";
import { PRIORITIES, SEVERITIES } from "@/lib/problem-solving/status";
import { PROJECT_PRIORITIES } from "@/lib/projects/status";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import {
  currentMemberHasGrantPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { Database } from "@/platform/supabase/database.types";

type Named = { id: string; name: string };
type Common = {
  units: Named[];
  owners: { membershipId: string; displayName: string }[];
  canCreate: true;
};
export type DraftUnavailable = { unavailable: true; reason?: string };
export type ProblemSolvingDraftOptions = Common & {
  methodsUnavailable?: true;
  methods: { methodVersionId: string; name: string; versionNumber: number }[];
  priorities: (typeof PRIORITIES)[number][];
  severities: (typeof SEVERITIES)[number][];
};
export type ProjectDraftOptions = Common & {
  methodologiesUnavailable?: true;
  methodologies: { methodologyVersionId: string; label: string }[];
  priorities: (typeof PROJECT_PRIORITIES)[number][];
};
export type DraftModule = "problem_solving" | "projects";
export type DraftOptionsInput = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId?: string | undefined;
};

const clean = (value: string) =>
  value
    .replace(/[\p{Cc}\p{Cf}<>]/gu, " ")
    .trim()
    .slice(0, 80);
const permissions = (module: DraftModule) =>
  module === "projects"
    ? ["projects.manage"]
    : ["problem_solving.create", "problem_solving.manage"];

export async function canCreateDraftAtUnit(
  module: DraftModule,
  unitId: string,
) {
  return (
    await Promise.all(
      permissions(module).map((key) =>
        currentMemberHasScopedPermission(key, unitId),
      ),
    )
  ).some(Boolean);
}

// Fresh, untruncated options for approval validation. Only session/RLS reads.
export async function loadRecordDraftOptions(
  input: DraftOptionsInput,
  module: "problem_solving",
): Promise<ProblemSolvingDraftOptions | DraftUnavailable>;
export async function loadRecordDraftOptions(
  input: DraftOptionsInput,
  module: "projects",
): Promise<ProjectDraftOptions | DraftUnavailable>;
export async function loadRecordDraftOptions(
  input: DraftOptionsInput,
  module: DraftModule,
): Promise<ProblemSolvingDraftOptions | ProjectDraftOptions | DraftUnavailable>;
export async function loadRecordDraftOptions(
  { supabase, site, organisationId, membershipId }: DraftOptionsInput,
  module: DraftModule,
): Promise<
  ProblemSolvingDraftOptions | ProjectDraftOptions | DraftUnavailable
> {
  if (site.mode !== "site" || !site.activeSiteId)
    return {
      unavailable: true,
      reason: "Choose a specific site before creating a draft.",
    };
  const gate = await assertPlanModuleWrite(module);
  if (!gate.ok) return { unavailable: true, reason: gate.error };
  if (
    !(
      await Promise.all(
        permissions(module).map((key) => currentMemberHasGrantPermission(key)),
      )
    ).some(Boolean)
  )
    return {
      unavailable: true,
      reason: "You don't have permission to create this draft.",
    };
  const selectors = await loadSiteScopedSelectorOptions({
    requireConcreteSite: true,
  });
  if (
    selectors.context.mode !== "site" ||
    selectors.context.activeSiteId !== site.activeSiteId ||
    selectors.requiresSiteSelection
  )
    return {
      unavailable: true,
      reason: "Choose a specific site before creating a draft.",
    };
  const orgWide = (
    await Promise.all(
      permissions(module).map((key) => currentMemberHasScopedPermission(key)),
    )
  ).some(Boolean);
  const allowed: (Named | null)[] = [];
  for (let i = 0; i < selectors.units.length; i += 20) {
    allowed.push(
      ...(await Promise.all(
        selectors.units
          .slice(i, i + 20)
          .map(async (unit) =>
            orgWide || (await canCreateDraftAtUnit(module, unit.id))
              ? { id: unit.id, name: clean(unit.name) }
              : null,
          ),
      )),
    );
  }
  const units = allowed
    .filter((unit): unit is Named => unit !== null)
    .sort((a, b) =>
      a.id === site.activeSiteId
        ? -1
        : b.id === site.activeSiteId
          ? 1
          : a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    );
  if (!units.length)
    return {
      unavailable: true,
      reason:
        "You don't have permission to create this draft at the selected site.",
    };
  const owners = [
    ...(membershipId ? [{ membershipId, displayName: "Me" }] : []),
    ...selectors.people
      .filter((p) => p.id !== membershipId)
      .map((p) => ({
        membershipId: p.id,
        displayName: clean(p.name) || "Team member",
      }))
      .sort(
        (a, b) =>
          a.displayName.localeCompare(b.displayName) ||
          a.membershipId.localeCompare(b.membershipId),
      ),
  ];
  const common = { units, owners, canCreate: true as const };
  if (module === "problem_solving") {
    const { data, error } =
      await callProblemSolvingRpc<ProblemSolvingMethodsResponse>(
        supabase,
        "get_problem_solving_methods",
      );
    const methods = (error ? [] : (data?.items ?? []))
      .filter(
        (m) =>
          m.status === "active" && m.current_version?.status === "published",
      )
      .map((m) => ({
        methodVersionId: m.current_version!.id,
        name: clean(m.name),
        versionNumber: m.current_version!.version_number,
      }))
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name) ||
          a.methodVersionId.localeCompare(b.methodVersionId),
      );
    return {
      ...common,
      methods,
      ...(error ? { methodsUnavailable: true as const } : {}),
      priorities: [...PRIORITIES],
      severities: [...SEVERITIES],
    };
  }
  const [catalogue, versions] = await Promise.all([
    supabase
      .from("ci_project_methodologies")
      .select("id,name")
      .eq("organisation_id", organisationId)
      .eq("status", "active"),
    supabase
      .from("ci_project_methodology_versions")
      .select("id,methodology_id,version_number")
      .eq("organisation_id", organisationId)
      .eq("status", "published"),
  ]);
  if (catalogue.error || versions.error)
    return {
      ...common,
      methodologies: [],
      methodologiesUnavailable: true,
      priorities: [...PROJECT_PRIORITIES],
    };
  const names = new Map((catalogue.data ?? []).map((m) => [m.id, m.name]));
  const methodologies = (versions.data ?? [])
    .filter((v) => names.has(v.methodology_id))
    .map((v) => ({
      methodologyVersionId: v.id,
      label: clean(names.get(v.methodology_id)!) + " v" + v.version_number,
    }))
    .sort(
      (a, b) =>
        a.label.localeCompare(b.label) ||
        a.methodologyVersionId.localeCompare(b.methodologyVersionId),
    );
  return { ...common, methodologies, priorities: [...PROJECT_PRIORITIES] };
}
