import { OVERDUE_ACTIONS_HREF } from "@/lib/actions/action-filters";

export type HomeAttentionItem = {
  id: string;
  label: string;
  count: number;
  href: string;
  tone: "urgent" | "default";
};

export function buildHomeAttentionItems(input: {
  canReadActions: boolean;
  canReadSuggestions: boolean;
  canReadBenefits: boolean;
  /** Reviewers open the suggestion review queue rather than the portfolio. */
  canReviewSuggestions?: boolean;
  /** Validators open the benefit validation queue rather than the portfolio. */
  canValidateBenefits?: boolean;
  overdueActions: number | null;
  ideasAwaitingReview: number | null;
  benefitsAwaitingValidation: number | null;
}): HomeAttentionItem[] {
  const items: HomeAttentionItem[] = [];

  if (
    input.canReadActions &&
    input.overdueActions != null &&
    input.overdueActions > 0
  ) {
    items.push({
      id: "overdue-actions",
      label: "Overdue actions",
      count: input.overdueActions,
      href: OVERDUE_ACTIONS_HREF,
      tone: "urgent",
    });
  }

  if (
    input.canReadSuggestions &&
    input.ideasAwaitingReview != null &&
    input.ideasAwaitingReview > 0
  ) {
    items.push({
      id: "suggestions-review",
      label: "Ideas awaiting review",
      count: input.ideasAwaitingReview,
      href: input.canReviewSuggestions
        ? "/platform/suggestions/review"
        : "/platform/suggestions",
      tone: "default",
    });
  }

  if (
    input.canReadBenefits &&
    input.benefitsAwaitingValidation != null &&
    input.benefitsAwaitingValidation > 0
  ) {
    items.push({
      id: "benefits-validation",
      label: "Benefits awaiting validation",
      count: input.benefitsAwaitingValidation,
      href: input.canValidateBenefits
        ? "/platform/benefits/validation"
        : "/platform/benefits?status=submitted",
      tone: "default",
    });
  }

  return items;
}
