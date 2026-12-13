import {
  narrowToActiveSite,
  resolveActiveSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { GembaActiveWalkList } from "@/components/gemba/active-walk-list";
import { PageHeader } from "@/components/platform/page-header";
import { ModuleReadError } from "@/components/workplace/module-read-error";
import { AppLink } from "@/components/ui/app-link";
import { PortfolioFilterBar } from "@/components/ui/portfolio-filter-bar";
import {
  buildSnapshotSearchFilter,
  parseAuditHistorySearch,
} from "@/lib/filters/audit-history-filters";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  GEMBA_ACTIVE_WALK_LIVE_SELECT,
  mapActiveWalkRow,
} from "@/modules/operational/gemba-active-walks";
import { formatGembaWalkStatus } from "@/modules/operational/gemba-display";
import { GEMBA_PERMISSIONS } from "@/modules/operational/permissions";
import { loadWorkplaceModuleView } from "@/modules/workplace/access";
import { createServerSupabaseClient } from "@/platform/supabase/server";

export default async function GembaHistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const workplaceView = await loadWorkplaceModuleView({
    readPermission: GEMBA_PERMISSIONS.read,
    module: "gemba",
    title: "Gemba",
    denyWithoutAccess: false,
  });
  if (workplaceView) return workplaceView;

  const [supabase, { context }, params] = await Promise.all([
    createServerSupabaseClient(),
    loadActiveSiteContext(),
    searchParams,
  ]);
  const search = parseAuditHistorySearch(params);
  const scope = await resolveActiveSiteScope(supabase, context);
  const siteName = context.sites.find(
    (site) => site.id === context.activeSiteId,
  )?.name;
  const showAll = context.mode === "site" && !context.locked;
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
  let walksQuery = supabase
    .from("gemba_walks")
    .select(
      "id, definition_name_snapshot, unit_name_snapshot, completed_at, summary_notes, status",
    )
    .eq("status", "completed");
  if (search) {
    walksQuery = walksQuery.or(
      buildSnapshotSearchFilter(search, [
        "definition_name_snapshot",
        "unit_name_snapshot",
      ]),
    );
  }
  const { data: walks, error: walksError } = await narrowToActiveSite(
    walksQuery,
    scope,
  )
    .order("completed_at", { ascending: false })
    .limit(50);

  if (walksError || activeWalkError) {
    return (
      <ModuleReadError
        title="Gemba history"
        description="Resume in-progress walks and review completed walks."
        showSharedRecords={context.mode !== "site"}
        message="Walk history could not be loaded. Refresh the page and try again."
        module="gemba"
      />
    );
  }

  return (
    <div className="flex flex-col gap-8" data-testid="gemba-history-page">
      <PageHeader title="Gemba history" />
      <p
        className="text-sm text-muted-foreground"
        aria-live="polite"
        data-testid="gemba-site-scope"
      >
        Showing: {siteName ?? "All sites"}
      </p>
      <Card>
        <CardHeader>
          <CardTitle>Walks in progress</CardTitle>
        </CardHeader>
        <CardContent>
          <GembaActiveWalkList
            walks={activeWalks ?? []}
            emptyMessage="No walks in progress in your current scope."
            listTestId="gemba-history-active-walk-list"
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="flex flex-col gap-4 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
          <CardTitle>Completed walks</CardTitle>
          <PortfolioFilterBar
            action="/platform/gemba/history"
            values={{ search }}
            testId="gemba-history-filters"
            fields={[
              {
                type: "search",
                name: "search",
                placeholder: "Walk or area",
                testId: "gemba-history-filters-search",
              },
            ]}
          />
        </CardHeader>
        <CardContent
          className="flex flex-col gap-2 py-6"
          data-testid="gemba-history-completed-list"
        >
          {walks?.length ? (
            walks.map((walk) => (
              <AppLink
                key={walk.id}
                href={`/platform/gemba/walks/${walk.id}`}
                className="rounded-md border border-border px-4 py-3 hover:bg-surface"
                data-testid={`gemba-history-link-${walk.id}`}
              >
                <p className="font-medium">{walk.definition_name_snapshot}</p>
                <p className="text-sm text-muted-foreground">
                  {walk.unit_name_snapshot}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Badge variant="success">
                    {formatGembaWalkStatus(walk.status)}
                  </Badge>
                  {walk.completed_at ? (
                    <span className="text-xs text-muted-foreground">
                      {new Date(walk.completed_at).toLocaleDateString("en-GB")}
                    </span>
                  ) : null}
                </div>
              </AppLink>
            ))
          ) : (
            <div
              className="space-y-1"
              role="status"
              data-testid="gemba-history-site-empty"
            >
              <p className="text-sm text-muted-foreground">
                {search
                  ? "No completed walks match your search."
                  : siteName
                    ? `No completed walks for ${siteName} yet.`
                    : "No completed walks are available with your access."}
              </p>
              {showAll ? <PortfolioShowAllSitesButton /> : null}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
