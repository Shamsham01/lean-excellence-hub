import {
  narrowToActiveSite,
  resolveActiveSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { EmptyState } from "@/components/platform/empty-state";
import { OperationalCatalogTable } from "@/components/operational/operational-catalog-table";
import { ModulePageInsightsDeferred } from "@/components/platform/module-page-insights-deferred";
import { loadFiveSOverviewStartablePresentation } from "@/lib/operational/overview-catalog-rows";
import { PageHeader } from "@/components/platform/page-header";
import { parseAnalyticsRangeDays } from "@/modules/platform-analytics/date-range";
import { buildAnalyticsDateRangeForOrganisation } from "@/modules/platform-analytics/date-range.server";
import { ModuleReadError } from "@/components/workplace/module-read-error";
import { WorkplaceSharedRecords } from "@/components/workplace/workplace-shared-records";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FIVE_S_PERMISSIONS } from "@/modules/operational/permissions";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { presentCatalogRead } from "@/modules/workplace/access-decision";
import { loadWorkplaceModuleView } from "@/modules/workplace/access";
import { createServerSupabaseClient } from "@/platform/supabase/server";
import { Sparkles } from "lucide-react";

export default async function FiveSOverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const workplaceView = await loadWorkplaceModuleView({
    readPermission: FIVE_S_PERMISSIONS.read,
    module: "five_s",
    title: "5S",
    denyWithoutAccess: false,
  });
  if (workplaceView) return workplaceView;

  const [supabase, { context }] = await Promise.all([
    createServerSupabaseClient(),
    loadActiveSiteContext(),
  ]);
  const scope = await resolveActiveSiteScope(supabase, context);
  const siteName = context.sites.find(
    (site) => site.id === context.activeSiteId,
  )?.name;
  const showAll = context.mode === "site" && !context.locked;
  const [analyticsRange, canManage] = await Promise.all([
    buildAnalyticsDateRangeForOrganisation(
      parseAnalyticsRangeDays(params.range),
    ),
    currentMemberHasPermission(FIVE_S_PERMISSIONS.standardsManage),
  ]);

  let topRows;
  let startableCount;
  try {
    ({ topRows, startableCount } =
      await loadFiveSOverviewStartablePresentation(supabase));
  } catch {
    return (
      <ModuleReadError
        title="5S Audits"
        description="Digital 5S auditing with scoring, evidence, and accountability."
        showSharedRecords={context.mode !== "site"}
        message="5S standards could not be loaded. Refresh the page and try again."
        module="five_s"
      />
    );
  }

  const catalog = presentCatalogRead({
    failed: false,
    visibleCount: startableCount,
  });

  const { count: totalCount, error: totalError } = await narrowToActiveSite(
    supabase.from("five_s_audits").select("id", { count: "exact", head: true }),
    scope,
  );
  const operationalSummary = (
    <>
      <p
        className="text-sm text-muted-foreground"
        aria-live="polite"
        data-testid="five-s-site-scope"
      >
        Showing: {siteName ?? "All sites"}
      </p>
      {totalError ? (
        <p role="alert">
          Audits could not be loaded. Refresh the page and try again.
        </p>
      ) : (
        <>
          <p
            className="text-sm text-muted-foreground"
            data-testid="five-s-operational-count"
          >
            {totalCount ?? 0} audits
          </p>
          {siteName && totalCount === 0 ? (
            <div
              className="space-y-1"
              role="status"
              data-testid="five-s-site-empty"
            >
              <p className="text-sm text-muted-foreground">
                No audits for {siteName} yet.
              </p>
              {showAll ? <PortfolioShowAllSitesButton /> : null}
            </div>
          ) : null}
        </>
      )}
    </>
  );

  if (catalog === "empty") {
    return (
      <div className="flex flex-col gap-8" data-testid="five-s-empty-state">
        <PageHeader title="5S Audits" />
        {operationalSummary}
        <EmptyState
          title={
            canManage
              ? "No 5S standards yet"
              : "No 5S standards are available with your access"
          }
          description={
            canManage
              ? "Set up your first 5S standard to start auditing."
              : "Standards you can open will appear here."
          }
          icon={<Sparkles className="size-5" />}
          {...(canManage
            ? {
                actionLabel: "Set up 5S",
                actionHref: "/platform/5s/setup",
              }
            : {})}
        />
        {context.mode !== "site" ? (
          <WorkplaceSharedRecords module="five_s" />
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8" data-testid="five-s-overview-page">
      <PageHeader
        title="5S Audits"
        actions={
          <>
            {canManage ? (
              <Button size="sm" asChild>
                <AppLink
                  href="/platform/5s/setup"
                  data-testid="five-s-new-standard"
                >
                  New standard
                </AppLink>
              </Button>
            ) : null}
            <Button variant="outline" size="sm" asChild>
              <AppLink
                href="/platform/schedule"
                data-testid="five-s-upcoming-link"
              >
                Upcoming
              </AppLink>
            </Button>
          </>
        }
      />

      {operationalSummary}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>Standards</CardTitle>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild>
              <AppLink href="/platform/5s/standards">All standards</AppLink>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <AppLink href="/platform/5s/history">History</AppLink>
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <OperationalCatalogTable
            rows={topRows}
            nameColumnLabel="Standard"
            actionColumnLabel="Action"
            testId="five-s-standard-list"
          />
        </CardContent>
      </Card>

      <ModulePageInsightsDeferred
        key={context.activeSiteId ?? context.mode}
        module="five-s"
        rangeDays={analyticsRange.days}
        testId="five-s-analytics"
      />
      {context.mode !== "site" ? (
        <WorkplaceSharedRecords module="five_s" />
      ) : null}
    </div>
  );
}
