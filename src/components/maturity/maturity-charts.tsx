"use client";

import {
  Legend,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
} from "recharts";

import { ChartCard } from "@/components/charts/chart-card";
import {
  LEH_CHART_COLORS,
  chartTickStyle,
  levelRampColor,
} from "@/components/charts/chart-theme";
import { LehStackedHorizontalBarChart } from "@/components/charts/leh-stacked-bar-chart";
import {
  dedupePillarScores,
  type PillarScoreRow,
} from "@/components/maturity/pillar-scores-dedupe";
import { Badge } from "@/components/ui/badge";
import type { CriterionLevelDistribution } from "@/modules/maturity/criterion-level-distribution";
import type { PillarCycleDeltaRow } from "@/modules/maturity/formal-cycle-comparison";

type PillarScore = PillarScoreRow;

export function MaturityRadarChart({ data }: { data: PillarScore[] }) {
  const chartData = dedupePillarScores(data);
  if (chartData.length === 0) {
    return null;
  }

  return (
    <ChartCard title="Pillar maturity" testId="kpi-radar-chart">
      <div
        className="h-64 w-full min-w-0"
        role="img"
        aria-label="Pillar maturity radar chart"
      >
        <ResponsiveContainer width="100%" height="100%">
          <RadarChart data={chartData} cx="50%" cy="50%" outerRadius="70%">
            <PolarGrid stroke="var(--border)" />
            <PolarAngleAxis
              dataKey="name"
              tick={{ ...chartTickStyle, fontSize: 10 }}
            />
            <Radar
              name="Score"
              dataKey="score"
              stroke={LEH_CHART_COLORS.accent}
              fill={LEH_CHART_COLORS.accent}
              fillOpacity={0.22}
              isAnimationActive={false}
            />
          </RadarChart>
        </ResponsiveContainer>
      </div>
      <table className="sr-only mt-4 w-full text-sm">
        <caption>Pillar scores</caption>
        <thead>
          <tr>
            <th>Pillar</th>
            <th>Score</th>
          </tr>
        </thead>
        <tbody>
          {chartData.map((row) => (
            <tr key={row.name}>
              <td>{row.name}</td>
              <td>{row.score}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ChartCard>
  );
}

export function PillarScoreList({ data }: { data: PillarScore[] }) {
  const rows = dedupePillarScores(data);
  return (
    <ul className="flex flex-col gap-2">
      {rows.map((pillar) => (
        <li
          key={pillar.name}
          className="flex items-center justify-between gap-4 rounded-md border border-border bg-surface px-3 py-2"
        >
          <span className="text-sm text-foreground">{pillar.name}</span>
          <span className="font-mono text-sm text-foreground tabular-nums">
            {pillar.score.toFixed(1)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function formatScore(value: number | null): string {
  return value == null ? "—" : value.toFixed(1);
}

function formatDelta(value: number | null): string {
  if (value == null) return "—";
  if (value > 0) return `+${value.toFixed(1)}`;
  return value.toFixed(1);
}

/**
 * Pillar radar with cycle overlay (masterplan W1-C part 4): latest official
 * formal result solid, previous official formal result dashed. Formal only —
 * self-assessment scores are never blended in.
 */
export function MaturityCycleRadarChart({
  rows,
  latestLabel,
  previousLabel,
  stale = false,
}: {
  rows: PillarCycleDeltaRow[];
  latestLabel: string;
  previousLabel?: string | null;
  stale?: boolean;
}) {
  const chartData = rows
    .filter((row) => row.latest != null)
    .map((row) => ({
      name: row.pillar,
      latest: row.latest,
      previous: row.previous,
    }));
  if (chartData.length === 0) {
    return null;
  }
  const hasPrevious =
    Boolean(previousLabel) && chartData.some((row) => row.previous != null);

  return (
    <ChartCard
      title="Pillar maturity"
      description={
        hasPrevious
          ? "Latest vs previous official formal assessment"
          : "Latest official formal assessment"
      }
      testId="kpi-radar-chart"
      headerAction={
        stale ? (
          <Badge
            variant="warning"
            data-testid="maturity-formal-stale-badge"
            title="Latest official formal assessment is older than 12 months"
          >
            Stale
          </Badge>
        ) : null
      }
    >
      <div
        className="h-64 w-full min-w-0"
        role="img"
        aria-label="Pillar maturity radar chart"
      >
        <ResponsiveContainer width="100%" height="100%">
          <RadarChart data={chartData} cx="50%" cy="50%" outerRadius="70%">
            <PolarGrid stroke="var(--border)" />
            <PolarAngleAxis
              dataKey="name"
              tick={{ ...chartTickStyle, fontSize: 10 }}
            />
            <PolarRadiusAxis domain={[0, 5]} tick={false} axisLine={false} />
            {hasPrevious ? (
              <Radar
                name={previousLabel ?? "Previous formal"}
                dataKey="previous"
                stroke={LEH_CHART_COLORS.series[3]}
                strokeDasharray="5 4"
                fill="none"
                fillOpacity={0}
                isAnimationActive={false}
              />
            ) : null}
            <Radar
              name={latestLabel}
              dataKey="latest"
              stroke={LEH_CHART_COLORS.accent}
              fill={LEH_CHART_COLORS.accent}
              fillOpacity={0.22}
              isAnimationActive={false}
            />
            {hasPrevious ? (
              <Legend wrapperStyle={{ fontSize: 11 }} iconType="plainline" />
            ) : null}
          </RadarChart>
        </ResponsiveContainer>
      </div>
      <table className="sr-only mt-4 w-full text-sm">
        <caption>Pillar scores</caption>
        <thead>
          <tr>
            <th>Pillar</th>
            {hasPrevious ? <th>Previous formal</th> : null}
            <th>Latest formal</th>
          </tr>
        </thead>
        <tbody>
          {chartData.map((row) => (
            <tr key={row.name}>
              <td>{row.name}</td>
              {hasPrevious ? <td>{formatScore(row.previous)}</td> : null}
              <td>{formatScore(row.latest)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ChartCard>
  );
}

/** Cycle-over-cycle pillar delta table (formal vs formal only). */
export function MaturityPillarDeltaTable({
  rows,
}: {
  rows: PillarCycleDeltaRow[];
}) {
  if (rows.length === 0) return null;
  return (
    <ChartCard
      title="Cycle-over-cycle by pillar"
      description="Previous vs latest official formal assessment"
      testId="maturity-pillar-delta-table"
    >
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th className="py-2 pr-3 font-medium">Pillar</th>
              <th className="py-2 pr-3 text-right font-medium">
                Previous formal
              </th>
              <th className="py-2 pr-3 text-right font-medium">
                Latest formal
              </th>
              <th className="py-2 text-right font-medium">Delta</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.pillar}
                className="border-b border-border last:border-0"
              >
                <td className="py-2 pr-3 text-foreground">{row.pillar}</td>
                <td className="py-2 pr-3 text-right font-mono tabular-nums">
                  {formatScore(row.previous)}
                </td>
                <td className="py-2 pr-3 text-right font-mono tabular-nums">
                  {formatScore(row.latest)}
                </td>
                <td
                  className={
                    row.delta == null || row.delta === 0
                      ? "py-2 text-right font-mono text-muted-foreground tabular-nums"
                      : row.delta > 0
                        ? "py-2 text-right font-mono text-success-foreground tabular-nums dark:text-success-text"
                        : "py-2 text-right font-mono text-destructive tabular-nums"
                  }
                >
                  {formatDelta(row.delta)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ChartCard>
  );
}

/**
 * Criterion level distribution (KAIZEN analytics spec): stacked horizontal
 * bar of how many criteria sit at each level per pillar, from the latest
 * official formal result only. Exposes L1–L2 clusters that averages hide.
 */
export function MaturityCriterionLevelDistributionChart({
  distribution,
  emptyMessage,
}: {
  distribution: CriterionLevelDistribution | null;
  emptyMessage: string;
}) {
  const rows = distribution?.rows ?? [];
  const levels = distribution?.levels ?? [];
  const outOfScale = distribution?.outOfScaleCount ?? 0;
  const series = levels.map((level, index) => ({
    key: `level_${level.levelNumber}`,
    name: `L${level.levelNumber} ${level.name}`,
    color: levelRampColor(index, levels.length),
  }));
  const data = rows.map((row) => ({
    label: row.pillar,
    ...Object.fromEntries(
      levels.map((level) => [
        `level_${level.levelNumber}`,
        row.counts[level.levelNumber] ?? 0,
      ]),
    ),
  }));

  return (
    <ChartCard
      title="Criterion level distribution"
      description="Criteria at each level per pillar · latest official formal assessment"
      testId="maturity-criterion-level-distribution"
    >
      {rows.length === 0 ? (
        <p
          className="text-sm text-muted-foreground"
          role="status"
          data-testid="maturity-criterion-level-distribution-empty"
        >
          {emptyMessage}
        </p>
      ) : (
        <>
          <LehStackedHorizontalBarChart
            data={data}
            series={series}
            ariaLabel="Criterion level distribution by pillar"
          />
          {outOfScale > 0 ? (
            <p
              className="mt-2 text-xs text-muted-foreground"
              data-testid="maturity-criterion-level-out-of-scale"
            >
              {outOfScale} scored{" "}
              {outOfScale === 1 ? "criterion is" : "criteria are"} outside the
              framework&apos;s level scale and not shown.
            </p>
          ) : null}
          <table className="sr-only mt-4 w-full text-sm">
            <caption>Criteria per level by pillar</caption>
            <thead>
              <tr>
                <th>Pillar</th>
                {levels.map((level) => (
                  <th key={level.levelNumber}>
                    L{level.levelNumber} {level.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.position}-${row.pillar}`}>
                  <td>{row.pillar}</td>
                  {levels.map((level) => (
                    <td key={level.levelNumber}>
                      {row.counts[level.levelNumber] ?? 0}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </ChartCard>
  );
}
