import {
  narrowToActiveSite,
  type PortfolioSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import type { Database } from "@/platform/supabase/database.types";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { AnalyticsDateRange } from "./date-range";
import { resolveAnalyticsOrganisationId } from "./org-scope";
import { comparePeriods } from "./trend";
import type { ModuleAnalyticsSnapshot } from "./types";

/**
 * A result has no site snapshot of its own. Its owning assessment supplies
 * the operational site, and the inner join also preserves assessment RLS.
 * Do not add this join in All sites mode: existing result visibility stays intact.
 */
export function maturityOfficialResultsForSite(
  supabase: SupabaseClient<Database>,
  scope: PortfolioSiteScope,
  options?: { count: "exact"; head: true },
) {
  const base = supabase.from("maturity_official_results");
  const columns = "id, overall_score, published_at, assessment_id";
  return scope.unitIds === null
    ? base.select(columns, options)
    : base
        .select(`${columns}, maturity_assessments!inner(site_unit_id)`, options)
        .in("maturity_assessments.site_unit_id", scope.unitIds);
}

export async function loadMaturityAnalytics(
  supabase: SupabaseClient<Database>,
  range: AnalyticsDateRange,
  scope: PortfolioSiteScope = { unitIds: null },
): Promise<ModuleAnalyticsSnapshot> {
  const organisationId = await resolveAnalyticsOrganisationId(supabase);
  const [{ data: assessments }, { data: latestResult }] = await Promise.all([
    narrowToActiveSite(
      supabase
        .from("maturity_assessments")
        .select("id, status, assessment_type, updated_at, created_at")
        .eq("organisation_id", organisationId)
        .gte("updated_at", range.previousStart),
      scope,
    )
      .order("updated_at", { ascending: false })
      .limit(500),
    maturityOfficialResultsForSite(supabase, scope)
      .eq("organisation_id", organisationId)
      .order("published_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const rows = assessments ?? [];
  const updatedCurrent = rows.filter(
    (a) => a.updated_at >= range.start && a.updated_at <= range.end,
  ).length;
  const updatedPrevious = rows.filter(
    (a) =>
      a.updated_at >= range.previousStart && a.updated_at < range.previousEnd,
  ).length;

  const statusCounts = new Map<string, number>();
  for (const row of rows) {
    statusCounts.set(row.status, (statusCounts.get(row.status) ?? 0) + 1);
  }

  const inReview = rows.filter((r) =>
    ["submitted", "assessor_review"].includes(r.status),
  ).length;
  const draft = rows.filter((r) =>
    ["draft", "in_progress"].includes(r.status),
  ).length;

  return {
    stats: [
      {
        id: "score",
        label: "Latest maturity",
        value:
          latestResult?.overall_score != null
            ? Number(latestResult.overall_score).toFixed(1)
            : "—",
      },
      {
        id: "activity",
        label: "Assessment updates",
        value: updatedCurrent,
        trend: comparePeriods(updatedCurrent, updatedPrevious),
      },
      { id: "review", label: "In review", value: inReview },
      { id: "draft", label: "Draft / in progress", value: draft },
    ],
    // KAIZEN: maturity runs ~2x/year — never trend it on a line chart. The
    // overview shows a formal-cycle pillar radar instead (W1-C part 4).
    trend: [],
    statusBreakdown: [...statusCounts.entries()].map(([name, value]) => ({
      name,
      value,
    })),
    comparisonBars: [],
    ageingRows: rows
      .filter((r) => ["submitted", "assessor_review"].includes(r.status))
      .slice(0, 8)
      .map((r) => ({
        id: r.id,
        label: `${r.assessment_type} assessment`,
        metric: r.status.replaceAll("_", " "),
        href: `/platform/maturity/assessments/${r.id}`,
      })),
    hasData: rows.length > 0 || latestResult != null,
  };
}
