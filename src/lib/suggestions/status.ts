import { recordInSiteScope } from "@/lib/organisation/record-site-scope";

export const SUGGESTION_AUTHOR_EVIDENCE_UPLOAD_STATUSES = ["draft"] as const;

export function suggestionStatusAllowsAuthorEvidenceUpload(
  status: string | null | undefined,
): boolean {
  return (
    status != null &&
    (SUGGESTION_AUTHOR_EVIDENCE_UPLOAD_STATUSES as readonly string[]).includes(
      status,
    )
  );
}

export const SUGGESTION_STATUSES = [
  "draft",
  "submitted",
  "under_review",
  "accepted",
  "implementing",
  "implemented",
  "rejected",
  "withdrawn",
  "parked",
] as const;

/**
 * Portfolio query value for the Home "Ideas awaiting review" count.
 * get_suggestion_portfolio treats this as submitted or under_review.
 */
export const SUGGESTION_AWAITING_REVIEW_FILTER = "awaiting_review";

/** Statuses included in get_suggestions_overview.awaiting_review. */
export const SUGGESTION_AWAITING_REVIEW_STATUSES = [
  "submitted",
  "under_review",
] as const;

export function isSuggestionAwaitingReviewStatus(status: string): boolean {
  return (SUGGESTION_AWAITING_REVIEW_STATUSES as readonly string[]).includes(
    status,
  );
}

/**
 * A suggestion row is in the Home awaiting-review count when its status is
 * submitted or under review and its site is in scope. Listing coverage is
 * applied by the overview and portfolio RPCs, not here.
 */
export function suggestionInAwaitingReviewCount(input: {
  status: string;
  siteUnitId: string | null;
  siteUnitIds: readonly string[] | null;
}): boolean {
  return (
    isSuggestionAwaitingReviewStatus(input.status) &&
    recordInSiteScope(input.siteUnitId, input.siteUnitIds)
  );
}

export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

const STATUS_LABELS: Record<SuggestionStatus, string> = {
  draft: "Draft",
  submitted: "Submitted",
  under_review: "Under Review",
  accepted: "Accepted",
  implementing: "Implementing",
  implemented: "Implemented",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  parked: "Parked",
};

const STATUS_BADGE_VARIANTS: Record<
  SuggestionStatus,
  "default" | "secondary" | "outline" | "destructive"
> = {
  draft: "secondary",
  submitted: "outline",
  under_review: "outline",
  accepted: "default",
  implementing: "default",
  implemented: "default",
  rejected: "destructive",
  withdrawn: "secondary",
  parked: "outline",
};

export function suggestionStatusLabel(status: string): string {
  if (status === SUGGESTION_AWAITING_REVIEW_FILTER) {
    return "Awaiting review";
  }

  return (
    STATUS_LABELS[status as SuggestionStatus] ??
    status
      .split("_")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ")
  );
}

export function suggestionStatusBadgeVariant(
  status: string,
): "default" | "secondary" | "outline" | "destructive" {
  return STATUS_BADGE_VARIANTS[status as SuggestionStatus] ?? "secondary";
}

export function pipelineStatuses(): SuggestionStatus[] {
  return [
    "submitted",
    "under_review",
    "accepted",
    "implementing",
    "implemented",
  ];
}

export function portfolioFilterStatuses(): SuggestionStatus[] {
  return [
    "draft",
    "submitted",
    "under_review",
    "accepted",
    "implementing",
    "implemented",
    "rejected",
    "withdrawn",
    "parked",
  ];
}

export function formatSuggestionReference(
  suggestionNumber: string | null,
  status: string,
): string {
  if (suggestionNumber) {
    return suggestionNumber;
  }

  return status === "draft" ? "Draft" : "Pending reference";
}
