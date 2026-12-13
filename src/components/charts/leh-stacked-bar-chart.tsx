"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  chartGridStroke,
  chartMultiSeriesTooltipProps,
  chartTickStyle,
} from "./chart-theme";

export type StackedBarSeries = { key: string; name: string; color: string };

export type StackedBarRow = { label: string } & Record<string, string | number>;

/**
 * Horizontal stacked bar chart: one bar per row (category on the Y axis),
 * one stacked segment per series. Counts only (integer X axis).
 */
export function LehStackedHorizontalBarChart({
  data,
  series,
  ariaLabel,
  height,
  categoryWidth = 112,
}: {
  data: StackedBarRow[];
  series: StackedBarSeries[];
  ariaLabel: string;
  height?: number;
  categoryWidth?: number;
}) {
  if (data.length === 0 || series.length === 0) return null;
  const chartHeight = height ?? Math.max(160, data.length * 40 + 72);

  return (
    <div
      className="leh-recharts w-full min-w-0"
      style={{ height: chartHeight }}
      role="img"
      aria-label={ariaLabel}
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={data}
          layout="vertical"
          margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
        >
          <CartesianGrid
            stroke={chartGridStroke}
            strokeDasharray="4 4"
            horizontal={false}
          />
          <XAxis
            type="number"
            tick={chartTickStyle}
            axisLine={false}
            tickLine={false}
            allowDecimals={false}
          />
          <YAxis
            type="category"
            dataKey="label"
            tick={chartTickStyle}
            axisLine={false}
            tickLine={false}
            width={categoryWidth}
          />
          <Tooltip {...chartMultiSeriesTooltipProps} />
          <Legend wrapperStyle={{ fontSize: 11 }} iconType="square" />
          {series.map((item) => (
            <Bar
              key={item.key}
              dataKey={item.key}
              name={item.name}
              stackId="stack"
              fill={item.color}
              maxBarSize={28}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
