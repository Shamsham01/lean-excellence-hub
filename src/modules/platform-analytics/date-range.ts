import {
  DEFAULT_ANALYTICS_TIME_ZONE,
  addCalendarDays,
  listCivilDaysInclusive,
  zonedCivilDate,
  zonedStartOfDay,
} from "./iso-week";

export const ANALYTICS_RANGE_DAY_OPTIONS = [7, 30, 90] as const;
export type AnalyticsRangeDays = (typeof ANALYTICS_RANGE_DAY_OPTIONS)[number];

export type AnalyticsRangeKey = AnalyticsRangeDays | "ytd";

/** @deprecated Use {@link ANALYTICS_RANGE_DAY_OPTIONS} — kept for existing imports. */
export const ANALYTICS_RANGE_OPTIONS = ANALYTICS_RANGE_DAY_OPTIONS;

export const ANALYTICS_RANGE_TOOLBAR_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  ...ANALYTICS_RANGE_DAY_OPTIONS.map((days) => ({
    value: String(days),
    label: `${days} days`,
  })),
  { value: "ytd", label: "YTD" },
];

export type AnalyticsDateRange = {
  key: AnalyticsRangeKey;
  days: number;
  start: string;
  end: string;
  previousStart: string;
  previousEnd: string;
  timeZone: string;
};

export function parseAnalyticsRange(
  raw: string | string[] | undefined,
): AnalyticsRangeKey {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value === null || String(value).trim() === "") {
    return 30;
  }
  const normalized = String(value).trim().toLowerCase();
  if (normalized === "ytd") {
    return "ytd";
  }
  const parsed = Number(normalized);
  if (parsed === 7 || parsed === 30 || parsed === 90) {
    return parsed;
  }
  return 30;
}

/** Numeric presets only; maps `ytd` and unknown values to the default 30-day preset. */
export function parseAnalyticsRangeDays(
  raw: string | string[] | undefined,
): AnalyticsRangeDays {
  const key = parseAnalyticsRange(raw);
  return key === "ytd" ? 30 : key;
}

export function analyticsRangeLabel(key: AnalyticsRangeKey): string {
  if (key === "ytd") {
    return "Year to date";
  }
  return `Last ${key} days`;
}

/** "Showing:" line under Operational analytics; includes year-to-date when selected. */
export function homeOperationalAnalyticsScopeLabel(
  options: {
    legacy: boolean;
    siteName?: string | null;
  },
  rangeKey: AnalyticsRangeKey,
): string | null {
  const { legacy, siteName } = options;
  if (legacy && rangeKey !== "ytd") {
    return null;
  }
  const sitePart = legacy
    ? null
    : `Showing: ${siteName?.trim() ? siteName : "All sites"}`;
  if (rangeKey === "ytd") {
    return sitePart ? `${sitePart} · Year to date` : "Showing: Year to date";
  }
  return sitePart;
}

export function buildYearToDateStartInstant(
  now: Date,
  timeZone = DEFAULT_ANALYTICS_TIME_ZONE,
): Date {
  const today = zonedCivilDate(now.toISOString(), timeZone);
  return zonedStartOfDay({ year: today.year, month: 1, day: 1 }, timeZone);
}

export function buildAnalyticsDateRange(
  key: AnalyticsRangeKey,
  now = new Date(),
  timeZone = DEFAULT_ANALYTICS_TIME_ZONE,
): AnalyticsDateRange {
  if (key === "ytd") {
    return buildAnalyticsYearToDateRange(now, timeZone);
  }
  return buildRollingDayAnalyticsRange(key, now, timeZone);
}

function buildRollingDayAnalyticsRange(
  days: AnalyticsRangeDays,
  now: Date,
  timeZone: string,
): AnalyticsDateRange {
  const end = now.toISOString();
  const today = zonedCivilDate(end, timeZone);
  const rangeStartDay = addCalendarDays(today, -(days - 1));
  const startInstant = zonedStartOfDay(rangeStartDay, timeZone);
  const start = startInstant.toISOString();
  const windowMs = now.getTime() - startInstant.getTime();
  const previousStartDay = addCalendarDays(today, -(2 * days - 1));
  const previousStartInstant = zonedStartOfDay(previousStartDay, timeZone);
  const previousStart = previousStartInstant.toISOString();
  const previousEnd = new Date(
    previousStartInstant.getTime() + windowMs,
  ).toISOString();
  return {
    key: days,
    days,
    start,
    end,
    previousStart,
    previousEnd,
    timeZone,
  };
}

export function buildAnalyticsYearToDateRange(
  now = new Date(),
  timeZone = DEFAULT_ANALYTICS_TIME_ZONE,
): AnalyticsDateRange {
  const end = now.toISOString();
  const today = zonedCivilDate(end, timeZone);
  const startInstant = zonedStartOfDay(
    { year: today.year, month: 1, day: 1 },
    timeZone,
  );
  const start = startInstant.toISOString();
  const civilDays = listCivilDaysInclusive(
    zonedCivilDate(start, timeZone),
    today,
  ).length;
  const windowMs = now.getTime() - startInstant.getTime();
  const previousStartInstant = zonedStartOfDay(
    { year: today.year - 1, month: 1, day: 1 },
    timeZone,
  );
  const previousStart = previousStartInstant.toISOString();
  const previousEnd = new Date(
    previousStartInstant.getTime() + windowMs,
  ).toISOString();
  return {
    key: "ytd",
    days: civilDays,
    start,
    end,
    previousStart,
    previousEnd,
    timeZone,
  };
}
