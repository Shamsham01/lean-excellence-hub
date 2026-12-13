import {
  narrowToActiveSite,
  resolveActiveSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { PageHeader } from "@/components/platform/page-header";
import { ModuleReadError } from "@/components/workplace/module-read-error";
import { AppLink } from "@/components/ui/app-link";
import { PortfolioFilterBar } from "@/components/ui/portfolio-filter-bar";
import {
  buildSnapshotSearchFilter,
  parseAuditHistorySearch,
} from "@/lib/filters/audit-history-filters";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { formatFiveSAuditScoreBand } from "@/modules/5s/audit-status";
import { FIVE_S_PERMISSIONS } from "@/modules/operational/permissions";
import { loadWorkplaceModuleView } from "@/modules/workplace/access";
import { createServerSupabaseClient } from "@/platform/supabase/server";

export default async function FiveSHistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const workplaceView = await loadWorkplaceModuleView({
    readPermission: FIVE_S_PERMISSIONS.read,
    module: "five_s",
    title: "5S",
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
  let auditsQuery = supabase
    .from("five_s_audits")
    .select(
      "id, status, overall_score_percent, target_percent, result_status, standard_name_snapshot, unit_name_snapshot, completed_at, auditor_membership_id",
    )
    .eq("status", "completed");
  if (search) {
    auditsQuery = auditsQuery.or(
      buildSnapshotSearchFilter(search, [
        "standard_name_snapshot",
        "unit_name_snapshot",
      ]),
    );
  }
  const { data: audits, error: auditsError } = await narrowToActiveSite(
    auditsQuery,
    scope,
  )
    .order("completed_at", { ascending: false })
    .limit(50);

  if (auditsError) {
    return (
      <ModuleReadError
        title="5S history"
        description="Completed audits with immutable scores."
        showSharedRecords={context.mode !== "site"}
        message="Completed audits could not be loaded. Refresh the page and try again."
        module="five_s"
      />
    );
  }

  return (
    <div className="flex flex-col gap-8" data-testid="five-s-history-page">
      <PageHeader title="5S history" />
      <p
        className="text-sm text-muted-foreground"
        aria-live="polite"
        data-testid="five-s-site-scope"
      >
        Showing: {siteName ?? "All sites"}
      </p>
      <Card>
        <CardHeader className="border-b border-border pb-4">
          <PortfolioFilterBar
            action="/platform/5s/history"
            values={{ search }}
            testId="five-s-history-filters"
            fields={[
              {
                type: "search",
                name: "search",
                placeholder: "Standard or area",
                testId: "five-s-history-filters-search",
              },
            ]}
          />
        </CardHeader>
        <CardContent
          className="flex flex-col gap-2 py-6"
          data-testid="five-s-history-completed-list"
        >
          {audits?.length ? (
            audits.map((audit) => (
              <AppLink
                key={audit.id}
                href={`/platform/5s/audits/${audit.id}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-4 py-3 hover:bg-surface"
                data-testid={`five-s-history-link-${audit.id}`}
              >
                <div>
                  <p className="font-medium">
                    {audit.standard_name_snapshot ?? "5S audit"}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {audit.unit_name_snapshot}
                  </p>
                </div>
                <div className="text-right text-sm">
                  <p className="font-medium">{audit.overall_score_percent}%</p>
                  <p className="text-muted-foreground">
                    {formatFiveSAuditScoreBand(audit.result_status)}
                  </p>
                </div>
              </AppLink>
            ))
          ) : (
            <div
              className="space-y-1"
              role="status"
              data-testid="five-s-history-site-empty"
            >
              <p className="text-sm text-muted-foreground">
                {search
                  ? "No completed audits match your search."
                  : siteName
                    ? `No completed audits for ${siteName} yet.`
                    : "No completed audits are available with your access."}
              </p>
              {showAll ? <PortfolioShowAllSitesButton /> : null}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
