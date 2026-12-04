"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { setActiveSiteContext } from "@/app/(platform)/site-context/actions";

import { MetricCard } from "@/components/platform/metric-card";
import { AppLink } from "@/components/ui/app-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { problemSolvingPortfolioHref } from "@/lib/problem-solving/portfolio-scope";
import {
  portfolioFilterStatuses,
  problemSolvingStatusBadgeVariant,
  problemSolvingStatusLabel,
  severityLabel,
  SEVERITIES,
} from "@/lib/problem-solving/status";
import type {
  ProblemSolvingOverview,
  ProblemSolvingPortfolioItem,
} from "@/lib/problem-solving/types";

import { ALL_SITES_COOKIE_VALUE } from "@/modules/organisation/site-context";

type CasePortfolioProps = {
  items: ProblemSolvingPortfolioItem[];
  totalCount: number;
  overview: ProblemSolvingOverview | null;
  statusFilter: string | null;
  searchFilter: string | null;
  severityFilter: string | null;
  canCreate: boolean;
  page: number;
  pageSize: number;
  range: string | null;
  siteName: string | null;
  showScope: boolean;
  canSwitchToAllSites: boolean;
};

export function CasePortfolio({
  items,
  totalCount,
  overview,
  statusFilter,
  searchFilter,
  severityFilter,
  canCreate,
  page,
  pageSize,
  range,
  siteName,
  showScope,
  canSwitchToAllSites,
}: CasePortfolioProps) {
  const router = useRouter();

  const [switching, startSwitch] = useTransition();
  const pipeline = overview?.status_pipeline ?? {};
  const severity = overview?.severity_breakdown ?? {};
  const pageCount = Math.ceil(totalCount / pageSize);
  const filters = {
    status: statusFilter ?? "",
    search: searchFilter ?? "",
    severity: severityFilter ?? "",
    range: range ?? "",
  };
  const filtered = Boolean(statusFilter || searchFilter || severityFilter);

  function applyFilters(formData: FormData) {
    router.push(
      problemSolvingPortfolioHref({
        status: formData.get("status")?.toString() ?? "",
        search: formData.get("search")?.toString() ?? "",
        severity: formData.get("severity")?.toString() ?? "",
        range: filters.range,
      }),
    );
  }

  function switchToAllSites() {
    startSwitch(async () => {
      const result = await setActiveSiteContext(ALL_SITES_COOKIE_VALUE);
      if (result.ok) router.refresh();
    });
  }

  return (
    <div
      className="flex flex-col gap-6"
      data-testid="problem-solving-portfolio"
    >
      {showScope ? (
        <p
          className="text-sm text-muted-foreground"
          data-testid="problem-solving-site-scope"
          aria-live="polite"
        >
          Showing: {siteName ?? "All sites"}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <MetricCard label="Active" value={pipeline.active ?? 0} />
        <MetricCard label="Draft" value={pipeline.draft ?? 0} />
        <MetricCard label="Closed" value={pipeline.closed ?? 0} />
        <MetricCard
          label="Verified causes"
          value={
            overview?.verified_cause_count ??
            overview?.cases_with_verified_causes ??
            0
          }
          hint={`${overview?.cases_with_verified_causes ?? 0} cases · ${overview?.active_cases ?? 0} open`}
        />
        <MetricCard
          label="Effective countermeasures"
          value={overview?.cases_with_effective_countermeasures ?? 0}
        />
        <MetricCard
          label="Critical / major"
          value={(severity.critical ?? 0) + (severity.major ?? 0)}
          hint={`${severity.minor ?? 0} minor · ${severity.moderate ?? 0} moderate`}
        />
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-4 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <CardTitle>Case portfolio</CardTitle>
            <p
              className="mt-1 text-sm text-muted-foreground"
              data-testid="problem-solving-total-count"
            >
              {totalCount} {totalCount === 1 ? "case" : "cases"}
            </p>
          </div>
          <form
            key={problemSolvingPortfolioHref(filters)}
            onSubmit={(event) => {
              event.preventDefault();
              applyFilters(new FormData(event.currentTarget));
            }}
            className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:items-end"
          >
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm sm:min-w-[200px]">
              <span className="text-muted-foreground">Search</span>
              <Input
                name="search"
                defaultValue={searchFilter ?? ""}
                placeholder="Number or title"
                className="min-h-11"
                data-testid="problem-solving-portfolio-search"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm sm:w-40">
              <span className="text-muted-foreground">Status</span>
              <select
                name="status"
                defaultValue={statusFilter ?? ""}
                className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
                data-testid="problem-solving-portfolio-status"
              >
                <option value="">All statuses</option>
                {portfolioFilterStatuses().map((status) => (
                  <option key={status} value={status}>
                    {problemSolvingStatusLabel(status)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm sm:w-40">
              <span className="text-muted-foreground">Severity</span>
              <select
                name="severity"
                defaultValue={severityFilter ?? ""}
                className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
                data-testid="problem-solving-portfolio-severity"
              >
                <option value="">All severities</option>
                {SEVERITIES.map((value) => (
                  <option key={value} value={value}>
                    {severityLabel(value)}
                  </option>
                ))}
              </select>
            </label>
            <Button type="submit" variant="outline" className="min-h-11">
              Apply
            </Button>
          </form>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 pt-4">
          {items.length === 0 ? (
            <div
              className="rounded-lg border border-dashed border-border px-4 py-10 text-center"
              role="status"
              data-testid="problem-solving-empty-state"
            >
              {totalCount > 0 ? (
                <>
                  <p className="text-sm font-medium">No cases on this page</p>
                  <AppLink
                    className="text-sm underline"
                    href={problemSolvingPortfolioHref(filters)}
                  >
                    Back to the first page
                  </AppLink>
                </>
              ) : filtered ? (
                <>
                  <p className="text-sm font-medium">
                    No cases match your filters
                  </p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Adjust search or filters
                    {canCreate
                      ? ", or register a new problem solving case."
                      : "."}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium">
                    {siteName
                      ? `No cases for ${siteName} yet`
                      : canCreate
                        ? "No problem-solving cases yet"
                        : "No problem-solving cases are currently available in your scope"}
                  </p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {canCreate
                      ? "Register a new case to start structured root cause analysis."
                      : "Cases shared within your access scope will appear here when they are available."}
                  </p>
                </>
              )}
              {canSwitchToAllSites && totalCount === 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="underline"
                  disabled={switching}
                  onClick={switchToAllSites}
                  data-testid="problem-solving-show-all-sites"
                >
                  Show All sites
                </Button>
              ) : null}
              {canCreate ? (
                <Button size="sm" className="mt-4" asChild>
                  <AppLink
                    href="/platform/problem-solving/new"
                    data-testid="problem-solving-empty-new-link"
                  >
                    New case
                  </AppLink>
                </Button>
              ) : null}
            </div>
          ) : (
            items.map((item) => (
              <AppLink
                key={item.id}
                href={`/platform/problem-solving/${item.id}`}
                className="flex flex-col gap-2 rounded-lg border border-border px-4 py-3 transition-colors hover:bg-muted/40 sm:flex-row sm:items-center sm:justify-between"
                data-testid={`problem-solving-portfolio-item-${item.id}`}
              >
                <div className="min-w-0">
                  <p className="font-medium">
                    {item.case_number ? `${item.case_number} · ` : ""}
                    {item.title}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {severityLabel(item.severity)}
                    {item.verified_hypothesis_count > 0
                      ? ` · ${item.verified_hypothesis_count} verified cause(s)`
                      : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={problemSolvingStatusBadgeVariant(item.status)}
                  >
                    {problemSolvingStatusLabel(item.status)}
                  </Badge>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {item.hypothesis_count} hypotheses ·{" "}
                    {item.countermeasure_count} countermeasures
                    {item.open_action_count > 0
                      ? ` · ${item.open_action_count} open actions`
                      : ""}
                  </span>
                </div>
              </AppLink>
            ))
          )}
          {items.length > 0 && pageCount > 1 ? (
            <nav
              className="flex items-center justify-between gap-2 pt-3 text-sm"
              aria-label="Case portfolio pagination"
            >
              <span>
                Page {page} of {pageCount}
              </span>
              <div className="flex gap-4">
                {page > 1 ? (
                  <AppLink
                    className="underline"
                    href={problemSolvingPortfolioHref(filters, page - 1)}
                  >
                    Previous
                  </AppLink>
                ) : null}
                {page < pageCount ? (
                  <AppLink
                    className="underline"
                    href={problemSolvingPortfolioHref(filters, page + 1)}
                  >
                    Next
                  </AppLink>
                ) : null}
              </div>
            </nav>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
