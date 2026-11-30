/**
 * Maturity cycle-over-cycle comparison (FORGE masterplan W1-C part 4).
 *
 * KAIZEN rule: maturity is assessed ~2x/year, so never trend it on a line
 * chart. Compare the latest published formal (official) result with the
 * previous one for the same organisation unit. Official results are only ever
 * published from formal assessments, so self-assessment scores can never be
 * blended in here.
 */

export type OfficialResultCycleRow = {
  id: string;
  assessment_id: string;
  overall_score: number | string;
  published_at: string;
};

export type OfficialResultPillarRow = {
  official_result_id: string;
  pillar_name: string;
  pillar_position: number;
  score: number | string;
};

export type PillarCycleDeltaRow = {
  pillar: string;
  position: number;
  latest: number | null;
  previous: number | null;
  /** latest − previous, rounded to 1dp; null when either side is missing. */
  delta: number | null;
};

/** KAIZEN: overlay at most 3 series on the radar. */
export const MAX_RADAR_CYCLE_OVERLAYS = 3;

export const STALE_FORMAL_ASSESSMENT_MONTHS = 12;

/**
 * Pick the latest official result plus earlier results for the same unit,
 * newest first. Results for other units are ignored so a multi-site org never
 * compares one site against another. When the latest result's unit is unknown
 * only the latest result is returned.
 */
export function selectFormalCycles(
  results: OfficialResultCycleRow[],
  unitByAssessmentId: ReadonlyMap<string, string>,
  maxCycles = 2,
): OfficialResultCycleRow[] {
  const limit = Math.max(1, Math.min(maxCycles, MAX_RADAR_CYCLE_OVERLAYS));
  const sorted = [...results].sort((a, b) =>
    b.published_at.localeCompare(a.published_at),
  );
  const latest = sorted[0];
  if (!latest) return [];
  const unitId = unitByAssessmentId.get(latest.assessment_id);
  if (!unitId) return [latest];
  return sorted
    .filter((row) => unitByAssessmentId.get(row.assessment_id) === unitId)
    .slice(0, limit);
}

export type UnitFormalCycleFetchers = {
  fetchLatest: () => Promise<OfficialResultCycleRow | null>;
  fetchAssessmentUnitId: (assessmentId: string) => Promise<string | null>;
  fetchUnitAssessmentIds: (unitId: string) => Promise<string[]>;
  fetchResultsForAssessments: (
    assessmentIds: string[],
    limit: number,
  ) => Promise<OfficialResultCycleRow[]>;
};

/**
 * Load the newest official result, then earlier results for that same unit
 * only. Scoping the second read to the unit means a busy multi-site org can
 * never push a site's previous cycle out of a global "newest N" window.
 */
export async function loadUnitFormalCycleRows(
  fetchers: UnitFormalCycleFetchers,
): Promise<{
  latest: OfficialResultCycleRow | null;
  rows: OfficialResultCycleRow[];
  unitByAssessmentId: Map<string, string>;
}> {
  const unitByAssessmentId = new Map<string, string>();
  const latest = await fetchers.fetchLatest();
  if (!latest) return { latest: null, rows: [], unitByAssessmentId };

  const unitId = await fetchers.fetchAssessmentUnitId(latest.assessment_id);
  if (!unitId) return { latest, rows: [latest], unitByAssessmentId };
  unitByAssessmentId.set(latest.assessment_id, unitId);

  const assessmentIds = await fetchers.fetchUnitAssessmentIds(unitId);
  for (const id of assessmentIds) unitByAssessmentId.set(id, unitId);
  if (assessmentIds.length < 2) {
    return { latest, rows: [latest], unitByAssessmentId };
  }

  const unitRows = await fetchers.fetchResultsForAssessments(
    assessmentIds,
    MAX_RADAR_CYCLE_OVERLAYS,
  );
  const rows = unitRows.some((row) => row.id === latest.id)
    ? unitRows
    : [latest, ...unitRows];
  return { latest, rows, unitByAssessmentId };
}

function roundOneDp(value: number): number {
  return Math.round(value * 10) / 10;
}

function pillarKey(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Join pillar scores of the latest and (optional) previous official results
 * by pillar name. Ordered by the latest result's pillar position; pillars only
 * present in the previous framework version are appended.
 */
export function buildPillarCycleDeltas(
  latestResultId: string,
  previousResultId: string | null,
  pillars: OfficialResultPillarRow[],
): PillarCycleDeltaRow[] {
  const byKey = new Map<string, PillarCycleDeltaRow>();
  const ordered = [...pillars].sort(
    (a, b) => a.pillar_position - b.pillar_position,
  );

  const take = (resultId: string, side: "latest" | "previous") => {
    for (const row of ordered) {
      if (row.official_result_id !== resultId) continue;
      const score = Number(row.score);
      if (!Number.isFinite(score)) continue;
      const key = pillarKey(row.pillar_name);
      const existing = byKey.get(key);
      if (existing) {
        const current = existing[side];
        if (current == null || score > current) existing[side] = score;
      } else {
        byKey.set(key, {
          pillar: row.pillar_name.trim(),
          position: row.pillar_position,
          latest: side === "latest" ? score : null,
          previous: side === "previous" ? score : null,
          delta: null,
        });
      }
    }
  };

  take(latestResultId, "latest");
  if (previousResultId) take(previousResultId, "previous");

  return [...byKey.values()].map((row) => ({
    ...row,
    delta:
      row.latest != null && row.previous != null
        ? roundOneDp(row.latest - row.previous)
        : null,
  }));
}

/** True when a formal result was published more than `months` before `now`. */
export function isFormalAssessmentStale(
  publishedAt: string,
  now: Date,
  months = STALE_FORMAL_ASSESSMENT_MONTHS,
): boolean {
  const published = new Date(publishedAt);
  if (Number.isNaN(published.getTime())) return false;
  const threshold = new Date(now.getTime());
  threshold.setUTCMonth(threshold.getUTCMonth() - months);
  return published.getTime() < threshold.getTime();
}
