import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { AppLink } from "@/components/ui/app-link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PortfolioFilterBar } from "@/components/ui/portfolio-filter-bar";
import {
  ALLOWED_PAGE_SIZES,
  DEFAULT_PAGE_SIZE,
  DEFAULT_SORT,
  hasActiveSuggestionPortfolioFilters,
  suggestionPortfolioHref,
  type SuggestionPortfolioFilters,
} from "@/lib/suggestions/suggestion-portfolio-query";
import {
  formatSuggestionReference,
  portfolioFilterStatuses,
  SUGGESTION_AWAITING_REVIEW_FILTER,
  suggestionStatusBadgeVariant,
  suggestionStatusLabel,
} from "@/lib/suggestions/status";
import { formatPortfolioReviewerLabel } from "@/lib/suggestions/reviewer-labels";
import type {
  SuggestionPortfolioFilterOptions,
  SuggestionPortfolioItem,
} from "@/lib/suggestions/types";

type SuggestionPortfolioProps = {
  items: SuggestionPortfolioItem[];
  totalCount: number;
  page: number;
  pageSize: number;
  filters: SuggestionPortfolioFilters;
  filterOptions: SuggestionPortfolioFilterOptions;
  showReviewerWorkflow?: boolean;
  siteName?: string | undefined;
  canSwitchToAllSites?: boolean;
};

const SUGGESTION_PORTFOLIO_CLEAR_HREF = suggestionPortfolioHref({});

function formatSubmittedDate(value: string | null): string {
  if (!value) {
    return "—";
  }

  return new Date(value).toLocaleDateString("en-GB");
}

function SuggestionPortfolioClearFiltersControl({
  testId,
  className,
}: {
  testId?: string;
  className?: string;
}) {
  return (
    <Button variant="outline" size="sm" className={className} asChild>
      <AppLink href={SUGGESTION_PORTFOLIO_CLEAR_HREF} data-testid={testId}>
        Clear filters
      </AppLink>
    </Button>
  );
}

function programmeCategoryLabel(item: SuggestionPortfolioItem): string {
  const parts = [
    item.programme_name_snapshot,
    item.category_name_snapshot,
  ].filter(Boolean);

  return parts.length > 0 ? parts.join(" · ") : "—";
}

function SuggestionPortfolioPaginationLink({
  href,
  label,
  testId,
}: {
  href: string;
  label: "Previous page" | "Next page";
  testId: string;
}) {
  return (
    <Button variant="outline" size="sm" className="min-h-11" asChild>
      <AppLink href={href} aria-label={label} data-testid={testId}>
        {label === "Previous page" ? "Previous" : "Next"}
      </AppLink>
    </Button>
  );
}

function PaginationControls({
  filters,
  totalCount,
  page,
  pageSize,
}: {
  filters: SuggestionPortfolioFilters;
  totalCount: number;
  page: number;
  pageSize: number;
}) {
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const rangeStart = totalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(page * pageSize, totalCount);
  const previousHref = suggestionPortfolioHref({
    ...filters,
    page: page - 1,
    pageSize,
  });
  const nextHref = suggestionPortfolioHref({
    ...filters,
    page: page + 1,
    pageSize,
  });

  return (
    <div
      className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between"
      data-testid="suggestion-portfolio-pagination"
    >
      <p className="text-sm text-muted-foreground">
        Showing {rangeStart}–{rangeEnd} of {totalCount}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {page > 1 ? (
          <SuggestionPortfolioPaginationLink
            href={previousHref}
            label="Previous page"
            testId="suggestion-portfolio-previous"
          />
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="min-h-11"
            disabled
            data-testid="suggestion-portfolio-previous"
          >
            Previous
          </Button>
        )}
        <span className="px-2 text-sm text-muted-foreground" aria-live="polite">
          Page {page} of {totalPages}
        </span>
        {page < totalPages ? (
          <SuggestionPortfolioPaginationLink
            href={nextHref}
            label="Next page"
            testId="suggestion-portfolio-next"
          />
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="min-h-11"
            disabled
            data-testid="suggestion-portfolio-next"
          >
            Next
          </Button>
        )}
      </div>
    </div>
  );
}

