/**
 * URL filters for the 5S and Gemba history pages. They share the portfolio
 * filter bar so completed audits and walks can be searched like the other
 * registers, and the search survives refresh and can be shared.
 */
import {
  escapeIlikePattern,
  quotePostgrestFilterValue,
} from "@/lib/suggestions/suggestion-portfolio-filters";
import {
  parseFilterParams,
  type FilterParamSchema,
} from "@/lib/filters/portfolio-filters";

export const AUDIT_HISTORY_FILTER_SCHEMA = {
  search: { type: "string" },
} as const satisfies FilterParamSchema;

/** Longest search term sent to the database. */
export const AUDIT_HISTORY_SEARCH_MAX_LENGTH = 100;

type SearchParamsLike =
  URLSearchParams | Record<string, string | string[] | undefined>;

/** Trimmed, length-capped search term, or null when there is none. */
export function parseAuditHistorySearch(
  searchParams: SearchParamsLike,
): string | null {
  const raw = parseFilterParams(
    searchParams,
    AUDIT_HISTORY_FILTER_SCHEMA,
  ).search;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().slice(0, AUDIT_HISTORY_SEARCH_MAX_LENGTH).trim();
  return trimmed ? trimmed : null;
}

/**
 * PostgREST `or` filter matching the search on any of the snapshot
 * columns, with LIKE wildcards in the term escaped.
 */
export function buildSnapshotSearchFilter(
  search: string,
  columns: readonly [string, ...string[]],
): string {
  const pattern = quotePostgrestFilterValue(`%${escapeIlikePattern(search)}%`);
  return columns.map((column) => `${column}.ilike.${pattern}`).join(",");
}
