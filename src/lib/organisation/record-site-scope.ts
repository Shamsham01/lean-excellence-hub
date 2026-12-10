/** Site predicate used by attention counts. Null means every site. */
export function recordInSiteScope(
  siteUnitId: string | null,
  siteUnitIds: readonly string[] | null,
): boolean {
  if (siteUnitIds === null) {
    return true;
  }

  return siteUnitId != null && siteUnitIds.includes(siteUnitId);
}
