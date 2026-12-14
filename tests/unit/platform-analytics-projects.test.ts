import { describe, expect, it } from "vitest";

import type { AnalyticsDateRange } from "@/modules/platform-analytics/date-range";
import {
  PROJECTS_TREND_DESCRIPTION,
  buildProjectsAnalyticsSnapshot,
  type ProjectAnalyticsRow,
} from "@/modules/platform-analytics/projects";

const range: AnalyticsDateRange = {
  key: 90,
  days: 90,
  start: "2026-09-01T00:00:00.000Z",
  end: "2026-11-29T12:00:00.000Z",
  previousStart: "2026-06-03T00:00:00.000Z",
  previousEnd: "2026-09-01T00:00:00.000Z",
  timeZone: "Europe/London",
};
const now = new Date("2026-11-29T12:00:00.000Z");

function project(
  overrides: Partial<ProjectAnalyticsRow> & Pick<ProjectAnalyticsRow, "id">,
): ProjectAnalyticsRow {
  return {
    title: `Project ${overrides.id}`,
    status: "active",
    created_at: "2026-10-10T10:00:00.000Z",
    planned_end_date: null,
    project_number: null,
    ...overrides,
  };
}

describe("buildProjectsAnalyticsSnapshot", () => {
  it("buckets projects created in the period into calendar-month bars", () => {
    const snapshot = buildProjectsAnalyticsSnapshot(
      [
        project({ id: "a", created_at: "2026-09-03T10:00:00.000Z" }),
        project({ id: "b", created_at: "2026-09-28T10:00:00.000Z" }),
        project({ id: "c", created_at: "2026-11-15T10:00:00.000Z" }),
        // Previous period: excluded from the bars.
        project({ id: "d", created_at: "2026-08-15T10:00:00.000Z" }),
      ],
      range,
      now,
    );
    expect(snapshot.trend).toEqual([
      { label: "Sep", tooltipLabel: "September 2026", value: 2 },
      { label: "Oct", tooltipLabel: "October 2026", value: 0 },
      { label: "Nov", tooltipLabel: "November 2026", value: 1 },
    ]);
    const created = snapshot.stats.find((s) => s.id === "created");
    expect(created?.value).toBe(3);
    expect(created?.trend).toBeDefined();
  });

  it("counts active, completed and in-flight projects past their planned end", () => {
    const snapshot = buildProjectsAnalyticsSnapshot(
      [
        project({
          id: "late",
          planned_end_date: "2026-11-01",
          project_number: "CI-1",
        }),
        project({
          id: "late-draft",
          status: "draft",
          planned_end_date: "2026-10-01",
        }),
        project({ id: "today", planned_end_date: "2026-11-29" }),
        project({
          id: "done",
          status: "completed",
          planned_end_date: "2026-01-01",
        }),
        project({ id: "no-date" }),
      ],
      range,
      now,
    );
    const value = (id: string) =>
      snapshot.stats.find((s) => s.id === id)?.value;
    expect(value("active")).toBe(3);
    expect(value("completed")).toBe(1);
    expect(value("past_target")).toBe(2);
    expect(snapshot.ageingRows.map((r) => r.id)).toEqual([
      "late-draft",
      "late",
    ]);
    expect(snapshot.ageingRows[1]).toMatchObject({
      meta: "CI-1",
      metric: "Planned end 01/11/2026",
      href: "/platform/projects/late",
    });
    expect(snapshot.comparisonBars).toEqual([]);
    expect(snapshot.hasData).toBe(true);
  });

  it("reports no data for an empty organisation", () => {
    const snapshot = buildProjectsAnalyticsSnapshot([], range, now);
    expect(snapshot.hasData).toBe(false);
    expect(snapshot.trend.map((p) => p.value)).toEqual([0, 0, 0]);
  });

  it("names the real source and period in the card description", () => {
    expect(PROJECTS_TREND_DESCRIPTION).toBe(
      "CI projects created per calendar month in selected period",
    );
  });
});
