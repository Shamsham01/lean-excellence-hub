/**
 * Criterion level distribution per pillar (masterplan W1-C, KAIZEN analytics
 * spec): count how many criteria sit at each maturity level in every pillar so
 * clusters stuck at L1–L2 are visible even when the pillar average looks fine.
 *
 * Formal only: callers pass the criterion scores of the latest published
 * official result's assessment. Official results are only published from
 * formal assessments, so self-assessment scores are never blended in.
 */

export type DistributionLevel = { levelNumber: number; name: string };

export type DistributionLevelSnapshotRow = {
  level_number: number;
  name: string;
};

export type DistributionPillarRow = {
  pillar_id: string;
  pillar_name: string;
  pillar_position: number;
};

export type DistributionCriterionRow = { id: string; pillar_id: string };

export type DistributionCriterionScoreRow = {
  entity_id: string | null;
  score: number | string;
};

export type CriterionLevelDistributionRow = {
  pillar: string;
  position: number;
  /** Criteria count keyed by level number (every level present, 0 when none). */
  counts: Record<number, number>;
  /** Criteria in this pillar that map to one of the levels. */
  total: number;
};

export type CriterionLevelDistribution = {
  levels: DistributionLevel[];
  rows: CriterionLevelDistributionRow[];
  /** Scored criteria whose rounded score is not one of the levels. */
  outOfScaleCount: number;
};

/** Default L1–L5 scale when a result carries no level snapshot. */
export const DEFAULT_DISTRIBUTION_LEVELS: DistributionLevel[] = [
  1, 2, 3, 4, 5,
].map((levelNumber) => ({ levelNumber, name: `Level ${levelNumber}` }));

/**
 * Map a numeric criterion score onto a level number using the same rule the
 * assessment workspace uses to show which level a scored answer sits at
 * (`Math.round(score) === level.level_number`, see
 * components/maturity/assessment-question-card.tsx).
 */
export function criterionScoreToLevelNumber(
  score: number | string,
): number | null {
  const value = Number(score);
  if (!Number.isFinite(value)) return null;
  return Math.round(value);
}

/** Levels from the official result's snapshot (sorted, de-duplicated). */
export function distributionLevelsFromSnapshot(
  snapshot: DistributionLevelSnapshotRow[] | null | undefined,
): DistributionLevel[] {
  const byNumber = new Map<number, DistributionLevel>();
  for (const row of snapshot ?? []) {
    if (!Number.isInteger(row.level_number) || byNumber.has(row.level_number))
      continue;
    byNumber.set(row.level_number, {
      levelNumber: row.level_number,
      name: row.name.trim() || `Level ${row.level_number}`,
    });
  }
  const levels = [...byNumber.values()].sort(
    (a, b) => a.levelNumber - b.levelNumber,
  );
  return levels.length > 0 ? levels : DEFAULT_DISTRIBUTION_LEVELS;
}

/**
 * Bucket criterion scores into levels per pillar. Pillars are taken from the
 * official result's pillar snapshot (ordered by position); pillars without any
 * scored criterion are omitted. Criteria whose pillar is not part of the
 * result, or with no score, are ignored.
 */
export function buildCriterionLevelDistribution({
  levels,
  pillars,
  criteria,
  scores,
}: {
  levels: DistributionLevel[];
  pillars: DistributionPillarRow[];
  criteria: DistributionCriterionRow[];
  scores: DistributionCriterionScoreRow[];
}): CriterionLevelDistribution {
  const levelNumbers = new Set(levels.map((level) => level.levelNumber));
  const pillarIdByCriterion = new Map(
    criteria.map((criterion) => [criterion.id, criterion.pillar_id]),
  );

  const rowsByPillar = new Map<string, CriterionLevelDistributionRow>();
  for (const pillar of [...pillars].sort(
    (a, b) => a.pillar_position - b.pillar_position,
  )) {
    if (rowsByPillar.has(pillar.pillar_id)) continue;
    rowsByPillar.set(pillar.pillar_id, {
      pillar: pillar.pillar_name.trim(),
      position: pillar.pillar_position,
      counts: Object.fromEntries(levels.map((level) => [level.levelNumber, 0])),
      total: 0,
    });
  }

  let outOfScaleCount = 0;
  const seen = new Set<string>();
  for (const score of scores) {
    if (!score.entity_id || seen.has(score.entity_id)) continue;
    const pillarId = pillarIdByCriterion.get(score.entity_id);
    const row = pillarId ? rowsByPillar.get(pillarId) : undefined;
    if (!row) continue;
    const levelNumber = criterionScoreToLevelNumber(score.score);
    if (levelNumber == null) continue;
    seen.add(score.entity_id);
    if (!levelNumbers.has(levelNumber)) {
      outOfScaleCount += 1;
      continue;
    }
    row.counts[levelNumber] = (row.counts[levelNumber] ?? 0) + 1;
    row.total += 1;
  }

  return {
    levels,
    rows: [...rowsByPillar.values()].filter((row) => row.total > 0),
    outOfScaleCount,
  };
}
