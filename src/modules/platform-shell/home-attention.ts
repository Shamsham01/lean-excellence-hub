import { OVERDUE_ACTIONS_HREF } from "@/lib/actions/action-filters";
import { benefitsAwaitingValidationHref } from "@/lib/benefits/awaiting-validation";
import { SUGGESTION_AWAITING_REVIEW_FILTER } from "@/lib/suggestions/status";
import { suggestionPortfolioHref } from "@/lib/suggestions/suggestion-portfolio-query";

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
  /**
   * Accepted so callers can record the reader's review permission. The count
   * is every readable submitted or under-review suggestion, so the link does
   * not change. The personal review queue is a different set and is not
   * available to every reader who can see the count.
   */
  canReviewSuggestions?: boolean;
  /**
   * Accepted so callers can record the reader's validation permission. The
   * count includes every readable submitted benefit and realisation entry,
   * so the link does not change. The validation queue is the member's own
   * assignments and is not available to every reader who can see the count.
   */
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
      href: suggestionPortfolioHref({
        status: SUGGESTION_AWAITING_REVIEW_FILTER,
      }),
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
      href: benefitsAwaitingValidationHref(),
      tone: "default",
    });
  }

  return items;
}
