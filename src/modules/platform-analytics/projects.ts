import type { SupabaseClient } from "@supabase/supabase-js";

import {
  narrowToActiveSite,
  resolvePortfolioSiteUnitIds,
} from "@/lib/organisation/portfolio-site-scope";

import type { AnalyticsDateRange } from "./date-range";
import { zonedCivilDate } from "./iso-week";
import { resolveAnalyticsOrganisationId } from "./org-scope";
import { bucketMonthlyCounts, comparePeriods } from "./trend";
import type { ModuleAnalyticsSnapshot } from "./types";

export type ProjectAnalyticsRow = {
  id: string;
  title: string;
  status: string;
  created_at: string;
  planned_end_date: string | null;
  project_number: string | null;
};

/** Card description for the Projects monthly volume bars (masterplan W1-C). */
export const PROJECTS_TREND_DESCRIPTION =
  "CI projects created per calendar month in selected period";

const IN_FLIGHT_STATUSES = new Set(["draft", "charter_submitted", "active"]);

function civilDateKey(isoUtc: string, timeZone: string): string {
  const { year, month, day } = zonedCivilDate(isoUtc, timeZone);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Pure snapshot builder for CI projects analytics. `planned_end_date` is a
 * calendar date, so "past planned end" compares it with today's civil date in
 * the analytics time zone. The trend counts projects created per calendar
 * month and is rendered as monthly bars, not a continuous line.
 */
export function buildProjectsAnalyticsSnapshot(
  projects: ProjectAnalyticsRow[],
  range: AnalyticsDateRange,
  now = new Date(),
): ModuleAnalyticsSnapshot {
  const today = civilDateKey(now.toISOString(), range.timeZone);
  const inRange = (p: ProjectAnalyticsRow) =>
    p.created_at >= range.start && p.created_at <= range.end;

  const createdCurrent = projects.filter(inRange).length;
  const createdPrevious = projects.filter(
    (p) =>
      p.created_at >= range.previousStart && p.created_at < range.previousEnd,
  ).length;

  const isPastPlannedEnd = (p: ProjectAnalyticsRow) =>
    IN_FLIGHT_STATUSES.has(p.status) &&
    p.planned_end_date != null &&
    p.planned_end_date < today;

  const statusCounts = new Map<string, number>();
  for (const p of projects) {
    statusCounts.set(p.status, (statusCounts.get(p.status) ?? 0) + 1);
  }

  const ageingRows = projects
    .filter(isPastPlannedEnd)
    .sort((a, b) =>
      (a.planned_end_date ?? "").localeCompare(b.planned_end_date ?? ""),
    )
    .slice(0, 8)
    .map((p) => ({
      id: p.id,
      label: p.title,
      ...(p.project_number ? { meta: p.project_number } : {}),
      metric: `Planned end ${new Date(`${p.planned_end_date}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC" })}`,
      href: `/platform/projects/${p.id}`,
    }));

  return {
    stats: [
      {
        id: "active",
        label: "Active projects",
        value: statusCounts.get("active") ?? 0,
      },
      {
        id: "created",
        label: "Created",
        value: createdCurrent,
        trend: comparePeriods(createdCurrent, createdPrevious),
      },
      {
        id: "past_target",
        label: "Past planned end",
        value: projects.filter(isPastPlannedEnd).length,
      },
      {
        id: "completed",
        label: "Completed",
        value: statusCounts.get("completed") ?? 0,
      },
    ],
    trend: bucketMonthlyCounts(
      projects.filter(inRange).map((p) => p.created_at),
      range,
    ),
    statusBreakdown: [...statusCounts.entries()].map(([name, value]) => ({
      name,
      value,
    })),
    // The dashboard labels comparison bars "By site or owning unit"; projects
    // do not provide that breakdown yet, so the card stays hidden.
    comparisonBars: [],
    ageingRows,
    hasData: projects.length > 0,
  };
}

export async function loadProjectsAnalytics(
  supabase: SupabaseClient,
  range: AnalyticsDateRange,
  siteUnitId?: string,
): Promise<ModuleAnalyticsSnapshot> {
  const organisationId = await resolveAnalyticsOrganisationId(supabase);
  const scope = await resolvePortfolioSiteUnitIds(
    supabase,
    siteUnitId,
    organisationId,
  );
  const query = supabase
    .from("ci_projects")
    .select("id, title, status, created_at, planned_end_date, project_number")
    .eq("organisation_id", organisationId);
  const { data: rows } = await narrowToActiveSite(query, scope)
    .order("created_at", { ascending: false })
    .limit(1500);

  return buildProjectsAnalyticsSnapshot(
    (rows ?? []) as ProjectAnalyticsRow[],
    range,
  );
}
