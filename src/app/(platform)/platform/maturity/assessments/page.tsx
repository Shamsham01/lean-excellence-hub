import { ClipboardCheck } from "lucide-react";

import { ModuleReadError } from "@/components/workplace/module-read-error";
import {
  narrowToActiveSite,
  resolveActiveSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { StartAssessmentDialog } from "@/components/maturity/start-assessment-dialog";
import { EmptyState } from "@/components/platform/empty-state";
import { PageHeader } from "@/components/platform/page-header";
import { loadStartAssessmentDialogProps } from "@/lib/maturity/load-start-assessment-props";
import { MATURITY_PERMISSIONS } from "@/modules/maturity/scoring";
import { AssessmentStatusBadge } from "@/modules/maturity/status-badges";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { loadWorkplaceModuleView } from "@/modules/workplace/access";
import { createServerSupabaseClient } from "@/platform/supabase/server";
import { AppLink } from "@/components/ui/app-link";
import { PortfolioFilterBar } from "@/components/ui/portfolio-filter-bar";
import {
  hasMaturityAssessmentFilters,
  MATURITY_ASSESSMENT_STATUS_OPTIONS,
  MATURITY_ASSESSMENT_TYPE_OPTIONS,
  parseMaturityAssessmentFilters,
} from "@/lib/filters/maturity-assessment-filters";

export default async function AssessmentsListPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const workplaceView = await loadWorkplaceModuleView({
    readPermission: MATURITY_PERMISSIONS.read,
    module: "maturity",
    title: "Maturity",
    denyWithoutAccess: false,
  });
  if (workplaceView) return workplaceView;

  const [supabase, { context }, params] = await Promise.all([
    createServerSupabaseClient(),
    loadActiveSiteContext(),
    searchParams,
  ]);
  const filters = parseMaturityAssessmentFilters(params);
  const filtered = hasMaturityAssessmentFilters(filters);
  const scope = await resolveActiveSiteScope(supabase, context);
  const siteName = context.sites.find(
    (site) => site.id === context.activeSiteId,
  )?.name;
  const showAll = context.mode === "site" && !context.locked;
  const [canAssessFormal, canAssessSelf] = await Promise.all([
    currentMemberHasPermission(MATURITY_PERMISSIONS.assessFormal),
    currentMemberHasPermission(MATURITY_PERMISSIONS.assessSelf),
  ]);
  const canStart = canAssessFormal || canAssessSelf;
  const startAssessmentProps = canStart
    ? await loadStartAssessmentDialogProps()
    : null;
  let assessmentsQuery = supabase
    .from("maturity_assessments")
    .select("id, status, assessment_type, updated_at, unit_id");
  if (filters.status) {
    assessmentsQuery = assessmentsQuery.eq("status", filters.status);
  }
  if (filters.type) {
    assessmentsQuery = assessmentsQuery.eq("assessment_type", filters.type);
  }
  const { data: assessments, error } = await narrowToActiveSite(
    assessmentsQuery,
    scope,
  ).order("updated_at", { ascending: false });

  if (error) {
    return (
      <ModuleReadError
        description="View maturity assessments."
        showSharedRecords={context.mode !== "site"}
        title="Assessments"
        message="Assessments could not be loaded. Refresh the page and try again."
        module="maturity"
      />
    );
  }

  const unitIds = [
    ...new Set((assessments ?? []).map((assessment) => assessment.unit_id)),
  ];
  const unitNameById: Record<string, string> = {};

  if (unitIds.length > 0) {
    const { data: units } = await supabase
      .from("organisation_units")
      .select("id, name")
      .in("id", unitIds);

    for (const unit of units ?? []) {
      unitNameById[unit.id] = unit.name;
    }
  }

  return (
    <div
      className="flex flex-col gap-8"
      data-testid="maturity-assessments-page"
    >
      <PageHeader
        title="Assessments"
        actions={
          startAssessmentProps ? (
            <StartAssessmentDialog
              {...startAssessmentProps}
              triggerTestId="maturity-start-assessment-link"
            />
          ) : null
        }
      />

      <p
        className="text-sm text-muted-foreground"
        aria-live="polite"
        data-testid="maturity-assessments-site-scope"
      >
        Showing: {siteName ?? "All sites"}
      </p>
      <PortfolioFilterBar
        action="/platform/maturity/assessments"
        values={{ status: filters.status, type: filters.type }}
        testId="maturity-assessments-filters"
        fields={[
          {
            type: "select",
            name: "status",
            label: "Status",
            options: MATURITY_ASSESSMENT_STATUS_OPTIONS,
            emptyLabel: "All statuses",
            testId: "maturity-assessments-filters-status",
          },
          {
            type: "select",
            name: "type",
            label: "Type",
            options: MATURITY_ASSESSMENT_TYPE_OPTIONS,
            emptyLabel: "All types",
            testId: "maturity-assessments-filters-type",
          },
        ]}
      />
      {!assessments?.length ? (
        <div role="status">
          <EmptyState
            testId="maturity-assessments-site-empty"
            icon={<ClipboardCheck className="size-5" />}
            title={
              filtered
                ? "No assessments match these filters"
                : siteName
                  ? `No assessments for ${siteName} yet`
                  : "No assessments yet"
            }
            description={
              filtered
                ? "Clear or change the filters to see more assessments."
                : canStart
                  ? "Start an assessment to score a unit against the maturity framework."
                  : "Assessments you can open will appear here."
            }
            action={
              showAll && !filtered ? <PortfolioShowAllSitesButton /> : undefined
            }
          />
        </div>
      ) : null}
      <div
        className="flex flex-col gap-2"
        data-testid="maturity-assessments-list"
      >
        {assessments?.map((a) => (
          <AppLink
            key={a.id}
            href={`/platform/maturity/assessments/${a.id}`}
            className="flex items-center justify-between rounded-lg border border-border bg-card px-4 py-3 hover:bg-muted"
            data-testid={`maturity-assessment-item-${a.id}`}
          >
            <div>
              <p className="text-sm font-medium capitalize">
                {a.assessment_type.replace("_", " ")} assessment
              </p>
              <p className="typography-metadata">
                {unitNameById[a.unit_id] ?? "Unknown unit"} · Updated{" "}
                {new Date(a.updated_at).toLocaleDateString("en-GB")}
              </p>
            </div>
            <AssessmentStatusBadge status={a.status} />
          </AppLink>
        ))}
      </div>
    </div>
  );
}
