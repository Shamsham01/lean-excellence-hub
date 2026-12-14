import type { AnalyticsDateRange, AnalyticsRangeKey } from "./date-range";
import {
  DEFAULT_ANALYTICS_TIME_ZONE,
  formatCivilDayLabel,
  formatIsoWeekAxisLabel,
  formatWeekCommencing,
  isoWeekFromCivilDate,
  isoWeekKey,
  listCivilDaysInclusive,
  listIsoWeeksBetween,
  rangeCrossesCalendarYear,
  zonedCivilDate,
  type IsoWeek,
} from "./iso-week";

export type TrendDelta = {
  current: number;
  previous: number;
  percent: number | null;
  direction: "up" | "down" | "flat";
};

export type TrendSeriesPoint = {
  label: string;
  value: number;
  tooltipLabel?: string;
};

export function comparePeriods(current: number, previous: number): TrendDelta {
  if (previous === 0) {
    if (current === 0) {
      return { current, previous, percent: 0, direction: "flat" };
    }
    return { current, previous, percent: null, direction: "up" };
  }
  const percent = Math.round(((current - previous) / previous) * 100);
  return {
    current,
    previous,
    percent,
    direction: percent > 0 ? "up" : percent < 0 ? "down" : ("flat" as const),
  };
}

function bucketDailyInTimeZone(
  timestamps: string[],
  range: { start: string; end: string; days: number },
  timeZone: string,
): TrendSeriesPoint[] {
  const endMs = new Date(range.end).getTime();
  const startMs = new Date(range.start).getTime();
  const startLocal = zonedCivilDate(range.start, timeZone);
  const endLocal = zonedCivilDate(range.end, timeZone);
  const dayList = listCivilDaysInclusive(startLocal, endLocal);
  const buckets = dayList.map((day, index) => ({
    label: `Day ${index + 1}`,
    tooltipLabel: formatCivilDayLabel(day, timeZone),
    value: 0,
    dayKey: `${day.year}-${day.month}-${day.day}`,
  }));

  for (const ts of timestamps) {
    const ms = new Date(ts).getTime();
    if (ms < startMs || ms > endMs) continue;
    const key = zonedCivilDate(ts, timeZone);
    const dayKey = `${key.year}-${key.month}-${key.day}`;
    const index = buckets.findIndex((bucket) => bucket.dayKey === dayKey);
    if (index >= 0) {
      buckets[index]!.value += 1;
    }
  }

  return buckets.map(({ label, value, tooltipLabel }) => ({
    label,
    value,
    ...(tooltipLabel ? { tooltipLabel } : {}),
  }));
}

function buildWeeklyBuckets(
  range: { start: string; end: string; key?: AnalyticsRangeKey },
  timeZone: string,
): Map<string, { meta: IsoWeek; value: number }> {
  const startLocal = zonedCivilDate(range.start, timeZone);
  const endLocal = zonedCivilDate(range.end, timeZone);
  let weeks = listIsoWeeksBetween(startLocal, endLocal);
  const maxBuckets = range.key === "ytd" ? weeks.length : 14;
  if (weeks.length > maxBuckets) {
    weeks = weeks.slice(-maxBuckets);
  }
  const map = new Map<string, { meta: IsoWeek; value: number }>();
  for (const week of weeks) {
    map.set(isoWeekKey(week), { meta: week, value: 0 });
  }
  return map;
}

function bucketWeeklyInTimeZone(
  timestamps: string[],
  range: {
    start: string;
    end: string;
    days: number;
    timeZone?: string;
    key?: AnalyticsRangeKey;
  },
  timeZone: string,
): TrendSeriesPoint[] {
  const startMs = new Date(range.start).getTime();
  const endMs = new Date(range.end).getTime();
  const startLocal = zonedCivilDate(range.start, timeZone);
  const endLocal = zonedCivilDate(range.end, timeZone);
  const crossesYear = rangeCrossesCalendarYear(startLocal, endLocal);
  const buckets = buildWeeklyBuckets(range, timeZone);

  for (const ts of timestamps) {
    const ms = new Date(ts).getTime();
    if (ms < startMs || ms > endMs) continue;
    const week = isoWeekFromCivilDate(zonedCivilDate(ts, timeZone));
    const key = isoWeekKey(week);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.value += 1;
    }
  }

  return [...buckets.values()].map(({ meta, value }) => ({
    label: formatIsoWeekAxisLabel(meta, crossesYear),
    tooltipLabel: `${formatWeekCommencing(meta.weekYear, meta.week, timeZone)} · ${formatIsoWeekAxisLabel(
      meta,
      crossesYear,
    )}`,
    value,
  }));
}

export function bucketDailyCounts(
  timestamps: string[],
  range: Pick<
    AnalyticsDateRange,
    "start" | "end" | "days" | "timeZone" | "key"
  >,
  timeZone?: string,
): TrendSeriesPoint[] {
  const zone = timeZone ?? range.timeZone ?? DEFAULT_ANALYTICS_TIME_ZONE;
  if (range.key === "ytd" || range.days > 7) {
    return bucketWeeklyInTimeZone(timestamps, range, zone);
  }
  return bucketDailyInTimeZone(timestamps, range, zone);
}

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const MONTH_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/**
 * Bucket timestamps into calendar months (in the analytics time zone) between
 * `range.start` and `range.end` inclusive. Empty months are kept as zero so
 * bars never imply missing data. At most `maxMonths` (default 12) most-recent
 * months are returned. Timestamps outside the range are ignored.
 */
export function bucketMonthlyCounts(
  timestamps: string[],
  range: { start: string; end: string; timeZone?: string },
  options: { timeZone?: string; maxMonths?: number } = {},
): TrendSeriesPoint[] {
  const zone =
    options.timeZone ?? range.timeZone ?? DEFAULT_ANALYTICS_TIME_ZONE;
  const maxMonths = Math.max(1, Math.floor(options.maxMonths ?? 12));
  const startMs = new Date(range.start).getTime();
  const endMs = new Date(range.end).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return [];
  }

  const startLocal = zonedCivilDate(range.start, zone);
  const endLocal = zonedCivilDate(range.end, zone);
  const monthIndex = (year: number, month: number) => year * 12 + (month - 1);
  const firstIndex = Math.max(
    monthIndex(startLocal.year, startLocal.month),
    monthIndex(endLocal.year, endLocal.month) - (maxMonths - 1),
  );
  const lastIndex = monthIndex(endLocal.year, endLocal.month);
  const crossesYear =
    Math.floor(firstIndex / 12) !== Math.floor(lastIndex / 12);

  const counts = new Map<number, number>();
  for (let index = firstIndex; index <= lastIndex; index += 1) {
    counts.set(index, 0);
  }

  for (const ts of timestamps) {
    const ms = new Date(ts).getTime();
    if (!Number.isFinite(ms) || ms < startMs || ms > endMs) continue;
    const local = zonedCivilDate(ts, zone);
    const index = monthIndex(local.year, local.month);
    const current = counts.get(index);
    if (current !== undefined) {
      counts.set(index, current + 1);
    }
  }

  return [...counts.entries()].map(([index, value]) => {
    const year = Math.floor(index / 12);
    const month = index % 12;
    const shortYear = String(year % 100).padStart(2, "0");
    return {
      label: crossesYear
        ? `${MONTH_SHORT[month]} ${shortYear}`
        : MONTH_SHORT[month]!,
      tooltipLabel: `${MONTH_LONG[month]} ${year}`,
      value,
    };
  });
}
