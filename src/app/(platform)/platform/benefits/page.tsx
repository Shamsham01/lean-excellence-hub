import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { withActiveSiteRpcArgs } from "@/lib/organisation/portfolio-site-scope";
import { BenefitPortfolio } from "@/components/benefits/benefit-portfolio";
import { BenefitsAwaitingValidationList } from "@/components/benefits/benefits-awaiting-validation-list";
import { ModulePageInsightsDeferred } from "@/components/platform/module-page-insights-deferred";
import { PageHeader } from "@/components/platform/page-header";
import { parseAnalyticsRangeDays } from "@/modules/platform-analytics/date-range";
import { buildAnalyticsDateRangeForOrganisation } from "@/modules/platform-analytics/date-range.server";
import { WorkplaceSharedRecords } from "@/components/workplace/workplace-shared-records";
import { ModulePortfolioNewLink } from "@/components/billing/module-portfolio-actions";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import {
  isBenefitsAwaitingValidationAttention,
  parseAttentionPage,
  submittedBenefitListArgs,
} from "@/lib/benefits/awaiting-validation";
import { loadAwaitingValidationEntries } from "@/lib/benefits/load-awaiting-validation-entries";
import { callBenefitRpc } from "@/lib/benefits/supabase-untyped";
import type {
  BenefitsListResponse,
  BenefitsOverview,
} from "@/lib/benefits/types";
import { BENEFITS_PERMISSIONS } from "@/modules/operational/permissions";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { loadWorkplaceModuleView } from "@/modules/workplace/access";
import { createServerSupabaseClient } from "@/platform/supabase/server";

export default async function BenefitsPortfolioPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
    search?: string;
    benefit_class?: string;
    range?: string;
    page?: string;
    attention?: string;
    entriesPage?: string;
  }>;
}) {
  const params = await searchParams;
  const { context } = await loadActiveSiteContext();
  const activeSite =
    context.mode === "site"
      ? context.sites.find(({ id }) => id === context.activeSiteId)
      : undefined;
  const workplaceView = await loadWorkplaceModuleView({
    readPermission: BENEFITS_PERMISSIONS.read,
    module: "benefits",
    title: "Benefits",
    denyWithoutAccess: false,
    baselineOpensModule: true,
  });
  if (workplaceView) return workplaceView;

  const supabase = await createServerSupabaseClient();
  const analyticsRange = await buildAnalyticsDateRangeForOrganisation(
    parseAnalyticsRangeDays(params.range),
  );
  const canCreate = await currentMemberHasPermission("benefits.create");
  const { data: overviewData } = await callBenefitRpc<BenefitsOverview>(
    supabase,
    "get_benefits_overview",
    withActiveSiteRpcArgs({}, context),
  );

  const awaitingValidation = isBenefitsAwaitingValidationAttention(
    params.attention,
  );
  const benefitPage = parseAttentionPage(params.page);
  const { data: listData } = await callBenefitRpc<BenefitsListResponse>(
    supabase,
    "get_benefits_list",
    withActiveSiteRpcArgs(
      awaitingValidation
        ? submittedBenefitListArgs(benefitPage)
        : {
            target_search: params.search ?? null,
            target_status: params.status ?? null,
            target_benefit_class: params.benefit_class ?? null,
            target_page: benefitPage,
            target_page_size: 25,
          },
      context,
    ),
  );
  const realisationEntries = awaitingValidation
    ? await loadAwaitingValidationEntries(
        supabase,
        context,
        parseAttentionPage(params.entriesPage),
      )
    : null;

  const portfolio = listData ?? {
    items: [],
    total_count: 0,
    page: 1,
    page_size: 25,
  };

  return (
    <div className="flex flex-col gap-8" data-testid="benefits-portfolio-page">
      <PageHeader
        title="Benefits"
        actions={
          <div className="flex gap-2">
            {canCreate ? (
              <ModulePortfolioNewLink
                href="/platform/benefits/new"
                testId="benefits-new-link"
              >
                New benefit
              </ModulePortfolioNewLink>
            ) : null}
            <Button size="sm" variant="outline" asChild>
              <AppLink
                href="/platform/benefits/validation"
                data-testid="benefits-validation-link"
              >
                Validation queue
              </AppLink>
            </Button>
            <Button size="sm" variant="outline" asChild>
              <AppLink
                href="/platform/benefits/categories"
                data-testid="benefits-categories-link"
              >
                Categories
              </AppLink>
            </Button>
          </div>
        }
      />
      {context.mode !== "legacy" ? (
        <p
          data-testid="benefits-site-scope"
          className="text-sm text-muted-foreground"
        >
          Showing: {activeSite?.name ?? "All sites"}
        </p>
      ) : null}
      {realisationEntries ? (
        <BenefitsAwaitingValidationList
          benefits={portfolio.items}
          benefitTotalCount={portfolio.total_count}
          benefitPage={portfolio.page}
          benefitPageSize={portfolio.page_size}
          entries={realisationEntries.items}
          entryTotalCount={realisationEntries.totalCount}
          entryPage={realisationEntries.page}
          entryPageSize={realisationEntries.pageSize}
          siteName={activeSite?.name}
          canSwitchToAllSites={Boolean(activeSite && !context.locked)}
        />
      ) : (
        <BenefitPortfolio
          items={portfolio.items}
          totalCount={portfolio.total_count}
          overview={overviewData}
          siteName={activeSite?.name}
          canSwitchToAllSites={Boolean(activeSite && !context.locked)}
          page={portfolio.page}
          pageSize={portfolio.page_size}
          range={params.range}
          statusFilter={params.status ?? null}
          searchFilter={params.search ?? null}
          benefitClassFilter={params.benefit_class ?? null}
          canCreate={canCreate}
        />
      )}
      {realisationEntries ? null : (
        <>
          <ModulePageInsightsDeferred
            key={activeSite?.id ?? "all"}
            module="benefits"
            rangeDays={analyticsRange.days}
            testId="benefits-analytics"
            donutCenterLabel="Benefits"
            showAgeingTable={false}
          />
          {!activeSite ? <WorkplaceSharedRecords module="benefits" /> : null}
        </>
      )}
    </div>
  );
}
