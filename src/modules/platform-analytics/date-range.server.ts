import type { AnalyticsRangeKey } from "./date-range";
import { buildAnalyticsDateRange } from "./date-range";
import { loadCurrentOrganisationTimeZone } from "./org-time-zone";

export async function buildAnalyticsDateRangeForOrganisation(
  key: AnalyticsRangeKey,
  now = new Date(),
) {
  const timeZone = await loadCurrentOrganisationTimeZone();
  return buildAnalyticsDateRange(key, now, timeZone);
}
