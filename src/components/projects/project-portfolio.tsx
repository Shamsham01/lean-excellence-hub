"use client";

import { FolderKanban } from "lucide-react";

import { EmptyState } from "@/components/platform/empty-state";
import { MetricCard } from "@/components/platform/metric-card";
import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { AppLink } from "@/components/ui/app-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PortfolioFilterBar } from "@/components/ui/portfolio-filter-bar";
import { computePortfolioMetrics } from "@/lib/projects/portfolio-metrics";
import {
  portfolioFilterStatuses,
  projectPriorityLabel,
  projectStatusBadgeVariant,
  projectStatusLabel,
} from "@/lib/projects/status";
import type {
  ProjectPortfolioItem,
  ProjectPortfolioMetrics,
} from "@/lib/projects/types";

type ProjectPortfolioProps = {
  activeSiteName?: string | undefined;
  showScope?: boolean;
  canSwitchToAllSites?: boolean;
  items: ProjectPortfolioItem[];
  totalCount: number;
  metrics: ProjectPortfolioMetrics;
  statusFilter: string | null;
  searchFilter: string | null;
  canManage: boolean;
};

export function ProjectPortfolio({
  activeSiteName,
  showScope,
  canSwitchToAllSites,
  items,
  totalCount,
  metrics,
  statusFilter,
  searchFilter,
  canManage,
}: ProjectPortfolioProps) {
  const hasFilters = Boolean(statusFilter || searchFilter);
  const computed = computePortfolioMetrics(
    items,
    metrics.openActions,
    metrics.meetingTarget,
  );

  return (
    <div className="flex flex-col gap-6">
      {showScope ? (
        <p
          className="text-sm text-muted-foreground"
          aria-live="polite"
          data-testid="projects-site-scope"
        >
          Showing: {activeSiteName ?? "All sites"}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <MetricCard label="Active" value={computed.active} />
        <MetricCard label="On hold" value={computed.onHold} />
        <MetricCard label="Overdue" value={computed.overdue} />
        <MetricCard label="Completed YTD" value={computed.completedYtd} />
        <MetricCard label="Meeting target" value={computed.meetingTarget} />
        <MetricCard label="Open actions" value={computed.openActions} />
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-4 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <CardTitle>Project portfolio</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {totalCount} projects
            </p>
          </div>
          <PortfolioFilterBar
            action="/platform/projects"
            values={{ status: statusFilter, search: searchFilter }}
            queryOrder={["status", "search"]}
            fields={[
              {
                type: "search",
                name: "search",
                placeholder: "Number or title",
              },
              {
                type: "select",
                name: "status",
                label: "Status",
                emptyLabel: "All statuses",
                options: portfolioFilterStatuses().map((status) => ({
                  value: status,
                  label: projectStatusLabel(status),
                })),
              },
            ]}
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-2 pt-4">
          {items.length === 0 && !hasFilters ? (
            <EmptyState
              testId="project-portfolio-empty-state"
              className="border-0 shadow-none"
              icon={<FolderKanban className="size-5" />}
              title={
                activeSiteName
                  ? `No improvement projects for ${activeSiteName} yet`
                  : "No improvement projects yet"
              }
              description={
                canManage
                  ? "Start the first improvement project to track its charter, stages, actions and benefits in one place."
                  : "Improvement projects will appear here once your team starts them."
              }
              action={
                canManage || canSwitchToAllSites ? (
                  <div className="flex flex-col items-center gap-2">
                    {canManage ? (
                      <Button asChild>
                        <AppLink href="/platform/projects/new">
                          New project
                        </AppLink>
                      </Button>
                    ) : null}
                    {canSwitchToAllSites ? (
                      <PortfolioShowAllSitesButton testId="projects-show-all-sites" />
                    ) : null}
                  </div>
                ) : undefined
              }
            />
          ) : items.length === 0 ? (
            <div
              role="status"
              className="rounded-lg border border-dashed border-border px-4 py-10 text-center"
              data-testid="project-portfolio-empty-state"
            >
              <p className="text-sm font-medium">
                {activeSiteName
                  ? `No projects for ${activeSiteName} match your filters`
                  : "No projects match your filters"}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                Adjust search or status, or create a new improvement project.
              </p>
              {canManage ? (
                <Button size="sm" className="mt-4" asChild>
                  <AppLink href="/platform/projects/new">New project</AppLink>
                </Button>
              ) : null}
              {canSwitchToAllSites ? (
                <PortfolioShowAllSitesButton testId="projects-show-all-sites" />
              ) : null}
            </div>
          ) : (
            items.map((item) => (
              <AppLink
                key={item.id}
                href={`/platform/projects/${item.id}`}
                className="flex flex-col gap-3 rounded-lg border border-border px-4 py-3 transition-colors hover:bg-muted/40 sm:flex-row sm:items-center sm:justify-between"
                data-testid={`project-portfolio-item-${item.id}`}
              >
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {item.project_number} · {item.title}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {item.planned_start_date
                      ? `Planned ${item.planned_start_date}`
                      : "No planned dates"}
                    {item.planned_end_date ? ` – ${item.planned_end_date}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Badge variant={projectStatusBadgeVariant(item.status)}>
                    {projectStatusLabel(item.status)}
                  </Badge>
                  <Badge variant="outline">
                    {projectPriorityLabel(item.priority)}
                  </Badge>
                </div>
              </AppLink>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
