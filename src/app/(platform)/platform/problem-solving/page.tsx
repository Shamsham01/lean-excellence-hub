import { ModulePageInsightsDeferred } from "@/components/platform/module-page-insights-deferred";
import { CasePortfolio } from "@/components/problem-solving/case-portfolio";
import { WorkplaceSharedRecords } from "@/components/workplace/workplace-shared-records";
import { PageHeader } from "@/components/platform/page-header";
import { parseAnalyticsRangeDays } from "@/modules/platform-analytics/date-range";
import { buildAnalyticsDateRangeForOrganisation } from "@/modules/platform-analytics/date-range.server";
import { ModulePortfolioNewLink } from "@/components/billing/module-portfolio-actions";
import {
  problemSolvingPortfolioFilters,
  readProblemSolvingPortfolioPage,
  PROBLEM_SOLVING_PORTFOLIO_PATH,
} from "@/lib/problem-solving/portfolio-scope";
import { callProblemSolvingRpc } from "@/lib/problem-solving/supabase-untyped";
import type {
  ProblemSolvingListResponse,
  ProblemSolvingOverview,
} from "@/lib/problem-solving/types";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { loadWorkplaceModuleView } from "@/modules/workplace/access";
import { throwPlatformBoundaryError } from "@/platform/observability/platform-boundary";
import { createServerSupabaseClient } from "@/platform/supabase/server";

export default async function ProblemSolvingPortfolioPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
    search?: string;
    severity?: string;
    range?: string;
    page?: string;
  }>;
}) {
  const params = await searchParams;
  const workplaceView = await loadWorkplaceModuleView({
    readPermission: "problem_solving.view",
    module: "problem_solving",
    title: "Problem solving",
    baselineOpensModule: true,
  });
  if (workplaceView) return workplaceView;

  const [supabase, analyticsRange, canCreate, { context }] = await Promise.all([
    createServerSupabaseClient(),
    buildAnalyticsDateRangeForOrganisation(
      parseAnalyticsRangeDays(params.range),
    ),
    currentMemberHasPermission("problem_solving.create"),
    loadActiveSiteContext(),
  ]);

  const filters = problemSolvingPortfolioFilters(context, params);
  const [overview, list] = await Promise.all([
    callProblemSolvingRpc<ProblemSolvingOverview>(
      supabase,
      "get_problem_solving_overview",
      filters,
    ),
    callProblemSolvingRpc<ProblemSolvingListResponse>(
      supabase,
      "get_problem_solving_list",
      {
        ...filters,
        target_page: readProblemSolvingPortfolioPage(params.page),
        target_page_size: 25,
      },
    ),
  ]);

  if (list.error || overview.error || !list.data || !overview.data) {
    throwPlatformBoundaryError({
      category: "request",
      operation: "problem_solving_portfolio",
      route: PROBLEM_SOLVING_PORTFOLIO_PATH,
      supabaseError: list.error ?? overview.error,
    });
  }

  const portfolio = list.data;
  const activeSite = context.sites.find(
    ({ id }) => id === filters.target_site_unit_id,
  );

  return (
    <div
      className="flex flex-col gap-8"
      data-testid="problem-solving-portfolio-page"
    >
      <PageHeader
        title="Problem solving"
        actions={
          canCreate ? (
            <ModulePortfolioNewLink
              href="/platform/problem-solving/new"
              testId="problem-solving-new-link"
            >
              New case
            </ModulePortfolioNewLink>
          ) : null
        }
      />
      <CasePortfolio
        items={portfolio.items}
        totalCount={portfolio.total_count}
        overview={overview.data}
        page={portfolio.page}
        pageSize={portfolio.page_size}
        range={params.range ?? null}
        siteName={activeSite?.name ?? null}
        showScope={context.mode !== "legacy"}
        canSwitchToAllSites={Boolean(activeSite && !context.locked)}
        statusFilter={params.status ?? null}
        searchFilter={params.search ?? null}
        severityFilter={params.severity ?? null}
        canCreate={canCreate}
      />
      <ModulePageInsightsDeferred
        key={activeSite?.id ?? "all"}
        module="problem-solving"
        rangeDays={analyticsRange.days}
        testId="pps-analytics"
        trendVariant="monthly-bar"
      />
      {/* Workplace is a separate sharing projection. Do not mix its unscoped
          records into the concrete-site case portfolio. */}
      {!activeSite ? <WorkplaceSharedRecords module="problem_solving" /> : null}
    </div>
  );
}
