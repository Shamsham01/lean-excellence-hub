/**
 * Shared URL helpers for portfolio filter bars (Projects, Problem Solving,
 * Benefits). Filters live in the query string so they survive refresh and
 * can be shared; server pages read the same params and filter/paginate.
 */

export type FilterValue = string | boolean | null | undefined;

export type FilterValues = Record<string, FilterValue>;

export type FilterParamSchema = Record<
  string,
  { type: "string"; allowed?: readonly string[] } | { type: "boolean" }
>;

export type ParsedFilterValues = Record<string, string | boolean | null>;

type SearchParamsLike =
  URLSearchParams | Record<string, string | string[] | undefined>;

function readParam(source: SearchParamsLike, name: string) {
  if (source instanceof URLSearchParams) return source.get(name);
  const raw = source[name];
  if (Array.isArray(raw)) return raw[0] ?? null;
  return raw ?? null;
}

/** Read the filter params named in `schema`; unknown or empty values become null/false. */
export function parseFilterParams(
  searchParams: SearchParamsLike,
  schema: FilterParamSchema,
): ParsedFilterValues {
  const values: ParsedFilterValues = {};
  for (const [name, rule] of Object.entries(schema)) {
    const raw = readParam(searchParams, name);
    if (rule.type === "boolean") {
      values[name] = raw === "1" || raw === "true";
      continue;
    }
    if (!raw) {
      values[name] = null;
      continue;
    }
    values[name] = rule.allowed && !rule.allowed.includes(raw) ? null : raw;
  }
  return values;
}

/** True when the value should appear in the URL. */
export function isActiveFilterValue(value: FilterValue) {
  return (
    value !== null && value !== undefined && value !== "" && value !== false
  );
}

/**
 * Serialise filter values in insertion order, omitting empty values.
 * `true` booleans serialise as `1`.
 */
export function buildFilterQuery(values: FilterValues) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) {
    if (!isActiveFilterValue(value)) continue;
    params.set(name, value === true ? "1" : String(value));
  }
  return params.toString();
}

/** `pathname` plus the serialised filters (no trailing `?` when empty). */
export function filterHref(pathname: string, values: FilterValues) {
  const query = buildFilterQuery(values);
  return query ? `${pathname}?${query}` : pathname;
}

/**
 * Href that clears every filter. `preserve` keeps non-filter context
 * such as the analytics `range` param.
 */
export function clearFilterHref(pathname: string, preserve: FilterValues = {}) {
  return filterHref(pathname, preserve);
}
