import type { SupabaseClient } from "@supabase/supabase-js";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";

export type StandardVisibility = "site" | "org";
export function isGlobalStandard(scope?: string | null): boolean {
  return scope === "org";
}
export function standardVisibilityBadge(scope?: string | null): "Org" | "Site" {
  return isGlobalStandard(scope) ? "Org" : "Site";
}
export function standardVisibleAtSite(
  scope: string | null | undefined,
  applicableIds: readonly string[],
  siteUnitIds: readonly string[] | null,
): boolean {
  return (
    siteUnitIds === null ||
    isGlobalStandard(scope) ||
    applicableIds.some((id) => siteUnitIds.includes(id))
  );
}
export function standardExecutionIds(
  scope: string | null | undefined,
  local: ReadonlySet<string>,
  active: readonly string[],
): ReadonlySet<string> {
  return isGlobalStandard(scope) ? new Set(active) : local;
}
export async function countVisibleStandards(
  supabase: SupabaseClient,
  context: ActiveSiteContext,
  kind: "five_s" | "gemba",
): Promise<number> {
  const scope = await resolveActiveSiteScope(supabase, context);
  const table = kind === "five_s" ? "five_s_standards" : "gemba_definitions";
  const relation =
    kind === "five_s"
      ? "five_s_standard_applicable_units"
      : "gemba_definition_applicable_units";
  let count = 0;
  for (let offset = 0; ; offset += 500) {
    let query = supabase
      .from(table)
      .select(`id, visibility_scope, ${relation}(unit_id)`)
      .order("id");
    if (kind === "gemba") query = query.is("archived_at", null);
    const { data, error } = await query.range(offset, offset + 499);
    if (error || !data) throw new Error("Could not verify visible standards.");
    for (const row of data as unknown as Array<
      { visibility_scope: string } & Record<string, unknown>
    >) {
      const mappings = row[relation] as { unit_id: string }[] | undefined;
      if (
        standardVisibleAtSite(
          row.visibility_scope,
          (mappings ?? []).map((r) => r.unit_id),
          scope.unitIds,
        )
      )
        count++;
    }
    if (data.length < 500) return count;
  }
}
