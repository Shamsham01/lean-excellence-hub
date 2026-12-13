import { describe, expect, it } from "vitest";

import {
  DEFAULT_DISTRIBUTION_LEVELS,
  buildCriterionLevelDistribution,
  criterionScoreToLevelNumber,
  distributionLevelsFromSnapshot,
} from "@/modules/maturity/criterion-level-distribution";

const levels = DEFAULT_DISTRIBUTION_LEVELS;

const pillars = [
  { pillar_id: "p-people", pillar_name: "People ", pillar_position: 2 },
  { pillar_id: "p-flow", pillar_name: "Flow", pillar_position: 1 },
  { pillar_id: "p-empty", pillar_name: "Quality", pillar_position: 3 },
];

const criteria = [
  { id: "c1", pillar_id: "p-flow" },
  { id: "c2", pillar_id: "p-flow" },
  { id: "c3", pillar_id: "p-flow" },
  { id: "c4", pillar_id: "p-people" },
  { id: "c5", pillar_id: "p-people" },
  { id: "c6", pillar_id: "p-empty" },
  { id: "c-other", pillar_id: "p-not-in-result" },
];

describe("criterionScoreToLevelNumber", () => {
  it("rounds numeric and string scores to the nearest level", () => {
    expect(criterionScoreToLevelNumber(1.49)).toBe(1);
    expect(criterionScoreToLevelNumber("2.5")).toBe(3);
    expect(criterionScoreToLevelNumber(4.6)).toBe(5);
  });

  it("returns null for non-numeric scores", () => {
    expect(criterionScoreToLevelNumber("abc")).toBeNull();
    expect(criterionScoreToLevelNumber(Number.NaN)).toBeNull();
  });
});

describe("distributionLevelsFromSnapshot", () => {
  it("sorts and de-duplicates the result's level snapshot", () => {
    expect(
      distributionLevelsFromSnapshot([
        { level_number: 2, name: "Developing" },
        { level_number: 1, name: "Initial" },
        { level_number: 2, name: "Duplicate" },
        { level_number: 3, name: "  " },
      ]),
    ).toEqual([
      { levelNumber: 1, name: "Initial" },
      { levelNumber: 2, name: "Developing" },
      { levelNumber: 3, name: "Level 3" },
    ]);
  });

  it("falls back to L1–L5 when the result has no level snapshot", () => {
    expect(distributionLevelsFromSnapshot([])).toEqual(
      DEFAULT_DISTRIBUTION_LEVELS,
    );
    expect(distributionLevelsFromSnapshot(null)).toHaveLength(5);
  });
});

describe("buildCriterionLevelDistribution", () => {
  it("counts criteria per level per pillar in pillar position order", () => {
    const result = buildCriterionLevelDistribution({
      levels,
      pillars,
      criteria,
      scores: [
        { entity_id: "c1", score: 1 },
        { entity_id: "c2", score: "1.4" },
        { entity_id: "c3", score: 4.5 },
        { entity_id: "c4", score: 2.2 },
        { entity_id: "c5", score: 3 },
      ],
    });

    expect(result.rows.map((row) => row.pillar)).toEqual(["Flow", "People"]);
    expect(result.rows[0]).toEqual({
      pillar: "Flow",
      position: 1,
      counts: { 1: 2, 2: 0, 3: 0, 4: 0, 5: 1 },
      total: 3,
    });
    expect(result.rows[1]?.counts).toEqual({ 1: 0, 2: 1, 3: 1, 4: 0, 5: 0 });
    expect(result.outOfScaleCount).toBe(0);
  });

  it("omits pillars with no scored criteria and ignores foreign criteria", () => {
    const result = buildCriterionLevelDistribution({
      levels,
      pillars,
      criteria,
      scores: [
        { entity_id: "c1", score: 2 },
        { entity_id: "c-other", score: 5 },
        { entity_id: "unknown", score: 5 },
        { entity_id: null, score: 5 },
      ],
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.pillar).toBe("Flow");
    expect(result.rows[0]?.total).toBe(1);
  });

  it("reports scores outside the level scale instead of forcing a level", () => {
    const result = buildCriterionLevelDistribution({
      levels,
      pillars,
      criteria,
      scores: [
        { entity_id: "c1", score: 0.2 },
        { entity_id: "c2", score: 7 },
        { entity_id: "c3", score: 3 },
      ],
    });
    expect(result.outOfScaleCount).toBe(2);
    expect(result.rows[0]?.total).toBe(1);
    expect(result.rows[0]?.counts[3]).toBe(1);
  });

  it("counts a criterion once even if its score row is duplicated", () => {
    const result = buildCriterionLevelDistribution({
      levels,
      pillars,
      criteria,
      scores: [
        { entity_id: "c1", score: 1 },
        { entity_id: "c1", score: 1 },
      ],
    });
    expect(result.rows[0]?.total).toBe(1);
  });

  it("returns no rows when there are no criterion scores", () => {
    expect(
      buildCriterionLevelDistribution({
        levels,
        pillars,
        criteria,
        scores: [],
      }).rows,
    ).toEqual([]);
  });

  it("uses the result's own level numbers", () => {
    const result = buildCriterionLevelDistribution({
      levels: [
        { levelNumber: 1, name: "Basic" },
        { levelNumber: 2, name: "Advanced" },
        { levelNumber: 3, name: "World class" },
      ],
      pillars,
      criteria,
      scores: [
        { entity_id: "c1", score: 3 },
        { entity_id: "c2", score: 4 },
      ],
    });
    expect(result.rows[0]?.counts).toEqual({ 1: 0, 2: 0, 3: 1 });
    expect(result.outOfScaleCount).toBe(1);
  });
});