function PortfolioTableRow({
  item,
  showReviewerWorkflow,
}: {
  item: SuggestionPortfolioItem;
  showReviewerWorkflow: boolean;
}) {
  const reference = formatSuggestionReference(
    item.suggestion_number,
    item.status,
  );
  const detailHref = `/platform/suggestions/${item.id}`;
  const reviewerLabel = formatPortfolioReviewerLabel(item);
  const showReviewAction =
    showReviewerWorkflow &&
    (item.can_review || item.can_manage_review || item.is_active_reviewer);

  return (
    <tr
      className="border-b border-border"
      data-testid={`suggestion-portfolio-item-${item.id}`}
    >
      <td className="px-3 py-2 align-top text-sm">
        <AppLink
          href={detailHref}
          className="font-medium text-primary hover:underline"
          data-testid={`suggestion-portfolio-reference-${item.id}`}
        >
          {reference}
        </AppLink>
      </td>
      <td className="px-3 py-2 align-top text-sm">
        <AppLink
          href={detailHref}
          className="hover:underline"
          data-testid={`suggestion-portfolio-title-${item.id}`}
        >
          {item.title}
        </AppLink>
      </td>
      <td className="px-3 py-2 align-top text-sm text-muted-foreground">
        {programmeCategoryLabel(item)}
      </td>
      <td className="px-3 py-2 align-top text-sm text-muted-foreground">
        {item.origin_unit_name_snapshot ?? "—"}
      </td>
      {showReviewerWorkflow ? (
        <td
          className="px-3 py-2 align-top text-sm text-muted-foreground"
          data-testid={`suggestion-portfolio-reviewer-${item.id}`}
        >
          {reviewerLabel ?? "—"}
        </td>
      ) : null}
      <td className="px-3 py-2 align-top text-sm">
        <Badge variant={suggestionStatusBadgeVariant(item.status)}>
          {suggestionStatusLabel(item.status)}
        </Badge>
      </td>
      <td className="px-3 py-2 align-top text-sm text-muted-foreground tabular-nums">
        {formatSubmittedDate(item.submitted_at)}
      </td>
      {showReviewerWorkflow ? (
        <td className="px-3 py-2 align-top text-sm">
          {showReviewAction ? (
            <AppLink
              href={`/platform/suggestions/review?suggestionId=${item.id}`}
              className="font-medium text-primary hover:underline"
              data-testid={`suggestion-portfolio-review-link-${item.id}`}
            >
              Review
            </AppLink>
          ) : (
            "—"
          )}
        </td>
      ) : null}
    </tr>
  );
}

