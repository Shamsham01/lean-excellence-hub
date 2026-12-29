import { REQUEST_COURTESY_PHRASES } from "@/app/(platform)/platform/leanai/assistant/strict-name-match";
import {
  nameVariants,
  nameModes,
  nameMessages,
  cancelPhrases,
  cancelModes,
  cancelMessages,
  expectUniqueReportCard,
} from "../fixtures/leanai-name-review-matrix";
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  parseWorkspaceQuestionCard,
  type WorkspaceHypothesisTestProposal,
} from "@/platform/ai/workspace-interactive";
import {
  prepareWorkspaceHypothesisTest,
  applyWorkspaceHypothesisTest,
} from "@/app/(platform)/platform/leanai/assistant/hypothesis-test-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { scoped, entitlement, scope, trial } = vi.hoisted(() => ({
  scoped: vi.fn(),
  entitlement: vi.fn(),
  scope: vi.fn(),
  trial: vi.fn(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn(),
  currentMemberHasScopedPermission: scoped,
  currentMemberHasGrantPermission: vi.fn(),
}));
vi.mock("@/modules/trial/load", () => ({
  loadCurrentOrganisationTrial: trial,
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

type Operation = "create" | "complete" | "cancel";
type DataRow = Record<string, unknown>;
const question = "Does the seal leak under pressure?";
const expected = "No visible leakage";
const method = "Run pressure test for 30 minutes";
const statement = "Worn seal causes leakage";
const actual = "Leakage observed at 2 bar";
const reason = "Equipment has been replaced";
const date = "2027-01-12";
const payloads = {
  create: {
    target: "PS-0007",
    hypothesis: statement,
    test_question: question,
    expected_result: expected,
    method,
    owner: null,
    planned_date: null,
  },
  complete: {
    target: "PS-0007",
    hypothesis: statement,
    test: question,
    actual_result: actual,
    conclusion: "supports",
  },
  cancel: { target: "PS-0007", hypothesis: statement, test: question, reason },
};
function rawProposal(op: Operation, patch: DataRow = {}) {
  return {
    type: `problem_solving.${op}_hypothesis_test`,
    suggestion: null,
    action: null,
    unit: null,
    setup: null,
    problem_solving_case: null,
    project: null,
    schedule: null,
    suggestion_review: null,
    recognition: null,
    suggestion_implementation: null,
    suggestion_project: null,
    suggestion_action: null,
    project_benefit: null,
    project_action: null,
    standalone_benefit: null,
    containment: null,
    current_condition_item: null,
    hypothesis: null,
    countermeasure: null,
    case_activation: null,
    stage_move: null,
    problem_solving_action: null,
    hypothesis_test_create: null,
    hypothesis_test_complete: null,
    hypothesis_test_cancel: null,
    [`hypothesis_test_${op}`]: { ...payloads[op], ...patch },
    why: "Record hypothesis test",
  };
}
function proposal(op: Operation, patch: DataRow = {}) {
  const parsed = parseWorkspaceRecordProposal(rawProposal(op, patch));
  if (!parsed) throw new Error("Fixture proposal failed parsing");
  return parsed as WorkspaceHypothesisTestProposal;
}
function fixture(op: Operation = "create", patch: DataRow = {}) {
  const org = randomUUID(),
    member = randomUUID(),
    other = randomUUID(),
    siteId = randomUUID(),
    unitId = randomUUID(),
    caseId = randomUUID(),
    hypothesisId = randomUUID(),
    testId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Packing", code: "PACK" }],
    locked: false,
  };
  const at = "2026-12-20T10:00:00Z";
  const row = {
    id: caseId,
    organisation_id: org,
    case_number: "PS-0007",
    title: "Filler",
    status: "active",
    site_unit_id: siteId,
    organisation_unit_id: unitId,
    owner_membership_id: member,
    facilitator_membership_id: other,
    updated_at: at,
  };
  const hypothesis = {
    id: hypothesisId,
    organisation_id: org,
    problem_solving_case_id: caseId,
    statement,
    parent_hypothesis_id: null,
    status: "proposed",
    created_by_membership_id: other,
    created_at: at,
    updated_at: at,
  };
  const test = {
    id: testId,
    organisation_id: org,
    problem_solving_case_id: caseId,
    hypothesis_id: hypothesisId,
    test_question: question,
    expected_result: expected,
    method,
    owner_membership_id: member,
    planned_date: null,
    completed_date: null,
    actual_result: null,
    conclusion: null,
    completed_by_membership_id: null,
    cancelled_at: null,
    cancelled_by_membership_id: null,
    cancelled_reason: null,
    voided_at: null,
    voided_by_membership_id: null,
    voided_reason: null,
    created_at: at,
    updated_at: at,
    created_by_membership_id: other,
  };
  const cases: DataRow[] = [row],
    hypotheses: DataRow[] = [hypothesis],
    tests: DataRow[] = op === "create" ? [] : [test];
  const tables: Record<string, DataRow[]> = {
    problem_solving_cases: cases,
    problem_solving_hypotheses: hypotheses,
    problem_solving_hypothesis_tests: tests,
  };
  const faults = new Set<string>();
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((name: string) => {
    let rows = [...(tables[name] ?? [])];
    const result = (data: unknown) => ({
      data,
      error: faults.has(name) ? { message: "read failed" } : null,
    });
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => {
        rows = rows.filter((r) => r[k] === v);
        return q;
      },
      in: (k: string, v: unknown[]) => {
        rows = rows.filter((r) => v.includes(r[k]));
        return q;
      },
      order: () => q,
      range: async (a: number, b: number) => result(rows.slice(a, b + 1)),
      maybeSingle: async () => result(rows[0] ?? null),
      then: (resolve: (v: unknown) => void) =>
        Promise.resolve(result(rows)).then(resolve),
    };
    return q;
  });
  const mutate = vi.fn(
    async (
      name: string,
      args: DataRow,
    ): Promise<{ data: unknown; error: unknown }> => {
      const now = new Date(Date.now() + 1).toISOString();
      if (name === "create_hypothesis_test") {
        const id = randomUUID();
        tests.push({
          ...test,
          id,
          created_at: now,
          updated_at: now,
          created_by_membership_id: member,
          hypothesis_id: args.target_hypothesis_id,
          test_question: args.target_test_question,
          method: args.target_method,
          expected_result: args.target_expected_result,
          owner_membership_id: args.target_owner_membership_id ?? member,
          planned_date: args.target_planned_date ?? null,
        });
        if (hypothesis.status === "proposed") {
          hypothesis.status = "testing";
          hypothesis.updated_at = now;
        }
        return { data: id, error: null };
      }
      if (name === "complete_hypothesis_test") {
        Object.assign(test, {
          completed_date: "2027-01-12",
          actual_result: args.target_actual_result,
          conclusion: args.target_conclusion,
          completed_by_membership_id: member,
          updated_at: now,
        });
        return { data: true, error: null };
      }
      if (name === "cancel_hypothesis_test") {
        Object.assign(test, {
          cancelled_at: now,
          cancelled_by_membership_id: member,
          cancelled_reason: args.target_reason,
          updated_at: now,
        });
        return { data: true, error: null };
      }
      throw Error(name);
    },
  );
  const billing: DataRow[] = [
    {
      organisation_id: org,
      organisation_status: "active",
      plan_code: "professional",
      billing_state: "active",
      provider_status: "active",
    },
  ];
  const rpc = vi.fn(async (name: string, args: DataRow) => {
    if (name === "get_current_organisation_billing")
      return { data: billing, error: null };
    if (name === "get_people_directory")
      return {
        data: {
          total_count: 1,
          page_size: 100,
          people: [
            {
              membership_id: other,
              display_name: "Alex Smith",
              status: "active",
            },
          ],
        },
        error: null,
      };
    return mutate(name, args);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: org,
    membershipId: member,
    proposal: proposal(op, patch),
    userTexts: [
      `${op} hypothesis test on PS-0007 for ${statement}; test: ${question}; expected: ${expected}; method: ${method}; result: ${actual}; conclusion: supports; reason: ${reason}`,
    ],
  };
  return {
    c,
    row,
    hypothesis,
    test,
    tests,
    hypotheses,
    cases,
    mutate,
    rpc,
    faults,
    member,
    other,
    siteId,
    unitId,
    org,
    caseId,
    hypothesisId,
    testId,
    billing,
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceHypothesisTest(f.c);
  if (!r.ok) throw Error(r.message);
  return r.hypothesisTestPlan;
}
beforeEach(() => {
  scoped.mockReset().mockResolvedValue(false);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
  trial.mockReset().mockResolvedValue({ active: false });
});
describe("Step 28 hypothesis tests", () => {
  it.each(["create", "complete", "cancel"] as const)(
    "parses strict %s proposal and nullable partial",
    (op) => {
      expect(parseWorkspaceRecordProposal(rawProposal(op))?.type).toBe(
        `problem_solving.${op}_hypothesis_test`,
      );
      const partial = Object.fromEntries(
        Object.keys(payloads[op]).map((k) => [k, null]),
      );
      expect(parseWorkspaceRecordProposal(rawProposal(op, partial))?.type).toBe(
        `problem_solving.${op}_hypothesis_test`,
      );
      expect(
        parseWorkspaceRecordProposal(rawProposal(op, { extra: true })),
      ).toBeUndefined();
      expect(
        parseWorkspaceRecordProposal(rawProposal(op, { target: randomUUID() })),
      ).toBeUndefined();
    },
  );
  it.each([
    { test_question: "x".repeat(2001) },
    { expected_result: "x".repeat(2001) },
    { method: "x".repeat(4001) },
    { planned_date: "2027-02-30" },
    { planned_date: "tomorrow" },
    { test_question: "" },
  ])("rejects invalid create field %j", (patch) => {
    expect(
      parseWorkspaceRecordProposal(rawProposal("create", patch)),
    ).toBeUndefined();
  });
  it.each(["supports", "refutes", "inconclusive"])(
    "accepts conclusion %s",
    (conclusion) => {
      expect(
        parseWorkspaceRecordProposal(rawProposal("complete", { conclusion })),
      ).toBeDefined();
    },
  );
  it("rejects invalid conclusions and long result/reason, mixed payloads", () => {
    expect(
      parseWorkspaceRecordProposal(
        rawProposal("complete", { conclusion: "verified" }),
      ),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal(
        rawProposal("complete", { actual_result: "x".repeat(4001) }),
      ),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal(
        rawProposal("cancel", { reason: "x".repeat(2001) }),
      ),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...rawProposal("create"),
        hypothesis_test_cancel: payloads.cancel,
      }),
    ).toBeUndefined();
  });
  it.each(["draft", "active"])(
    "allows %s case owner, no write on prepare",
    async (status) => {
      const f = fixture();
      f.row.status = status;
      expect(await prepare(f)).toMatchObject({ caseId: f.caseId });
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(["closed", "cancelled"])(
    "refuses %s case all operations",
    async (status) => {
      for (const op of ["create", "complete", "cancel"] as const) {
        const f = fixture(op);
        f.row.status = status;
        expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
        expect(f.mutate).not.toHaveBeenCalled();
      }
    },
  );
  it.each(["verified", "rejected", "superseded", "discarded"])(
    "refuses terminal hypothesis %s",
    async (status) => {
      for (const op of ["create", "complete", "cancel"] as const) {
        const f = fixture(op);
        f.hypothesis.status = status;
        expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
      }
    },
  );
  it.each(["proposed", "testing", "supported"])(
    "allows hypothesis %s",
    async (status) => {
      const f = fixture();
      f.hypothesis.status = status;
      expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(true);
    },
  );
  it("requires owner or org/unit manage, not facilitator, contributor or test owner", async () => {
    const f = fixture("complete");
    f.row.owner_membership_id = f.other;
    f.row.facilitator_membership_id = f.member;
    scoped.mockImplementation(async (p) => p === "problem_solving.contribute");
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
    scoped.mockImplementation(
      async (p, id) => p === "problem_solving.manage" && id === f.unitId,
    );
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(true);
    scoped.mockImplementation(
      async (p, id) => p === "problem_solving.manage" && !id,
    );
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(true);
  });
  it("blocks All sites, external case organisation/unit/site and cross-case hypothesis", async () => {
    const f = fixture();
    expect(
      (
        await prepareWorkspaceHypothesisTest({
          ...f.c,
          site: { ...f.c.site, mode: "all", activeSiteId: null },
        })
      ).ok,
    ).toBe(false);
    f.row.organisation_id = randomUUID();
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
    f.row.organisation_id = f.org;
    f.row.organisation_unit_id = randomUUID();
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
    f.row.organisation_unit_id = f.unitId;
    f.row.site_unit_id = randomUUID();
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
    f.row.site_unit_id = f.siteId;
    f.hypothesis.problem_solving_case_id = randomUUID();
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
  });
  it.each(["create", "complete", "cancel"] as const)(
    "%s denies missing billing and expired trial at preparation and approval",
    async (op) => {
      const f = fixture(op);
      const p = await prepare(f);
      f.billing.length = 0;
      expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
      expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(false);
      trial.mockResolvedValue({
        active: true,
        readOnly: true,
        status: "expired",
        expiresAt: "2020-01-01T00:00:00Z",
      });
      expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
      expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(["create", "complete", "cancel"] as const)(
    "%s allows active provisioned trial without subscription",
    async (op) => {
      const f = fixture(op);
      f.billing.length = 0;
      trial.mockResolvedValue({
        active: true,
        readOnly: false,
        status: "provisioned",
        expiresAt: "2099-12-31T00:00:00Z",
        planCode: "professional",
      });
      const p = await prepare(f);
      expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(true);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["create", "complete", "cancel"] as const)(
    "%s blocks module entitlement at preparation and approval",
    async (op) => {
      const f = fixture(op);
      const p = await prepare(f);
      entitlement.mockResolvedValue({
        ok: false,
        error: "Professional required",
      });
      expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
      expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["target", "case_reference"],
    ["hypothesis", "hypothesis_test_hypothesis"],
    ["test_question", "hypothesis_test_question"],
    ["expected_result", "hypothesis_test_expected_result"],
    ["method", "hypothesis_test_method"],
  ])("asks for missing %s", async (field, card) => {
    const f = fixture("create", { [field!]: null });
    expect(await prepareWorkspaceHypothesisTest(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: card }] },
    });
  });
  it("rejects ungrounded expected result even in generated Question Card prompt", async () => {
    const f = fixture("create", { expected_result: "Invented" });
    f.c.userTexts.push("My answers: 1) Is Invented expected? → No");
    expect(await prepareWorkspaceHypothesisTest(f.c)).toMatchObject({
      questionCard: {
        questions: [{ field_key: "hypothesis_test_expected_result" }],
      },
    });
  });
  it("offers unique shortened hypothesis selection for a long statement", async () => {
    const f = fixture("create", { hypothesis: null });
    f.hypothesis.statement = "Long hypothesis: " + "seal friction ".repeat(130);
    const r = await prepareWorkspaceHypothesisTest(f.c);
    expect(r.ok).toBe(false);
    if (r.ok || !("questionCard" in r) || !r.questionCard)
      throw Error("No question");
    const card = r.questionCard as {
      questions: Array<{ options: Array<{ value: string; label: string }> }>;
    };
    expect(parseWorkspaceQuestionCard(card)).toBeDefined();
    const selected = card.questions[0]!.options[0]!;
    expect(selected.label.length).toBeLessThan(f.hypothesis.statement.length);
    expect(selected.label).not.toContain(f.hypothesisId);
    f.c.proposal = proposal("create", { hypothesis: selected.value });
    f.c.userTexts.push("My answers: 1) Which hypothesis? → " + selected.value);
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(true);
  });
  it("requires unambiguous case, hypothesis and test references", async () => {
    const f = fixture("create", { target: "Filler" });
    f.c.userTexts.push("Filler");
    f.cases.push({ ...f.row, id: randomUUID(), case_number: "PS-0008" });
    expect(await prepareWorkspaceHypothesisTest(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "case_reference" }] },
    });
    f.cases.pop();
    f.c.proposal = proposal("create");
    f.hypotheses.push({ ...f.hypothesis, id: randomUUID() });
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
    const g = fixture("complete");
    g.tests.push({ ...g.test, id: randomUUID() });
    expect((await prepareWorkspaceHypothesisTest(g.c)).ok).toBe(false);
  });
  it("rejects mismatched test hypothesis and foreign organisation test", async () => {
    const f = fixture("complete");
    f.test.hypothesis_id = randomUUID();
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
    f.test.hypothesis_id = f.hypothesisId;
    f.test.organisation_id = randomUUID();
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("does not default to Me when explicit owner text was omitted by the model", async () => {
    const f = fixture();
    f.c.userTexts.push("Owner: Missing Person");
    expect(await prepareWorkspaceHypothesisTest(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "hypothesis_test_owner" }] },
    });
  });
  it("requires a distinct test question instead of copying the named hypothesis", async () => {
    const f = fixture("create", { test_question: statement });
    f.c.userTexts = ["Plan a test for PS-0007", statement];
    expect(await prepareWorkspaceHypothesisTest(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "hypothesis_test_question" }] },
    });
  });
  it("refuses cancellation when the latest user text says not to cancel", async () => {
    const f = fixture("cancel");
    f.c.userTexts.push("Do not cancel the test");
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("asks again when the named owner cannot be resolved", async () => {
    const f = fixture("create", { owner: "Missing Person" });
    f.c.userTexts.push("Owner Missing Person");
    expect(await prepareWorkspaceHypothesisTest(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "hypothesis_test_owner" }] },
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("fails closed when linked tests cannot be read on approval", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.faults.add("problem_solving_hypothesis_tests");
    expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses pending tests and duplicate noncancelled/nonvoided completed questions", async () => {
    const f = fixture();
    f.tests.push({ ...f.test });
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
    f.tests[0]!.completed_date = date;
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
    f.tests[0]!.voided_at = "2027-01-12T10:00:00Z";
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(true);
  });
  it.each(["completed_date", "cancelled_at", "voided_at"])(
    "refuses nonpending %s",
    async (field) => {
      for (const op of ["complete", "cancel"] as const) {
        const f = fixture(op);
        Object.assign(f.test, { [field]: date });
        expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
      }
    },
  );
  it("asks for pending test even when only one if unnamed", async () => {
    const f = fixture("complete", { hypothesis: null, test: null });
    f.c.userTexts = ["Complete a hypothesis test on PS-0007"];
    expect(await prepareWorkspaceHypothesisTest(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "hypothesis_test_target" }] },
    });
  });
  it("requires grounded conclusion, result and reason", async () => {
    const f = fixture("complete", { conclusion: "refutes" });
    expect(await prepareWorkspaceHypothesisTest(f.c)).toMatchObject({
      questionCard: {
        questions: [{ field_key: "hypothesis_test_conclusion" }],
      },
    });
    f.c.proposal = proposal("complete", { actual_result: null });
    expect(await prepareWorkspaceHypothesisTest(f.c)).toMatchObject({
      questionCard: {
        questions: [{ field_key: "hypothesis_test_actual_result" }],
      },
    });
    const g = fixture("cancel", { reason: null });
    expect(await prepareWorkspaceHypothesisTest(g.c)).toMatchObject({
      questionCard: {
        questions: [{ field_key: "hypothesis_test_cancel_reason" }],
      },
    });
  });
  it("passes exact create arguments including signed mutation key and date", async () => {
    const f = fixture("create", { owner: "Alex Smith", planned_date: date });
    f.c.userTexts.push("Owner Alex Smith, planned date " + date);
    const p = await prepare(f);
    expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith("create_hypothesis_test", {
      target_hypothesis_id: f.hypothesisId,
      target_test_question: question,
      target_expected_result: expected,
      target_method: method,
      target_owner_membership_id: f.other,
      target_planned_date: date,
      target_mutation_key: expect.any(String),
    });
    expect(f.hypothesis.status).toBe("testing");
  });
  it.each(["complete", "cancel"] as const)(
    "calls exact %s boolean RPC once",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(true);
      expect(f.mutate).toHaveBeenCalledExactlyOnceWith(
        `${op}_hypothesis_test`,
        op === "complete"
          ? {
              target_hypothesis_test_id: f.testId,
              target_actual_result: actual,
              target_conclusion: "supports",
            }
          : { target_test_id: f.testId, target_reason: reason },
      );
    },
  );
  it.each(["create", "complete", "cancel"] as const)(
    "recovers lost %s response and double approval without second write",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f),
        orig = f.mutate.getMockImplementation()!;
      f.mutate.mockImplementationOnce(async (name, args) => {
        await orig(name, args);
        throw Error("lost");
      });
      expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(true);
      expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(true);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["create", "complete", "cancel"] as const)(
    "fails closed after uncertain %s failure",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      f.mutate.mockRejectedValueOnce(Error("lost"));
      expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(false);
      expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(false);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it("refuses stale case/hypothesis/test and permission changes without mutation", async () => {
    const f = fixture("complete"),
      p = await prepare(f);
    for (const r of [f.row, f.hypothesis, f.test]) {
      const old = r.updated_at;
      r.updated_at = "changed";
      expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(false);
      r.updated_at = old;
    }
    f.row.owner_membership_id = f.other;
    expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses ambiguous fresh matching create rows", async () => {
    const f = fixture(),
      p = await prepare(f),
      orig = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (name, args) => {
      await orig(name, args);
      f.tests.push({ ...f.tests[0], id: randomUUID() });
      throw Error("lost");
    });
    expect((await applyWorkspaceHypothesisTest(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each(["42501", "P0002", "22023", "23503", "23505", "23514", "55000"])(
    "maps error %s without raw detail",
    async (code) => {
      const f = fixture(),
        p = await prepare(f);
      f.mutate.mockResolvedValueOnce({
        data: null,
        error: { code, message: "SECRET INTERNAL DETAILS" },
      });
      const r = await applyWorkspaceHypothesisTest(f.c, p);
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain("SECRET INTERNAL DETAILS");
    },
  );
  it.each(["create", "complete", "cancel"] as const)(
    "binds %s signed approval and replays one receipt only",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
      try {
        const binding = {
          proposal: f.c.proposal,
          organisationId: f.org,
          membershipId: f.member,
          siteMode: "site",
          siteUnitId: f.siteId,
          sessionId: randomUUID(),
          turnId: randomUUID(),
          proposalKey: randomUUID(),
        };
        const token = signWorkspaceApproval(binding, { hypothesisTestPlan: p });
        expect(token).toBeTruthy();
        const args = {
          input: { ...binding, approvalToken: token! },
          supabase: f.c.supabase,
          site: f.c.site,
          organisationId: f.org,
          membershipId: f.member,
        };
        expect(
          (
            await applyValidatedWorkspaceProposal({
              ...args,
              input: { ...args.input, approvalToken: token! + "tamper" },
            })
          ).ok,
        ).toBe(false);
        expect(
          (
            await applyValidatedWorkspaceProposal({
              ...args,
              input: {
                ...args.input,
                proposal: proposal(op === "create" ? "cancel" : "create"),
              },
            })
          ).ok,
        ).toBe(false);
        expect(
          (
            await applyValidatedWorkspaceProposal({
              ...args,
              membershipId: f.other,
            })
          ).ok,
        ).toBe(false);
        expect(f.mutate).not.toHaveBeenCalled();
        const applied = await applyValidatedWorkspaceProposal(args);
        expect(applied.ok).toBe(true);
        expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
          ok: true,
          alreadyCreated: true,
        });
        f.billing.length = 0;
        expect((await applyValidatedWorkspaceProposal(args)).ok).toBe(false);
        expect(f.mutate).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
  it("rejects expired approval and site switch before write", async () => {
    const f = fixture(),
      p = await prepare(f);
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
    try {
      const binding = {
        proposal: f.c.proposal,
        organisationId: f.org,
        membershipId: f.member,
        siteMode: "site",
        siteUnitId: f.siteId,
        sessionId: randomUUID(),
        turnId: randomUUID(),
        proposalKey: randomUUID(),
      };
      const token = signWorkspaceApproval(binding, { hypothesisTestPlan: p })!;
      const args = {
        input: { ...binding, approvalToken: token },
        supabase: f.c.supabase,
        site: f.c.site,
        organisationId: f.org,
        membershipId: f.member,
      };
      expect(
        (
          await applyValidatedWorkspaceProposal({
            ...args,
            site: { ...f.c.site, mode: "all", activeSiteId: null },
          })
        ).ok,
      ).toBe(false);
      const now = Date.now();
      const spy = vi.spyOn(Date, "now").mockReturnValue(now + 31 * 60 * 1000);
      try {
        expect((await applyValidatedWorkspaceProposal(args)).ok).toBe(false);
      } finally {
        spy.mockRestore();
      }
      expect(f.mutate).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("Required generated Step 28 strict name and withdrawal matrix", () => {
  const operations = ["create", "complete", "cancel"] as const;
  it.each(operations)(
    "resolves only exact catalogue slots for %s",
    async (op) => {
      const failures: string[] = [];
      const targets = [
        ["PS-0007", "Which case?"],
        ["Filler", "Which case?"],
        [statement, "Which hypothesis?"],
        ...(op !== "create"
          ? [[question, "Which pending hypothesis test?"]]
          : [["Alex Smith", "Which owner?"]]),
      ];
      for (const [name, prompt] of targets) {
        const f =
          name === "Alex Smith"
            ? fixture(op, { owner: name, planned_date: date })
            : name === "Filler"
              ? fixture(op, { target: "Filler" })
              : fixture(op);
        const request =
          (name === "Filler"
            ? f.c.userTexts[0]!.replace("PS-0007", "Filler")
            : f.c.userTexts[0]!) +
          (name === "Alex Smith"
            ? "; owner: Alex Smith, planned date " + date
            : "");
        const variants = [
          ...nameVariants(name!),
          { value: name!.replaceAll(" ", "  "), ok: true },
          ...(name === "PS-0007"
            ? [{ value: "PS-0007 · Filler", ok: true }]
            : []),
          ...(name === "PS-0007"
            ? ["PS-00070", "PS-0007-B", "North PS-0007"].map((value) => ({
                value,
                ok: false,
              }))
            : []),
        ];
        for (const variant of variants)
          for (const mode of nameModes) {
            f.c.userTexts = nameMessages(
              request,
              name!,
              variant.value,
              mode,
              prompt!,
            );
            if (mode === "card" && prompt === "Which case?")
              f.c.userTexts[0] = request.replace(name!, "the case");
            const result = await prepareWorkspaceHypothesisTest(f.c);
            expectUniqueReportCard(result);
            if (result.ok !== variant.ok)
              failures.push(
                `${name} / ${variant.value} / ${mode}: ${result.ok ? "prepared" : result.message}`,
              );
            expect(f.mutate).not.toHaveBeenCalled();
          }
      }
      expect(failures).toEqual([]);
    },
    60000,
  );
  it.each(operations)("cancels every withdrawn %s request", async (op) => {
    const f = fixture(op);
    const request = f.c.userTexts[0]!;
    for (const phrase of cancelPhrases)
      for (const mode of cancelModes) {
        f.c.userTexts = cancelMessages(request, phrase, mode);
        expect(await prepareWorkspaceHypothesisTest(f.c)).toEqual({
          ok: false,
          message: "OK, I won't make that change.",
        });
        expect(f.mutate).not.toHaveBeenCalled();
      }
  });
});

it("rejects a later nonexact case selection instead of falling back", async () => {
  const f = fixture("create");
  const original = f.c.userTexts[0]!;
  for (const value of [
    "PS-00070",
    "PS-0007 Phase Two",
    "North PS-0007",
    "PS-0007-B",
  ]) {
    f.c.userTexts = [
      original,
      "My answers: 1) Which Problem Solving case? → " + value,
    ];
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  }
});

it.each(["create", "complete", "cancel"] as const)(
  "keeps quoted withdrawal words as %s test content",
  async (op) => {
    for (const phrase of cancelPhrases) {
      const field =
        op === "create"
          ? "expected_result"
          : op === "complete"
            ? "actual_result"
            : "reason";
      const original =
        op === "create" ? expected : op === "complete" ? actual : reason;
      const f = fixture(op, { [field]: phrase });
      f.c.userTexts = [f.c.userTexts[0]!.replace(original, '"' + phrase + '"')];
      expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
  },
);

it.each(["create", "complete", "cancel"] as const)(
  "accepts natural request before fake E2E fixture marker: %s",
  async (op) => {
    const f = fixture(op, { target: "Filler" });
    f.c.userTexts = [
      f.c.userTexts[0]!.replace("PS-0007", "Filler") +
        "\nfixture " +
        ["Filler", statement, question].join("|"),
    ];
    expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(true);
  },
);

describe("review natural requests and later corrections", () => {
  it.each(["create", "complete", "cancel"] as const)(
    "preserves natural polite request and exact case variants %s",
    async (op) => {
      const f = fixture(op);
      const request = f.c.userTexts[0]!;
      const namedCase = String(f.row.title);
      for (const message of [
        "Could you " + request[0]!.toLowerCase() + request.slice(1) + "?",
        request + ". Thanks",
        request + " please",
        request + ", thank you",
        request.replace("PS-0007", namedCase + " (PS-0007)"),
        ...["case number ", "case #", "problem solving case "].map((prefix) =>
          request.replace("PS-0007", prefix + "PS-0007"),
        ),
        request + ". Please proceed",
        request + ", Go ahead",
        request + " pls",
        request + "!",
        "Please, " + request,
        "Kindly " + request,
        ...REQUEST_COURTESY_PHRASES.flatMap((courtesy) =>
          [" ", ", ", ". ", "! ", "\n"].flatMap((separator) => [
            request + separator + courtesy,
            courtesy + separator + request,
          ]),
        ),
      ]) {
        f.c.userTexts = [message];
        const result = await prepareWorkspaceHypothesisTest(f.c);
        expect(result.ok, JSON.stringify({ message, result })).toBe(true);
        expect(f.mutate).not.toHaveBeenCalled();
      }
      for (const earlier of ["target: PS-0007", "The case is PS-0007"]) {
        f.c.userTexts = [
          earlier,
          request.replace("PS-0007", "the selected case"),
        ];
        const result = await prepareWorkspaceHypothesisTest(f.c);
        expect(result.ok, JSON.stringify({ earlier, result })).toBe(true);
        expect(f.mutate).not.toHaveBeenCalled();
      }
      f.c.userTexts = [request.replace("PS-0007", namedCase + " (PS-0008)")];
      expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
    60000,
  );

  it.each(["create", "complete", "cancel"] as const)(
    "honours later case corrections without falling back %s",
    async (op) => {
      const f = fixture(op);
      const request = f.c.userTexts[0]!;
      f.cases.push({
        ...f.row,
        id: randomUUID(),
        case_number: "PS-0008",
        title: "Different filler",
      });
      for (const correction of [
        ...[
          "No, use",
          "Actually",
          "Make it",
          "Sorry",
          "Instead",
          "Rather",
          "Switch to",
          "Change to",
          "Use",
          "I mean",
          "I meant",
          "Select",
        ].flatMap((word) =>
          ["PS-0008", "PS-0009", "Different filler"].map(
            (value) => word + " " + value,
          ),
        ),
        "My answers: 1) Confirm? → PS-0008",
        "Actually use PS-0008",
        "Actually, use PS-0008 instead",
        "Use PS-0008 instead",
        "I meant PS-0008",
        "Actually use PS-0009",
        "Actually, use Unknown Filler instead",
        "Switch to PS-0008 please",
        "My answers: 1) Which Problem Solving case? → Actually, use PS-0008 instead",
      ]) {
        f.c.userTexts = [request, correction];
        const result = await prepareWorkspaceHypothesisTest(f.c);
        expect(result.ok, JSON.stringify({ correction, result })).toBe(false);
        expectUniqueReportCard(result);
        expect(f.mutate).not.toHaveBeenCalled();
      }
      f.c.userTexts = [request, 'Reason: "Actually use PS-0008 instead"'];
      expect((await prepareWorkspaceHypothesisTest(f.c)).ok).toBe(true);
      for (const followup of [
        "Use gloves when handling the seal",
        "Change gloves when handling the seal",
        "Select gloves when handling the seal",
      ]) {
        f.c.userTexts = [request, followup];
        const result = await prepareWorkspaceHypothesisTest(f.c);
        expect(result.ok, JSON.stringify({ followup, result })).toBe(true);
        expect(f.mutate).not.toHaveBeenCalled();
      }
      const correctedCase = fixture(op, { target: "PS-0008" });
      const original = correctedCase.c.userTexts[0]!;
      correctedCase.row.case_number = "PS-0008";
      correctedCase.cases.push({
        ...correctedCase.row,
        id: randomUUID(),
        case_number: "PS-0007",
        title: "Old filler",
      });
      for (const correction of [
        "Actually use PS-0008",
        "Actually, use PS-0008 instead",
        "I meant PS-0008",
        "My answers: 1) Which Problem Solving case? → Actually, use PS-0008 instead",
      ]) {
        correctedCase.c.userTexts = [original, correction];
        const result = await prepareWorkspaceHypothesisTest(correctedCase.c);
        expect(result.ok, JSON.stringify({ correction, result })).toBe(true);
        expect(correctedCase.mutate).not.toHaveBeenCalled();
      }
    },
    60000,
  );

  it.each(["create", "complete", "cancel"] as const)(
    "cancels polite withdrawals in every turn mode %s",
    async (op) => {
      const f = fixture(op);
      const request = f.c.userTexts[0]!;
      for (const phrase of cancelPhrases)
        for (const cancellation of [
          ...REQUEST_COURTESY_PHRASES.flatMap((word) => [
            phrase + ", " + word,
            word + ", " + phrase,
          ]),
          phrase + " please",
        ])
          for (const mode of cancelModes) {
            f.c.userTexts = cancelMessages(request, cancellation + ".", mode);
            const result = await prepareWorkspaceHypothesisTest(f.c);
            expect(result, JSON.stringify({ phrase, mode })).toEqual({
              ok: false,
              message: "OK, I won't make that change.",
            });
            expect(f.mutate).not.toHaveBeenCalled();
          }
    },
    60000,
  );
});
