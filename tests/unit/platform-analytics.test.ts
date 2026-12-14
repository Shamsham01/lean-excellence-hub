import { describe, expect, it } from "vitest";

import {
  buildAnalyticsDateRange,
  buildAnalyticsYearToDateRange,
  buildYearToDateStartInstant,
  homeOperationalAnalyticsScopeLabel,
  parseAnalyticsRange,
  parseAnalyticsRangeDays,
} from "@/modules/platform-analytics/date-range";
import {
  bucketDailyCounts,
  comparePeriods,
} from "@/modules/platform-analytics/trend";
import { zonedCivilDate } from "@/modules/platform-analytics/iso-week";

const LONDON = "Europe/London";

describe("platform analytics date range", () => {
  it("defaults to 30 days", () => {
    expect(parseAnalyticsRange(undefined)).toBe(30);
    expect(parseAnalyticsRangeDays(undefined)).toBe(30);
    expect(parseAnalyticsRange("7")).toBe(7);
    expect(parseAnalyticsRange("90")).toBe(90);
    expect(parseAnalyticsRange("14")).toBe(30);
    expect(parseAnalyticsRangeDays("14")).toBe(30);
  });

  it("parses year-to-date case-insensitively", () => {
    expect(parseAnalyticsRange("ytd")).toBe("ytd");
    expect(parseAnalyticsRange("YTD")).toBe("ytd");
    expect(parseAnalyticsRangeDays("ytd")).toBe(30);
  });

  it("builds bounded previous period with equal window length", () => {
    const range = buildAnalyticsDateRange(
      7,
      new Date("2026-01-08T12:00:00.000Z"),
    );
    expect(range.key).toBe(7);
    expect(range.days).toBe(7);
    expect(range.timeZone).toBe("Europe/London");
    const current =
      new Date(range.end).getTime() - new Date(range.start).getTime();
    const previous =
      new Date(range.previousEnd).getTime() -
      new Date(range.previousStart).getTime();
    expect(previous).toBe(current);
    expect(new Date(range.previousStart).getTime()).toBeLessThan(
      new Date(range.start).getTime(),
    );
  });

  it("starts YTD on 1 January in the organisation time zone", () => {
    const now = new Date("2026-06-15T14:30:00.000Z");
    const range = buildAnalyticsYearToDateRange(now, LONDON);
    expect(range.key).toBe("ytd");
    expect(zonedCivilDate(range.start, LONDON)).toEqual({
      year: 2026,
      month: 1,
      day: 1,
    });
    expect(buildYearToDateStartInstant(now, LONDON).toISOString()).toBe(
      range.start,
    );
  });

  it("compares YTD to the same span last year", () => {
    const now = new Date("2026-03-15T16:00:00.000Z");
    const range = buildAnalyticsYearToDateRange(now, LONDON);
    expect(zonedCivilDate(range.previousStart, LONDON)).toEqual({
      year: 2025,
      month: 1,
      day: 1,
    });
    const current =
      new Date(range.end).getTime() - new Date(range.start).getTime();
    const previous =
      new Date(range.previousEnd).getTime() -
      new Date(range.previousStart).getTime();
    expect(previous).toBe(current);
  });

  it("handles YTD on 1 January including time-zone edges", () => {
    const now = new Date("2026-01-01T00:30:00.000Z");
    const range = buildAnalyticsYearToDateRange(now, LONDON);
    expect(range.days).toBeGreaterThanOrEqual(1);
    expect(zonedCivilDate(range.start, LONDON).year).toBe(2026);
  });

  it("formats home scope labels with year to date", () => {
    expect(
      homeOperationalAnalyticsScopeLabel(
        { legacy: false, siteName: "Mill A" },
        "ytd",
      ),
    ).toBe("Showing: Mill A · Year to date");
    expect(
      homeOperationalAnalyticsScopeLabel({ legacy: true }, "ytd"),
    ).toBe("Showing: Year to date");
    expect(
      homeOperationalAnalyticsScopeLabel({ legacy: true }, 30),
    ).toBeNull();
  });
});

describe("platform analytics trend helpers", () => {
  it("compares periods with direction", () => {
    expect(comparePeriods(10, 5).direction).toBe("up");
    expect(comparePeriods(4, 8).direction).toBe("down");
    expect(comparePeriods(0, 0).direction).toBe("flat");
  });

  it("buckets timestamps into series", () => {
    const range = buildAnalyticsDateRange(
      7,
      new Date("2026-02-01T00:00:00.000Z"),
    );
    const series = bucketDailyCounts(
      ["2026-01-28T10:00:00.000Z", "2026-01-29T10:00:00.000Z"],
      range,
    );
    expect(series.length).toBeGreaterThan(0);
    expect(series.reduce((s, p) => s + p.value, 0)).toBe(2);
  });

  it("keeps all ISO weeks for YTD instead of the 14-week cap", () => {
    const range = buildAnalyticsYearToDateRange(
      new Date("2026-11-09T15:00:00.000Z"),
      LONDON,
    );
    const series = bucketDailyCounts([], range);
    expect(series.length).toBeGreaterThan(14);
    expect(series.at(0)?.label).toMatch(/^Wk /);
  });

  it("uses weekly buckets for YTD even in early January", () => {
    const range = buildAnalyticsYearToDateRange(
      new Date("2026-01-03T12:00:00.000Z"),
      LONDON,
    );
    const series = bucketDailyCounts(
      ["2026-01-02T10:00:00.000Z"],
      range,
    );
    expect(series.length).toBeLessThanOrEqual(2);
    expect(series.some((p) => p.label.startsWith("Wk"))).toBe(true);
  });
});