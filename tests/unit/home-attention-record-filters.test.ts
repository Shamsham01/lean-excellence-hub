import { describe, expect, it } from "vitest";

import {
  AWAITING_VALIDATION_BENEFIT_STATUS,
  AWAITING_VALIDATION_REALISATION_STATUS,
  awaitingValidationCount,
  awaitingValidationRecords,
  benefitsAwaitingValidationHref,
  submittedBenefitListArgs,
} from "@/lib/benefits/awaiting-validation";
import {
  SUGGESTION_AWAITING_REVIEW_FILTER,
  suggestionInAwaitingReviewCount,
} from "@/lib/suggestions/status";
import {
  parseSuggestionPortfolioSearchParams,
  suggestionPortfolioHref,
} from "@/lib/suggestions/suggestion-portfolio-query";

const SITE_A = "11111111-1111-4111-8111-111111111111";
const SITE_B = "22222222-2222-4222-8222-222222222222";

describe("ideas awaiting review list", () => {
  const suggestions = [
    {
      id: "submitted-a",
      status: "submitted",
      siteUnitId: SITE_A,
      reviewerMembershipId: "other-reviewer",
    },
    {
      id: "under-review-a",
      status: "under_review",
      siteUnitId: SITE_A,
      reviewerMembershipId: null,
    },
    {
      id: "accepted-a",
      status: "accepted",
      siteUnitId: SITE_A,
      reviewerMembershipId: "me",
    },
    {
      id: "submitted-b",
      status: "submitted",
      siteUnitId: SITE_B,
      reviewerMembershipId: "me",
    },
    {
      id: "draft-a",
      status: "draft",
      siteUnitId: SITE_A,
      reviewerMembershipId: null,
    },
  ];

  function counted(siteUnitIds: readonly string[] | null) {
    return suggestions.filter((suggestion) =>
      suggestionInAwaitingReviewCount({
        status: suggestion.status,
        siteUnitId: suggestion.siteUnitId,
        siteUnitIds,
      }),
    );
  }

  it("uses the portfolio filter for the same statuses the overview counts", () => {
    const href = suggestionPortfolioHref({
      status: SUGGESTION_AWAITING_REVIEW_FILTER,
    });
    const query = href.split("?")[1] ?? "";
    const filters = parseSuggestionPortfolioSearchParams(
      Object.fromEntries(new URLSearchParams(query)),
    );

    expect(href).toBe("/platform/suggestions?status=awaiting_review");
    expect(filters).toMatchObject({
      status: "awaiting_review",
      reviewer: "all",
    });
    expect(counted(null).map((suggestion) => suggestion.id)).toEqual([
      "submitted-a",
      "under-review-a",
      "submitted-b",
    ]);
  });

  it("keeps the active site scope and ignores reviewer assignment", () => {
    expect(counted([SITE_A]).map((suggestion) => suggestion.id)).toEqual([
      "submitted-a",
      "under-review-a",
    ]);
    expect(counted([SITE_B]).map((suggestion) => suggestion.id)).toEqual([
      "submitted-b",
    ]);
    expect(counted([])).toEqual([]);
  });
});

describe("benefits awaiting validation list", () => {
  const benefits = [
    {
      id: "submitted-mine",
      status: "submitted",
      siteUnitId: SITE_A,
      validatorMembershipId: "me",
    },
    {
      id: "submitted-other",
      status: "submitted",
      siteUnitId: SITE_A,
      validatorMembershipId: "other",
    },
    {
      id: "approved-mine",
      status: "approved",
      siteUnitId: SITE_A,
      validatorMembershipId: "me",
    },
    {
      id: "submitted-other-site",
      status: "submitted",
      siteUnitId: SITE_B,
      validatorMembershipId: "me",
    },
  ];
  const realisationEntries = [
    {
      id: "entry-unassigned",
      status: "submitted",
      benefitSiteUnitId: SITE_A,
      canValidate: false,
    },
    {
      id: "entry-draft",
      status: "draft",
      benefitSiteUnitId: SITE_A,
      canValidate: true,
    },
    {
      id: "entry-other-site",
      status: "submitted",
      benefitSiteUnitId: SITE_B,
      canValidate: true,
    },
  ];

  it("lists every submitted benefit and realisation entry in scope for validators and non-validators", () => {
    const records = awaitingValidationRecords({
      benefits,
      realisationEntries,
      siteUnitIds: [SITE_A],
    });

    expect(records.benefits.map((benefit) => benefit.id)).toEqual([
      "submitted-mine",
      "submitted-other",
    ]);
    expect(records.realisationEntries.map((entry) => entry.id)).toEqual([
      "entry-unassigned",
    ]);
    expect(
      awaitingValidationCount({
        benefits,
        realisationEntries,
        siteUnitIds: [SITE_A],
      }),
    ).toBe(3);
    expect(benefitsAwaitingValidationHref()).toBe(
      "/platform/benefits?attention=awaiting_validation",
    );
  });

  it("asks the benefits list for submitted benefits only and includes realisation entries in the same scope", () => {
    expect(submittedBenefitListArgs(1)).toEqual({
      target_search: null,
      target_status: AWAITING_VALIDATION_BENEFIT_STATUS,
      target_benefit_class: null,
      target_page: 1,
      target_page_size: 25,
    });
    expect(AWAITING_VALIDATION_BENEFIT_STATUS).toBe("submitted");
    expect(AWAITING_VALIDATION_REALISATION_STATUS).toBe("submitted");
    expect(
      awaitingValidationRecords({
        benefits,
        realisationEntries,
        siteUnitIds: null,
      }).realisationEntries.map((entry) => entry.id),
    ).toEqual(["entry-unassigned", "entry-other-site"]);
  });
});
