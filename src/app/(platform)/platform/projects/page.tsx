import { Suspense } from "react";

import { ProjectsPortfolioBody } from "@/app/(platform)/platform/projects/projects-portfolio-body";
import { ProjectsPortfolioSkeleton } from "@/app/(platform)/platform/projects/projects-portfolio-skeleton";
import { ModulePageInsightsDeferred } from "@/components/platform/module-page-insights-deferred";
import { WorkplaceSharedRecords } from "@/components/workplace/workplace-shared-records";
import { PageHeader } from "@/components/platform/page-header";
import { ModulePortfolioNewLink } from "@/components/billing/module-portfolio-actions";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { PROJECTS_PERMISSIONS } from "@/modules/operational/permissions";
import { parseAnalyticsRangeDays } from "@/modules/platform-analytics/date-range";
import { PROJECTS_TREND_DESCRIPTION } from "@/modules/platform-analytics/projects";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { loadWorkplaceModuleView } from "@/modules/workplace/access";

export default async function ProjectsPortfolioPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; search?: string; range?: string }>;
}) {
  const params = await searchParams;
  const workplaceView = await loadWorkplaceModuleView({
    readPermission: PROJECTS_PERMISSIONS.read,
    module: "projects",
    title: "Projects",
    denyWithoutAccess: false,
    baselineOpensModule: true,
  });
  if (workplaceView) return workplaceView;

  const [canManage, { context }] = await Promise.all([
    currentMemberHasPermission("projects.manage"),
    loadActiveSiteContext(),
  ]);
  const activeSite =
    context.mode === "site"
      ? context.sites.find(({ id }) => id === context.activeSiteId)
      : undefined;

  return (
    <div className="flex flex-col gap-8" data-testid="projects-portfolio">
      <PageHeader
        title="Projects"
        actions={
          <div className="flex gap-2">
            {canManage ? (
              <ModulePortfolioNewLink
                href="/platform/projects/new"
                testId="projects-new-link"
              >
                New project
              </ModulePortfolioNewLink>
            ) : null}
            <Button size="sm" variant="outline" asChild>
              <AppLink
                href="/platform/projects/methodologies"
                data-testid="projects-methodologies-link"
              >
                Methodologies
              </AppLink>
            </Button>
          </div>
        }
      />
      <Suspense fallback={<ProjectsPortfolioSkeleton />}>
        <ProjectsPortfolioBody
          searchParams={{
            status: params.status,
            search: params.search,
          }}
          canManage={canManage}
        />
      </Suspense>
      <ModulePageInsightsDeferred
        key={activeSite?.id ?? "all"}
        module="projects"
        rangeDays={parseAnalyticsRangeDays(params.range)}
        testId="projects-analytics"
        trendVariant="monthly-bar"
        trendDescription={PROJECTS_TREND_DESCRIPTION}
      />
      {!activeSite ? (
        <WorkplaceSharedRecords module="projects" title="Projects" />
      ) : null}
    </div>
  );
}
