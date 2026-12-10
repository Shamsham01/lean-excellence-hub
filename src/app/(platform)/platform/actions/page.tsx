import { Suspense } from "react";

import { WorkplaceSharedRecords } from "@/components/workplace/workplace-shared-records";
import { ActionPlannerShell } from "@/components/actions/action-planner-shell";
import { ModulePageInsightsDeferred } from "@/components/platform/module-page-insights-deferred";
import { PageHeader } from "@/components/platform/page-header";
import { parseAnalyticsRangeDays } from "@/modules/platform-analytics/date-range";
import { buildAnalyticsDateRangeForOrganisation } from "@/modules/platform-analytics/date-range.server";
import {
  OPEN_ACTION_STATUSES,
  parseActionListFilters,
} from "@/lib/actions/action-filters";
import { loadActionPlannerSummaries } from "@/lib/actions/load-planner-summaries";
import {
  narrowToActiveSite,
  resolveActiveSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { loadSiteScopedSelectorOptions } from "@/lib/organisation/selector-options";
import { ACTIONS_PERMISSIONS } from "@/modules/operational/permissions";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { formatFiveSAuditStatus } from "@/modules/5s/audit-status";
import { loadWorkplaceModuleView } from "@/modules/workplace/access";
import { createServerSupabaseClient } from "@/platform/supabase/server";

export default async function ActionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const workplaceView = await loadWorkplaceModuleView({
    readPermission: ACTIONS_PERMISSIONS.read,
    module: "actions",
    title: "Actions",
    baselineOpensModule: true,
  });
  if (workplaceView) return workplaceView;

  const canCreate = await currentMemberHasPermission(
    ACTIONS_PERMISSIONS.create,
  );
  const rawParams = await searchParams;
  const filters = parseActionListFilters(rawParams);
  const selectorOptions = await loadSiteScopedSelectorOptions();
  const supabase = await createServerSupabaseClient();
  const analyticsRange = await buildAnalyticsDateRangeForOrganisation(
    parseAnalyticsRangeDays(rawParams.range),
  );

  const { context } = selectorOptions;
  const scope = await resolveActiveSiteScope(supabase, context);
  const activeSite = context.sites.find(
    ({ id }) => id === context.activeSiteId,
  );
  const sourceActionIds = await loadSourceActionIds(supabase, filters, scope);

  let actionQuery = narrowToActiveSite(
    supabase
      .from("actions")
      .select(
        "id, action_number, title, status, priority, created_at, due_at, unit_id, source_resource_id, version",
      )
      .order("created_at", { ascending: false }),
    scope,
  );

  if (filters.status) {
    actionQuery = actionQuery.eq("status", filters.status);
  }
  if (filters.unit) {
    actionQuery = actionQuery.eq("unit_id", filters.unit);
  }
  if (filters.due === "overdue") {
    actionQuery = actionQuery
      .in("status", [...OPEN_ACTION_STATUSES])
      .lt("due_at", new Date().toISOString());
  }

  let actions: Array<{
    id: string;
    action_number: string | null;
    title: string;
    status: string;
    priority: string;
    created_at: string;
    due_at: string | null;
    unit_id: string | null;
    version: number;
  }> = [];

  if (sourceActionIds && sourceActionIds.length === 0) {
    actions = [];
  } else {
    if (sourceActionIds) {
      actionQuery = actionQuery.in("id", sourceActionIds);
    }
    const { data } = await actionQuery;
    actions = data ?? [];
  }

  const [
    { data: assessmentRows },
    { data: pillarRows },
    { data: criterionRows },
    { data: auditRows },
    plannerActions,
  ] = await Promise.all([
    narrowToActiveSite(
      supabase
        .from("maturity_assessments")
        .select("id, assessment_type, status")
        .order("updated_at", { ascending: false }),
      scope,
    ),
    supabase.from("maturity_pillars").select("id, name").order("name"),
    supabase.from("maturity_criteria").select("id, name").order("name"),
    narrowToActiveSite(
      supabase
        .from("five_s_audits")
        .select(
          "id, status, standard_name_snapshot, unit_name_snapshot, completed_at, created_at",
        )
        .order("created_at", { ascending: false })
        .limit(200),
      scope,
    ),
    loadActionPlannerSummaries(actions),
  ]);

  const openActionParam =
    typeof rawParams.action === "string"
      ? rawParams.action
      : Array.isArray(rawParams.action)
        ? rawParams.action[0]
        : undefined;
  // A deep link may bypass the list's manual filters, but never its site scope.
  let openActionId = openActionParam ?? null;
  if (
    openActionId &&
    context.mode === "site" &&
    !actions.some(({ id }) => id === openActionId)
  ) {
    const { data } = await narrowToActiveSite(
      supabase.from("actions").select("id").eq("id", openActionId),
      scope,
    ).maybeSingle();
    openActionId = data?.id ?? null;
  }

  return (
    <div className="flex flex-col gap-8" data-testid="actions-page">
      <PageHeader title="Actions" leanAiHelpLabel="Actions" />

      {context.mode !== "legacy" ? (
        <p
          className="text-sm text-muted-foreground"
          data-testid="actions-site-scope"
          aria-live="polite"
        >
          Showing: {activeSite?.name ?? "All sites"}
        </p>
      ) : null}
      <Suspense fallback={null}>
        <ActionPlannerShell
          key={
            scope.unitIds === null
              ? "unscoped"
              : (context.activeSiteId ?? "no-site")
          }
          actions={plannerActions}
          siteName={activeSite?.name ?? null}
          canSwitchToAllSites={Boolean(activeSite && !context.locked)}
          initialOpenActionId={openActionId}
          canCreate={canCreate}
          listFilters={{
            filters,
            people: selectorOptions.people,
            units: selectorOptions.units.map((unit) => ({
              id: unit.id,
              label: unit.name,
            })),
            assessments: (assessmentRows ?? []).map((assessment) => ({
              id: assessment.id,
              label: `${assessment.assessment_type} · ${assessment.status}`,
            })),
            pillars: (pillarRows ?? []).map((pillar) => ({
              id: pillar.id,
              label: pillar.name,
            })),
            criteria: (criterionRows ?? []).map((criterion) => ({
              id: criterion.id,
              label: criterion.name,
            })),
            audits: (auditRows ?? []).map((audit) => {
              const labelParts = [
                audit.standard_name_snapshot ?? "5S audit",
                audit.unit_name_snapshot,
                formatFiveSAuditStatus(audit.status),
              ].filter(Boolean);
              return {
                id: audit.id,
                label: labelParts.join(" · "),
              };
            }),
          }}
        />
      </Suspense>
      <ModulePageInsightsDeferred
        key={context.activeSiteId ?? "all"}
        module="actions"
        rangeDays={analyticsRange.days}
        testId="actions-analytics"
        showAgeingTable={false}
      />
      {context.mode !== "site" ? (
        <WorkplaceSharedRecords module="actions" />
      ) : null}
    </div>
  );
}

