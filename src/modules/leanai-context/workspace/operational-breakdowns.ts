import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { OPEN_ACTION_STATUSES } from "@/lib/actions/action-filters";
import { ACTION_STATUSES } from "@/lib/actions/status";
import {
  narrowToActiveSite,
  type PortfolioSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { PROBLEM_SOLVING_STATUSES } from "@/lib/problem-solving/status";
import { PROJECT_STATUSES } from "@/lib/projects/status";
import { deriveReviewSlaState } from "@/lib/suggestions/review-sla";
import {
  SUGGESTION_AWAITING_REVIEW_STATUSES,
  SUGGESTION_STATUSES,
} from "@/lib/suggestions/status";
import {
  addCalendarDays,
  DEFAULT_ANALYTICS_TIME_ZONE,
  zonedCivilDate,
  zonedStartOfDay,
} from "@/modules/platform-analytics/iso-week";
import type { Database } from "@/platform/supabase/database.types";

export const OPERATIONAL_MODULE_KEYS = [
  "actions",
  "problemSolving",
  "projects",
  "suggestions",
  "fiveS",
  "gemba",
] as const;

export type OperationalModuleKey = (typeof OPERATIONAL_MODULE_KEYS)[number];
export const PROJECT_OVERDUE_STATUSES = [
  "active",
  "on_hold",
  "approved",
] as const;
export const PROBLEM_SOLVING_OPEN_STATUSES = ["draft", "active"] as const;
export const WORKSPACE_SUGGESTION_SLA_LIMIT = 500;

type Count = number | "unavailable";

export type WorkspaceModuleOps = {
  byStatus?: Partial<Record<string, Count>>;
  mine?: {
    total: Count;
    open?: Count;
    overdue?: Count;
    dueToday?: Count;
    noDueDate?: Count;
    mineAwaitingReview?: Count;
    submitted?: Count;
    underReview?: Count;
    reviewSlaOverdue?: Count;
  };
  due: {
    hasDueDates: boolean;
    overdue?: Count;
    dueToday?: Count;
    noDueDate?: Count;
  };
  reviewSla?:
    | { overdue: number; dueSoon: number; noReviewTarget: number }
    | { partial: true }
    | "unavailable";
};

const MODULE_CONFIG = {
  actions: { table: "actions", statuses: ACTION_STATUSES },
  problemSolving: {
    table: "problem_solving_cases",
    statuses: PROBLEM_SOLVING_STATUSES,
  },
  projects: { table: "ci_projects", statuses: PROJECT_STATUSES },
  suggestions: {
    table: "improvement_suggestions",
    statuses: SUGGESTION_STATUSES,
  },
  fiveS: {
    table: "five_s_audits",
    statuses: ["draft", "in_progress", "completed"],
  },
  gemba: {
    table: "gemba_walks",
    statuses: ["in_progress", "completed"],
  },
} as const satisfies Record<
  OperationalModuleKey,
  {
    table: keyof Database["public"]["Tables"];
    statuses: readonly string[];
  }
>;

type OpsInput = {
  supabase: SupabaseClient<Database>;
  key: OperationalModuleKey;
  scope: PortfolioSiteScope;
  organisationId: string;
  membershipId?: string | undefined;
  now: string;
  timeZone?: string | undefined;
};

async function exactCount(
  build: () => PromiseLike<{ count: number | null; error: unknown }>,
): Promise<Count> {
  try {
    const { count, error } = await build();
    return !error && count !== null ? count : "unavailable";
  } catch {
    return "unavailable";
  }
}

async function loadSuggestionReviewSla({
  supabase,
  scope,
  organisationId,
  membershipId,
  now,
}: Omit<OpsInput, "key">): Promise<{
  reviewSla: NonNullable<WorkspaceModuleOps["reviewSla"]>;
  mineOverdue: Count;
}> {
  try {
    const { data, count, error } = await narrowToActiveSite(
      supabase
        .from("improvement_suggestions")
        .select(
          "author_membership_id,submitted_at,terms:suggestion_programme_versions!improvement_suggestions_programme_version_fkey(review_target_days)",
          { count: "exact" },
        )
        .eq("organisation_id", organisationId),
      scope,
    )
      .in("status", SUGGESTION_AWAITING_REVIEW_STATUSES)
      .order("id")
      .limit(WORKSPACE_SUGGESTION_SLA_LIMIT);
    // An exact count is required, including when the API imposes a lower row cap.
    if (error || !data || count === null)
      return { reviewSla: "unavailable", mineOverdue: "unavailable" };
    if (count > WORKSPACE_SUGGESTION_SLA_LIMIT || data.length < count)
      return { reviewSla: { partial: true }, mineOverdue: "unavailable" };

    const reviewSla = { overdue: 0, dueSoon: 0, noReviewTarget: 0 };
    const at = new Date(now);
    let mineOverdue = 0;
    for (const row of data) {
      // A left-embedded version can be invisible under its own RLS. This
      // is not equivalent to a visible version with no review target.
      if (!row.terms)
        return { reviewSla: "unavailable", mineOverdue: "unavailable" };
      const days = row.terms.review_target_days;
      if (!days) reviewSla.noReviewTarget += 1;
      // Submitted and under_review are the only awaiting-review statuses,
      // so none of these rows has a final review decision.
      const state = deriveReviewSlaState(row.submitted_at, days, false, at);
      if (state === "overdue") {
        reviewSla.overdue += 1;
        if (membershipId && row.author_membership_id === membershipId)
          mineOverdue += 1;
      } else if (state === "due_soon") {
        reviewSla.dueSoon += 1;
      }
    }
    return { reviewSla, mineOverdue };
  } catch {
    return { reviewSla: "unavailable", mineOverdue: "unavailable" };
  }
}

/** Called after the module's grant permission has been checked. Every count
 * uses the caller's session client and the same site predicate as the list. */
export async function loadWorkspaceModuleOps(
  input: OpsInput,
): Promise<WorkspaceModuleOps> {
  const {
    supabase,
    key,
    scope,
    organisationId,
    membershipId,
    now,
    timeZone = DEFAULT_ANALYTICS_TIME_ZONE,
  } = input;
  const { table, statuses } = MODULE_CONFIG[key];
  // Dynamic table builders lose their shared columns in generated inference.
  const sessionClient: SupabaseClient = supabase;
  const baseCount = (columns = "id") =>
    narrowToActiveSite(
      sessionClient
        .from(table)
        .select(columns, { count: "exact", head: true })
        .eq("organisation_id", organisationId),
      scope,
    );

  const mineCount = () => {
    if (!membershipId) throw new Error("Membership required");
    switch (key) {
      case "actions":
        return baseCount(
          "id,assignees:action_assignees!action_assignees_action_fkey!inner()",
        ).eq("assignees.membership_id", membershipId);
      case "projects":
        // Empty, left-embedded relation: a creator need not also be a
        // team member. Count parent projects once, not matching assignments.
        return baseCount(
          "id,assigned:ci_project_team_assignments!ci_project_team_assignments_project_fkey()",
        )
          .eq("assigned.membership_id", membershipId)
          .is("assigned.valid_to", null)
          .or(
            `created_by_membership_id.eq.${membershipId},assigned.not.is.null`,
          );
      case "suggestions":
        return baseCount().eq("author_membership_id", membershipId);
      case "problemSolving":
        return baseCount().eq("owner_membership_id", membershipId);
      case "fiveS":
        return baseCount().eq("auditor_membership_id", membershipId);
      case "gemba":
        return baseCount().eq("leader_membership_id", membershipId);
    }
  };

  const civil = zonedCivilDate(now, timeZone);
  const today = [
    String(civil.year).padStart(4, "0"),
    String(civil.month).padStart(2, "0"),
    String(civil.day).padStart(2, "0"),
  ].join("-");

  const dueBreakdown = async (build: typeof baseCount) => {
    if (key === "actions") {
      const from = zonedStartOfDay(civil, timeZone).toISOString();
      const until = zonedStartOfDay(
        addCalendarDays(civil, 1),
        timeZone,
      ).toISOString();
      const open = () => build().in("status", OPEN_ACTION_STATUSES);
      const [overdue, dueToday, noDueDate] = await Promise.all([
        exactCount(() => open().lt("due_at", now)),
        exactCount(() => open().gte("due_at", from).lt("due_at", until)),
        exactCount(() => open().is("due_at", null)),
      ]);
      return { hasDueDates: true, overdue, dueToday, noDueDate };
    }
    if (key === "problemSolving") {
      const overdue = await exactCount(() =>
        build()
          .in("status", PROBLEM_SOLVING_OPEN_STATUSES)
          .lt("target_due_at", now),
      );
      return { hasDueDates: true, overdue };
    }
    if (key === "projects") {
      const overdue = await exactCount(() =>
        build()
          .in("status", PROJECT_OVERDUE_STATUSES)
          .lt("planned_end_date", today),
      );
      return { hasDueDates: true, overdue };
    }
    return { hasDueDates: false };
  };

  const [statusesWithCounts, due, mine, sla] = await Promise.all([
    Promise.all(
      statuses.map(
        async (status) =>
          [
            status,
            await exactCount(() => baseCount().eq("status", status)),
          ] as const,
      ),
    ),
    dueBreakdown(baseCount),
    membershipId
      ? (async (): Promise<WorkspaceModuleOps["mine"]> => {
          const total = exactCount(mineCount);
          if (key === "actions") {
            const [mineTotal, open, { overdue, dueToday, noDueDate }] =
              await Promise.all([
                total,
                exactCount(() =>
                  mineCount().in("status", OPEN_ACTION_STATUSES),
                ),
                dueBreakdown(mineCount),
              ]);
            return {
              total: mineTotal,
              open,
              ...(overdue !== undefined ? { overdue } : {}),
              ...(dueToday !== undefined ? { dueToday } : {}),
              ...(noDueDate !== undefined ? { noDueDate } : {}),
            };
          }
          if (key === "suggestions") {
            const [mineTotal, mineAwaitingReview, submitted, underReview] =
              await Promise.all([
                total,
                exactCount(() =>
                  mineCount().in("status", SUGGESTION_AWAITING_REVIEW_STATUSES),
                ),
                exactCount(() => mineCount().eq("status", "submitted")),
                exactCount(() => mineCount().eq("status", "under_review")),
              ]);
            return {
              total: mineTotal,
              mineAwaitingReview,
              submitted,
              underReview,
            };
          }
          return { total: await total };
        })()
      : undefined,
    key === "suggestions" ? loadSuggestionReviewSla(input) : undefined,
  ]);

  return {
    byStatus: Object.fromEntries(
      statusesWithCounts.filter(([, count]) => count !== 0),
    ),
    due,
    ...(mine
      ? {
          mine: {
            ...mine,
            ...(sla ? { reviewSlaOverdue: sla.mineOverdue } : {}),
          },
        }
      : {}),
    ...(sla ? { reviewSla: sla.reviewSla } : {}),
  };
}
