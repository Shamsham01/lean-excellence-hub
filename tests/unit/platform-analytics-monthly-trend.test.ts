import { describe, expect, it } from "vitest";

import { bucketMonthlyCounts } from "@/modules/platform-analytics/trend";

const LONDON = "Europe/London";

describe("bucketMonthlyCounts", () => {
  it("counts timestamps per calendar month and keeps empty months as zero", () => {
    const series = bucketMonthlyCounts(
      [
        "2026-09-03T10:00:00.000Z",
        "2026-09-28T10:00:00.000Z",
        "2026-11-15T10:00:00.000Z",
      ],
      { start: "2026-09-01T00:00:00.000Z", end: "2026-11-29T12:00:00.000Z" },
      { timeZone: LONDON },
    );
    expect(series).toEqual([
      { label: "Sep", tooltipLabel: "September 2026", value: 2 },
      { label: "Oct", tooltipLabel: "October 2026", value: 0 },
      { label: "Nov", tooltipLabel: "November 2026", value: 1 },
    ]);
  });

  it("ignores timestamps outside the range and invalid timestamps", () => {
    const series = bucketMonthlyCounts(
      ["2026-08-31T10:00:00.000Z", "not-a-date", "2026-12-01T10:00:00.000Z"],
      { start: "2026-09-01T00:00:00.000Z", end: "2026-09-30T12:00:00.000Z" },
      { timeZone: LONDON },
    );
    expect(series).toEqual([
      { label: "Sep", tooltipLabel: "September 2026", value: 0 },
    ]);
  });

  it("buckets by the analytics time zone, not UTC", () => {
    // 31 Oct 2026 23:30 UTC is 1 Nov 2026 in Tokyo.
    const ts = "2026-10-31T23:30:00.000Z";
    const range = {
      start: "2026-10-01T00:00:00.000Z",
      end: "2026-11-20T00:00:00.000Z",
    };
    expect(
      bucketMonthlyCounts([ts], range, { timeZone: LONDON }).map(
        (p) => p.value,
      ),
    ).toEqual([1, 0]);
    expect(
      bucketMonthlyCounts([ts], range, { timeZone: "Asia/Tokyo" }).map(
        (p) => p.value,
      ),
    ).toEqual([0, 1]);
  });

  it("uses the range time zone when no option is given", () => {
    const series = bucketMonthlyCounts(["2026-10-31T23:30:00.000Z"], {
      start: "2026-10-01T00:00:00.000Z",
      end: "2026-11-20T00:00:00.000Z",
      timeZone: "Asia/Tokyo",
    });
    expect(series.map((p) => p.value)).toEqual([0, 1]);
  });

  it("adds a two-digit year to labels when the range crosses a calendar year", () => {
    const series = bucketMonthlyCounts(
      ["2027-01-10T10:00:00.000Z"],
      { start: "2026-11-15T00:00:00.000Z", end: "2027-01-20T00:00:00.000Z" },
      { timeZone: LONDON },
    );
    expect(series.map((p) => p.label)).toEqual(["Nov 26", "Dec 26", "Jan 27"]);
    expect(series.map((p) => p.value)).toEqual([0, 0, 1]);
  });

  it("keeps only the most recent maxMonths buckets", () => {
    const series = bucketMonthlyCounts(
      ["2025-01-15T10:00:00.000Z", "2026-11-02T10:00:00.000Z"],
      { start: "2025-01-01T00:00:00.000Z", end: "2026-11-29T00:00:00.000Z" },
      { timeZone: LONDON, maxMonths: 3 },
    );
    expect(series.map((p) => p.tooltipLabel)).toEqual([
      "September 2026",
      "October 2026",
      "November 2026",
    ]);
    expect(series.map((p) => p.value)).toEqual([0, 0, 1]);
  });

  it("defaults to at most 12 months", () => {
    const series = bucketMonthlyCounts(
      [],
      { start: "2024-01-01T00:00:00.000Z", end: "2026-11-29T00:00:00.000Z" },
      { timeZone: LONDON },
    );
    expect(series).toHaveLength(12);
    expect(series[0]?.tooltipLabel).toBe("December 2025");
    expect(series.at(-1)?.tooltipLabel).toBe("November 2026");
  });

  it("returns an empty series for an inverted range", () => {
    expect(
      bucketMonthlyCounts(
        ["2026-09-03T10:00:00.000Z"],
        { start: "2026-10-01T00:00:00.000Z", end: "2026-09-01T00:00:00.000Z" },
        { timeZone: LONDON },
      ),
    ).toEqual([]);
  });
});