async function loadSourceActionIds(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  filters: ReturnType<typeof parseActionListFilters>,
  scope: Awaited<ReturnType<typeof resolveActiveSiteScope>>,
): Promise<string[] | null> {
  const sets: string[][] = [];

  if (filters.source === "maturity_assessment" || filters.assessment) {
    let contextQuery = supabase
      .from("maturity_action_context")
      .select("action_id, assessment_id, pillar_id, criterion_id");
    if (filters.assessment) {
      contextQuery = contextQuery.eq("assessment_id", filters.assessment);
    }
    if (filters.pillar) {
      contextQuery = contextQuery.eq("pillar_id", filters.pillar);
    }
    if (filters.criterion) {
      contextQuery = contextQuery.eq("criterion_id", filters.criterion);
    }
    const { data } = await contextQuery;
    sets.push((data ?? []).map((row) => row.action_id));
  } else if (filters.source === "standalone") {
    const { data } = await narrowToActiveSite(
      supabase.from("actions").select("id").is("source_resource_id", null),
      scope,
    );
    sets.push((data ?? []).map((row) => row.id));
  } else if (filters.source === "problem_solving_case") {
    const { data } = await supabase
      .from("problem_solving_action_context")
      .select("action_id");
    sets.push((data ?? []).map((row) => row.action_id));
  } else if (filters.source === "ci_project") {
    const { data } = await supabase
      .from("ci_project_action_context")
      .select("action_id");
    sets.push((data ?? []).map((row) => row.action_id));
  } else if (filters.source === "improvement_suggestion") {
    const { data } = await supabase
      .from("suggestion_action_context")
      .select("action_id");
    sets.push((data ?? []).map((row) => row.action_id));
  } else if (filters.source === "five_s_audit" || filters.audit) {
    let contextQuery = supabase
      .from("five_s_action_context")
      .select("action_id, audit_id");
    if (filters.audit) {
      contextQuery = contextQuery.eq("audit_id", filters.audit);
    }
    const { data } = await contextQuery;
    sets.push((data ?? []).map((row) => row.action_id));
  } else if (filters.source === "gemba_walk") {
    const { data } = await supabase
      .from("gemba_action_context")
      .select("action_id");
    sets.push((data ?? []).map((row) => row.action_id));
  }

  if (filters.assignee) {
    const { data } = await supabase
      .from("action_assignees")
      .select("action_id")
      .eq("membership_id", filters.assignee);
    sets.push((data ?? []).map((row) => row.action_id));
  }

  if (sets.length === 0) {
    return null;
  }

  return intersectIds(sets);
}

function intersectIds(sets: string[][]): string[] {
  if (sets.length === 0) return [];
  const [first, ...rest] = sets;
  const remaining = new Set(first);
  for (const next of rest) {
    const nextSet = new Set(next);
    for (const id of remaining) {
      if (!nextSet.has(id)) {
        remaining.delete(id);
      }
    }
  }
  return [...remaining];
}
