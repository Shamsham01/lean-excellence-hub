import type { SupabaseClient } from "@supabase/supabase-js";

import type { PortfolioSiteScope } from "@/lib/organisation/portfolio-site-scope";
import type { HomeVisibility } from "@/modules/platform-shell/home-sections";

import { loadActionsAnalytics } from "./actions";
import type { AnalyticsDateRange } from "./date-range";
import { loadFiveSAnalytics } from "./five-s";
import { loadProblemSolvingAnalytics } from "./problem-solving";
import { loadSuggestionsAnalytics } from "./suggestions";
import type {
  AnalyticsAgeingRow,
  AnalyticsDonutSegment,
  AnalyticsSeriesPoint,
  KpiStat,
} from "./types";

/**
 * Granularity of the Home activity trend series (FORGE masterplan W1-C).
 * Daily series render as an area line; monthly series (Problem Solving uses
 * `bucketMonthlyCounts`) render as calendar-month bars so monthly points are
 * never joined into a misleading continuous line.
 */
export type HomeTrendGranularity = "daily" | "weekly" | "monthly";

export type HomeTrendSource = "actions" | "problem-solving" | "kaizen" | "5s";

export type HomeTrendSelection = {
  points: AnalyticsSeriesPoint[];
  granularity: HomeTrendGranularity;
  source: HomeTrendSource | null;
};

type TrendInput = { trend: AnalyticsSeriesPoint[] } | null | undefined;

/**
 * Pick the Home trend series in priority order (Actions, Problem Solving,
 * Kaizen, 5S) and report its granularity. Problem Solving is bucketed by
 * calendar month; the other modules are bucketed daily. A module whose
 * analytics failed or is hidden (null) is skipped.
 */
function homeTrendGranularityForModule(
  source: HomeTrendSource,
  range: AnalyticsDateRange,
): HomeTrendGranularity {
  if (source === "problem-solving") {
    return "monthly";
  }
  if (range.key === "ytd") {
    return "weekly";
  }
  return "daily";
}

export function selectHomeTrend(
  sources: {
    actions?: TrendInput;
    problemSolving?: TrendInput;
    suggestions?: TrendInput;
    fiveS?: TrendInput;
  },
  range: AnalyticsDateRange,
): HomeTrendSelection {
  const ordered: Array<[HomeTrendSource, TrendInput]> = [
    ["actions", sources.actions],
    ["problem-solving", sources.problemSolving],
    ["kaizen", sources.suggestions],
    ["5s", sources.fiveS],
  ];
  for (const [source, input] of ordered) {
    if (input) {
      return {
        points: input.trend,
        granularity: homeTrendGranularityForModule(source, range),
        source,
      };
    }
  }
  return { points: [], granularity: "daily", source: null };
}

const HOME_TREND_SOURCE_LABEL: Record<HomeTrendSource, string> = {
  actions: "Actions created",
  "problem-solving": "Problem-solving cases opened",
  kaizen: "Kaizen ideas submitted",
  "5s": "5S audits completed",
};

/** Card description naming the trend source and its granularity. */
export function homeTrendDescription(
  source: HomeTrendSource | null,
  granularity: HomeTrendGranularity,
): string {
  const base = source ? HOME_TREND_SOURCE_LABEL[source] : "Activity";
  if (granularity === "monthly") {
    return `${base} per calendar month in selected period`;
  }
  if (granularity === "weekly") {
    return `${base} per ISO week in year to date`;
  }
  return `${base} per day in selected period`;
}

export type HomeAnalyticsBundle = {
  stats: KpiStat[];
  combinedTrend: AnalyticsSeriesPoint[];
  combinedTrendGranularity: HomeTrendGranularity;
  combinedTrendSource: HomeTrendSource | null;
  workloadDonut: AnalyticsDonutSegment[];
  ageingRows: AnalyticsAgeingRow[];
  hasData: boolean;
};

export async function loadPlatformHomeAnalytics(
  supabase: SupabaseClient,
  range: AnalyticsDateRange,
  visibility: HomeVisibility,
  site: { scope: PortfolioSiteScope; siteUnitId?: string } = {
    scope: { unitIds: null },
  },
): Promise<HomeAnalyticsBundle> {
  // An empty unit list matches no rows. Problem solving only accepts a site
  // id, so skip it instead of calling the loader unscoped.
  const problemSolving =
    site.scope.unitIds?.length === 0
      ? Promise.resolve(null)
      : loadProblemSolvingAnalytics(supabase, range, site.siteUnitId).catch(
          () => null,
        );
  const [actions, pps, suggestions, fiveS] = await Promise.all([
    visibility.actionsMetric
      ? loadActionsAnalytics(supabase, range, site.scope)
      : Promise.resolve(null),
    problemSolving,
    visibility.suggestions
      ? loadSuggestionsAnalytics(supabase, range, site.scope)
      : Promise.resolve(null),
    visibility.fiveSMetric
      ? loadFiveSAnalytics(supabase, range, site.scope)
      : Promise.resolve(null),
  ]);

  const stats: KpiStat[] = [];
  if (actions) {
    stats.push(
      ...actions.stats
        .filter((s) => s.id === "open" || s.id === "overdue")
        .map((s) => ({
          ...s,
          id: `actions-${s.id}`,
          label: `Actions · ${s.label}`,
        })),
    );
  }
  if (pps) {
    stats.push(
      ...pps.stats
        .filter((s) => s.id === "active" || s.id === "opened")
        .map((s) => ({
          ...s,
          id: `pps-${s.id}`,
          label: `Problem solving · ${s.label}`,
        })),
    );
  }
  if (suggestions) {
    stats.push(
      ...suggestions.stats
        .filter((s) => s.id === "awaiting" || s.id === "submitted")
        .map((s) => ({
          ...s,
          id: `ideas-${s.id}`,
          label: `Kaizen · ${s.label}`,
        })),
    );
  }
  if (fiveS) {
    stats.push(
      ...fiveS.stats
        .filter((s) => s.id === "completed" || s.id === "avg")
        .map((s) => ({ ...s, id: `5s-${s.id}`, label: `5S · ${s.label}` })),
    );
  }

  const homeTrend = selectHomeTrend(
    {
      actions,
      problemSolving: pps,
      suggestions,
      fiveS,
    },
    range,
  );
  const combinedTrend = homeTrend.points;

  const workloadDonut: AnalyticsDonutSegment[] = [];
  if (actions) {
    workloadDonut.push(
      {
        name: "Open actions",
        value:
          (actions.stats.find((s) => s.id === "open")?.value as number) ?? 0,
      },
      {
        name: "Overdue actions",
        value:
          (actions.stats.find((s) => s.id === "overdue")?.value as number) ?? 0,
      },
    );
  }
  if (suggestions) {
    workloadDonut.push({
      name: "Ideas in review",
      value:
        (suggestions.stats.find((s) => s.id === "awaiting")?.value as number) ??
        0,
    });
  }

  const ageingRows = [
    ...(actions?.ageingRows ?? []),
    ...(pps?.ageingRows ?? []),
    ...(suggestions?.ageingRows ?? []),
  ].slice(0, 10);

  const hasData =
    Boolean(actions?.hasData) ||
    Boolean(pps?.hasData) ||
    Boolean(suggestions?.hasData) ||
    Boolean(fiveS?.hasData) ||
    combinedTrend.length > 0;

  return {
    stats: stats.slice(0, 8),
    combinedTrend,
    combinedTrendGranularity: homeTrend.granularity,
    combinedTrendSource: homeTrend.source,
    workloadDonut: workloadDonut.filter((s) => s.value > 0),
    ageingRows,
    hasData,
  };
}
