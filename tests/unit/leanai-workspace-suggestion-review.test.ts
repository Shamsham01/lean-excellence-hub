import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { SuggestionReviewContext } from "@/lib/suggestions/types";
import {
  parseWorkspaceRecordProposal,
  SUGGESTION_REVIEW_OPERATIONS,
  type WorkspaceSuggestionReviewDraft,
  type WorkspaceSuggestionReviewProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceSuggestionReview,
  applyWorkspaceSuggestionReview,
  planReviewSteps,
} from "@/app/(platform)/platform/leanai/assistant/suggestion-review-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { permission, entitlement, scope } = vi.hoisted(() => ({
  permission: vi.fn(),
  entitlement: vi.fn(),
  scope: vi.fn(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: permission,
  currentMemberHasGrantPermission: vi.fn(),
  currentMemberHasScopedPermission: vi.fn(),
}));
vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: entitlement,
}));
vi.mock("@/lib/organisation/portfolio-site-scope", async (original) => ({
  ...(await original<
    typeof import("@/lib/organisation/portfolio-site-scope")
  >()),
  resolveActiveSiteScope: scope,
}));
const siteId = randomUUID(),
  orgId = randomUUID(),
  member = randomUUID();
const site: ActiveSiteContext = {
  mode: "site",
  activeSiteId: siteId,
  sites: [{ id: siteId, name: "Packing", code: "PACK" }],
  locked: false,
};
function proposal(
  overrides: Partial<WorkspaceSuggestionReviewDraft> = {},
): WorkspaceSuggestionReviewProposal {
  return {
    type: "suggestion.review",
    suggestion: null,
    action: null,
    unit: null,
    setup: null,
    project: null,
    problem_solving_case: null,
    schedule: null,
    why: "Review this Suggestion",
    suggestion_review: {
      operation: "approve",
      target: "IDEA-2026-0012",
      impact: null,
      effort: null,
      reviewer_notes: "Labels will help.",
      employee_feedback: "Thank you for the idea.",
      implementation_recommendation: null,
      ...overrides,
    },
  };
}
function fixture(overrides: Partial<WorkspaceSuggestionReviewDraft> = {}) {
  const id = randomUUID();
  const row = {
    id,
    organisation_id: orgId,
    site_unit_id: siteId,
    suggestion_number: "IDEA-2026-0012",
    title: "Line 2 labelling",
    status: "submitted",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
  const all = [row];
  let reviewer: SuggestionReviewContext["reviewer"] = null;
  const reviews: Record<string, unknown>[] = [];
  const history: Record<string, unknown>[] = [];
  let allowed = true;
  const permissions = () => ({
    is_active_reviewer: reviewer?.member_id === member,
    can_assign: false,
    can_delegate: false,
    delegation_authority: null,
    can_claim: allowed && row.status === "submitted" && !reviewer,
    can_begin_review:
      allowed &&
      ["submitted", "parked"].includes(row.status) &&
      reviewer?.member_id === member,
    can_record_review:
      allowed &&
      row.status === "under_review" &&
      reviewer?.member_id === member,
  });
  const context = () =>
    ({
      suggestion: {
        ...row,
        problem_or_opportunity: null,
        proposed_idea: null,
        category_name: null,
        programme_name: null,
        origin_unit_name: null,
        submitted_at: null,
        created_at: row.updated_at,
        parked_at: null,
        parked_rationale: null,
      },
      pending_approver: null,
      task_owner: null,
      eligible_reviewers: [],
      reviewer,
      permissions: permissions(),
    }) as SuggestionReviewContext;
  function setReviewer(mid = member) {
    reviewer = {
      member_id: mid,
      display_name: "Reviewer",
      assigned_at: new Date(Date.now() + 1).toISOString(),
      assignment_kind: "claimed",
    };
  }
  function status(value: string) {
    const date = new Date(Date.now() + 1).toISOString();
    history.unshift({
      id: randomUUID(),
      organisation_id: orgId,
      suggestion_id: id,
      changed_at: date,
      changed_by_membership_id: member,
      from_status: row.status,
      to_status: value,
    });
    row.status = value;
    row.updated_at = date;
  }
  const rpc = vi.fn(
    async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<{
      data: unknown;
      error: { code: string; message: string } | null;
    }> => {
      if (name === "get_suggestion_review_context")
        return { data: context(), error: null };
      if (name === "get_suggestion_review_queue")
        return { data: { items: all }, error: null };
      if (name === "claim_suggestion_for_review") {
        setReviewer();
        return { data: randomUUID(), error: null };
      }
      if (name === "begin_suggestion_review") {
        status("under_review");
        return { data: true, error: null };
      }
      const decision = (
        {
          approve_suggestion: "accept",
          decline_suggestion: "reject",
          park_suggestion: "park",
          record_suggestion_review: "needs_more_information",
        } as Record<string, string>
      )[name];
      if (!decision) throw Error(name);
      reviews.unshift({
        id: randomUUID(),
        organisation_id: orgId,
        suggestion_id: id,
        reviewer_membership_id: member,
        decision,
        impact_level: args.target_impact_level,
        effort_level: args.target_effort_level,
        rationale: args.target_rationale,
        employee_feedback: args.target_employee_feedback,
        implementation_recommendation:
          args.target_implementation_recommendation ?? null,
        created_at: new Date(Date.now() + 1).toISOString(),
      });
      if (decision !== "needs_more_information")
        status(
          (
            {
              accept: "accepted",
              reject: "rejected",
              park: "parked",
            } as Record<string, string>
          )[decision]!,
        );
      if (decision === "accept" || decision === "reject") reviewer = null;
      return { data: true, error: null };
    },
  );
  const from = vi.fn((table: string) => {
    let data: Record<string, unknown>[] =
      table === "improvement_suggestions"
        ? all
        : table === "suggestion_reviews"
          ? reviews
          : history;
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => {
        data = data.filter((r) => r[k] === v);
        return q;
      },
      in: (k: string, v: unknown[]) => {
        data = data.filter((r) => v.includes(r[k]));
        return q;
      },
      neq: (k: string, v: unknown) => {
        data = data.filter((r) => r[k] !== v);
        return q;
      },
      order: () => q,
      limit: () => q,
      range: async (a: number, b: number) => ({
        data: data.slice(a, b + 1),
        error: null,
      }),
      maybeSingle: async () => ({ data: data[0] ?? null, error: null }),
    };
    return q;
  });
  const c = {
    supabase: { rpc, from } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(overrides),
    userTexts: [
      "Internal notes: Labels will help. Feedback: Thank you for the idea.",
    ],
  };
  const calls = () =>
    rpc.mock.calls.filter(([name]) => !name.startsWith("get_"));
  return {
    c,
    row,
    all,
    reviews,
    history,
    rpc,
    calls,
    context,
    setReviewer,
    deny: () => {
      allowed = false;
    },
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const result = await prepareWorkspaceSuggestionReview(f.c);
  if (!result.ok) throw Error(result.message);
  return result.suggestionReviewPlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset().mockResolvedValue({ unitIds: [siteId] });
});
describe("suggestion.review", () => {
  it.each(SUGGESTION_REVIEW_OPERATIONS)("strictly parses %s", (operation) => {
    const p = proposal({
      operation,
      ...(["claim", "begin_review"].includes(operation)
        ? { reviewer_notes: null, employee_feedback: null }
        : {}),
    });
    expect(parseWorkspaceRecordProposal(p)).toEqual(p);
  });
  it.each([
    { target: randomUUID() },
    { target: "<script>" },
    { operation: "delete" },
    { impact: "urgent" },
    { reviewer_notes: "bad\ntext" },
    { employee_feedback: "" },
    { operation: "claim" },
    { operation: "begin_review" },
    { operation: "park", implementation_recommendation: "do it" },
    { unexpected: true },
  ])("rejects invalid fields %j", (d) => {
    expect(
      parseWorkspaceRecordProposal(
        proposal(d as Partial<WorkspaceSuggestionReviewDraft>),
      ),
    ).toBeUndefined();
  });
  it("requires the new schema key and keeps legacy null compatibility", () => {
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("suggestion_review");
    expect(schema.properties.type.enum).toContain("suggestion.review");
    const legacy = {
      type: "action.create",
      suggestion: null,
      unit: null,
      why: "Create",
      action: {
        title: "Inspect",
        description: null,
        due_date: null,
        priority: "normal",
        assignee_membership_id: null,
      },
    };
    expect(
      parseWorkspaceRecordProposal({ ...legacy, suggestion_review: null }),
    ).toEqual(parseWorkspaceRecordProposal(legacy));
    expect(
      parseWorkspaceRecordProposal({
        ...legacy,
        suggestion_review: proposal().suggestion_review,
      }),
    ).toBeUndefined();
  });
  it("resolves number and title and shows ordered steps and defaults", async () => {
    for (const target of ["idea-2026-0012", " Line 2 LABELLING "]) {
      const f = fixture({ target });
      const p = await prepare(f);
      expect(p.steps).toEqual(["claim", "begin_review", "approve"]);
      expect(p.fields).toMatchObject({ impact: "medium", effort: "medium" });
      expect(f.calls()).toHaveLength(0);
    }
  });
  it("asks from the site review queue and disambiguates titles", async () => {
    const f = fixture({ target: null });
    expect(await prepareWorkspaceSuggestionReview(f.c)).toMatchObject({
      ok: false,
      questionCard: {
        questions: [
          {
            field_key: "suggestion_reference",
            options: [{ value: "IDEA-2026-0012" }],
          },
        ],
      },
    });
    f.all.push({
      ...f.row,
      id: randomUUID(),
      suggestion_number: "IDEA-2026-0013",
    });
    f.c.proposal = proposal({ target: f.row.title });
    expect(await prepareWorkspaceSuggestionReview(f.c)).toMatchObject({
      ok: false,
      questionCard: {
        questions: [
          {
            field_key: "suggestion_reference",
            options: [{ value: "IDEA-2026-0012" }, { value: "IDEA-2026-0013" }],
          },
        ],
      },
    });
  });
  it("refuses other site, draft, closed and unknown targets", async () => {
    const f = fixture();
    f.row.site_unit_id = randomUUID();
    expect((await prepareWorkspaceSuggestionReview(f.c)).ok).toBe(false);
    f.row.site_unit_id = siteId;
    f.row.status = "draft";
    expect((await prepareWorkspaceSuggestionReview(f.c)).ok).toBe(false);
    f.row.status = "accepted";
    expect(await prepareWorkspaceSuggestionReview(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("no longer awaiting"),
    });
  });
  it("refuses site, entitlement and permission failures", async () => {
    const f = fixture();
    expect(
      (
        await prepareWorkspaceSuggestionReview({
          ...f.c,
          site: {
            mode: "all",
            sites: site.sites,
            locked: false,
          } as ActiveSiteContext,
        })
      ).ok,
    ).toBe(false);
    entitlement.mockResolvedValueOnce({ ok: false, error: "Upgrade" });
    expect(await prepareWorkspaceSuggestionReview(f.c)).toMatchObject({
      ok: false,
      message: "Upgrade",
    });
    permission.mockResolvedValue(false);
    expect((await prepareWorkspaceSuggestionReview(f.c)).ok).toBe(false);
  });
  it("plans claim, begin and parked resume and refuses unpermitted review", () => {
    const f = fixture();
    expect(planReviewSteps(f.context(), "claim")).toEqual(["claim"]);
    expect(planReviewSteps(f.context(), "begin_review")).toEqual([
      "claim",
      "begin_review",
    ]);
    f.setReviewer();
    f.row.status = "parked";
    expect(planReviewSteps(f.context(), "decline")).toEqual([
      "begin_review",
      "decline",
    ]);
    f.row.status = "under_review";
    expect(() => planReviewSteps(f.context(), "begin_review")).toThrow();
    f.setReviewer(randomUUID());
    expect(() => planReviewSteps(f.context(), "approve")).toThrow();
  });
  it("asks for operation, user-supplied notes and feedback separately", async () => {
    expect(
      await prepareWorkspaceSuggestionReview(fixture({ operation: null }).c),
    ).toMatchObject({
      ok: false,
      questionCard: {
        questions: [{ field_key: "suggestion_review_operation" }],
      },
    });
    expect(
      await prepareWorkspaceSuggestionReview(
        fixture({ reviewer_notes: "Invented text" }).c,
      ),
    ).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "suggestion_review_notes" }] },
    });
    expect(
      await prepareWorkspaceSuggestionReview(
        fixture({ employee_feedback: null }).c,
      ),
    ).toMatchObject({
      ok: false,
      questionCard: {
        questions: [{ field_key: "suggestion_employee_feedback" }],
      },
    });
  });
  it.each(["approve", "decline", "park", "request_more_information"] as const)(
    "applies %s through exact product RPCs and recovers repeat",
    async (operation) => {
      const f = fixture({ operation });
      const p = await prepare(f);
      expect(await applyWorkspaceSuggestionReview(f.c, p)).toMatchObject({
        ok: true,
      });
      expect(f.calls().map(([name]) => name)).toEqual([
        "claim_suggestion_for_review",
        "begin_suggestion_review",
        operation === "request_more_information"
          ? "record_suggestion_review"
          : operation + "_suggestion",
      ]);
      expect(f.calls()[2]![1]).toMatchObject({
        target_suggestion_id: f.row.id,
        target_impact_level: "medium",
        target_effort_level: "medium",
        target_rationale: "Labels will help.",
        target_employee_feedback: "Thank you for the idea.",
      });
      expect(await applyWorkspaceSuggestionReview(f.c, p)).toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      expect(f.calls()).toHaveLength(3);
    },
  );
  it("rejects stale timestamp or reviewer", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.row.updated_at = "2026-02-01T00:00:00.000Z";
    expect(await applyWorkspaceSuggestionReview(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed"),
    });
    expect(f.calls()).toHaveLength(0);
  });
  it("resumes after partial sequence, including a lost decision response", async () => {
    const f = fixture({ operation: "request_more_information" });
    const p = await prepare(f);
    const original = f.rpc.getMockImplementation()!;
    let stop = true;
    f.rpc.mockImplementation(async (name, args) => {
      if (name === "begin_suggestion_review" && stop)
        return { data: null, error: { code: "42501", message: "denied" } };
      const r = await original(name, args);
      if (name === "record_suggestion_review") throw Error("lost");
      return r;
    });
    expect(await applyWorkspaceSuggestionReview(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("Completed: Claim"),
    });
    stop = false;
    expect(await applyWorkspaceSuggestionReview(f.c, p)).toMatchObject({
      ok: true,
    });
    expect(f.reviews).toHaveLength(1);
    expect(await applyWorkspaceSuggestionReview(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(
      f.calls().filter(([n]) => n === "claim_suggestion_for_review"),
    ).toHaveLength(1);
    expect(
      f.calls().filter(([n]) => n === "record_suggestion_review"),
    ).toHaveLength(1);
  });
  it("signs review purpose and replays double approval", async () => {
    const f = fixture();
    const p = await prepare(f);
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
    try {
      const binding = {
        proposal: f.c.proposal,
        organisationId: orgId,
        membershipId: member,
        siteMode: "site",
        siteUnitId: siteId,
        sessionId: randomUUID(),
        turnId: randomUUID(),
        proposalKey: randomUUID(),
      };
      const token = signWorkspaceApproval(binding, {
        suggestionReviewPlan: p,
      })!;
      expect(token).toBeTruthy();
      const args = {
        input: { ...binding, approvalToken: token },
        supabase: f.c.supabase,
        site,
        organisationId: orgId,
        membershipId: member,
      };
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        recordType: "suggestion",
        suggestionReviewed: "approved",
        href: "/platform/suggestions/" + f.row.id,
      });
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      expect(f.calls()).toHaveLength(3);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
