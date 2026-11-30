import { describe, expect, it } from "vitest";

import {
  homeTrendDescription,
  selectHomeTrend,
} from "@/modules/platform-analytics/home";

const daily = [
  { label: "1 Nov", value: 2 },
  { label: "2 Nov", value: 0 },
];
const monthly = [
  { label: "Oct", value: 3 },
  { label: "Nov", value: 1 },
];

describe("selectHomeTrend", () => {
  it("prefers the Actions daily series when available", () => {
    expect(
      selectHomeTrend({
        actions: { trend: daily },
        problemSolving: { trend: monthly },
      }),
    ).toEqual({ points: daily, granularity: "daily", source: "actions" });
  });

  it("falls back to Problem Solving as a monthly series when Actions is unavailable", () => {
    expect(
      selectHomeTrend({
        actions: null,
        problemSolving: { trend: monthly },
        suggestions: { trend: daily },
      }),
    ).toEqual({
      points: monthly,
      granularity: "monthly",
      source: "problem-solving",
    });
  });

  it("treats Kaizen and 5S fallbacks as daily series", () => {
    expect(
      selectHomeTrend({ suggestions: { trend: daily }, fiveS: { trend: [] } }),
    ).toEqual({ points: daily, granularity: "daily", source: "kaizen" });
    expect(selectHomeTrend({ fiveS: { trend: daily } })).toEqual({
      points: daily,
      granularity: "daily",
      source: "5s",
    });
  });

  it("returns an empty daily series when no module is available", () => {
    expect(selectHomeTrend({ actions: null, problemSolving: null })).toEqual({
      points: [],
      granularity: "daily",
      source: null,
    });
  });
});

describe("homeTrendDescription", () => {
  it("names the source and granularity", () => {
    expect(homeTrendDescription("actions", "daily")).toBe(
      "Actions created per day in selected period",
    );
    expect(homeTrendDescription("problem-solving", "monthly")).toBe(
      "Problem-solving cases opened per calendar month in selected period",
    );
    expect(homeTrendDescription(null, "daily")).toBe(
      "Activity per day in selected period",
    );
  });
});
