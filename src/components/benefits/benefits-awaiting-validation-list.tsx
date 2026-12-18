import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { AppLink } from "@/components/ui/app-link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { benefitsAwaitingValidationHref } from "@/lib/benefits/awaiting-validation";
import type { AwaitingValidationEntryItem } from "@/lib/benefits/load-awaiting-validation-entries";
import {
  formatBenefitCurrencyAmount,
  formatMeasureValue,
  formatPeriodLabel,
} from "@/lib/benefits/forecast";
import {
  benefitStatusBadgeVariant,
  benefitStatusLabel,
} from "@/lib/benefits/status";
import type { BenefitPortfolioItem } from "@/lib/benefits/types";

type BenefitsAwaitingValidationListProps = {
  benefits: BenefitPortfolioItem[];
  benefitTotalCount: number;
  benefitPage: number;
  benefitPageSize: number;
  entries: AwaitingValidationEntryItem[];
  entryTotalCount: number;
  entryPage: number;
  entryPageSize: number;
  siteName?: string | undefined;
  canSwitchToAllSites?: boolean;
};

function PageLinks({
  label,
  page,
  pageSize,
  totalCount,
  hrefFor,
  testId,
}: {
  label: string;
  page: number;
  pageSize: number;
  totalCount: number;
  hrefFor: (page: number) => string;
  testId: string;
}) {
  if (page <= 1 && page * pageSize >= totalCount) {
    return null;
  }

  return (
    <nav aria-label={label} className="flex gap-3 text-sm" data-testid={testId}>
      {page > 1 ? (
        <AppLink href={hrefFor(page - 1)} className="min-h-11 py-2">
          Previous page
        </AppLink>
      ) : null}
      {page * pageSize < totalCount ? (
        <AppLink href={hrefFor(page + 1)} className="min-h-11 py-2">
          Next page
        </AppLink>
      ) : null}
    </nav>
  );
}

function entryAmount(entry: AwaitingValidationEntryItem): string {
  if (entry.financialAmount != null) {
    return formatBenefitCurrencyAmount(entry.financialAmount, null);
  }
  return formatMeasureValue(entry.measureValue, entry.measureUnit);
}

export function BenefitsAwaitingValidationList({
  benefits,
  benefitTotalCount,
  benefitPage,
  benefitPageSize,
  entries,
  entryTotalCount,
  entryPage,
  entryPageSize,
  siteName,
  canSwitchToAllSites,
}: BenefitsAwaitingValidationListProps) {
  const total = benefitTotalCount + entryTotalCount;
  const empty = total === 0;

  return (
    <section
      className="flex flex-col gap-4"
      aria-labelledby="benefits-awaiting-validation-heading"
      data-testid="benefits-awaiting-validation"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2
            id="benefits-awaiting-validation-heading"
            className="text-base font-semibold text-foreground"
          >
            Awaiting validation
          </h2>
          <p
            className="mt-1 text-sm text-muted-foreground"
            data-testid="benefits-awaiting-validation-summary"
          >
            <span data-testid="benefits-awaiting-validation-total">
              {total}
            </span>{" "}
            in total ·{" "}
            <span data-testid="benefits-awaiting-validation-benefits-count">
              {benefitTotalCount}
            </span>{" "}
            submitted benefits ·{" "}
            <span data-testid="benefits-awaiting-validation-entries-count">
              {entryTotalCount}
            </span>{" "}
            submitted realisation entries
          </p>
        </div>
        <AppLink
          href="/platform/benefits"
          className="min-h-11 text-sm font-medium text-primary hover:underline"
          data-testid="benefits-awaiting-validation-clear"
        >
          View full portfolio
        </AppLink>
      </div>

      {empty ? (
        <div
          className="rounded-lg border border-dashed border-border px-4 py-10 text-center"
          role="status"
          data-testid="benefits-awaiting-validation-empty"
        >
          <p className="text-sm font-medium">
            {siteName
              ? `Nothing is awaiting validation for ${siteName}.`
              : "Nothing is awaiting validation."}
          </p>
          {canSwitchToAllSites ? (
            <PortfolioShowAllSitesButton testId="benefits-awaiting-validation-show-all-sites" />
          ) : null}
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Submitted benefits</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {benefits.length === 0 ? (
                <p className="text-sm text-muted-foreground" role="status">
                  No submitted benefits.
                </p>
              ) : (
                <ul className="flex flex-col gap-2" role="list">
                  {benefits.map((benefit) => (
                    <li key={benefit.id}>
                      <AppLink
                        href={`/platform/benefits/${benefit.id}`}
                        className="flex min-h-11 flex-col gap-2 rounded-lg border border-border px-4 py-3 transition-colors hover:bg-muted/40 sm:flex-row sm:items-center sm:justify-between"
                        data-testid={`benefit-awaiting-validation-item-${benefit.id}`}
                      >
                        <span className="min-w-0 font-medium">
                          {benefit.benefit_number
                            ? `${benefit.benefit_number} · `
                            : ""}
                          {benefit.title}
                        </span>
                        <Badge
                          variant={benefitStatusBadgeVariant(benefit.status)}
                        >
                          {benefitStatusLabel(benefit.status)}
                        </Badge>
                      </AppLink>
                    </li>
                  ))}
                </ul>
              )}
              <PageLinks
                label="Submitted benefit pages"
                page={benefitPage}
                pageSize={benefitPageSize}
                totalCount={benefitTotalCount}
                testId="benefits-awaiting-validation-benefit-pages"
                hrefFor={(page) =>
                  benefitsAwaitingValidationHref({
                    page,
                    entriesPage: entryPage,
                  })
                }
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Submitted realisation entries</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {entries.length === 0 ? (
                <p className="text-sm text-muted-foreground" role="status">
                  No submitted realisation entries.
                </p>
              ) : (
                <ul className="flex flex-col gap-2" role="list">
                  {entries.map((entry) => {
                    const title = entry.benefitNumber
                      ? `${entry.benefitNumber} · ${entry.benefitTitle}`
                      : entry.benefitTitle;
                    return (
                      <li
                        key={entry.id}
                        className="flex flex-col gap-2 rounded-lg border border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                        data-testid={`benefit-awaiting-validation-entry-${entry.id}`}
                      >
                        <div className="min-w-0">
                          <p className="font-medium">{title}</p>
                          <p className="text-sm text-muted-foreground">
                            {formatPeriodLabel(
                              entry.periodStart,
                              entry.periodEnd,
                            )}
                          </p>
                          <p className="text-sm text-muted-foreground tabular-nums">
                            {entryAmount(entry)}
                          </p>
                        </div>
                        <AppLink
                          href={`/platform/benefits/${entry.benefitId}`}
                          className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline"
                          aria-label={`Open benefit ${title}`}
                          data-testid={`benefit-awaiting-validation-entry-open-${entry.id}`}
                        >
                          Open benefit
                        </AppLink>
                      </li>
                    );
                  })}
                </ul>
              )}
              <PageLinks
                label="Submitted realisation entry pages"
                page={entryPage}
                pageSize={entryPageSize}
                totalCount={entryTotalCount}
                testId="benefits-awaiting-validation-entry-pages"
                hrefFor={(entriesPage) =>
                  benefitsAwaitingValidationHref({
                    page: benefitPage,
                    entriesPage,
                  })
                }
              />
            </CardContent>
          </Card>
        </div>
      )}
    </section>
  );
}
