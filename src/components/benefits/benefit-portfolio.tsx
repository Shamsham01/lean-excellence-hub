"use client";

import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { MetricCard } from "@/components/platform/metric-card";
import { AppLink } from "@/components/ui/app-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PortfolioFilterBar } from "@/components/ui/portfolio-filter-bar";
import {
  benefitClassLabel,
  classificationSummary,
  classificationBadgeVariant,
} from "@/lib/benefits/classification";
import {
  formatBenefitCurrencyAmount,
  formatMeasureValue,
} from "@/lib/benefits/forecast";
import {
  benefitStatusBadgeVariant,
  benefitStatusLabel,
  portfolioFilterStatuses,
} from "@/lib/benefits/status";
import type {
  BenefitPortfolioItem,
  BenefitsOverview,
} from "@/lib/benefits/types";

type BenefitPortfolioProps = {
  items: BenefitPortfolioItem[];
  totalCount: number;
  overview: BenefitsOverview | null;
  statusFilter: string | null;
  searchFilter: string | null;
  benefitClassFilter: string | null;
  canCreate: boolean;
  siteName?: string | undefined;
  canSwitchToAllSites?: boolean;
  page?: number;
  pageSize?: number;
  range?: string | undefined;
};

export function BenefitPortfolio({
  items,
  totalCount,
  overview,
  statusFilter,
  searchFilter,
  benefitClassFilter,
  canCreate,
  siteName,
  canSwitchToAllSites,
  page = 1,
  pageSize = 25,
  range,
}: BenefitPortfolioProps) {
  const pipeline = overview?.status_pipeline ?? {};
  const awaitingValidation = overview?.awaiting_validation ?? {
    benefits: 0,
    realisation_entries: 0,
  };
  const financialYtd =
    overview?.financial_by_type?.reduce(
      (sum, row) => sum + Number(row.validated_realised_ytd ?? 0),
      0,
    ) ?? 0;
  const financialForecast =
    overview?.financial_by_type?.reduce(
      (sum, row) => sum + Number(row.approved_forecast_total ?? 0),
      0,
    ) ?? 0;

  function pageHref(targetPage: number) {
    const params = new URLSearchParams({ page: String(targetPage) });
    if (statusFilter) params.set("status", statusFilter);
    if (searchFilter) params.set("search", searchFilter);
    if (benefitClassFilter) params.set("benefit_class", benefitClassFilter);
    if (range) params.set("range", range);
    return `/platform/benefits?${params}`;
  }

  return (
    <div className="flex flex-col gap-6" data-testid="benefit-portfolio">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <MetricCard label="Realising" value={pipeline.realising ?? 0} />
        <MetricCard label="Approved" value={pipeline.approved ?? 0} />
        <MetricCard label="Submitted" value={pipeline.submitted ?? 0} />
        <MetricCard
          label="Awaiting validation"
          value={
            awaitingValidation.benefits + awaitingValidation.realisation_entries
          }
          hint={`${awaitingValidation.benefits} benefits · ${awaitingValidation.realisation_entries} entries`}
        />
        <MetricCard
          label="Validated YTD"
          value={formatBenefitCurrencyAmount(financialYtd, null)}
          hint="Financial portfolio (allocated)"
        />
        <MetricCard
          label="Approved forecast"
          value={formatBenefitCurrencyAmount(financialForecast, null)}
          hint={`${overview?.non_financial?.realising_or_realised ?? 0} non-financial active`}
        />
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-4 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <CardTitle>Benefit portfolio</CardTitle>
            <p
              className="mt-1 text-sm text-muted-foreground"
              data-testid="benefit-portfolio-total-count"
            >
              {totalCount} benefits
            </p>
          </div>
          <PortfolioFilterBar
            action="/platform/benefits"
            values={{
              status: statusFilter,
              search: searchFilter,
              benefit_class: benefitClassFilter,
            }}
            preserve={{ range }}
            queryOrder={["status", "search", "benefit_class"]}
            fields={[
              {
                type: "search",
                name: "search",
                placeholder: "Number or title",
                testId: "benefit-portfolio-search",
              },
              {
                type: "select",
                name: "status",
                label: "Status",
                emptyLabel: "All statuses",
                testId: "benefit-portfolio-status",
                options: portfolioFilterStatuses().map((status) => ({
                  value: status,
                  label: benefitStatusLabel(status),
                })),
              },
              {
                type: "select",
                name: "benefit_class",
                label: "Class",
                emptyLabel: "All classes",
                options: (["financial", "non_financial"] as const).map(
                  (value) => ({ value, label: benefitClassLabel(value) }),
                ),
              },
            ]}
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-2 pt-4">
          {items.length === 0 ? (
            <div
              className="rounded-lg border border-dashed border-border px-4 py-10 text-center"
              role="status"
              data-testid="benefit-portfolio-empty-state"
            >
              <p className="text-sm font-medium">
                {siteName && totalCount === 0
                  ? `No benefits for ${siteName} match your filters`
                  : "No benefits match your filters"}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                Adjust search or filters, or register a new improvement benefit.
              </p>
              {canSwitchToAllSites ? (
                <PortfolioShowAllSitesButton testId="benefits-show-all-sites" />
              ) : null}
              {canCreate ? (
                <Button size="sm" className="mt-4" asChild>
                  <AppLink href="/platform/benefits/new">New benefit</AppLink>
                </Button>
              ) : null}
            </div>
          ) : (
            items.map((item) => (
              <AppLink
                key={item.id}
                href={`/platform/benefits/${item.id}`}
                className="flex flex-col gap-2 rounded-lg border border-border px-4 py-3 transition-colors hover:bg-muted/40 sm:flex-row sm:items-center sm:justify-between"
                data-testid={`benefit-portfolio-item-${item.id}`}
              >
                <div className="min-w-0">
                  <p className="font-medium">
                    {item.benefit_number ? `${item.benefit_number} · ` : ""}
                    {item.title}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {classificationSummary(
                      item.benefit_class,
                      item.financial_type,
                      item.non_financial_type,
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={classificationBadgeVariant(item.benefit_class)}
                  >
                    {benefitClassLabel(item.benefit_class)}
                  </Badge>
                  <Badge variant={benefitStatusBadgeVariant(item.status)}>
                    {benefitStatusLabel(item.status)}
                  </Badge>
                  {item.benefit_class === "financial" ? (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      Forecast{" "}
                      {formatBenefitCurrencyAmount(
                        item.forecast_total_amount,
                        item.reporting_currency_snapshot,
                      )}
                      · Validated{" "}
                      {formatBenefitCurrencyAmount(
                        item.validated_realised_total,
                        item.reporting_currency_snapshot,
                      )}
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      Target{" "}
                      {formatMeasureValue(item.forecast_total_amount, null)}
                    </span>
                  )}
                </div>
              </AppLink>
            ))
          )}
          {page > 1 || page * pageSize < totalCount ? (
            <nav
              aria-label="Benefit portfolio pages"
              className="flex gap-2 text-sm"
            >
              {page > 1 ? (
                <AppLink href={pageHref(page - 1)}>Previous page</AppLink>
              ) : null}
              {page * pageSize < totalCount ? (
                <AppLink href={pageHref(page + 1)}>Next page</AppLink>
              ) : null}
            </nav>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
