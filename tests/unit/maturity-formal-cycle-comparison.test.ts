import { describe, expect, it, vi } from "vitest";

import {
  buildPillarCycleDeltas,
  isFormalAssessmentStale,
  loadUnitFormalCycleRows,
  selectFormalCycles,
  type OfficialResultCycleRow,
  type OfficialResultPillarRow,
} from "@/modules/maturity/formal-cycle-comparison";

const result = (
  id: string,
  assessmentId: string,
  publishedAt: string,
): OfficialResultCycleRow => ({
  id,
  assessment_id: assessmentId,
  overall_score: 2.5,
  published_at: publishedAt,
});

describe("selectFormalCycles", () => {
  it("returns latest and previous formal results for the latest unit, newest first", () => {
    const rows = [
      result("r-old", "a-old", "2025-05-01T00:00:00Z"),
      result("r-latest", "a-latest", "2026-11-01T00:00:00Z"),
      result("r-other-site", "a-other", "2026-10-01T00:00:00Z"),
      result("r-prev", "a-prev", "2026-05-01T00:00:00Z"),
    ];
    const units = new Map([
      ["a-old", "unit-1"],
      ["a-latest", "unit-1"],
      ["a-other", "unit-2"],
      ["a-prev", "unit-1"],
    ]);
    expect(selectFormalCycles(rows, units).map((r) => r.id)).toEqual([
      "r-latest",
      "r-prev",
    ]);
  });

  it("never exceeds three overlays", () => {
    const rows = ["1", "2", "3", "4"].map((n) =>
      result(`r${n}`, `a${n}`, `2026-0${n}-01T00:00:00Z`),
    );
    const units = new Map(rows.map((r) => [r.assessment_id, "u"]));
    expect(selectFormalCycles(rows, units, 10)).toHaveLength(3);
  });

  it("returns only the latest when its unit is unknown or it is the only one", () => {
    const rows = [
      result("r1", "a1", "2026-01-01T00:00:00Z"),
      result("r2", "a2", "2026-06-01T00:00:00Z"),
    ];
    expect(selectFormalCycles(rows, new Map()).map((r) => r.id)).toEqual([
      "r2",
    ]);
    expect(selectFormalCycles([rows[0]!], new Map())).toHaveLength(1);
    expect(selectFormalCycles([], new Map())).toEqual([]);
  });
});

describe("buildPillarCycleDeltas", () => {
  const pillar = (
    resultId: string,
    name: string,
    position: number,
    score: number | string,
  ): OfficialResultPillarRow => ({
    official_result_id: resultId,
    pillar_name: name,
    pillar_position: position,
    score,
  });

  it("joins latest and previous formal pillar scores by name with 1dp deltas", () => {
    const rows = buildPillarCycleDeltas("latest", "prev", [
      pillar("prev", "Leadership", 1, "2.1"),
      pillar("latest", "People", 2, 3),
      pillar("latest", "Leadership", 1, "2.4"),
      pillar("prev", " people ", 2, 3.2),
      pillar("prev", "Retired pillar", 3, 1.5),
      pillar("latest", "New pillar", 4, 2),
    ]);
    expect(rows).toEqual([
      {
        pillar: "Leadership",
        position: 1,
        latest: 2.4,
        previous: 2.1,
        delta: 0.3,
      },
      { pillar: "People", position: 2, latest: 3, previous: 3.2, delta: -0.2 },
      {
        pillar: "New pillar",
        position: 4,
        latest: 2,
        previous: null,
        delta: null,
      },
      {
        pillar: "Retired pillar",
        position: 3,
        latest: null,
        previous: 1.5,
        delta: null,
      },
    ]);
  });

  it("ignores rows from unrelated results and handles a single formal result", () => {
    const rows = buildPillarCycleDeltas("latest", null, [
      pillar("latest", "Leadership", 1, 2),
      pillar("other", "Leadership", 1, 4),
    ]);
    expect(rows).toEqual([
      {
        pillar: "Leadership",
        position: 1,
        latest: 2,
        previous: null,
        delta: null,
      },
    ]);
  });
});

describe("isFormalAssessmentStale", () => {
  const now = new Date("2026-11-30T09:00:00Z");

  it("flags formal results older than 12 months", () => {
    expect(isFormalAssessmentStale("2025-11-29T00:00:00Z", now)).toBe(true);
    expect(isFormalAssessmentStale("2025-12-01T00:00:00Z", now)).toBe(false);
    expect(isFormalAssessmentStale("2026-06-01T00:00:00Z", now)).toBe(false);
  });

  it("treats invalid dates as not stale", () => {
    expect(isFormalAssessmentStale("not-a-date", now)).toBe(false);
  });
});

describe("loadUnitFormalCycleRows", () => {
  it("finds the previous cycle for the latest unit even behind many newer results for other units", async () => {
    const latest = result("r-latest", "a-latest", "2026-11-01T00:00:00Z");
    const previous = result("r-prev", "a-prev", "2025-05-01T00:00:00Z");
    const fetchResultsForAssessments = vi.fn(async () => [latest, previous]);
    const loaded = await loadUnitFormalCycleRows({
      fetchLatest: async () => latest,
      fetchAssessmentUnitId: async () => "unit-1",
      fetchUnitAssessmentIds: async () => ["a-latest", "a-prev"],
      fetchResultsForAssessments,
    });
    expect(fetchResultsForAssessments).toHaveBeenCalledWith(
      ["a-latest", "a-prev"],
      3,
    );
    expect(
      selectFormalCycles(loaded.rows, loaded.unitByAssessmentId).map(
        (r) => r.id,
      ),
    ).toEqual(["r-latest", "r-prev"]);
  });

  it("returns only the latest when its unit is unknown or has one assessment", async () => {
    const latest = result("r1", "a1", "2026-01-01T00:00:00Z");
    const fetchResultsForAssessments = vi.fn(async () => []);
    const noUnit = await loadUnitFormalCycleRows({
      fetchLatest: async () => latest,
      fetchAssessmentUnitId: async () => null,
      fetchUnitAssessmentIds: async () => [],
      fetchResultsForAssessments,
    });
    expect(noUnit.rows.map((r) => r.id)).toEqual(["r1"]);
    const single = await loadUnitFormalCycleRows({
      fetchLatest: async () => latest,
      fetchAssessmentUnitId: async () => "unit-1",
      fetchUnitAssessmentIds: async () => ["a1"],
      fetchResultsForAssessments,
    });
    expect(single.rows.map((r) => r.id)).toEqual(["r1"]);
    expect(fetchResultsForAssessments).not.toHaveBeenCalled();
  });

  it("returns nothing when no official result exists", async () => {
    const loaded = await loadUnitFormalCycleRows({
      fetchLatest: async () => null,
      fetchAssessmentUnitId: async () => "u",
      fetchUnitAssessmentIds: async () => [],
      fetchResultsForAssessments: async () => [],
    });
    expect(loaded).toEqual({
      latest: null,
      rows: [],
      unitByAssessmentId: new Map(),
    });
  });
});
