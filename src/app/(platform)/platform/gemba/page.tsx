import {
  narrowToActiveSite,
  resolveActiveSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { GembaActiveWalkList } from "@/components/gemba/active-walk-list";
import { EmptyState } from "@/components/platform/empty-state";
import { OperationalCatalogTable } from "@/components/operational/operational-catalog-table";
import { ModulePageInsightsDeferred } from "@/components/platform/module-page-insights-deferred";
import { loadGembaOverviewStartablePresentation } from "@/lib/operational/overview-catalog-rows";
import { PageHeader } from "@/components/platform/page-header";
import { parseAnalyticsRangeDays } from "@/modules/platform-analytics/date-range";
import { buildAnalyticsDateRangeForOrganisation } from "@/modules/platform-analytics/date-range.server";
import { ModuleReadError } from "@/components/workplace/module-read-error";
import { WorkplaceSharedRecords } from "@/components/workplace/workplace-shared-records";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  GEMBA_ACTIVE_WALK_LIVE_SELECT,
  mapActiveWalkRow,
} from "@/modules/operational/gemba-active-walks";
import { GEMBA_PERMISSIONS } from "@/modules/operational/permissions";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { presentCatalogRead } from "@/modules/workplace/access-decision";
import { loadWorkplaceModuleView } from "@/modules/workplace/access";
import { createServerSupabaseClient } from "@/platform/supabase/server";
import { Footprints } from "lucide-react";

export default async function GembaOverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const workplaceView = await loadWorkplaceModuleView({
    readPermission: GEMBA_PERMISSIONS.read,
    module: "gemba",
    title: "Gemba",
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
    currentMemberHasPermission(GEMBA_PERMISSIONS.definitionsManage),
  ]);

  let topRows;
  let startableCount;
  try {
    ({ topRows, startableCount } =
      await loadGembaOverviewStartablePresentation(supabase));
  } catch {
    return (
      <ModuleReadError
        title="Gemba walks"
        description="Structured walks with observations and follow-up."
        showSharedRecords={context.mode !== "site"}
        message="Gemba definitions could not be loaded. Refresh the page and try again."
        module="gemba"
      />
    );
  }

  const catalog = presentCatalogRead({
    failed: false,
    visibleCount: startableCount,
  });
  const { count: totalCount, error: totalError } = await narrowToActiveSite(
    supabase.from("gemba_walks").select("id", { count: "exact", head: true }),
    scope,
  );

  const { data: activeWalkRows, error: activeWalkError } =
    await narrowToActiveSite(
      supabase
        .from("gemba_walks")
        .select(GEMBA_ACTIVE_WALK_LIVE_SELECT)
        .eq("status", "in_progress"),
      scope,
    )
      .order("started_at", { ascending: false })
      .limit(20);
  const activeWalks = (activeWalkRows ?? []).map(mapActiveWalkRow);
  const operationalSummary = (
    <>
      <p
        className="text-sm text-muted-foreground"
        aria-live="polite"
        data-testid="gemba-site-scope"
      >
        Showing: {siteName ?? "All sites"}
      </p>
      {totalError || activeWalkError ? (
        <p role="alert">
          Walks could not be loaded. Refresh the page and try again.
        </p>
      ) : (
        <>
          <p
            className="text-sm text-muted-foreground"
            data-testid="gemba-operational-count"
          >
            {totalCount ?? 0} walks
          </p>
          {siteName && totalCount === 0 ? (
            <div
              className="space-y-1"
              role="status"
              data-testid="gemba-site-empty"
            >
              <p className="text-sm text-muted-foreground">
                No walks for {siteName} yet.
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
      <div className="flex flex-col gap-8" data-testid="gemba-empty-state">
        <PageHeader title="Gemba walks" />
        {operationalSummary}
        <EmptyState
          title={
            canManage
              ? "No Gemba definitions yet"
              : "No Gemba definitions are available with your access"
          }
          description={
            canManage
              ? "Set up your first Gemba definition to start walks."
              : "Definitions you can open will appear here."
          }
          icon={<Footprints className="size-5" />}
          {...(canManage
            ? {
                actionLabel: "Set up Gemba",
                actionHref: "/platform/gemba/setup",
              }
            : {})}
        />
        {context.mode !== "site" ? (
          <WorkplaceSharedRecords module="gemba" />
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8" data-testid="gemba-overview-page">
      <PageHeader
        title="Gemba walks"
        actions={
          <>
            {canManage ? (
              <Button size="sm" asChild>
                <AppLink
                  href="/platform/gemba/setup"
                  data-testid="gemba-new-definition"
                >
                  New definition
                </AppLink>
              </Button>
            ) : null}
            <Button variant="outline" size="sm" asChild>
              <AppLink
                href="/platform/schedule"
                data-testid="gemba-upcoming-link"
              >
                Upcoming
              </AppLink>
            </Button>
          </>
        }
      />
      {operationalSummary}

      <Card>
        <CardHeader>
          <CardTitle>Walks in progress</CardTitle>
        </CardHeader>
        <CardContent>
          <GembaActiveWalkList walks={activeWalks ?? []} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>Definitions</CardTitle>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild>
              <AppLink href="/platform/gemba/definitions">
                All definitions
              </AppLink>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <AppLink href="/platform/gemba/history">History</AppLink>
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <OperationalCatalogTable
            rows={topRows}
            nameColumnLabel="Definition"
            actionColumnLabel="Action"
            testId="gemba-definition-list"
          />
        </CardContent>
      </Card>
      <ModulePageInsightsDeferred
        key={context.activeSiteId ?? context.mode}
        module="gemba"
        rangeDays={analyticsRange.days}
        testId="gemba-analytics"
      />
      {context.mode !== "site" ? (
        <WorkplaceSharedRecords module="gemba" />
      ) : null}
    </div>
  );
}
