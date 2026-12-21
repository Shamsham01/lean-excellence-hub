import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import { MATURITY_PERMISSIONS } from "@/modules/maturity/scoring";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import type { Database } from "@/platform/supabase/database.types";

export type SiteAssessmentType = "self" | "formal";
export type MaturityAssessmentOptions = {
  types: SiteAssessmentType[];
  frameworks: string[];
};
export const assessmentPermission = (type: SiteAssessmentType) =>
  type === "self"
    ? MATURITY_PERMISSIONS.assessSelf
    : MATURITY_PERMISSIONS.assessFormal;

export type SiteFramework = {
  id: string;
  name: string;
  version: number;
  label: string;
};

export async function loadSiteAssessmentFrameworks(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<SiteFramework[]> {
  const versions = [];
  // Read every published version for an exact, ambiguity-safe label lookup.
  for (let offset = 0; ; offset += 500) {
    const result = await supabase
      .from("maturity_model_versions")
      .select("id,display_name,version_number")
      .eq("organisation_id", organisationId)
      .eq("status", "published")
      .order("id")
      .range(offset, offset + 499);
    if (result.error || !result.data)
      throw new Error("Maturity frameworks unavailable");
    versions.push(...result.data);
    if (result.data.length < 500) break;
  }
  const eligible: typeof versions = [];
  for (let index = 0; index < versions.length; index += 100) {
    const batch = versions.slice(index, index + 100);
    const scopes = await supabase
      .from("maturity_model_version_assessment_scopes")
      .select("model_version_id,scope_type")
      .eq("organisation_id", organisationId)
      .in(
        "model_version_id",
        batch.map((v) => v.id),
      );
    if (scopes.error || !scopes.data)
      throw new Error("Maturity framework scopes unavailable");
    for (const v of batch) {
      const enabled = scopes.data.filter((s) => s.model_version_id === v.id);
      if (enabled.some((s) => s.scope_type === "site")) eligible.push(v);
    }
  }
  return eligible
    .map((v) => {
      const name = v.display_name;
      const label =
        eligible.filter((row) => row.display_name === name).length > 1
          ? `${name} (Version ${v.version_number})`
          : name;
      return { id: v.id, name, version: v.version_number, label };
    })
    .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

export function safeFrameworkLabel(label: string) {
  return (
    label.length > 0 &&
    label.length <= 200 &&
    label.trim() === label &&
    !/[<>\p{Cc}\p{Cf}]|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/iu.test(
      label.normalize("NFKC"),
    )
  );
}

export async function loadMaturityAssessmentOptions(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  site: ActiveSiteContext,
): Promise<MaturityAssessmentOptions> {
  const empty: MaturityAssessmentOptions = { types: [], frameworks: [] };
  if (
    site.mode !== "site" ||
    !site.activeSiteId ||
    !site.sites.some((s) => s.id === site.activeSiteId)
  )
    return empty;
  try {
    if (!(await assertPlanModuleWrite("maturity")).ok) return empty;
    const types = (
      await Promise.all(
        (["self", "formal"] as const).map(async (type) =>
          (await currentMemberHasScopedPermission(
            assessmentPermission(type),
            site.activeSiteId,
          ))
            ? type
            : null,
        ),
      )
    ).filter((type): type is SiteAssessmentType => type !== null);
    if (
      !types.length ||
      !(await currentMemberHasScopedPermission(
        MATURITY_PERMISSIONS.read,
        site.activeSiteId,
      ))
    )
      return empty;
    const versions = await loadSiteAssessmentFrameworks(
      supabase,
      organisationId,
    );
    return {
      types,
      frameworks: versions
        .filter(
          (v) =>
            safeFrameworkLabel(v.label) &&
            versions.filter((other) => other.label === v.label).length === 1,
        )
        .map((v) => v.label)
        .slice(0, 6),
    };
  } catch {
    return empty;
  }
}
