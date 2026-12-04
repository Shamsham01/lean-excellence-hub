import { EmptyState } from "@/components/platform/empty-state";
import { PageHeader } from "@/components/platform/page-header";
import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  describeRecurrence,
  parseRecurrenceJson,
} from "@/lib/schedule/recurrence";
import { CalendarClock } from "lucide-react";
import {
  narrowToActiveSite,
  resolveActiveSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { SCHEDULE_PERMISSIONS } from "@/modules/operational/permissions";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { createServerSupabaseClient } from "@/platform/supabase/server";

const OCCURRENCES_PAGE_SIZE = 50;
const SCHEDULE_PATH = "/platform/schedule";

function occurrencesPageHref(page: number) {
  return page > 1 ? `${SCHEDULE_PATH}?occurrencePage=${page}` : SCHEDULE_PATH;
}

export default async function ScheduleOverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ occurrencePage?: string | string[] }>;
}) {
  const [supabase, canManage, { context }, { occurrencePage }] =
    await Promise.all([
      createServerSupabaseClient(),
      currentMemberHasPermission(SCHEDULE_PERMISSIONS.manage),
      loadActiveSiteContext(),
      searchParams,
    ]);
  const scope = await resolveActiveSiteScope(supabase, context);
  const activeSite = context.sites.find(
    ({ id }) => id === context.activeSiteId,
  );
  const canSwitchToAllSites = Boolean(activeSite && !context.locked);
  let page =
    typeof occurrencePage === "string" && /^\d+$/.test(occurrencePage)
      ? Math.min(100_000, Math.max(1, Number(occurrencePage)))
      : 1;
  const loadOccurrences = (offset: number) =>
    narrowToActiveSite(
      supabase
        .from("schedule_occurrences")
        .select(
          "id, planned_local_date, lifecycle_status, schedule_definition_id",
          { count: "exact" },
        )
        .eq("lifecycle_status", "open")
        .order("planned_at", { ascending: true })
        .order("id")
        .range(offset, offset + OCCURRENCES_PAGE_SIZE - 1),
      scope,
    );
  let offset = (page - 1) * OCCURRENCES_PAGE_SIZE;
  const [definitionResult, requestedOccurrences] = await Promise.all([
    narrowToActiveSite(
      supabase
        .from("schedule_definitions")
        .select("id, title, status, timezone, recurrence")
        .order("created_at", { ascending: false })
        .limit(50),
      scope,
    ),
    loadOccurrences(offset),
  ]);
  let occurrenceResult = requestedOccurrences;
  // The switcher retains the URL; a page valid at the old site may now be
  // out of range. Fall back to page one, but not to a wider site scope.
  if (
    offset > 0 &&
    (occurrenceResult.status === 416 || occurrenceResult.count === 0)
  ) {
    page = 1;
    offset = 0;
    occurrenceResult = await loadOccurrences(offset);
  }
  if (definitionResult.error || occurrenceResult.error) {
    throw new Error("Schedule records could not be loaded.");
  }
  const definitions = definitionResult.data ?? [];
  const occurrences = occurrenceResult.data ?? [];
  const totalOccurrences = occurrenceResult.count ?? 0;
  const scheduleMap = new Map<string, { title: string; timezone: string }>(
    definitions.map((definition) => [definition.id, definition]),
  );

  // A page of occurrences can refer to a definition outside the definitions
  // panel's latest 50. Look it up using the same site filter and caller RLS.
  const missingScheduleIds = [
    ...new Set(
      occurrences.map(({ schedule_definition_id }) => schedule_definition_id),
    ),
  ].filter((id) => !scheduleMap.has(id));
  if (missingScheduleIds.length > 0) {
    const { data, error } = await narrowToActiveSite(
      supabase
        .from("schedule_definitions")
        .select("id, title, timezone")
        .in("id", missingScheduleIds),
      scope,
    );
    if (error)
      throw new Error("Schedule occurrence details could not be loaded.");
    for (const definition of data ?? [])
      scheduleMap.set(definition.id, definition);
  }

  const rows = [];
  for (const occurrence of occurrences) {
    const schedule = scheduleMap.get(occurrence.schedule_definition_id);
    let effectiveStatus = occurrence.lifecycle_status;
    if (schedule) {
      const { data } = await supabase.rpc("derive_schedule_occurrence_status", {
        target_lifecycle_status: occurrence.lifecycle_status,
        target_planned_local_date: occurrence.planned_local_date,
        target_timezone: schedule.timezone,
      });
      effectiveStatus = data ?? effectiveStatus;
    }
    rows.push({ occurrence, schedule, effectiveStatus });
  }

  return (
    <div className="flex flex-col gap-8" data-testid="schedule-list-page">
      <PageHeader
        title="Schedule"
        actions={
          canManage ? (
            <Button variant="outline" size="sm" asChild className="min-h-11">
              <AppLink
                href="/platform/schedule/new"
                data-testid="schedule-new-link"
              >
                New schedule
              </AppLink>
            </Button>
          ) : null
        }
      />

      {context.mode !== "legacy" ? (
        <p
          className="text-sm text-muted-foreground"
          data-testid="schedule-site-scope"
          aria-live="polite"
        >
          Showing: {activeSite?.name ?? "All sites"}
        </p>
      ) : null}

      <Card>
        <CardContent className="flex flex-col gap-3 py-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">Upcoming occurrences</h2>
            <p
              className="text-sm text-muted-foreground"
              data-testid="schedule-occurrence-count"
              aria-live="polite"
            >
              {totalOccurrences}{" "}
              {totalOccurrences === 1 ? "occurrence" : "occurrences"}
            </p>
          </div>
          {rows.length ? (
            rows.map(({ occurrence, schedule, effectiveStatus }) => (
              <div
                key={occurrence.id}
                data-testid={`schedule-occurrence-row-${occurrence.id}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-4 py-3"
              >
                <div>
                  <p className="font-medium">
                    {schedule?.title ?? "Scheduled activity"}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {occurrence.planned_local_date}
                  </p>
                </div>
                <Badge variant="outline">{effectiveStatus}</Badge>
              </div>
            ))
          ) : totalOccurrences > 0 ? (
            <p className="text-sm text-muted-foreground">
              No occurrences on this page.
            </p>
          ) : activeSite ? (
            <>
              <EmptyState
                title={`No upcoming occurrences for ${activeSite.name}`}
                description="Open schedule occurrences for this site will show up here."
                testId="schedule-occurrence-empty-state"
                icon={<CalendarClock className="size-5 text-primary" />}
              />
              {canSwitchToAllSites ? (
                <PortfolioShowAllSitesButton testId="schedule-show-all-sites" />
              ) : null}
            </>
          ) : canManage ? (
            <EmptyState
              title="No upcoming occurrences"
              description="Create a schedule to plan your first occurrence."
              actionLabel="New schedule"
              actionHref="/platform/schedule/new"
              icon={<CalendarClock className="size-5 text-primary" />}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              No open schedule occurrences.
            </p>
          )}
          {totalOccurrences > 0 &&
          (page > 1 || offset + OCCURRENCES_PAGE_SIZE < totalOccurrences) ? (
            <nav
              aria-label="Schedule occurrence pages"
              className="flex flex-wrap gap-2"
            >
              {page > 1 ? (
                <Button variant="outline" size="sm" asChild>
                  <AppLink
                    href={occurrencesPageHref(rows.length ? page - 1 : 1)}
                    data-testid="schedule-occurrence-prev"
                  >
                    {rows.length ? "Previous" : "First page"}
                  </AppLink>
                </Button>
              ) : null}
              {offset + OCCURRENCES_PAGE_SIZE < totalOccurrences ? (
                <Button variant="outline" size="sm" asChild>
                  <AppLink
                    href={occurrencesPageHref(page + 1)}
                    data-testid="schedule-occurrence-next"
                  >
                    Next
                  </AppLink>
                </Button>
              ) : null}
            </nav>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="flex flex-col gap-3 py-6">
          <h2 className="text-sm font-semibold">Schedule definitions</h2>
          {definitions?.length ? (
            definitions.map((schedule) => {
              const recurrence = parseRecurrenceJson(schedule.recurrence);
              return (
                <AppLink
                  key={schedule.id}
                  href={`/platform/schedule/${schedule.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-4 py-3 hover:bg-surface"
                  data-testid={`schedule-definition-link-${schedule.id}`}
                >
                  <div>
                    <p className="font-medium">{schedule.title}</p>
                    <p className="text-sm text-muted-foreground">
                      {recurrence
                        ? describeRecurrence(recurrence)
                        : "Scheduled"}{" "}
                      · {schedule.timezone}
                    </p>
                  </div>
                  <Badge
                    variant={
                      schedule.status === "active" ? "default" : "outline"
                    }
                  >
                    {schedule.status}
                  </Badge>
                </AppLink>
              );
            })
          ) : activeSite ? (
            <>
              <EmptyState
                title={`No schedules for ${activeSite.name} yet`}
                description="Schedule definitions for this site will show up here."
                testId="schedule-definition-empty-state"
                icon={<CalendarClock className="size-5 text-primary" />}
              />
              {canSwitchToAllSites && totalOccurrences > 0 ? (
                <PortfolioShowAllSitesButton testId="schedule-show-all-sites" />
              ) : null}
            </>
          ) : canManage ? (
            <EmptyState
              title="No schedules yet"
              description="Add a schedule definition to start operational cadence."
              actionLabel="Create first schedule"
              actionHref="/platform/schedule/new"
              icon={<CalendarClock className="size-5 text-primary" />}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              No schedules configured yet.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
