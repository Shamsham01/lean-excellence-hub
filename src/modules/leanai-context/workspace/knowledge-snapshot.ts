import "server-only";
import {
  loadWorkspaceSiteStructure,
  trimWorkspaceSiteStructure,
  type WorkspaceSiteStructure,
} from "./site-structure";
import {
  loadShopfloorStartOptions,
  shopfloorQuestion,
  type ShopfloorStartOptions,
} from "./shopfloor-start-options";
import { loadMaturityAssessmentOptions } from "./maturity-assessment-options";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  narrowToActiveSite,
  resolveActiveSiteScope,
  type PortfolioSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { ACTION_PROJECT_STATUSES } from "@/lib/projects/status";
import { SUGGESTION_AWAITING_REVIEW_STATUSES } from "@/lib/suggestions/status";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { ACTION_OPEN_STATUSES } from "@/modules/platform-analytics/actions";
import { zonedCivilDate } from "@/modules/platform-analytics/iso-week";
import { resolveAnalyticsTimeZoneFallback } from "@/modules/platform-analytics/org-time-zone";
import { maturityOfficialResultsForSite } from "@/modules/platform-analytics/maturity";
import {
  currentMemberHasGrantPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";
import type { Database } from "@/platform/supabase/database.types";

import {
  loadWorkspaceFormOptions,
  type WorkspaceFormOptions,
} from "./form-options";

import {
  loadWorkspaceModuleOps,
  OPERATIONAL_MODULE_KEYS,
  PROJECT_OVERDUE_STATUSES,
  type OperationalModuleKey,
  type WorkspaceModuleOps,
} from "./operational-breakdowns";
import {
  loadWorkspaceOperationalSchedules,
  type WorkspaceScheduleOps,
} from "./operational-schedules";
import { loadLeanAiSiteSetupReadiness } from "./site-setup-readiness";
import type {
  SiteSetupReadiness,
  SiteSetupStep,
} from "./site-setup-readiness-types";

export const WORKSPACE_KNOWLEDGE_CAP = 12000;
export const WORKSPACE_SITE_SETUP_CAP = 1800;
export const WORKSPACE_OPS_CAP = 1500;
const ITEM_LIMIT = 5;

type ModuleConfig = {
  table: keyof Database["public"]["Tables"];
  permission: string;
  title: string;
  code?: string;
  due?: string;
  dateOnly?: boolean;
  overdueStatuses?: readonly string[];
  order: string;
  statuses: Record<string, readonly string[]>;
  organisationLevel?: true;
};

const MODULES = {
  actions: {
    table: "actions",
    permission: "actions.read",
    title: "title",
    code: "action_number",
    due: "due_at",
    order: "created_at",
    statuses: { open: ACTION_OPEN_STATUSES },
  },
  problemSolving: {
    table: "problem_solving_cases",
    permission: "problem_solving.view",
    title: "title",
    code: "case_number",
    due: "target_due_at",
    order: "created_at",
    statuses: { open: ["draft", "active"] },
  },
  projects: {
    table: "ci_projects",
    permission: "projects.read",
    title: "title",
    code: "project_number",
    due: "planned_end_date",
    dateOnly: true,
    overdueStatuses: PROJECT_OVERDUE_STATUSES,
    order: "created_at",
    statuses: {
      open: ACTION_PROJECT_STATUSES,
      awaitingReview: ["submitted"],
    },
  },
  suggestions: {
    table: "improvement_suggestions",
    permission: "suggestions.read",
    title: "title",
    code: "suggestion_number",
    order: "created_at",
    statuses: {
      awaitingReview: SUGGESTION_AWAITING_REVIEW_STATUSES,
      implemented: ["implemented"],
    },
  },
  fiveS: {
    table: "five_s_audits",
    permission: "five_s.read",
    title: "standard_name_snapshot",
    order: "created_at",
    statuses: { open: ["draft", "in_progress"], completed: ["completed"] },
  },
  gemba: {
    table: "gemba_walks",
    permission: "gemba.read",
    title: "definition_name_snapshot",
    order: "created_at",
    statuses: { inProgress: ["in_progress"], completed: ["completed"] },
  },
  maturity: {
    table: "maturity_assessments",
    permission: "maturity.read",
    title: "assessment_type",
    order: "updated_at",
    statuses: {
      open: ["draft", "in_progress", "submitted", "assessor_review"],
      awaitingReview: ["submitted", "assessor_review"],
    },
  },
  skills: {
    table: "skills",
    permission: "skills.read",
    title: "name",
    code: "code",
    order: "updated_at",
    statuses: { active: ["active"] },
    organisationLevel: true,
  },
  training: {
    table: "training_sessions",
    permission: "training.read",
    title: "title",
    due: "scheduled_start",
    order: "created_at",
    statuses: { scheduled: ["scheduled"] },
  },
} satisfies Record<string, ModuleConfig>;

type ModuleKey = keyof typeof MODULES;
type Item = {
  code: string;
  title: string | null;
  status: string | null;
  dueDate: string | null;
};
type ModuleSummary =
  | { permitted: false }
  | { unavailable: true }
  | {
      permitted: true;
      scope?: "organisation-level";
      counts: Record<string, number | "unavailable">;
      ops?:
        | (WorkspaceModuleOps & { schedules?: WorkspaceScheduleOps })
        | "unavailable";
      notableItems?: Item[];
      latestOfficialResult?: { score: number; publishedAt: string } | null;
    };

type Usage =
  | { restricted: "restricted to LeanAI administrators" }
  | { unavailable: true }
  | {
      scope: "organisation-level";
      runsThisMonth: number;
      inputTokensThisMonth: number;
      outputTokensThisMonth: number;
      credits: "View credits in LeanAI Settings";
    };

type SiteSetupPromptSummary =
  | Exclude<SiteSetupReadiness, { mode: "site" }>
  | {
      mode: "site";
      siteName: string;
      steps: Array<
        Pick<SiteSetupStep, "key" | "scope" | "label" | "status" | "count"> &
          Partial<Pick<SiteSetupStep, "why">>
      >;
      nextPrerequisite: SiteSetupStep | null;
      readyCount: number;
      checkedCount: number;
    };

export type WorkspaceKnowledgeSnapshot = {
  scope: {
    mode: ActiveSiteContext["mode"];
    activeSiteName: string | null;
    accessibleSiteNames: string[];
    generatedAt: string;
  };
  modules: Partial<Record<ModuleKey, ModuleSummary>>;
  usage: Usage;
  formOptions?: WorkspaceFormOptions;
  siteStructure?: WorkspaceSiteStructure;
  unitCreateInChat?: true;
  actionUpdateInChat?: true;
  siteSetupReadiness?: SiteSetupPromptSummary;
  setupActionsInChat?: SiteSetupStep["key"][];
  shopfloorStartOptions?: ShopfloorStartOptions;
  maturityAssessmentOptions?: import("./maturity-assessment-options").MaturityAssessmentOptions;
  truncated?: true;
};

function clipped(value: unknown, max: number): string | null {
  return typeof value === "string" || typeof value === "number"
    ? String(value).slice(0, max)
    : null;
}

function compactSiteSetup(
  readiness: SiteSetupReadiness,
): SiteSetupPromptSummary {
  if (!("mode" in readiness) || readiness.mode !== "site") return readiness;
  return {
    mode: "site",
    siteName: readiness.siteName.slice(0, 80),
    nextPrerequisite: readiness.nextPrerequisite
      ? { ...readiness.nextPrerequisite }
      : null,
    steps: readiness.steps.map(({ key, scope, label, status, count, why }) => ({
      key,
      scope,
      label,
      status,
      ...(count !== undefined ? { count } : {}),
      ...(key === "org_ci_foundations" || key === "site_skills_training"
        ? { why: why.slice(0, 180) }
        : {}),
    })),
    readyCount: readiness.readyCount,
    checkedCount: readiness.checkedCount,
  };
}

function shortenSetupWhys(readiness: SiteSetupPromptSummary) {
  if (!("mode" in readiness) || readiness.mode !== "site") return;
  if (readiness.nextPrerequisite)
    readiness.nextPrerequisite.why = readiness.nextPrerequisite.why.slice(
      0,
      90,
    );
  for (const step of readiness.steps) {
    if (step.why) step.why = step.why.slice(0, 90);
  }
}

const SCHEDULE_MODULES = ["fiveS", "gemba"] as const;

const ASKED_MODULES: Record<OperationalModuleKey, RegExp> = {
  actions: /\b(actions?|tasks?)\b/iu,
  problemSolving: /\b(problem.solving|pps|cases?|[58]d)\b/iu,
  projects: /\b(projects?|charters?)\b/iu,
  suggestions: /\b(suggestions?|ideas?|review queue)\b/iu,
  fiveS: /\b(5\s*-?\s*s|five.s|audits?)\b/iu,
  gemba: /\b(gemba|walks?)\b/iu,
};

export function boundWorkspaceKnowledge(
  snapshot: WorkspaceKnowledgeSnapshot,
  question = "",
): WorkspaceKnowledgeSnapshot {
  const fits = () => JSON.stringify(snapshot).length <= WORKSPACE_KNOWLEDGE_CAP;
  const readiness = snapshot.siteSetupReadiness;
  const dropSetup = () => {
    delete snapshot.siteSetupReadiness;
    delete snapshot.setupActionsInChat;
  };
  if (!readiness && snapshot.setupActionsInChat) {
    delete snapshot.setupActionsInChat;
    snapshot.truncated = true;
  }
  const setupFits = () =>
    JSON.stringify(readiness).length <= WORKSPACE_SITE_SETUP_CAP;
  if (readiness && !setupFits()) {
    snapshot.truncated = true;
    shortenSetupWhys(readiness);
    if (!setupFits()) dropSetup();
  }

  const keys = (Object.keys(MODULES) as ModuleKey[]).reverse();
  const operational = [...OPERATIONAL_MODULE_KEYS].reverse();
  const notAsked = operational.filter(
    (key) => !ASKED_MODULES[key].test(question),
  );
  const asked = operational.filter((key) => ASKED_MODULES[key].test(question));
  const getOps = (key: OperationalModuleKey) => {
    const summary = snapshot.modules[key];
    return summary && "permitted" in summary && summary.permitted
      ? summary
      : undefined;
  };
  const opsFits = () =>
    JSON.stringify(
      Object.fromEntries(
        operational.flatMap((key) => {
          const value = getOps(key)?.ops;
          return value === undefined ? [] : [[key, value]];
        }),
      ),
    ).length <= WORKSPACE_OPS_CAP;
  const bothFit = () => fits() && opsFits();
  if (bothFit()) return snapshot;
  snapshot.truncated = true;

  for (const key of keys) {
    const summary = snapshot.modules[key];
    if (summary && "notableItems" in summary) delete summary.notableItems;
    if (bothFit()) return snapshot;
  }
  // Zero statuses are omitted when collected. Drop the per-status detail of
  // other modules first, then their ops blocks, before touching the asked one.
  for (const key of notAsked) {
    const ops = getOps(key)?.ops;
    if (ops && typeof ops === "object") delete ops.byStatus;
    if (bothFit()) return snapshot;
  }
  for (const key of [...notAsked, ...asked]) {
    const summary = getOps(key);
    if (summary) delete summary.ops;
    if (bothFit()) return snapshot;
  }

  // Preserve verified structure until lower-priority operational detail has
  // been removed. Tuples are breadth-first, so the deepest entries go first.
  while (!fits() && snapshot.siteStructure?.units.length) {
    trimWorkspaceSiteStructure(snapshot.siteStructure);
  }
  if (fits()) return snapshot;

  if (snapshot.siteSetupReadiness) {
    shortenSetupWhys(snapshot.siteSetupReadiness);
    if (fits()) return snapshot;
  }
  for (const key of keys) {
    delete snapshot.modules[key];
    if (fits()) return snapshot;
  }
  if (snapshot.siteSetupReadiness && !fits()) dropSetup();
  if (!fits()) delete snapshot.maturityAssessmentOptions;
  if (!fits()) delete snapshot.shopfloorStartOptions;
  return snapshot;
}

function isOperational(key: ModuleKey): key is OperationalModuleKey {
  return (OPERATIONAL_MODULE_KEYS as readonly string[]).includes(key);
}

function workspaceCode(value: unknown): string {
  const code = clipped(value, 64) ?? "";
  // Do not substitute DB primary keys for missing human-facing record codes.
  return /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/iu.test(code)
    ? ""
    : code;
}

async function summarise(
  supabase: SupabaseClient<Database>,
  config: ModuleConfig,
  key: ModuleKey,
  scope: PortfolioSiteScope | null,
  organisationId: string,
  now: string,
  timeZone: string,
  membershipId?: string,
): Promise<ModuleSummary> {
  try {
    if (!(await currentMemberHasGrantPermission(config.permission))) {
      return { permitted: false };
    }
    const effectiveScope = config.organisationLevel ? { unitIds: null } : scope;
    if (!effectiveScope) return { unavailable: true };

    // A union of table builders loses common columns in PostgREST generic inference.
    const sessionClient: SupabaseClient = supabase;
    const select = (columns: string, count = false) =>
      narrowToActiveSite(
        sessionClient
          .from(config.table)
          .select(columns, count ? { count: "exact", head: true } : undefined)
          .eq("organisation_id", organisationId),
        effectiveScope,
      );
    const today = zonedCivilDate(now, timeZone);
    const dueCutoff = config.dateOnly
      ? `${today.year}-${String(today.month).padStart(2, "0")}-${String(today.day).padStart(2, "0")}`
      : now;
    const overdue =
      config.due && config.statuses.open
        ? {
            column: config.due,
            statuses: config.overdueStatuses ?? config.statuses.open,
          }
        : null;
    const columns = ["id", "status", config.title, config.code, config.due]
      .filter(Boolean)
      .join(", ");
    const notable = select(columns)
      .order(config.order, { ascending: false })
      .order("id")
      .limit(ITEM_LIMIT);

    const [
      total,
      statusCounts,
      overdueCount,
      overdueRows,
      recent,
      result,
      ops,
    ] = await Promise.all([
      select("id", true),
      Promise.all(
        Object.entries(config.statuses).map(
          async ([label, statuses]) =>
            [label, await select("id", true).in("status", statuses)] as const,
        ),
      ),
      overdue
        ? select("id", true)
            .in("status", overdue.statuses)
            .lt(overdue.column, dueCutoff)
        : null,
      overdue
        ? select(columns)
            .in("status", overdue.statuses)
            .lt(overdue.column, dueCutoff)
            .order(overdue.column)
            .order("id")
            .limit(ITEM_LIMIT)
        : null,
      notable,
      key === "maturity"
        ? maturityOfficialResultsForSite(supabase, effectiveScope)
            .eq("organisation_id", organisationId)
            .order("published_at", { ascending: false })
            .limit(1)
            .maybeSingle()
        : null,
      isOperational(key)
        ? loadWorkspaceModuleOps({
            supabase,
            key,
            scope: effectiveScope,
            organisationId,
            ...(membershipId ? { membershipId } : {}),
            now,
            timeZone,
          }).catch(() => "unavailable" as const)
        : undefined,
    ]);
    const counts: Record<string, number | "unavailable"> = {};
    const addCount = (
      label: string,
      entry: { count: number | null; error: unknown },
    ) => {
      counts[label] =
        entry.error || entry.count === null ? "unavailable" : entry.count;
    };
    addCount("total", total);
    for (const [label, entry] of statusCounts) addCount(label, entry);
    if (overdueCount) addCount("overdue", overdueCount);
    if (total.error?.code === "42501") return { permitted: false };
    const notableUnavailable = Boolean(overdueRows?.error || recent.error);

    // Dynamic column names above come only from fixed server-owned module descriptors.
    const rows = [
      ...(overdueRows?.data ?? []),
      ...(recent.data ?? []),
    ] as unknown as Record<string, unknown>[];
    const distinct = new Map<unknown, Record<string, unknown>>();
    for (const row of rows)
      if (!distinct.has(row.id)) distinct.set(row.id, row);
    const notableItems = [...distinct.values()]
      .slice(0, ITEM_LIMIT)
      .map((row) => ({
        code: config.code ? workspaceCode(row[config.code]) : "",
        title: clipped(row[config.title], 80),
        status: clipped(row.status, 32),
        dueDate: config.due ? clipped(row[config.due], 40) : null,
      }));
    return {
      permitted: true,
      ...(config.organisationLevel ? { scope: "organisation-level" } : {}),
      counts,
      ...(!notableUnavailable ? { notableItems } : {}),
      ...(ops !== undefined ? { ops } : {}),
      ...(result && !result.error
        ? {
            latestOfficialResult: result.data
              ? {
                  score: result.data.overall_score,
                  publishedAt: result.data.published_at,
                }
              : null,
          }
        : {}),
    };
  } catch {
    return { unavailable: true };
  }
}

async function loadUsage(supabase: SupabaseClient<Database>): Promise<Usage> {
  try {
    if (!(await currentMemberHasScopedPermission("ai.manage_settings"))) {
      return { restricted: "restricted to LeanAI administrators" };
    }
    const { data, error } = await supabase.rpc("get_ai_usage_summary");
    if (error || !data || typeof data !== "object" || Array.isArray(data)) {
      return { unavailable: true };
    }
    const { runs_this_month, input_tokens, output_tokens } = data;
    if (
      typeof runs_this_month !== "number" ||
      typeof input_tokens !== "number" ||
      typeof output_tokens !== "number"
    ) {
      return { unavailable: true };
    }
    return {
      scope: "organisation-level",
      runsThisMonth: runs_this_month,
      inputTokensThisMonth: input_tokens,
      outputTokensThisMonth: output_tokens,
      credits: "View credits in LeanAI Settings",
    };
  } catch {
    return { unavailable: true };
  }
}

/** The caller must supply site context resolved on the server, never request input. */
export async function loadLeanAiWorkspaceKnowledge({
  supabase,
  site,
  organisationId,
  membershipId,
  question,
  readOnly = false,
}: {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId?: string;
  question?: string;
  readOnly?: boolean;
}): Promise<WorkspaceKnowledgeSnapshot> {
  const generatedAt = new Date().toISOString();
  const active = site.sites.find((entry) => entry.id === site.activeSiteId);
  const [scope, timeZone] = await Promise.all([
    site.mode !== "site" || active
      ? resolveActiveSiteScope(supabase, site, organisationId).catch(() => null)
      : null,
    resolveAnalyticsTimeZoneFallback(),
  ]);
  const [
    modules,
    usage,
    formOptions,
    siteSetupReadiness,
    schedules,
    siteStructure,
  ] = await Promise.all([
    Promise.all(
      (Object.keys(MODULES) as ModuleKey[]).map(
        async (key) =>
          [
            key,
            await summarise(
              supabase,
              MODULES[key],
              key,
              scope,
              organisationId,
              generatedAt,
              timeZone,
              membershipId,
            ),
          ] as const,
      ),
    ),
    loadUsage(supabase),
    loadWorkspaceFormOptions({
      supabase,
      site,
      organisationId,
      membershipId,
      scope,
    }),
    loadLeanAiSiteSetupReadiness({
      supabase,
      site,
      organisationId,
      ...(membershipId ? { membershipId } : {}),
      scope,
    }).catch(() => ({ unavailable: true as const })),
    scope
      ? (async () => {
          const permitted = await Promise.all(
            SCHEDULE_MODULES.map(async (key) =>
              (await currentMemberHasGrantPermission(
                MODULES[key].permission,
              ).catch(() => false))
                ? key
                : null,
            ),
          );
          const requested = permitted.filter((key) => key !== null);
          if (!requested.length) return null;
          return loadWorkspaceOperationalSchedules({
            supabase,
            scope,
            organisationId,
            now: generatedAt,
            modules: requested,
          });
        })().catch(
          () => ({ fiveS: "unavailable", gemba: "unavailable" }) as const,
        )
      : null,
    loadWorkspaceSiteStructure(supabase, site, organisationId, scope),
  ]);
  const summaries = Object.fromEntries(
    modules,
  ) as WorkspaceKnowledgeSnapshot["modules"];
  for (const key of SCHEDULE_MODULES) {
    const summary = summaries[key];
    if (schedules && summary && "permitted" in summary && summary.permitted) {
      summary.ops = {
        ...(summary.ops && typeof summary.ops === "object"
          ? summary.ops
          : { due: { hasDueDates: false } }),
        schedules: schedules[key],
      };
    }
  }
  const actionUpdateInChat =
    site.mode === "site" &&
    !!site.activeSiteId &&
    !readOnly &&
    summaries.actions &&
    "permitted" in summaries.actions &&
    summaries.actions.permitted &&
    (
      await Promise.all(
        ["actions.update", "actions.assign", "actions.complete"].map((p) =>
          currentMemberHasGrantPermission(p).catch(() => false),
        ),
      )
    ).some(Boolean);
  const assessmentNext =
    "mode" in siteSetupReadiness &&
    siteSetupReadiness.mode === "site" &&
    siteSetupReadiness.nextPrerequisite?.key === "site_maturity_assessment";
  const maturityAssessmentOptions =
    /maturity|assessment|self snapshot|formal review/i.test(question ?? "") ||
    assessmentNext
      ? await loadMaturityAssessmentOptions(supabase, organisationId, site)
      : undefined;
  const shopfloorStartOptions = shopfloorQuestion.test(question ?? "")
    ? await loadShopfloorStartOptions(supabase, organisationId, site)
    : undefined;
  return boundWorkspaceKnowledge(
    {
      scope: {
        mode: site.mode,
        activeSiteName: site.mode === "site" ? clipped(active?.name, 80) : null,
        accessibleSiteNames: site.sites
          .slice(0, 10)
          .map((entry) => entry.name.slice(0, 80)),
        generatedAt,
      },
      modules: summaries,
      usage,
      formOptions,
      ...(actionUpdateInChat ? { actionUpdateInChat: true as const } : {}),
      ...(maturityAssessmentOptions ? { maturityAssessmentOptions } : {}),
      ...(shopfloorStartOptions ? { shopfloorStartOptions } : {}),
      ...(siteStructure
        ? {
            siteStructure,
            ...(siteStructure.canManage && !readOnly
              ? { unitCreateInChat: true as const }
              : {}),
          }
        : {}),
      siteSetupReadiness: compactSiteSetup(siteSetupReadiness),
      ...("mode" in siteSetupReadiness && siteSetupReadiness.mode === "site"
        ? {
            setupActionsInChat: siteSetupReadiness.steps
              .filter(
                ({ status, canApplyInChat }) =>
                  status === "missing" && canApplyInChat,
              )
              .map(({ key }) => key),
          }
        : {}),
    },
    question,
  );
}
