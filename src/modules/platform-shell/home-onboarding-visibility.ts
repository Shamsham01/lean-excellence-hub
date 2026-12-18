export type HomeOperationalActivityInput = {
  openActions: number | null;
  recentAssessmentCount: number;
  homeAnalyticsHasData: boolean;
};

/** Org-wide Home analytics activity for onboarding; independent of active-site scope. */
export function homeOnboardingAnalyticsHasData(input: {
  orgWideAnalyticsHasData: boolean;
}): boolean {
  return input.orgWideAnalyticsHasData;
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
