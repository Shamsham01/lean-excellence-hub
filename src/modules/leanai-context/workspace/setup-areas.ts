import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  resolveActiveSiteScope,
  type PortfolioSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { Database } from "@/platform/supabase/database.types";

export async function loadWorkspaceSetupAreas(
  supabase: SupabaseClient<Database>,
  site: ActiveSiteContext,
  organisationId: string,
  scope?: PortfolioSiteScope,
): Promise<Array<{ id: string; name: string }>> {
  if (site.mode !== "site" || !site.activeSiteId) return [];
  const resolved =
    scope ?? (await resolveActiveSiteScope(supabase, site, organisationId));
  if (!resolved.unitIds?.includes(site.activeSiteId))
    throw new Error("The active site scope could not be loaded.");
  const descendants = resolved.unitIds.filter((id) => id !== site.activeSiteId);
  const areas: Array<{ id: string; name: string }> = [];
  // Chunk both the query predicate and rows to avoid URL and API row limits.
  for (let offset = 0; offset < descendants.length; offset += 100) {
    const { data, error } = await supabase
      .from("organisation_units")
      .select("id,name")
      .eq("organisation_id", organisationId)
      .eq("status", "active")
      .in("id", descendants.slice(offset, offset + 100));
    if (error) throw error;
    areas.push(...(data ?? []).map(({ id, name }) => ({ id, name })));
  }
  return areas.sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
}
