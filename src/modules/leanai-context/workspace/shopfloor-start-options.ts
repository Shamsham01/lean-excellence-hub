import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import type { Database } from "@/platform/supabase/database.types";
import { safeFrameworkLabel } from "./maturity-assessment-options";

export type ShopfloorKind = "fiveS" | "gemba";
export type ShopfloorStartOptions = Record<
  ShopfloorKind,
  { templates: string[]; units: string[] }
>;
export type ShopfloorTemplate = {
  id: string;
  versionId: string;
  version: number;
  label: string;
  units: { id: string; name: string }[];
};
type Client = SupabaseClient<Database>;
export const shopfloorModule = (kind: ShopfloorKind) =>
  kind === "fiveS" ? "five_s" : "gemba";
export const shopfloorPermission = (kind: ShopfloorKind) =>
  kind === "fiveS" ? "five_s.audit.perform" : "gemba.walk.perform";
export const shopfloorFields = [
  "setup_five_s_standard",
  "setup_gemba_definition",
  "setup_shopfloor_unit",
] as const;
export const shopfloorQuestion = /\b(5s|five[- ]s|audit|gemba|walk)\b/iu;

async function pages<T>(
  load: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 500) {
    const result = await load(from, from + 499);
    if (result.error || !result.data)
      throw new Error("Shop-floor options unavailable");
    rows.push(...result.data);
    if (result.data.length < 500) return rows;
  }
}

