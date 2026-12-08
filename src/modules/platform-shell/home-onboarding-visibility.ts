export type HomeOperationalActivityInput = {
  openActions: number | null;
  recentAssessmentCount: number;
  homeAnalyticsHasData: boolean;
};

/**
 * Onboarding chrome stays org-wide. Site mode ignores the scoped analytics
 * bundle so an empty active site cannot reveal the hero while open actions
 * or assessments still exist elsewhere. All-sites and legacy views pass the
 * unscoped bundle through unchanged.
 */
export function homeOnboardingAnalyticsHasData(input: {
  scopeUnitIds: string[] | null;
  analyticsHasData: boolean;
}): boolean {
  return input.scopeUnitIds === null ? input.analyticsHasData : false;
}

/** Hide the ready-state onboarding hero when the org already has operational records. */
export function orgHasHomeOperationalActivity(
  input: HomeOperationalActivityInput,
): boolean {
  if ((input.openActions ?? 0) > 0) {
    return true;
  }
  if (input.recentAssessmentCount > 0) {
    return true;
  }
  return input.homeAnalyticsHasData;
}
