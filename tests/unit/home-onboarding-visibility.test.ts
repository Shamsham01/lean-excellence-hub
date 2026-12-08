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
      scopeUnitIds: [
        "10000000-0000-4000-8000-000000000002",
        "10000000-0000-4000-8000-000000000003",
      ],
      analyticsHasData: false,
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

  it("keeps the unscoped analytics signal for all-sites and legacy views", () => {
    expect(
      homeOnboardingAnalyticsHasData({
        scopeUnitIds: null,
        analyticsHasData: true,
      }),
    ).toBe(true);
    expect(
      orgHasHomeOperationalActivity({
        openActions: 0,
        recentAssessmentCount: 0,
        homeAnalyticsHasData: homeOnboardingAnalyticsHasData({
          scopeUnitIds: null,
          analyticsHasData: true,
        }),
      }),
    ).toBe(true);
  });

  it("does not let site-scoped analytics activity decide onboarding", () => {
    expect(
      homeOnboardingAnalyticsHasData({
        scopeUnitIds: [],
        analyticsHasData: true,
      }),
    ).toBe(false);
  });
});
