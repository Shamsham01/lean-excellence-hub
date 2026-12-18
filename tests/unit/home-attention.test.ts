import { describe, expect, it } from "vitest";

import { buildHomeAttentionItems } from "@/modules/platform-shell/home-attention";

describe("buildHomeAttentionItems", () => {
  it("returns nothing when counts are zero or permissions are off", () => {
    expect(
      buildHomeAttentionItems({
        canReadActions: true,
        canReadSuggestions: true,
        canReadBenefits: true,
        overdueActions: 0,
        ideasAwaitingReview: 0,
        benefitsAwaitingValidation: 0,
      }),
    ).toEqual([]);

    expect(
      buildHomeAttentionItems({
        canReadActions: false,
        canReadSuggestions: false,
        canReadBenefits: false,
        overdueActions: 5,
        ideasAwaitingReview: 3,
        benefitsAwaitingValidation: 2,
      }),
    ).toEqual([]);
  });

  it("orders urgent overdue actions before other attention items", () => {
    expect(
      buildHomeAttentionItems({
        canReadActions: true,
        canReadSuggestions: true,
        canReadBenefits: true,
        overdueActions: 2,
        ideasAwaitingReview: 4,
        benefitsAwaitingValidation: 1,
      }).map((item) => item.id),
    ).toEqual(["overdue-actions", "suggestions-review", "benefits-validation"]);
  });

  it("keeps overdue actions on the overdue list", () => {
    const [item] = buildHomeAttentionItems({
      canReadActions: true,
      canReadSuggestions: false,
      canReadBenefits: false,
      overdueActions: 2,
      ideasAwaitingReview: null,
      benefitsAwaitingValidation: null,
    });

    expect(item?.href).toBe("/platform/actions?due=overdue");
  });

  it("links ideas awaiting review to the combined portfolio filter for reviewers and non-reviewers", () => {
    const hrefFor = (canReviewSuggestions: boolean) =>
      buildHomeAttentionItems({
        canReadActions: false,
        canReadSuggestions: true,
        canReadBenefits: false,
        canReviewSuggestions,
        overdueActions: null,
        ideasAwaitingReview: 4,
        benefitsAwaitingValidation: null,
      })[0]?.href;

    expect(hrefFor(false)).toBe("/platform/suggestions?status=awaiting_review");
    expect(hrefFor(true)).toBe("/platform/suggestions?status=awaiting_review");
  });

  it("links benefits awaiting validation to submitted benefits and realisation entries for validators and non-validators", () => {
    const hrefFor = (canValidateBenefits: boolean) =>
      buildHomeAttentionItems({
        canReadActions: false,
        canReadSuggestions: false,
        canReadBenefits: true,
        canValidateBenefits,
        overdueActions: null,
        ideasAwaitingReview: null,
        benefitsAwaitingValidation: 3,
      })[0]?.href;

    expect(hrefFor(false)).toBe(
      "/platform/benefits?attention=awaiting_validation",
    );
    expect(hrefFor(true)).toBe(
      "/platform/benefits?attention=awaiting_validation",
    );
  });
});
