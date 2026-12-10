import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { AppLink } from "@/components/ui/app-link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  ALLOWED_PAGE_SIZES,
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
  variant,
  className,
}: {
  testId?: string;
  variant: "ghost" | "outline";
  className?: string;
}) {
  return (
    <Button variant={variant} size="sm" className={className} asChild>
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
          {filtersActive ? (
            <SuggestionPortfolioClearFiltersControl
              variant="ghost"
              className="min-h-11 self-start sm:self-auto"
              testId="suggestion-portfolio-clear-filters"
            />
          ) : null}
        </div>

        <form
          method="get"
          action="/platform/suggestions"
          className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6"
        >
          <label className="flex min-w-0 flex-col gap-1 text-sm sm:col-span-2 xl:col-span-3 2xl:col-span-2">
            <span className="text-muted-foreground">Search</span>
            <Input
              name="q"
              defaultValue={filters.q ?? ""}
              placeholder="ID or title"
              className="min-h-11"
              data-testid="suggestion-portfolio-search"
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Status</span>
            <select
              name="status"
              defaultValue={filters.status ?? ""}
              className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
              data-testid="suggestion-portfolio-status"
            >
              <option value="">All statuses</option>
              <option value={SUGGESTION_AWAITING_REVIEW_FILTER}>
                Awaiting review
              </option>
              {portfolioFilterStatuses().map((status) => (
                <option key={status} value={status}>
                  {suggestionStatusLabel(status)}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Programme</span>
            <select
              name="programme"
              defaultValue={filters.programme ?? ""}
              className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
              data-testid="suggestion-portfolio-programme"
            >
              <option value="">All programmes</option>
              {filterOptions.programmes.map((programme) => (
                <option key={programme.id} value={programme.id}>
                  {programme.name}
                  {programme.status === "deactivated" ? " (inactive)" : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Category</span>
            <select
              name="category"
              defaultValue={filters.category ?? ""}
              className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
              data-testid="suggestion-portfolio-category"
            >
              <option value="">All categories</option>
              {filterOptions.categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                  {category.status === "deactivated" ? " (inactive)" : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Origin unit</span>
            <select
              name="unit"
              defaultValue={filters.originUnit ?? ""}
              className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
              data-testid="suggestion-portfolio-origin-unit"
            >
              <option value="">All origin units</option>
              {filterOptions.originUnits.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.name}
                </option>
              ))}
            </select>
          </label>

          {showReviewerWorkflow ? (
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Reviewer</span>
              <select
                name="reviewer"
                defaultValue={filters.reviewer}
                className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
                data-testid="suggestion-portfolio-reviewer"
              >
                <option value="all">All</option>
                <option value="mine">Assigned to me</option>
                <option value="unassigned">Unassigned</option>
              </select>
            </label>
          ) : null}

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Sort</span>
            <select
              name="sort"
              defaultValue={filters.sort}
              className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
              data-testid="suggestion-portfolio-sort"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="updated">Recently updated</option>
              <option value="title_asc">Title A–Z</option>
            </select>
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Page size</span>
            <select
              name="pageSize"
              defaultValue={String(pageSize)}
              className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
              data-testid="suggestion-portfolio-page-size"
            >
              {ALLOWED_PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>

          <div className="flex items-end sm:col-span-2 xl:col-span-1">
            <Button
              type="submit"
              variant="outline"
              className="min-h-11 w-full"
              data-testid="suggestion-portfolio-apply"
            >
              Apply
            </Button>
          </div>
        </form>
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
                variant="outline"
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
