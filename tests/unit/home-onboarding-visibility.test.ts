import { describe, expect, it } from "vitest";

import {
  homeOnboardingAnalyticsHasData,
  orgHasHomeOperationalActivity,
} from "@/modules/platform-shell/home-onboarding-visibility";

describe("orgHasHomeOperationalActivity", () => {
  it("is false for a genuinely empty org", () => {
    expect(
      orgHasHomeOperationalActivity({
        openActions: 0,
        recentAssessmentCount: 0,
        homeAnalyticsHasData: false,
      }),
    ).toBe(false);
  });

  it("is true when open actions exist", () => {
    expect(
      orgHasHomeOperationalActivity({
        openActions: 2,
        recentAssessmentCount: 0,
        homeAnalyticsHasData: false,
      }),
    ).toBe(true);
  });

  it("is true when assessments exist", () => {
    expect(
      orgHasHomeOperationalActivity({
        openActions: 0,
        recentAssessmentCount: 1,
        homeAnalyticsHasData: false,
      }),
    ).toBe(true);
  });

  it("is true when home analytics reports activity", () => {
    expect(
      orgHasHomeOperationalActivity({
        openActions: null,
        recentAssessmentCount: 0,
        homeAnalyticsHasData: true,
      }),
    ).toBe(true);
  });

  it("ignores a site-scoped empty analytics bundle when org-wide probes show activity", () => {
    const homeAnalyticsHasData = homeOnboardingAnalyticsHasData({
      orgWideAnalyticsHasData: false,
    });

    expect(homeAnalyticsHasData).toBe(false);
    expect(
      orgHasHomeOperationalActivity({
        openActions: 2,
        recentAssessmentCount: 0,
        homeAnalyticsHasData,
      }),
    ).toBe(true);
    expect(
      orgHasHomeOperationalActivity({
        openActions: 0,
        recentAssessmentCount: 1,
        homeAnalyticsHasData,
      }),
    ).toBe(true);
  });

  it("hides onboarding in site view when org-wide analytics has activity but the active site is empty", () => {
    const siteScopedAnalyticsHasData = false;
    const orgWideAnalyticsHasData = true;

    expect(siteScopedAnalyticsHasData).toBe(false);
    const homeAnalyticsHasData = homeOnboardingAnalyticsHasData({
      orgWideAnalyticsHasData,
    });
    expect(homeAnalyticsHasData).toBe(true);
    expect(
      orgHasHomeOperationalActivity({
        openActions: 0,
        recentAssessmentCount: 0,
        homeAnalyticsHasData,
      }),
    ).toBe(true);
  });

  it("keeps the org-wide analytics signal for all-sites and legacy views", () => {
    expect(
      homeOnboardingAnalyticsHasData({
        orgWideAnalyticsHasData: true,
      }),
    ).toBe(true);
    expect(
      orgHasHomeOperationalActivity({
        openActions: 0,
        recentAssessmentCount: 0,
        homeAnalyticsHasData: homeOnboardingAnalyticsHasData({
          orgWideAnalyticsHasData: true,
        }),
      }),
    ).toBe(true);
  });

  it("does not treat site-scoped analytics alone as org-wide onboarding activity", () => {
    expect(
      homeOnboardingAnalyticsHasData({
        orgWideAnalyticsHasData: false,
      }),
    ).toBe(false);
    expect(
      orgHasHomeOperationalActivity({
        openActions: 0,
        recentAssessmentCount: 0,
        homeAnalyticsHasData: homeOnboardingAnalyticsHasData({
          orgWideAnalyticsHasData: false,
        }),
      }),
    ).toBe(false);
  });
});
