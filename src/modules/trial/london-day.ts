import {
  addCalendarDays,
  type CivilDate,
  zonedCivilDate,
  zonedStartOfDay,
} from "@/modules/platform-analytics/iso-week";

const LONDON = "Europe/London";

function civilDate(year: number, month: number, day: number): CivilDate {
  const anchor = new Date(Date.UTC(year, month - 1, day));
  if (
    anchor.getUTCFullYear() !== year ||
    anchor.getUTCMonth() + 1 !== month ||
    anchor.getUTCDate() !== day
  ) {
    throw new Error("invalid date");
  }
  return { year, month, day };
}

/**
 * Exclusive end of the Europe/London civil day that contains `instant`.
 * An instant that is already London midnight stays put. DST-safe: midnight
 * is the start of the next civil day in Europe/London.
 * Mirrors private.trial_london_day_end.
 */
export function londonDayEnd(instant: Date): Date {
  if (Number.isNaN(instant.getTime())) {
    throw new Error("invalid date");
  }
  const civil = zonedCivilDate(instant.toISOString(), LONDON);
  const start = zonedStartOfDay(civil, LONDON);
  if (instant.getTime() === start.getTime()) return new Date(instant.getTime());
  return zonedStartOfDay(addCalendarDays(civil, 1), LONDON);
}

/** Exclusive end of a YYYY-MM-DD civil date in Europe/London. */
export function londonDateEnd(isoDate: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) throw new Error("invalid date");
  const date = civilDate(Number(match[1]), Number(match[2]), Number(match[3]));
  return zonedStartOfDay(addCalendarDays(date, 1), LONDON);
}
