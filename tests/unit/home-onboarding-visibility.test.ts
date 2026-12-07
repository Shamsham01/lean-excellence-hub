import { describe, expect, it } from "vitest";

import { orgHasHomeOperationalActivity } from "@/modules/platform-shell/home-onboarding-visibility";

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
});
