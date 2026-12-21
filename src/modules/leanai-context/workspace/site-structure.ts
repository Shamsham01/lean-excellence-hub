import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  resolveActiveSiteScope,
  type PortfolioSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import type { Database } from "@/platform/supabase/database.types";

type Client = SupabaseClient<Database>;
export type StructureUnit = {
  id: string;
  code: string;
  name: string;
  unit_type: string | null;
  parent_unit_id: string | null;
};
export type WorkspaceSiteStructure = {
  site: string;
  units: { name: string; type: string | null; parent: string }[];
  truncated?: true;
  canManage?: true;
};
export const SITE_STRUCTURE_CAP = 2500;

export async function readActiveSiteUnits(
  supabase: Client,
  site: ActiveSiteContext,
  organisationId: string,
  scope?: PortfolioSiteScope,
) {
  if (site.mode !== "site" || !site.activeSiteId)
    throw new Error("A specific site is required.");
  const resolved =
    scope ?? (await resolveActiveSiteScope(supabase, site, organisationId));
  if (!resolved.unitIds?.includes(site.activeSiteId))
    throw new Error("Site scope unavailable.");
  const ids = resolved.unitIds;
  const rows: StructureUnit[] = [];
  for (let start = 0; start < ids.length; start += 100) {
    const chunk = ids.slice(start, start + 100);
    const result = await supabase
      .from("organisation_units")
      .select("id, code, name, unit_type, parent_unit_id")
      .eq("organisation_id", organisationId)
      .eq("status", "active")
      .in("id", chunk)
      .order("id");
    if (result.error || !result.data)
      throw new Error("Site structure unavailable.");
    rows.push(...result.data.filter((row) => chunk.includes(row.id)));
  }
  // Only active, connected descendants are eligible; do not walk through inactive/orphaned parents.
  const ordered: StructureUnit[] = [];
  const connected = new Set([site.activeSiteId]);
  const pending = rows
    .filter((row) => row.id !== site.activeSiteId)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  while (pending.length) {
    const before = pending.length;
    for (let i = 0; i < pending.length;) {
      const row = pending[i]!;
      if (row.parent_unit_id && connected.has(row.parent_unit_id)) {
        ordered.push(row);
        connected.add(row.id);
        pending.splice(i, 1);
      } else i++;
    }
    if (pending.length === before) break;
  }
  return ordered;
}

export async function loadWorkspaceSiteStructure(
  supabase: Client,
  site: ActiveSiteContext,
  organisationId: string,
  scope: PortfolioSiteScope | null,
): Promise<WorkspaceSiteStructure | undefined> {
  if (site.mode !== "site" || !site.activeSiteId || !scope) return undefined;
  try {
    if (
      !(await currentMemberHasScopedPermission(
        "hierarchy.read",
        site.activeSiteId,
      ))
    )
      return undefined;
    const [rows, canManage] = await Promise.all([
      readActiveSiteUnits(supabase, site, organisationId, scope),
      currentMemberHasScopedPermission(
        "hierarchy.manage",
        site.activeSiteId,
      ).catch(() => false),
    ]);
    const byId = new Map(rows.map((row) => [row.id, row.name]));
    const result: WorkspaceSiteStructure = {
      site: (
        site.sites.find((row) => row.id === site.activeSiteId)?.name ??
        "Selected site"
      ).slice(0, 80),
      units: rows.slice(0, 60).map((row) => ({
        name: row.name.slice(0, 80),
        type: row.unit_type,
        parent:
          row.parent_unit_id === site.activeSiteId
            ? "site"
            : (byId.get(row.parent_unit_id!) ?? "").slice(0, 80),
      })),
      ...(canManage ? { canManage: true as const } : {}),
      ...(rows.length > 60 ? { truncated: true as const } : {}),
    };
    while (
      JSON.stringify(result).length > SITE_STRUCTURE_CAP &&
      result.units.length
    ) {
      result.units.pop();
      result.truncated = true;
    }
    return result;
  } catch {
    return undefined;
  }
}
