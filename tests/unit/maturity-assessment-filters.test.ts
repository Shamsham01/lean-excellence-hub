import { describe, expect, it } from "vitest";

import {
  hasMaturityAssessmentFilters,
  MATURITY_ASSESSMENT_STATUS_OPTIONS,
  parseMaturityAssessmentFilters,
} from "@/lib/filters/maturity-assessment-filters";

describe("parseMaturityAssessmentFilters", () => {
  it("returns no filters when the URL has none", () => {
    const filters = parseMaturityAssessmentFilters({});
    expect(filters).toEqual({ status: null, type: null });
    expect(hasMaturityAssessmentFilters(filters)).toBe(false);
  });

  it("reads known status and type values", () => {
    const filters = parseMaturityAssessmentFilters(
      new URLSearchParams("status=assessor_review&type=formal"),
    );
    expect(filters).toEqual({ status: "assessor_review", type: "formal" });
    expect(hasMaturityAssessmentFilters(filters)).toBe(true);
  });

  it("ignores unknown values and reads the first repeated value", () => {
    expect(
      parseMaturityAssessmentFilters({ status: "in_review", type: "other" }),
    ).toEqual({ status: null, type: null });
    expect(
      parseMaturityAssessmentFilters({ status: ["draft", "completed"] }),
    ).toEqual({ status: "draft", type: null });
  });

  it("offers every status the database allows", () => {
    expect(MATURITY_ASSESSMENT_STATUS_OPTIONS.map((o) => o.value)).toEqual([
      "draft",
      "in_progress",
      "submitted",
      "assessor_review",
      "approved",
      "published",
      "completed",
      "cancelled",
    ]);
  });
});