export async function loadShopfloorTemplates(
  supabase: Client,
  organisationId: string,
  site: ActiveSiteContext,
  kind: ShopfloorKind,
  purpose: "start" | "schedule" = "start",
): Promise<ShopfloorTemplate[]> {
  const selected =
    site.mode === "site" && site.sites.find((s) => s.id === site.activeSiteId);
  if (
    !selected ||
    (purpose === "start" &&
      (!(await assertPlanModuleWrite(shopfloorModule(kind))).ok ||
        !(await currentMemberHasScopedPermission(
          shopfloorModule(kind) + ".read",
          selected.id,
        ))))
  )
    return [];
  const scope = await resolveActiveSiteScope(supabase, site, organisationId);
  if (!scope.unitIds?.includes(selected.id)) return [];
  const units: { id: string; name: string }[] = [];
  const applicability: { templateId: string; unitId: string }[] = [];
  for (let i = 0; i < scope.unitIds.length; i += 100) {
    const ids = scope.unitIds.slice(i, i + 100);
    units.push(
      ...(await pages((from, to) =>
        supabase
          .from("organisation_units")
          .select("id,name")
          .eq("organisation_id", organisationId)
          .eq("status", "active")
          .in("id", ids)
          .order("id")
          .range(from, to),
      )),
    );
    if (kind === "fiveS") {
      const rows = await pages((from, to) =>
        supabase
          .from("five_s_standard_applicable_units")
          .select("standard_id,unit_id")
          .eq("organisation_id", organisationId)
          .in("unit_id", ids)
          .order("id")
          .range(from, to),
      );
      applicability.push(
        ...rows.map((r) => ({ templateId: r.standard_id, unitId: r.unit_id })),
      );
    } else {
      const rows = await pages((from, to) =>
        supabase
          .from("gemba_definition_applicable_units")
          .select("definition_id,unit_id")
          .eq("organisation_id", organisationId)
          .in("unit_id", ids)
          .order("id")
          .range(from, to),
      );
      applicability.push(
        ...rows.map((r) => ({
          templateId: r.definition_id,
          unitId: r.unit_id,
        })),
      );
    }
  }
  const globalIds =
    units.length === 0
      ? []
      : kind === "fiveS"
        ? await pages((from, to) =>
            supabase
              .from("five_s_standards")
              .select("id")
              .eq("organisation_id", organisationId)
              .eq("visibility_scope", "org")
              .order("id")
              .range(from, to),
          )
        : await pages((from, to) =>
            supabase
              .from("gemba_definitions")
              .select("id")
              .eq("organisation_id", organisationId)
              .eq("visibility_scope", "org")
              .is("archived_at", null)
              .order("id")
              .range(from, to),
          );
  const globalIdSet = new Set(globalIds.map((t) => t.id));
  const candidates = units.filter(
    (u) =>
      safeFrameworkLabel(u.name) &&
      u.name.length <= 120 &&
      (globalIdSet.size > 0 || applicability.some((a) => a.unitId === u.id)),
  );
  const permitted: typeof candidates = [];
  for (let i = 0; i < candidates.length; i += 20) {
    const batch = await Promise.all(
      candidates
        .slice(i, i + 20)
        .map(async (u) =>
          (await currentMemberHasScopedPermission(
            purpose === "schedule"
              ? shopfloorModule(kind) + ".read"
              : shopfloorPermission(kind),
            u.id,
          ))
            ? u
            : null,
        ),
    );
    permitted.push(...batch.filter((u) => u !== null));
  }
  const templateIds = [
    ...new Set([
      ...(permitted.length ? globalIdSet : []),
      ...applicability
        .filter((a) => permitted.some((u) => u.id === a.unitId))
        .map((a) => a.templateId),
    ]),
  ];
  const templates: { id: string; display_name: string }[] = [];
  const versions: { id: string; templateId: string; version_number: number }[] =
    [];
  for (let i = 0; i < templateIds.length; i += 100) {
    const ids = templateIds.slice(i, i + 100);
    if (kind === "fiveS") {
      templates.push(
        ...(await pages((from, to) =>
          supabase
            .from("five_s_standards")
            .select("id,display_name")
            .eq("organisation_id", organisationId)
            .in("id", ids)
            .order("id")
            .range(from, to),
        )),
      );
      const rows = await pages((from, to) =>
        supabase
          .from("five_s_standard_versions")
          .select("id,standard_id,version_number")
          .eq("organisation_id", organisationId)
          .eq("status", "published")
          .in("standard_id", ids)
          .order("id")
          .range(from, to),
      );
      versions.push(...rows.map((v) => ({ ...v, templateId: v.standard_id })));
    } else {
      templates.push(
        ...(await pages((from, to) =>
          supabase
            .from("gemba_definitions")
            .select("id,display_name")
            .eq("organisation_id", organisationId)
            .is("archived_at", null)
            .in("id", ids)
            .order("id")
            .range(from, to),
        )),
      );
      const rows = await pages((from, to) =>
        supabase
          .from("gemba_definition_versions")
          .select("id,definition_id,version_number")
          .eq("organisation_id", organisationId)
          .eq("status", "published")
          .in("definition_id", ids)
          .order("id")
          .range(from, to),
      );
      versions.push(
        ...rows.map((v) => ({ ...v, templateId: v.definition_id })),
      );
    }
  }
  const published = templates.flatMap((t) => {
    const v = versions
      .filter((v) => v.templateId === t.id)
      .sort((a, b) => b.version_number - a.version_number)[0];
    return v ? [{ ...t, version: v.version_number, versionId: v.id }] : [];
  });
  return published
    .map((t) => ({
      id: t.id,
      versionId: t.versionId,
      version: t.version,
      label:
        purpose === "start" &&
        published.filter((p) => p.display_name === t.display_name).length > 1
          ? `${t.display_name} (Version ${t.version})`
          : t.display_name,
      units: permitted
        .filter(
          (u) =>
            globalIdSet.has(t.id) ||
            applicability.some(
              (a) => a.templateId === t.id && a.unitId === u.id,
            ),
        )
        .sort(
          (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
        ),
    }))
    .filter((t) => safeFrameworkLabel(t.label))
    .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

export function shopfloorLabels(
  templates: ShopfloorTemplate[],
  chosen?: string,
) {
  const unique = templates.filter(
    (t) => templates.filter((o) => o.label === t.label).length === 1,
  );
  const relevant = chosen ? unique.filter((t) => t.label === chosen) : unique;
  const units = [
    ...new Map(relevant.flatMap((t) => t.units).map((u) => [u.id, u])).values(),
  ];
  return {
    templates: unique.map((t) => t.label).slice(0, 6),
    units: units
      .filter((u) => units.filter((o) => o.name === u.name).length === 1)
      .map((u) => u.name)
      .sort()
      .slice(0, 6),
  };
}

export async function loadShopfloorStartOptions(
  supabase: Client,
  organisationId: string,
  site: ActiveSiteContext,
  chosen?: { fiveS?: string; gemba?: string },
): Promise<ShopfloorStartOptions> {
  const load = async (kind: ShopfloorKind) =>
    shopfloorLabels(
      await loadShopfloorTemplates(supabase, organisationId, site, kind),
      chosen?.[kind],
    );
  const [fiveS, gemba] = await Promise.all([
    load("fiveS").catch(() => ({ templates: [], units: [] })),
    load("gemba").catch(() => ({ templates: [], units: [] })),
  ]);
  return { fiveS, gemba };
}
