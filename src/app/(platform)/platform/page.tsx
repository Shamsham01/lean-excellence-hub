import { CoreSetupBanner } from "@/components/onboarding/core-setup-banner";
import { TrialSetupSection } from "@/components/trial/trial-access-notice";
import { QuickActions } from "@/components/onboarding/quick-actions";
import { HomeAttentionStrip } from "@/components/platform/home-attention-strip";
import { PlatformHomeAnalytics } from "@/components/platform/platform-home-analytics";
import { PageHeader } from "@/components/platform/page-header";
import { TimeGreeting } from "@/components/platform/time-greeting";
import type { BenefitsOverview } from "@/lib/benefits/types";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { AssessmentStatusBadge } from "@/modules/maturity/status-badges";
import { parseAnalyticsRangeDays } from "@/modules/platform-analytics/date-range";
import { buildAnalyticsDateRangeForOrganisation } from "@/modules/platform-analytics/date-range.server";
import { loadPlatformHomeAnalytics } from "@/modules/platform-analytics/home";
import {
  homeAttentionOverviewArgs,
  homeOverdueActionsCountQuery,
} from "@/modules/platform-analytics/home-site-scope";
import { createServerSupabaseClient } from "@/platform/supabase/server";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { WorkplaceHomeActivity } from "@/components/workplace/workplace-home-activity";
import { listEligibleOrganisations } from "@/modules/organisations/context";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { buildQuickActions } from "@/modules/organisation-setup/readiness";
import {
  loadOrganisationSetupSnapshot,
  loadSetupPermissions,
} from "@/modules/organisation-setup/queries";
import { MATURITY_PERMISSIONS } from "@/modules/maturity/scoring";
import { buildHomeAttentionItems } from "@/modules/platform-shell/home-attention";
import {
  homeOnboardingAnalyticsHasData,
  orgHasHomeOperationalActivity,
} from "@/modules/platform-shell/home-onboarding-visibility";
import { visibleHomeSections } from "@/modules/platform-shell/home-sections";
import {
  currentMemberHasGrantPermission,
  currentMemberHasPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";

export default async function PlatformHomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const supabase = await createServerSupabaseClient();
  const analyticsRange = await buildAnalyticsDateRangeForOrganisation(
    parseAnalyticsRangeDays(params.range),
  );
  const organisations = await listEligibleOrganisations();
  const currentOrg = organisations.find((o) => o.selected);
  const [
    { context },
    setupSnapshot,
    setupPermissions,
    homePermissions,
    canReadCapabilityDashboard,
  ] = await Promise.all([
    loadActiveSiteContext(),
    loadOrganisationSetupSnapshot(),
    loadSetupPermissions(),
    Promise.all([
      currentMemberHasGrantPermission("maturity.read"),
      currentMemberHasPermission(MATURITY_PERMISSIONS.modelsManage),
      currentMemberHasGrantPermission("actions.read"),
      currentMemberHasGrantPermission("five_s.read"),
      currentMemberHasGrantPermission("gemba.read"),
      currentMemberHasGrantPermission("templates.read"),
      currentMemberHasGrantPermission("people.capability.read"),
      currentMemberHasPermission("memberships.read"),
      currentMemberHasGrantPermission("skills.read"),
      currentMemberHasGrantPermission("training.read"),
      currentMemberHasGrantPermission("suggestions.read"),
      currentMemberHasPermission("suggestions.submit"),
      currentMemberHasGrantPermission("benefits.read"),
      currentMemberHasPermission("workplace.view"),
    ]),
    currentMemberHasScopedPermission("people.capability.read"),
  ]);
  const [canReviewSuggestions, canValidateBenefits] = await Promise.all([
    Promise.all([
      currentMemberHasPermission("suggestions.review"),
      currentMemberHasPermission("suggestions.manage"),
    ]).then((grants) => grants.some(Boolean)),
    Promise.all([
      currentMemberHasPermission("benefits.validate.ci"),
      currentMemberHasPermission("benefits.validate.finance"),
      currentMemberHasPermission("benefits.realisation.validate"),
    ]).then((grants) => grants.some(Boolean)),
  ]);
  const [
    canReadMaturity,
    canManageMaturity,
    canReadActions,
    canReadFiveS,
    canReadGemba,
    canReadTemplates,
    canReadPeopleCapability,
    canReadMemberships,
    canReadSkills,
    canReadTraining,
    canReadSuggestions,
    canSubmitSuggestions,
    canReadBenefits,
    canViewWorkplace,
  ] = homePermissions;
  const home = visibleHomeSections({
    canReadMaturity,
    canManageMaturity,
    canReadActions,
    canReadFiveS,
    canReadGemba,
    canReadTemplates,
    canReadPeople: canReadPeopleCapability || canReadMemberships,
    canReadCapability: canReadSkills || canReadTraining,
    canReadSuggestions,
    canSubmitSuggestions,
    canReadBenefits,
    canViewWorkplace,
  });
  const quickActions = buildQuickActions(
    setupPermissions,
    canManageMaturity
      ? "start"
      : canReadMaturity
        ? "open"
        : canViewWorkplace
          ? "view"
          : "hidden",
  );

  // Resolve before the analytics loaders. A scope failure must not be
  // swallowed by loadProblemSolvingAnalytics(...).catch(() => null).
  const scope = await resolveActiveSiteScope(supabase, context);
  const siteRpcArgs = homeAttentionOverviewArgs(context);
  const activeSite =
    context.mode === "site"
      ? context.sites.find((site) => site.id === context.activeSiteId)
      : undefined;
  const homeSiteScopeLabel =
    context.mode === "legacy"
      ? null
      : `Showing: ${activeSite?.name ?? "All sites"}`;
  const nowIso = new Date().toISOString();

  const [
    { data: latestResult },
    { count: openActions },
    { count: overdueActions },
    { data: recentAssessments },
    { count: templateCount },
    { data: latestFiveS },
    { count: gembaWalkCount },
    { data: capabilityDashboard },
    { data: suggestionsData },
    { data: benefitsData },
    homeAnalytics,
    orgWideHomeAnalytics,
  ] = await Promise.all([
    home.maturityMetric
      ? supabase
          .from("maturity_official_results")
          .select("overall_score, published_at")
          .order("published_at", { ascending: false })
          .limit(1)
          .maybeSingle()
      : { data: null },
    home.actionsMetric
      ? supabase
          .from("actions")
          .select("id", { count: "exact", head: true })
          .in("status", ["open", "in_progress"])
      : { count: null },
    home.actionsMetric
      ? homeOverdueActionsCountQuery(supabase, scope, nowIso)
      : { count: null },
    home.recentAssessments
      ? supabase
          .from("maturity_assessments")
          .select("id, status, assessment_type")
          .order("updated_at", { ascending: false })
          .limit(3)
      : { data: null },
    home.templates
      ? supabase.from("templates").select("id", { count: "exact", head: true })
      : { count: null },
    home.fiveSMetric
      ? supabase
          .from("five_s_audits")
          .select("overall_score_percent")
          .eq("status", "completed")
          .order("completed_at", { ascending: false })
          .limit(1)
          .maybeSingle()
      : { data: null },
    home.gembaMetric
      ? supabase
          .from("gemba_walks")
          .select("id", { count: "exact", head: true })
          .eq("status", "completed")
      : { count: null },
    home.capability && canReadCapabilityDashboard
      ? supabase.rpc("get_capability_dashboard")
      : { data: null },
    canReadSuggestions
      ? supabase.rpc("get_suggestions_overview", siteRpcArgs)
      : { data: null },
    canReadBenefits
      ? supabase.rpc("get_benefits_overview", siteRpcArgs)
      : { data: null },
    loadPlatformHomeAnalytics(supabase, analyticsRange, home, {
      scope,
      ...(siteRpcArgs.target_site_unit_id
        ? { siteUnitId: siteRpcArgs.target_site_unit_id }
        : {}),
    }),
    scope.unitIds === null
      ? Promise.resolve(null)
      : loadPlatformHomeAnalytics(supabase, analyticsRange, home, {
          scope: { unitIds: null },
        }),
  ]);
  const capabilityObj = capabilityDashboard as {
    training_compliance_percent?: number | null;
    skill_coverage_percent?: number | null;
  } | null;
  const suggestionsOverview = suggestionsData as Record<string, unknown> | null;
  const benefitsOverview = benefitsData as BenefitsOverview | null;
  const benefitsAwaitingValidation =
    (benefitsOverview?.awaiting_validation?.benefits ?? 0) +
    (benefitsOverview?.awaiting_validation?.realisation_entries ?? 0);

  const hasOperationalActivity = orgHasHomeOperationalActivity({
    openActions: home.actionsMetric ? (openActions ?? 0) : null,
    recentAssessmentCount: recentAssessments?.length ?? 0,
    homeAnalyticsHasData: homeOnboardingAnalyticsHasData({
      orgWideAnalyticsHasData:
        scope.unitIds === null
          ? homeAnalytics.hasData
          : (orgWideHomeAnalytics?.hasData ?? false),
    }),
  });
  const hideReadyOnboardingChrome =
    setupSnapshot.core.readyLabel === "ready" && hasOperationalActivity;

  const homeAttention = buildHomeAttentionItems({
    canReadActions: Boolean(home.actionsMetric),
    canReadSuggestions,
    canReadBenefits,
    canReviewSuggestions,
    canValidateBenefits,
    overdueActions: home.actionsMetric ? (overdueActions ?? 0) : null,
    ideasAwaitingReview: canReadSuggestions
      ? ((suggestionsOverview?.awaiting_review as number) ?? 0)
      : null,
    benefitsAwaitingValidation: canReadBenefits
      ? benefitsAwaitingValidation
      : null,
  });

  return (
    <div className="flex flex-col gap-8" data-testid="platform-home-page">
      <TrialSetupSection />
      <PageHeader
        title={<TimeGreeting />}
        description={
          currentOrg?.organisation_name ?? setupSnapshot.organisationName
        }
        descriptionTestId="platform-org-name"
      />

      <CoreSetupBanner
        core={setupSnapshot.core}
        nextActionHref={setupSnapshot.nextActionHref}
        nextActionLabel={setupSnapshot.nextActionLabel}
        compact={setupSnapshot.core.readyLabel === "ready"}
        operationalSetupIncomplete={setupSnapshot.operationalSetupIncomplete}
        hideReadyHero={hideReadyOnboardingChrome}
      />

      {hideReadyOnboardingChrome ? null : (
        <QuickActions actions={quickActions} />
      )}

      <HomeAttentionStrip
        items={homeAttention}
        siteScopeLabel={homeSiteScopeLabel}
      />

      <PlatformHomeAnalytics
        data={homeAnalytics}
        siteScopeLabel={homeSiteScopeLabel}
      />

      {home.workplaceActivity ? <WorkplaceHomeActivity /> : null}

      {home.recentAssessments ? (
        <Card data-testid="home-recent-assessments">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <CardTitle className="text-base">Recent assessments</CardTitle>
            <Button variant="outline" size="sm" asChild>
              <AppLink href="/platform/maturity/assessments">View all</AppLink>
            </Button>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {recentAssessments?.length ? (
              recentAssessments.map((a) => (
                <AppLink
                  key={a.id}
                  href={`/platform/maturity/assessments/${a.id}`}
                  className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm hover:bg-muted"
                  data-testid={`dashboard-assessment-link-${a.id}`}
                >
                  <span className="capitalize">
                    {a.assessment_type.replace("_", " ")}
                  </span>
                  <AssessmentStatusBadge status={a.status} />
                </AppLink>
              ))
            ) : (
              <div className="flex flex-col gap-3 text-sm text-muted-foreground">
                <p>No assessments yet.</p>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11 w-fit"
                  asChild
                >
                  <AppLink href="/platform/maturity">Open maturity</AppLink>
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
