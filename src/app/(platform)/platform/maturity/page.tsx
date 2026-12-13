import { maturityOfficialResultsForSite } from "@/modules/platform-analytics/maturity";
import {
  narrowToActiveSite,
  resolveActiveSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { Layers, Plus } from "lucide-react";
import { Suspense } from "react";

import { EmptyState } from "@/components/platform/empty-state";
import { MaturityOverviewAnalytics } from "@/components/platform/maturity-overview-analytics";
import { PageHeader } from "@/components/platform/page-header";
import { parseAnalyticsRangeDays } from "@/modules/platform-analytics/date-range";
import { buildAnalyticsDateRangeForOrganisation } from "@/modules/platform-analytics/date-range.server";
import { ModuleReadError } from "@/components/workplace/module-read-error";
import { WorkplaceSharedRecords } from "@/components/workplace/workplace-shared-records";
import {
  MaturityCriterionLevelDistributionChart,
  MaturityCycleRadarChart,
  MaturityPillarDeltaTable,
  PillarScoreList,
} from "@/components/maturity/maturity-charts";
import { StartAssessmentDialog } from "@/components/maturity/start-assessment-dialog";
import { loadStartAssessmentDialogProps } from "@/lib/maturity/load-start-assessment-props";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { presentCatalogRead } from "@/modules/workplace/access-decision";
import { loadWorkplaceModuleView } from "@/modules/workplace/access";
import { MATURITY_PERMISSIONS } from "@/modules/maturity/scoring";
import {
  MAX_RADAR_CYCLE_OVERLAYS,
  buildPillarCycleDeltas,
  isFormalAssessmentStale,
  loadUnitFormalCycleRows,
  selectFormalCycles,
} from "@/modules/maturity/formal-cycle-comparison";
import {
  buildCriterionLevelDistribution,
  distributionLevelsFromSnapshot,
  type CriterionLevelDistribution,
  type DistributionPillarRow,
} from "@/modules/maturity/criterion-level-distribution";
import { AssessmentStatusBadge } from "@/modules/maturity/status-badges";
import { createServerSupabaseClient } from "@/platform/supabase/server";

export default async function MaturityOverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const workplaceView = await loadWorkplaceModuleView({
    readPermission: MATURITY_PERMISSIONS.read,
    module: "maturity",
    title: "Maturity",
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
  const analyticsRange = await buildAnalyticsDateRangeForOrganisation(
    parseAnalyticsRangeDays(params.range),
  );
  const [canManage, canAssessFormal, canAssessSelf] = await Promise.all([
    currentMemberHasPermission(MATURITY_PERMISSIONS.modelsManage),
    currentMemberHasPermission(MATURITY_PERMISSIONS.assessFormal),
    currentMemberHasPermission(MATURITY_PERMISSIONS.assessSelf),
  ]);
  const canStartAssessment = canAssessFormal || canAssessSelf;

  const [{ data: models, error: modelsError }, startAssessmentProps] =
    await Promise.all([
      supabase.from("maturity_models").select("id, display_name").limit(1),
      canStartAssessment
        ? loadStartAssessmentDialogProps()
        : Promise.resolve(null),
    ]);
  const catalog = presentCatalogRead({
    failed: Boolean(modelsError),
    visibleCount: models?.length ?? 0,
  });
  if (catalog === "failed") {
    return (
      <ModuleReadError
        title="Lean maturity"
        description="Measure and improve operational excellence across your organisation."
        showSharedRecords={context.mode !== "site"}
        message="Maturity frameworks could not be loaded. Refresh the page and try again."
        module="maturity"
      />
    );
  }

  // Official results are published from formal assessments only, so the
  // cycle overlay never blends self-assessment scores (masterplan W1-C pt 4).
  const {
    latest: latestResult,
    rows: officialRows,
    unitByAssessmentId,
  } = await loadUnitFormalCycleRows({
    fetchLatest: async () =>
      (
        await maturityOfficialResultsForSite(supabase, scope)
          .order("published_at", { ascending: false })
          .limit(1)
      ).data?.[0] ?? null,
    fetchAssessmentUnitId: async (assessmentId) =>
      (
        await supabase
          .from("maturity_assessments")
          .select("unit_id")
          .eq("id", assessmentId)
          .maybeSingle()
      ).data?.unit_id ?? null,
    fetchUnitAssessmentIds: async (unitId) =>
      (
        (
          await narrowToActiveSite(
            supabase
              .from("maturity_assessments")
              .select("id")
              .eq("unit_id", unitId),
            scope,
          )
        ).data ?? []
      ).map((row) => row.id),
    fetchResultsForAssessments: async (assessmentIds, limit) =>
      (
        await maturityOfficialResultsForSite(supabase, scope)
          .in("assessment_id", assessmentIds)
          .order("published_at", { ascending: false })
          .limit(limit)
      ).data ?? [],
  });
  // Latest (solid) + previous (dashed) formal for the same unit; ≤ 3 overlays.
  const formalCycles = selectFormalCycles(
    officialRows,
    unitByAssessmentId,
    Math.min(2, MAX_RADAR_CYCLE_OVERLAYS),
  );
  const latestCycle = formalCycles[0] ?? null;
  const previousCycle = formalCycles[1] ?? null;

  const officialPillarRows = latestCycle
    ? ((
        await supabase
          .from("maturity_official_result_pillars")
          .select(
            "official_result_id, pillar_id, pillar_name, pillar_position, score",
          )
          .in(
            "official_result_id",
            formalCycles.map((row) => row.id),
          )
      ).data ?? [])
    : [];
  const pillarCycleRows = latestCycle
    ? buildPillarCycleDeltas(
        latestCycle.id,
        previousCycle?.id ?? null,
        officialPillarRows,
      )
    : [];
  // Criterion level distribution: latest official (formal) result only.
  const criterionLevelDistribution = latestCycle
    ? await loadCriterionLevelDistribution(
        supabase,
        latestCycle,
        officialPillarRows.filter(
          (row) => row.official_result_id === latestCycle.id,
        ),
      )
    : null;
  const pillarScores = pillarCycleRows
    .filter((row) => row.latest != null)
    .map((row) => ({ name: row.pillar, score: row.latest ?? 0 }));
  const latestFormalStale = latestCycle
    ? isFormalAssessmentStale(latestCycle.published_at, new Date())
    : false;
  const formatCycleLabel = (publishedAt: string) =>
    new Date(publishedAt).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
  const hasPreviousCycle = pillarCycleRows.some((row) => row.previous != null);

  const [
    { data: assessments, count: assessmentCount, error: assessmentError },
    { count: resultCount, error: resultError },
  ] = await Promise.all([
    narrowToActiveSite(
      supabase
        .from("maturity_assessments")
        .select("id, status, assessment_type, updated_at", { count: "exact" }),
      scope,
    )
      .order("updated_at", { ascending: false })
      .limit(5),
    maturityOfficialResultsForSite(supabase, scope, {
      count: "exact",
      head: true,
    }),
  ]);

  const operationalSummary = (
    <>
      <p
        className="text-sm text-muted-foreground"
        aria-live="polite"
        data-testid="maturity-site-scope"
      >
        Showing: {siteName ?? "All sites"}
      </p>
      {assessmentError || resultError ? (
        <p role="alert">
          Maturity activity could not be loaded. Refresh the page and try again.
        </p>
      ) : (
        <>
          <p
            className="text-sm text-muted-foreground"
            data-testid="maturity-assessment-count"
          >
            {assessmentCount ?? 0} assessments
          </p>
          <p
            className="text-sm text-muted-foreground"
            data-testid="maturity-official-result-count"
          >
            {resultCount ?? 0} official results
          </p>
          {siteName && assessmentCount === 0 && resultCount === 0 ? (
            <div
              className="space-y-1"
              role="status"
              data-testid="maturity-site-empty"
            >
              <p className="text-sm text-muted-foreground">
                No assessments or official results for {siteName} yet.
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
      <div className="flex flex-col gap-8" data-testid="maturity-overview-page">
        <PageHeader title="Lean maturity" />
        {operationalSummary}
        <EmptyState
          title={
            canManage
              ? "No Lean maturity framework yet"
              : "No maturity frameworks are available with your access"
          }
          description={
            canManage
              ? "Start with an LEH Quick Start template or create a framework to begin measuring maturity across sites and teams."
              : "Published frameworks you are allowed to open will appear here. Creating a framework needs a separate role."
          }
          {...(canManage
            ? {
                actionLabel: "Create framework",
                actionHref: "/platform/maturity/models",
              }
            : {})}
          icon={<Layers className="size-5" />}
        />
        {context.mode !== "site" ? (
          <WorkplaceSharedRecords module="maturity" />
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8" data-testid="maturity-overview-page">
      <PageHeader
        title="Lean maturity"
        actions={
          <div className="flex gap-2">
            <Button variant="outline" asChild>
              <AppLink
                href="/platform/maturity/assessments"
                data-testid="maturity-assessments-link"
              >
                Assessments
              </AppLink>
            </Button>
            {startAssessmentProps ? (
              <StartAssessmentDialog
                {...startAssessmentProps}
                triggerTestId="maturity-overview-start-assessment"
              />
            ) : null}
            {latestResult ? (
              <Button variant="outline" asChild>
                <AppLink
                  href={`/platform/maturity/results/${latestResult.id}`}
                  data-testid="maturity-latest-result-link"
                >
                  Official result
                </AppLink>
              </Button>
            ) : null}
            {canManage ? (
              <Button asChild>
                <AppLink
                  href="/platform/maturity/models"
                  data-testid="maturity-framework-link"
                >
                  <Plus className="size-4" />
                  Framework
                </AppLink>
              </Button>
            ) : null}
          </div>
        }
      />

      {operationalSummary}

      <Suspense fallback={null}>
        <MaturityOverviewAnalytics range={analyticsRange} scope={scope} />
      </Suspense>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          {pillarScores.length > 0 ? (
            <>
              <MaturityCycleRadarChart
                rows={pillarCycleRows}
                latestLabel={`Latest formal (${formatCycleLabel(latestCycle?.published_at ?? "")})`}
                previousLabel={
                  previousCycle
                    ? `Previous formal (${formatCycleLabel(previousCycle.published_at)})`
                    : null
                }
                stale={latestFormalStale}
              />
              {hasPreviousCycle ? (
                <MaturityPillarDeltaTable rows={pillarCycleRows} />
              ) : (
                <div className="hidden sm:block">
                  <PillarScoreList data={pillarScores} />
                </div>
              )}
            </>
          ) : (
            <Card>
              <CardHeader>
                <CardTitle>Pillar maturity</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">
                  Complete a formal assessment to see pillar scores.
                </p>
              </CardContent>
            </Card>
          )}
          <MaturityCriterionLevelDistributionChart
            distribution={criterionLevelDistribution}
            emptyMessage={
              latestCycle
                ? "No criterion scores are recorded for the latest official formal result."
                : "Publish an official formal assessment result to see how criteria spread across levels."
            }
          />
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Recent assessments</CardTitle>
          </CardHeader>
          <CardContent
            className="flex flex-col gap-2"
            data-testid="maturity-recent-assessments"
          >
            {assessments?.length ? (
              assessments.map((assessment) => (
                <AppLink
                  key={assessment.id}
                  href={`/platform/maturity/assessments/${assessment.id}`}
                  className="flex items-center justify-between rounded-md border border-border px-3 py-2 hover:bg-muted"
                  data-testid={`maturity-recent-assessment-${assessment.id}`}
                >
                  <span className="text-sm capitalize">
                    {assessment.assessment_type.replace("_", " ")}
                  </span>
                  <AssessmentStatusBadge status={assessment.status} />
                </AppLink>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">
                No assessments yet.
              </p>
            )}
          </CardContent>
        </Card>
      </div>
      {context.mode !== "site" ? (
        <WorkplaceSharedRecords module="maturity" title="Maturity" />
      ) : null}
    </div>
  );
}

async function loadCriterionLevelDistribution(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  latest: { id: string; assessment_id: string },
  pillars: DistributionPillarRow[],
): Promise<CriterionLevelDistribution | null> {
  const [{ data: scores }, { data: levelSnapshots }] = await Promise.all([
    supabase
      .from("maturity_assessment_scores")
      .select("entity_id, score")
      .eq("assessment_id", latest.assessment_id)
      .eq("score_level", "criterion"),
    supabase
      .from("maturity_official_result_levels")
      .select("level_number, name")
      .eq("official_result_id", latest.id),
  ]);
  const criterionIds = [
    ...new Set(
      (scores ?? [])
        .map((row) => row.entity_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (criterionIds.length === 0 || pillars.length === 0) return null;
  const { data: criteria } = await supabase
    .from("maturity_criteria")
    .select("id, pillar_id")
    .in("id", criterionIds);
  return buildCriterionLevelDistribution({
    levels: distributionLevelsFromSnapshot(levelSnapshots),
    pillars,
    criteria: criteria ?? [],
    scores: scores ?? [],
  });
}
