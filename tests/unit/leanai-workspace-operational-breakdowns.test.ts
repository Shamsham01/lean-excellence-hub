/**
 * @vitest-environment node
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import {
  loadWorkspaceModuleOps,
  WORKSPACE_SUGGESTION_SLA_LIMIT,
} from "@/modules/leanai-context/workspace/operational-breakdowns";
import type { Database } from "@/platform/supabase/database.types";

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown>;
type Call = {
  table: string;
  columns: string;
  head: boolean;
  predicates: Array<[string, string, unknown]>;
  limit?: number;
};

function fixtures(
  tables: Record<string, Row[]> = {},
  fail: (call: Call) => boolean = () => false,
) {
  const calls: Call[] = [];
  const supabase = {
    from(table: string) {
      const call: Call = { table, columns: "", head: false, predicates: [] };
      let rows = [...(tables[table] ?? [])];
      const builder = {
        select(columns: string, options?: { head?: boolean }) {
          call.columns = columns;
          call.head = options?.head ?? false;
          return builder;
        },
        eq(key: string, value: unknown) {
          call.predicates.push(["eq", key, value]);
          if (key === "assignees.membership_id") {
            rows = rows.filter((row) =>
              (row.assignees as string[] | undefined)?.includes(String(value)),
            );
          } else if (!key.startsWith("assigned.")) {
            rows = rows.filter((row) => row[key] === value);
          }
          return builder;
        },
        in(key: string, values: string[]) {
          call.predicates.push(["in", key, values]);
          rows = rows.filter((row) => values.includes(String(row[key])));
          return builder;
        },
        is(key: string, value: null) {
          call.predicates.push(["is", key, value]);
          if (!key.startsWith("assigned.")) {
            rows = rows.filter((row) => row[key] === value);
          }
          return builder;
        },
        lt(key: string, value: string) {
          call.predicates.push(["lt", key, value]);
          rows = rows.filter(
            (row) => typeof row[key] === "string" && row[key] < value,
          );
          return builder;
        },
        gte(key: string, value: string) {
          call.predicates.push(["gte", key, value]);
          rows = rows.filter(
            (row) => typeof row[key] === "string" && row[key] >= value,
          );
          return builder;
        },
        or(expression: string) {
          call.predicates.push(["or", "", expression]);
          const member = call.predicates.find(
            (entry) => entry[1] === "assigned.membership_id",
          )?.[2];
          rows = rows.filter(
            (row) =>
              row.created_by_membership_id === member ||
              (
                row.assigned as
                  | Array<{ membership_id: string; valid_to: string | null }>
                  | undefined
              )?.some(
                (entry) =>
                  entry.membership_id === member && entry.valid_to === null,
              ),
          );
          return builder;
        },
        order() {
          return builder;
        },
        limit(n: number) {
          call.limit = n;
          return builder;
        },
        then(
          resolve: (result: {
            data: Row[] | null;
            count: number | null;
            error: unknown;
          }) => unknown,
        ) {
          calls.push(call);
          const error = fail(call);
          return resolve({
            data: call.head ? null : rows.slice(0, call.limit),
            count: error ? null : rows.length,
            error: error ? { code: "42501" } : null,
          });
        },
      };
      return builder;
    },
  } as unknown as SupabaseClient<Database>;

  function load(
    key: Parameters<typeof loadWorkspaceModuleOps>[0]["key"],
    overrides: Partial<Parameters<typeof loadWorkspaceModuleOps>[0]> = {},
  ) {
    return loadWorkspaceModuleOps({
      supabase,
      key,
      organisationId: "our-org",
      membershipId: "przem",
      scope: { unitIds: ["site-a", "child-a"] },
      now: "2026-12-18T14:00:00.000Z",
      ...overrides,
    });
  }
  return { load, calls };
}

function row(status: string, fields: Row = {}): Row {
  return {
    organisation_id: "our-org",
    site_unit_id: "site-a",
    status,
    ...fields,
  };
}

describe("LeanAI workspace operational breakdowns", () => {
  it("counts Action statuses, overdue, local due today and missing dates, including the assigned subset", async () => {
    // 19 June local time in London, although UTC is still 18 June.
    const { load, calls } = fixtures({
      actions: [
        row("open", {
          due_at: "2026-06-18T23:10:00.000Z",
          assignees: ["przem", "also-assigned"],
          site_unit_id: "child-a",
        }),
        row("in_progress", {
          due_at: "2026-06-19T16:00:00.000Z",
          assignees: ["someone-else"],
        }),
        row("open", { due_at: null, assignees: ["przem"] }),
        row("open", { due_at: "2026-06-19T23:00:00.000Z" }),
        row("completed", {
          due_at: "2020-01-01T00:00:00.000Z",
          assignees: ["przem"],
        }),
        row("open", {
          due_at: "2020-01-01T00:00:00.000Z",
          site_unit_id: "site-b",
          assignees: ["przem"],
        }),
        row("open", {
          due_at: "2020-01-01T00:00:00.000Z",
          organisation_id: "other-org",
        }),
      ],
    });
    const result = await load("actions", { now: "2026-06-18T23:15:00.000Z" });
    expect(result).toEqual({
      byStatus: { open: 3, in_progress: 1, completed: 1 },
      due: { hasDueDates: true, overdue: 1, dueToday: 2, noDueDate: 1 },
      mine: { total: 3, open: 2, overdue: 1, dueToday: 1, noDueDate: 1 },
    });
    expect(calls.every((call) => call.head)).toBe(true);
    expect(
      calls.some((call) =>
        call.columns.includes("!action_assignees_action_fkey!inner"),
      ),
    ).toBe(true);
    expect(JSON.stringify(result)).not.toContain("przem");
  });

  it("does not add a site predicate in All sites and omits mine without a membership", async () => {
    const { load, calls } = fixtures({
      actions: [
        row("open", { due_at: null }),
        row("open", { site_unit_id: "site-b", due_at: null }),
        row("open", { organisation_id: "other-org", due_at: null }),
      ],
    });
    const result = await load("actions", {
      scope: { unitIds: null },
      membershipId: undefined,
    });
    expect(result.byStatus).toEqual({ open: 2 });
    expect(result.due.noDueDate).toBe(2);
    expect(result.mine).toBeUndefined();
    expect(
      calls.some((call) =>
        call.predicates.some(([, key]) => key === "site_unit_id"),
      ),
    ).toBe(false);
  });

  it("counts real Project statuses and only past dates for active, on hold and approved projects", async () => {
    const member = { membership_id: "przem", valid_to: null };
    const { load, calls } = fixtures({
      ci_projects: [
        row("active", {
          planned_end_date: "2026-12-17",
          assigned: [member, member],
        }),
        row("on_hold", {
          planned_end_date: "2026-12-17",
          created_by_membership_id: "przem",
        }),
        row("approved", {
          planned_end_date: "2026-12-17",
          created_by_membership_id: "someone-else",
        }),
        row("active", {
          planned_end_date: "2026-12-18",
          assigned: [{ ...member, valid_to: "2026-12-01" }],
        }),
        row("submitted", { planned_end_date: "2026-12-15" }),
        row("draft", { planned_end_date: "2026-12-15" }),
        row("completed", { planned_end_date: "2026-12-15" }),
        row("cancelled", { planned_end_date: "2026-12-15" }),
      ],
    });
    const result = await load("projects");
    expect(result.byStatus).toEqual({
      draft: 1,
      submitted: 1,
      approved: 1,
      active: 2,
      on_hold: 1,
      completed: 1,
      cancelled: 1,
    });
    expect(result.due).toEqual({ hasDueDates: true, overdue: 3 });
    expect(result.mine).toEqual({ total: 2 });
    expect(JSON.stringify(calls)).not.toContain("charter_submitted");
    expect(
      calls.some(
        (call) =>
          call.predicates.some(([, key]) => key === "assigned.valid_to") &&
          call.predicates.some(
            ([kind, , value]) =>
              kind === "or" &&
              value ===
                "created_by_membership_id.eq.przem,assigned.not.is.null",
          ),
      ),
    ).toBe(true);
  });

  it("counts Problem Solving due timestamps only while open and attributes cases to their owner", async () => {
    const { load } = fixtures({
      problem_solving_cases: [
        row("draft", {
          owner_membership_id: "przem",
          target_due_at: "2026-12-01",
        }),
        row("active", {
          owner_membership_id: "other",
          facilitator_membership_id: "przem",
          target_due_at: "2027-01-01",
        }),
        row("closed", {
          owner_membership_id: "przem",
          target_due_at: "2026-12-01",
        }),
        row("cancelled", {
          owner_membership_id: "other",
          target_due_at: "2026-12-01",
        }),
      ],
    });
    expect(await load("problemSolving")).toEqual({
      byStatus: { draft: 1, active: 1, closed: 1, cancelled: 1 },
      due: { hasDueDates: true, overdue: 1 },
      mine: { total: 2 },
    });
  });

  it("attributes audits and walks but never treats them as having due dates", async () => {
    const { load } = fixtures({
      five_s_audits: [
        row("draft", { auditor_membership_id: "przem" }),
        row("in_progress", { auditor_membership_id: "other" }),
        row("completed", { auditor_membership_id: "przem" }),
      ],
      gemba_walks: [
        row("in_progress", { leader_membership_id: "przem" }),
        row("completed", { leader_membership_id: "other" }),
      ],
    });
    await expect(load("fiveS")).resolves.toEqual({
      byStatus: { draft: 1, in_progress: 1, completed: 1 },
      mine: { total: 2 },
      due: { hasDueDates: false },
    });
    await expect(load("gemba")).resolves.toEqual({
      byStatus: { in_progress: 1, completed: 1 },
      mine: { total: 1 },
      due: { hasDueDates: false },
    });
  });

  it("derives review SLA rather than due dates, scoped to site and author", async () => {
    const { load, calls } = fixtures({
      improvement_suggestions: [
        row("submitted", {
          author_membership_id: "przem",
          submitted_at: "2026-12-01",
          terms: { review_target_days: 3 },
        }),
        row("under_review", {
          author_membership_id: "przem",
          submitted_at: "2026-12-16",
          terms: { review_target_days: 3 },
        }),
        row("under_review", {
          author_membership_id: "other",
          submitted_at: "2026-12-01",
          terms: { review_target_days: null },
        }),
        row("accepted", {
          author_membership_id: "przem",
          submitted_at: "2026-12-01",
          terms: { review_target_days: 3 },
        }),
        row("submitted", {
          author_membership_id: "przem",
          submitted_at: "2026-12-01",
          terms: { review_target_days: 3 },
          site_unit_id: "site-b",
        }),
      ],
    });
    const result = await load("suggestions");
    expect(result).toEqual({
      byStatus: { submitted: 1, under_review: 2, accepted: 1 },
      mine: {
        total: 3,
        mineAwaitingReview: 2,
        submitted: 1,
        underReview: 1,
        reviewSlaOverdue: 1,
      },
      due: { hasDueDates: false },
      reviewSla: { overdue: 1, dueSoon: 1, noReviewTarget: 1 },
    });
    expect(calls.find((call) => !call.head)).toMatchObject({
      table: "improvement_suggestions",
      limit: WORKSPACE_SUGGESTION_SLA_LIMIT,
    });
  });

  it("never reports a hidden programme version or failed sub-count as zero", async () => {
    const { load } = fixtures(
      {
        improvement_suggestions: [
          row("submitted", { author_membership_id: "przem", terms: null }),
        ],
      },
      (call) =>
        call.head &&
        call.predicates.some(
          ([kind, key, value]) =>
            kind === "eq" && key === "status" && value === "under_review",
        ),
    );
    const result = await load("suggestions");
    expect(result.reviewSla).toBe("unavailable");
    expect(result.mine?.reviewSlaOverdue).toBe("unavailable");
    expect(result.byStatus).toEqual({
      submitted: 1,
      under_review: "unavailable",
    });
    expect(result.mine?.mineAwaitingReview).toBe(1);
  });

  it("marks an over-limit awaiting-review population partial and gives no exact SLA counts", async () => {
    const { load } = fixtures({
      improvement_suggestions: Array.from(
        { length: WORKSPACE_SUGGESTION_SLA_LIMIT + 1 },
        () =>
          row("submitted", {
            author_membership_id: "przem",
            submitted_at: "2026-12-01",
            terms: { review_target_days: 3 },
          }),
      ),
    });
    const result = await load("suggestions");
    expect(result.reviewSla).toEqual({ partial: true });
    expect(result.mine?.reviewSlaOverdue).toBe("unavailable");
    expect(result.byStatus?.submitted).toBe(501);
  });
});
