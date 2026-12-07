import { describe, expect, it } from "vitest";

import { platformAnalyticsStatusLabel } from "@/modules/platform-analytics/status-labels";

describe("platformAnalyticsStatusLabel", () => {
  it("labels maturity assessment statuses", () => {
    expect(platformAnalyticsStatusLabel("in_progress")).toBe("In progress");
    expect(platformAnalyticsStatusLabel("assessor_review")).toBe("In review");
  });

  it("labels project statuses", () => {
    expect(platformAnalyticsStatusLabel("draft")).toBe("Draft");
    expect(platformAnalyticsStatusLabel("charter_submitted")).toBe(
      "Charter Submitted",
    );
  });

  it("labels action statuses", () => {
    expect(platformAnalyticsStatusLabel("open")).toBe("Open");
    expect(platformAnalyticsStatusLabel("verified")).toBe("Verified");
  });
});