function PortfolioMobileCard({
  item,
  showReviewerWorkflow,
}: {
  item: SuggestionPortfolioItem;
  showReviewerWorkflow: boolean;
}) {
  const reference = formatSuggestionReference(
    item.suggestion_number,
    item.status,
  );
  const detailHref = `/platform/suggestions/${item.id}`;
  const reviewerLabel = formatPortfolioReviewerLabel(item);
  const showReviewAction =
    showReviewerWorkflow &&
    (item.can_review || item.can_manage_review || item.is_active_reviewer);

  return (
    <div
      className="rounded-lg border border-border p-3"
      data-testid={`suggestion-portfolio-mobile-item-${item.id}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <AppLink
            href={detailHref}
            className="text-sm font-medium text-primary hover:underline"
            data-testid={`suggestion-portfolio-mobile-reference-${item.id}`}
          >
            {reference}
          </AppLink>
          <p className="mt-1 font-medium">
            <AppLink
              href={detailHref}
              className="hover:underline"
              data-testid={`suggestion-portfolio-mobile-title-${item.id}`}
            >
              {item.title}
            </AppLink>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {programmeCategoryLabel(item)}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {item.origin_unit_name_snapshot ?? "—"}
          </p>
          {showReviewerWorkflow && reviewerLabel ? (
            <p
              className="mt-1 text-sm text-muted-foreground"
              data-testid={`suggestion-portfolio-mobile-reviewer-${item.id}`}
            >
              {reviewerLabel}
            </p>
          ) : null}
        </div>
        <Badge variant={suggestionStatusBadgeVariant(item.status)}>
          {suggestionStatusLabel(item.status)}
        </Badge>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span className="tabular-nums">
          Submitted {formatSubmittedDate(item.submitted_at)}
        </span>
        {showReviewAction ? (
          <AppLink
            href={`/platform/suggestions/review?suggestionId=${item.id}`}
            className="font-medium text-primary hover:underline"
          >
            Review
          </AppLink>
        ) : null}
      </div>
    </div>
  );
}

export function SuggestionPortfolio({
  items,
  totalCount,
  page,
  pageSize,
  filters,
  filterOptions,
  showReviewerWorkflow = false,
  siteName,
  canSwitchToAllSites,
}: SuggestionPortfolioProps) {
  const filtersActive = hasActiveSuggestionPortfolioFilters(filters);
  const filteredEmpty = items.length === 0 && (filtersActive || totalCount > 0);

  return (
    <Card data-testid="suggestion-portfolio">
      <CardHeader className="flex flex-col gap-4 border-b border-border pb-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <CardTitle>Suggestions register</CardTitle>
            <p
              className="mt-1 text-sm text-muted-foreground"
              data-testid="suggestion-portfolio-total-count"
            >
              {totalCount} suggestions
            </p>
            {filters.status === SUGGESTION_AWAITING_REVIEW_FILTER ? (
              <p
                className="mt-1 text-sm text-muted-foreground"
                data-testid="suggestion-portfolio-awaiting-review-note"
              >
                Submitted and under review.
              </p>
            ) : null}
          </div>
        </div>

        <PortfolioFilterBar
          action="/platform/suggestions"
          testId="suggestion-portfolio-filters"
          submitTestId="suggestion-portfolio-apply"
          clearTestId="suggestion-portfolio-clear-filters"
          clearHref={SUGGESTION_PORTFOLIO_CLEAR_HREF}
          values={{
            q: filters.q,
            status: filters.status,
            programme: filters.programme,
            category: filters.category,
            unit: filters.originUnit,
            reviewer: showReviewerWorkflow ? filters.reviewer : null,
            sort: filters.sort,
            pageSize: String(pageSize),
          }}
          fields={[
            {
              type: "search",
              name: "q",
              placeholder: "ID or title",
              testId: "suggestion-portfolio-search",
            },
            {
              type: "select",
              name: "status",
              label: "Status",
              emptyLabel: "All statuses",
              testId: "suggestion-portfolio-status",
              options: [
                {
                  value: SUGGESTION_AWAITING_REVIEW_FILTER,
                  label: "Awaiting review",
                },
                ...portfolioFilterStatuses().map((status) => ({
                  value: status,
                  label: suggestionStatusLabel(status),
                })),
              ],
            },
            {
              type: "select",
              name: "programme",
              label: "Programme",
              emptyLabel: "All programmes",
              testId: "suggestion-portfolio-programme",
              options: filterOptions.programmes.map((programme) => ({
                value: programme.id,
                label:
                  programme.status === "deactivated"
                    ? `${programme.name} (inactive)`
                    : programme.name,
              })),
            },
            {
              type: "select",
              name: "category",
              label: "Category",
              emptyLabel: "All categories",
              testId: "suggestion-portfolio-category",
              options: filterOptions.categories.map((category) => ({
                value: category.id,
                label:
                  category.status === "deactivated"
                    ? `${category.name} (inactive)`
                    : category.name,
              })),
            },
            {
              type: "select",
              name: "unit",
              label: "Origin unit",
              emptyLabel: "All origin units",
              testId: "suggestion-portfolio-origin-unit",
              options: filterOptions.originUnits.map((unit) => ({
                value: unit.id,
                label: unit.name,
              })),
            },
            ...(showReviewerWorkflow
              ? [
                  {
                    type: "select" as const,
                    name: "reviewer",
                    label: "Reviewer",
                    defaultValue: "all",
                    testId: "suggestion-portfolio-reviewer",
                    options: [
                      { value: "all", label: "All" },
                      { value: "mine", label: "Assigned to me" },
                      { value: "unassigned", label: "Unassigned" },
                    ],
                  },
                ]
              : []),
            {
              type: "select",
              name: "sort",
              label: "Sort",
              defaultValue: DEFAULT_SORT,
              testId: "suggestion-portfolio-sort",
              options: [
                { value: "newest", label: "Newest first" },
                { value: "oldest", label: "Oldest first" },
                { value: "updated", label: "Recently updated" },
                { value: "title_asc", label: "Title A–Z" },
              ],
            },
            {
              type: "select",
              name: "pageSize",
              label: "Page size",
              defaultValue: String(DEFAULT_PAGE_SIZE),
              testId: "suggestion-portfolio-page-size",
              options: ALLOWED_PAGE_SIZES.map((size) => ({
                value: String(size),
                label: String(size),
              })),
            },
          ]}
        />
      </CardHeader>

      <CardContent className="pt-4">
        {items.length === 0 ? (
          <div
            className="rounded-lg border border-dashed border-border px-4 py-10 text-center"
            role="status"
            data-testid="suggestion-portfolio-empty-state"
          >
            <p className="text-sm font-medium">
              {filteredEmpty
                ? "No suggestions match these filters."
                : siteName
                  ? `No suggestions for ${siteName} yet.`
                  : "No suggestions have been submitted yet."}
            </p>
            {canSwitchToAllSites ? (
              <PortfolioShowAllSitesButton testId="suggestions-show-all-sites" />
            ) : null}
            {filteredEmpty ? (
              <SuggestionPortfolioClearFiltersControl
                className="mt-4 min-h-11"
                testId="suggestion-portfolio-empty-clear-filters"
              />
            ) : null}
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[720px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-border text-xs tracking-wide text-muted-foreground uppercase">
                    <th scope="col" className="px-3 py-2 font-medium">
                      Reference
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Suggestion
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Programme / Category
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Origin unit
                    </th>
                    {showReviewerWorkflow ? (
                      <th scope="col" className="px-3 py-2 font-medium">
                        Reviewer
                      </th>
                    ) : null}
                    <th scope="col" className="px-3 py-2 font-medium">
                      Status
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Submitted
                    </th>
                    {showReviewerWorkflow ? (
                      <th scope="col" className="px-3 py-2 font-medium">
                        Review
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <PortfolioTableRow
                      key={item.id}
                      item={item}
                      showReviewerWorkflow={showReviewerWorkflow}
                    />
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col gap-3 md:hidden">
              {items.map((item) => (
                <PortfolioMobileCard
                  key={item.id}
                  item={item}
                  showReviewerWorkflow={showReviewerWorkflow}
                />
              ))}
            </div>

            <PaginationControls
              filters={filters}
              totalCount={totalCount}
              page={page}
              pageSize={pageSize}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}
