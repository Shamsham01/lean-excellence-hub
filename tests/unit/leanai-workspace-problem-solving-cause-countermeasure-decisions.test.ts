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
  type WorkspaceCauseCountermeasureDecisionProposal,
} from "@/platform/ai/workspace-interactive";
import {
  prepareWorkspaceCauseCountermeasureDecision,
  applyWorkspaceCauseCountermeasureDecision,
} from "@/app/(platform)/platform/leanai/assistant/cause-countermeasure-decision-plan";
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

type DataRow = Record<string, unknown>;
const ops = [
  "verify_cause_hypothesis",
  "reject_cause_hypothesis",
  "verify_current_condition_item",
  "select_countermeasure",
  "reject_countermeasure",
  "link_countermeasure_causes",
] as const;
type Op = (typeof ops)[number];
const keys = {
  verify_cause_hypothesis: "cause_verify",
  reject_cause_hypothesis: "cause_reject",
  verify_current_condition_item: "current_condition_verify",
  select_countermeasure: "countermeasure_select",
  reject_countermeasure: "countermeasure_reject",
  link_countermeasure_causes: "countermeasure_cause_links",
} as const;
const statement = "Seal friction causes leakage";
const cause = "Pressure fluctuation causes leakage";
const item = "Leakage observed at 2 bar";
const countermeasure = "Replace seal";
const reason = "Controlled pressure tests showed repeatable results";
const intents = {
  verify_cause_hypothesis: "Verify cause hypothesis",
  reject_cause_hypothesis: "Reject cause hypothesis",
  verify_current_condition_item: "Verify current condition item",
  select_countermeasure: "Select countermeasure",
  reject_countermeasure: "Reject countermeasure",
  link_countermeasure_causes: "Link verified causes to countermeasure",
};
function rawProposal(op: Op, patch: DataRow = {}) {
  const body =
    op === "link_countermeasure_causes"
      ? { countermeasure, causes: [cause] }
      : op === "verify_current_condition_item"
        ? { item, rationale: reason }
        : op === "verify_cause_hypothesis" || op === "reject_cause_hypothesis"
          ? { hypothesis: statement, rationale: reason }
          : { countermeasure, rationale: reason };
  return {
    type: `problem_solving.${op}`,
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
    ...Object.fromEntries(Object.values(keys).map((k) => [k, null])),
    [keys[op]]: { target: "PS-0007", ...body, ...patch },
    why: "Prepare decision",
  };
}
function proposal(op: Op, patch: DataRow = {}) {
  const parsed = parseWorkspaceRecordProposal(rawProposal(op, patch));
  if (!parsed) throw Error("Fixture proposal failed parsing");
  return parsed as WorkspaceCauseCountermeasureDecisionProposal;
}
function fixture(op: Op, patch: DataRow = {}) {
  const org = randomUUID(),
    member = randomUUID(),
    other = randomUUID(),
    siteId = randomUUID(),
    unitId = randomUUID(),
    caseId = randomUUID(),
    hypothesisId = randomUUID(),
    causeId = randomUUID(),
    itemId = randomUUID(),
    countermeasureId = randomUUID();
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
    severity: "minor",
    site_unit_id: siteId,
    organisation_unit_id: unitId,
    owner_membership_id: member,
    facilitator_membership_id: other,
    updated_at: at,
  };
  const base = {
    organisation_id: org,
    problem_solving_case_id: caseId,
    created_at: at,
    updated_at: at,
  };
  const hypothesis = {
    ...base,
    id: hypothesisId,
    statement,
    status: "testing",
    verified_by_membership_id: null,
    verified_at: null,
    verification_rationale: null,
    rejected_by_membership_id: null,
    rejected_at: null,
    rejection_rationale: null,
  };
  const verified = {
    ...hypothesis,
    id: causeId,
    statement: cause,
    status: "verified",
  };
  const condition = {
    id: itemId,
    organisation_id: org,
    case_id: caseId,
    category: "measured_fact",
    statement: item,
    status: "active",
    superseded_at: null,
    supersedes_item_id: null,
    verified_by_membership_id: null,
    verified_at: null,
    verification_rationale: null,
  };
  const measure = {
    ...base,
    id: countermeasureId,
    title: countermeasure,
    description: "Fit a new seal",
    status: "proposed",
    selected_by_membership_id: null,
    selected_at: null,
    selected_rationale: null,
    rejected_by_membership_id: null,
    rejected_at: null,
    rejected_rationale: null,
  };
  const test = {
    ...base,
    id: randomUUID(),
    hypothesis_id: hypothesisId,
    method: "Measurement / data",
    test_question: "Does the seal leak?",
    actual_result: "Leak seen",
    conclusion: "supports",
    completed_date: "2026-12-20",
    completed_by_membership_id: other,
    cancelled_at: null,
    voided_at: null,
    voided_by_membership_id: null,
  };
  const cases: DataRow[] = [row],
    hypotheses: DataRow[] = [hypothesis, verified],
    tests: DataRow[] = [test],
    conditions: DataRow[] = [condition],
    measures: DataRow[] = [measure],
    links: DataRow[] = [],
    evidence: DataRow[] = [],
    participants: DataRow[] = [];
  const tables: Record<string, DataRow[]> = {
    problem_solving_cases: cases,
    problem_solving_hypotheses: hypotheses,
    problem_solving_hypothesis_tests: tests,
    problem_solving_current_condition_items: conditions,
    problem_solving_countermeasures: measures,
    problem_solving_evidence_links: evidence,
    problem_solving_countermeasure_cause_links: links,
    problem_solving_participants: participants,
  };
  const faults = new Set<string>();
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  scoped.mockImplementation(async (p) => p === "problem_solving.verify_cause");
  const from = vi.fn((name: string) => {
    let rows = [...(tables[name] ?? [])];
    const result = (data: unknown) => ({
      data: structuredClone(data),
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
      is: (k: string, v: unknown) => {
        rows = rows.filter((r) => r[k] === v);
        return q;
      },
      order: () => q,
      limit: () => q,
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
      switch (name) {
        case "verify_cause_hypothesis":
          Object.assign(hypothesis, {
            status: "verified",
            verified_at: now,
            verified_by_membership_id: member,
            verification_rationale: args.target_verification_rationale,
            updated_at: now,
          });
          break;
        case "reject_cause_hypothesis":
          Object.assign(hypothesis, {
            status: "rejected",
            rejected_at: now,
            rejected_by_membership_id: member,
            rejection_rationale: args.target_rejection_rationale,
            updated_at: now,
          });
          break;
        case "verify_current_condition_item":
          Object.assign(condition, {
            verified_at: now,
            verified_by_membership_id: member,
            verification_rationale: args.target_verification_rationale ?? null,
          });
          break;
        case "select_countermeasure":
          Object.assign(measure, {
            status: "selected",
            selected_at: now,
            selected_by_membership_id: member,
            selected_rationale: args.target_rationale ?? null,
            updated_at: now,
          });
          break;
        case "reject_countermeasure":
          Object.assign(measure, {
            status: "rejected",
            rejected_at: now,
            rejected_by_membership_id: member,
            rejected_rationale: args.target_rationale,
            updated_at: now,
          });
          break;
        case "link_countermeasure_causes": {
          const ids = args.target_hypothesis_ids as string[];
          for (const id of ids)
            links.push({
              id: randomUUID(),
              organisation_id: org,
              countermeasure_id: countermeasureId,
              hypothesis_id: id,
              created_by_membership_id: member,
              created_at: now,
            });
          return { data: ids.length, error: null };
        }
        default:
          throw Error(name);
      }
      return { data: true, error: null };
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
  const rpc = vi.fn(async (name: string, args: DataRow) =>
    name === "get_current_organisation_billing"
      ? { data: billing, error: null }
      : mutate(name, args),
  );
  const selected =
    op === "verify_current_condition_item"
      ? item
      : op.includes("countermeasure")
        ? countermeasure
        : statement;
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: org,
    membershipId: member,
    proposal: proposal(op, patch),
    userTexts: [
      `${intents[op]} on PS-0007: ${selected}; ${op === "link_countermeasure_causes" ? "cause: " + cause : "reason: " + reason}`,
    ],
  };
  return {
    c,
    row,
    hypothesis,
    verified,
    condition,
    measure,
    test,
    cases,
    hypotheses,
    tests,
    conditions,
    measures,
    links,
    evidence,
    participants,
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
    causeId,
    itemId,
    countermeasureId,
    billing,
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceCauseCountermeasureDecision(f.c);
  if (!r.ok) throw Error(r.message);
  return r.causeCountermeasureDecisionPlan;
}
beforeEach(() => {
  scoped.mockReset().mockResolvedValue(false);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
  trial.mockReset().mockResolvedValue({ active: false });
});
describe("Step 29 cause and countermeasure decisions", () => {
  it.each(ops)(
    "strictly parses %s and rejects unknown fields, UUIDs and mixed payloads",
    (op) => {
      expect(parseWorkspaceRecordProposal(rawProposal(op))?.type).toBe(
        "problem_solving." + op,
      );
      expect(
        parseWorkspaceRecordProposal(rawProposal(op, { target: randomUUID() })),
      ).toBeUndefined();
      expect(
        parseWorkspaceRecordProposal(rawProposal(op, { unknown: true })),
      ).toBeUndefined();
      const otherKey = op === ops[0] ? keys[ops[1]] : keys[ops[0]];
      expect(
        parseWorkspaceRecordProposal({
          ...rawProposal(op),
          [otherKey]: { target: null, hypothesis: null, rationale: null },
        }),
      ).toBeUndefined();
    },
  );
  it.each(ops.filter((op) => op !== "link_countermeasure_causes"))(
    "rejects overlength rationale for %s",
    (op) => {
      expect(
        parseWorkspaceRecordProposal(
          rawProposal(op, {
            rationale: "x".repeat(
              op === "verify_current_condition_item" ? 2001 : 4001,
            ),
          }),
        ),
      ).toBeUndefined();
    },
  );
  it("rejects empty and oversized link arrays", () => {
    for (const causes of [[], Array(6).fill(cause), [randomUUID()]])
      expect(
        parseWorkspaceRecordProposal(
          rawProposal("link_countermeasure_causes", { causes }),
        ),
      ).toBeUndefined();
  });
  it.each(ops)(
    "prepares %s without writing, then blocks stale case",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      expect(f.mutate).not.toHaveBeenCalled();
      f.row.updated_at = "changed";
      expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
        false,
      );
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(ops)(
    "blocks closed, cancelled and noneligible draft case for %s",
    async (op) => {
      const f = fixture(op);
      for (const status of ["closed", "cancelled"]) {
        f.row.status = status;
        expect(
          (await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok,
        ).toBe(false);
      }
      f.row.status = "draft";
      expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
        !op.includes("countermeasure"),
      );
    },
  );
  it.each(ops)("enforces exact permission matrix for %s", async (op) => {
    const f = fixture(op);
    f.row.owner_membership_id = f.other;
    f.row.facilitator_membership_id = f.other;
    const canManage = [
      "reject_cause_hypothesis",
      "select_countermeasure",
      "reject_countermeasure",
    ].includes(op);
    const canVerify = [
      "verify_cause_hypothesis",
      "verify_current_condition_item",
    ].includes(op);
    const canContribute = op === "link_countermeasure_causes";
    scoped.mockResolvedValue(false);
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    f.row.owner_membership_id = f.member;
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      canManage || canContribute,
    );
    f.row.owner_membership_id = f.other;
    f.row.facilitator_membership_id = f.member;
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      canContribute,
    );
    f.row.facilitator_membership_id = f.other;
    f.participants.push({
      id: randomUUID(),
      organisation_id: f.org,
      case_id: f.caseId,
      membership_id: f.member,
      removed_at: null,
    });
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      canContribute,
    );
    f.participants.length = 0;
    for (const unit of [null, f.unitId]) {
      scoped.mockImplementation(
        async (p, id) =>
          p === "problem_solving.contribute" && (id ?? null) === unit,
      );
      expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
        canContribute,
      );
      scoped.mockImplementation(
        async (p, id) =>
          p === "problem_solving.manage" && (id ?? null) === unit,
      );
      expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
        canManage || (op === "verify_current_condition_item" && unit === null),
      );
      scoped.mockImplementation(
        async (p, id) =>
          p === "problem_solving.verify_cause" && (id ?? null) === unit,
      );
      expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
        canVerify,
      );
    }
  });
  it.each(ops)("blocks ineligible sites and entitlement for %s", async (op) => {
    const f = fixture(op),
      p = await prepare(f);
    expect(
      (
        await prepareWorkspaceCauseCountermeasureDecision({
          ...f.c,
          site: { ...f.c.site, mode: "all", activeSiteId: null },
        })
      ).ok,
    ).toBe(false);
    f.row.organisation_id = randomUUID();
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    f.row.organisation_id = f.org;
    f.row.organisation_unit_id = randomUUID();
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    f.row.organisation_unit_id = f.unitId;
    entitlement.mockResolvedValue({
      ok: false,
      error: "Professional required",
    });
    expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
      false,
    );
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    entitlement.mockResolvedValue({ ok: true });
    f.billing.length = 0;
    expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
      false,
    );
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    trial.mockResolvedValue({
      active: true,
      status: "provisioned",
      readOnly: false,
      expiresAt: "2099-12-31T00:00:00Z",
    });
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      true,
    );
    trial.mockResolvedValue({
      active: true,
      status: "expired",
      readOnly: true,
      expiresAt: "2020-01-01T00:00:00Z",
    });
    expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
      false,
    );
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each(ops)(
    "recovers %s after lost response, terminal state and double approval",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f),
        orig = f.mutate.getMockImplementation()!;
      f.mutate.mockImplementationOnce(async (name, args) => {
        await orig(name, args);
        throw Error("lost");
      });
      expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
        true,
      );
      expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
        true,
      );
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it.each(ops)("never repeats uncertain %s write", async (op) => {
    const f = fixture(op),
      p = await prepare(f);
    f.mutate.mockRejectedValueOnce(Error("lost"));
    expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
      false,
    );
    expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
      false,
    );
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each(ops.filter((op) => op !== "link_countermeasure_causes"))(
    "asks for ungrounded %s rationale",
    async (op) => {
      const f = fixture(op, { rationale: "Invented rationale" });
      f.c.userTexts.push("My answers: 1) Use Invented rationale? → No");
      const r = await prepareWorkspaceCauseCountermeasureDecision(f.c);
      expect(r.ok).toBe(false);
      expect(r).toHaveProperty("questionCard");
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it("asks for missing case and long record labels without UUIDs", async () => {
    const f = fixture("verify_current_condition_item", { target: null });
    expect(
      await prepareWorkspaceCauseCountermeasureDecision(f.c),
    ).toMatchObject({
      questionCard: { questions: [{ field_key: "case_reference" }] },
    });
    f.c.proposal = proposal("verify_current_condition_item", { item: null });
    f.condition.statement = "Long statement " + "pressure reading ".repeat(110);
    const r = await prepareWorkspaceCauseCountermeasureDecision(f.c);
    expect(r).toMatchObject({
      questionCard: {
        questions: [{ field_key: "current_condition_verify_item" }],
      },
    });
    if (r.ok || !("questionCard" in r) || !r.questionCard)
      throw Error("Expected question");
    expect(parseWorkspaceQuestionCard(r.questionCard)).toBeDefined();
    expect(JSON.stringify(r.questionCard)).not.toContain(f.itemId);
    const card = r.questionCard as {
      questions: Array<{ options: Array<{ value: string; label: string }> }>;
    };
    const selected = card.questions[0]!.options[0]!.value;
    f.c.proposal = proposal("verify_current_condition_item", {
      item: selected,
    });
    f.c.userTexts.push("My answers: 1) Which item? → " + selected);
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      true,
    );
  });
  it("blocks pending tests, interview-only supports, latest refutation and reviewer self-approval", async () => {
    const f = fixture("verify_cause_hypothesis");
    Object.assign(f.test, { completed_date: null });
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    Object.assign(f.test, {
      completed_date: "2026-12-20",
      method: " Interview ",
    });
    f.evidence.push({
      id: randomUUID(),
      organisation_id: f.org,
      problem_solving_case_id: f.caseId,
      hypothesis_id: f.hypothesisId,
    });
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    f.test.method = "Measurement / data";
    f.test.conclusion = "refutes";
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    f.test.conclusion = "supports";
    f.test.completed_by_membership_id = f.member;
    f.row.severity = "major";
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    f.row.severity = "critical";
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    f.test.completed_by_membership_id = f.other;
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      true,
    );
  });
  it("counts only hypothesis evidence and ignores cancelled or voided support", async () => {
    const f = fixture("verify_cause_hypothesis");
    Object.assign(f.test, { cancelled_at: "2026-12-20T11:00:00Z" });
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    Object.assign(f.test, {
      cancelled_at: null,
      voided_at: "2026-12-20T11:00:00Z",
    });
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    f.evidence.push({
      id: randomUUID(),
      organisation_id: f.org,
      problem_solving_case_id: f.caseId,
      hypothesis_id: null,
      hypothesis_test_id: f.test.id,
    });
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    f.evidence.push({
      id: randomUUID(),
      organisation_id: f.org,
      problem_solving_case_id: f.caseId,
      hypothesis_id: f.hypothesisId,
    });
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      true,
    );
  });
  it("refuses terminal hypotheses, superseded/verified items and non-proposed countermeasures", async () => {
    for (const op of ops) {
      const f = fixture(op);
      if (op === "verify_cause_hypothesis" || op === "reject_cause_hypothesis")
        f.hypothesis.status = "verified";
      else if (op === "verify_current_condition_item")
        f.condition.status = "superseded";
      else f.measure.status = "selected";
      expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
        false,
      );
    }
  });
  it("rejects all-existing and unverified links, recovers no partial links", async () => {
    const f = fixture("link_countermeasure_causes");
    f.verified.status = "testing";
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    f.verified.status = "verified";
    const p = await prepare(f);
    f.mutate.mockResolvedValueOnce({ data: 0, error: null });
    expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
      false,
    );
    expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
      false,
    );
    f.links.push({
      id: randomUUID(),
      organisation_id: f.org,
      countermeasure_id: f.countermeasureId,
      hypothesis_id: f.causeId,
      created_by_membership_id: f.other,
      created_at: "2026-12-20T10:00:00Z",
    });
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
  });
  it.each(["42501", "P0002", "22023", "23503", "23505", "23514", "55000"])(
    "maps %s without exposing raw DB errors",
    async (code) => {
      const f = fixture("verify_cause_hypothesis"),
        p = await prepare(f);
      f.mutate.mockResolvedValueOnce({
        data: null,
        error: { code, message: "SECRET INTERNAL DETAIL" },
      });
      const r = await applyWorkspaceCauseCountermeasureDecision(f.c, p);
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain("SECRET INTERNAL DETAIL");
    },
  );
  it.each(ops)("calls exact %s RPC and binds a signed receipt", async (op) => {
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
      const token = signWorkspaceApproval(binding, {
        causeCountermeasureDecisionPlan: p,
      })!;
      expect(token).toBeTruthy();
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
            input: { ...args.input, approvalToken: token + "tamper" },
          })
        ).ok,
      ).toBe(false);
      expect(
        (
          await applyValidatedWorkspaceProposal({
            ...args,
            input: {
              ...args.input,
              proposal: proposal(op === ops[0] ? ops[1] : ops[0]),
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
      expect((await applyValidatedWorkspaceProposal(args)).ok).toBe(true);
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      const expectedArgs = {
        verify_cause_hypothesis: {
          target_hypothesis_id: f.hypothesisId,
          target_verification_rationale: reason,
        },
        reject_cause_hypothesis: {
          target_hypothesis_id: f.hypothesisId,
          target_rejection_rationale: reason,
        },
        verify_current_condition_item: {
          target_item_id: f.itemId,
          target_verification_rationale: reason,
        },
        select_countermeasure: {
          target_countermeasure_id: f.countermeasureId,
          target_rationale: reason,
        },
        reject_countermeasure: {
          target_countermeasure_id: f.countermeasureId,
          target_rationale: reason,
        },
        link_countermeasure_causes: {
          target_countermeasure_id: f.countermeasureId,
          target_hypothesis_ids: [f.causeId],
        },
      };
      expect(f.mutate).toHaveBeenCalledExactlyOnceWith(op, expectedArgs[op]);
      f.billing.length = 0;
      expect((await applyValidatedWorkspaceProposal(args)).ok).toBe(false);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("refuses stale evidence/test links before verification", async () => {
    const f = fixture("verify_cause_hypothesis"),
      p = await prepare(f);
    f.test.method = "Interview";
    expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
      false,
    );
    expect(f.mutate).not.toHaveBeenCalled();
    f.test.method = "Measurement / data";
    f.evidence.push({
      id: randomUUID(),
      organisation_id: f.org,
      problem_solving_case_id: f.caseId,
      hypothesis_id: f.hypothesisId,
    });
    expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
      false,
    );
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each(ops)("refuses negated %s request", async (op) => {
    const f = fixture(op);
    f.c.userTexts = ["Don't " + f.c.userTexts[0]];
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each(["verify_current_condition_item", "select_countermeasure"] as const)(
    "allows absent optional %s rationale",
    async (op) => {
      const f = fixture(op, { rationale: null });
      const p = await prepare(f);
      expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
        true,
      );
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    "verify_cause_hypothesis",
    "reject_cause_hypothesis",
    "reject_countermeasure",
  ] as const)("requires %s rationale", async (op) => {
    const f = fixture(op, { rationale: null });
    const r = await prepareWorkspaceCauseCountermeasureDecision(f.c);
    expect(r.ok).toBe(false);
    expect(r).toHaveProperty("questionCard");
  });
  it.each(ops)("shows explicit decision status/warnings for %s", async (op) => {
    const f = fixture(op);
    const r = await prepareWorkspaceCauseCountermeasureDecision(f.c);
    expect(r.ok).toBe(true);
    if (!r.ok) throw Error(r.message);
    expect(JSON.stringify(r.preview)).toContain("PS-0007");
    if (op === "link_countermeasure_causes")
      expect(JSON.stringify(r.preview)).toContain("Existing links will remain");
    else if (op === "verify_current_condition_item")
      expect(JSON.stringify(r.preview)).toContain("cannot be verified again");
    else
      expect(JSON.stringify(r.preview)).toMatch(/final (selection )?decision/i);
    expect(JSON.stringify(r.preview)).not.toContain(f.caseId);
  });
  it("appends new verified cause links, preserving pre-existing links", async () => {
    const second = "Pressure difference causes leakage";
    const f = fixture("link_countermeasure_causes", {
      causes: [cause, second],
    });
    const secondId = randomUUID();
    f.hypotheses.push({ ...f.verified, id: secondId, statement: second });
    f.c.userTexts.push("My answers: 1) Which causes? → " + second);
    f.links.push({
      id: randomUUID(),
      organisation_id: f.org,
      countermeasure_id: f.countermeasureId,
      hypothesis_id: f.causeId,
      created_by_membership_id: f.other,
      created_at: "2026-12-20T10:00:00Z",
    });
    const p = await prepare(f);
    expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
      true,
    );
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith(
      "link_countermeasure_causes",
      {
        target_countermeasure_id: f.countermeasureId,
        target_hypothesis_ids: [secondId],
      },
    );
    expect(f.links.map((l) => l.hypothesis_id)).toEqual([f.causeId, secondId]);
  });
  it("fails closed on partial new cause link count", async () => {
    const second = "Pressure difference causes leakage",
      f = fixture("link_countermeasure_causes", { causes: [cause, second] });
    const secondId = randomUUID();
    f.hypotheses.push({ ...f.verified, id: secondId, statement: second });
    f.c.userTexts.push("My answers: 1) Which causes? → " + second);
    const p = await prepare(f);
    f.mutate.mockImplementationOnce(async () => {
      f.links.push({
        id: randomUUID(),
        organisation_id: f.org,
        countermeasure_id: f.countermeasureId,
        hypothesis_id: f.causeId,
        created_by_membership_id: f.member,
        created_at: new Date(Date.now() + 1).toISOString(),
      });
      return { data: 1, error: null };
    });
    expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
      false,
    );
    expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
      false,
    );
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("rejects links referencing hypotheses outside the case", async () => {
    const f = fixture("link_countermeasure_causes");
    f.verified.problem_solving_case_id = randomUUID();
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("asks for ambiguous case and refuses multiple numbered cases", async () => {
    const f = fixture("verify_cause_hypothesis", { target: "Filler" });
    f.c.userTexts.push("Verify cause on Filler");
    f.cases.push({ ...f.row, case_number: "PS-0008", id: randomUUID() });
    expect(
      await prepareWorkspaceCauseCountermeasureDecision(f.c),
    ).toMatchObject({
      questionCard: { questions: [{ field_key: "case_reference" }] },
    });
    f.c.proposal = proposal("verify_cause_hypothesis");
    f.c.userTexts.push("Verify the cause on PS-0007 and PS-0008");
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
  });
  it("rejects expired approvals and site changes", async () => {
    const f = fixture("verify_cause_hypothesis"),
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
      const token = signWorkspaceApproval(binding, {
        causeCountermeasureDecisionPlan: p,
      })!;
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
      const now = Date.now(),
        spy = vi.spyOn(Date, "now").mockReturnValue(now + 31 * 60 * 1000);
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
  it("refuses duplicate strings in cause array", () => {
    expect(
      parseWorkspaceRecordProposal(
        rawProposal("link_countermeasure_causes", {
          causes: [cause, cause.toUpperCase()],
        }),
      ),
    ).toBeUndefined();
  });
  it("fails closed on unreadable linked evidence or tests at approval", async () => {
    const f = fixture("verify_cause_hypothesis"),
      p = await prepare(f);
    for (const table of [
      "problem_solving_evidence_links",
      "problem_solving_hypothesis_tests",
    ]) {
      f.faults.add(table);
      expect((await applyWorkspaceCauseCountermeasureDecision(f.c, p)).ok).toBe(
        false,
      );
      f.faults.delete(table);
    }
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("does not reuse test or hypothesis text as an invented rationale", async () => {
    const f = fixture("verify_cause_hypothesis", { rationale: statement });
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    f.c.proposal = proposal("verify_cause_hypothesis", {
      rationale: f.test.actual_result,
    });
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
  });
});

describe("Required generated Step 29 strict name and withdrawal matrix", () => {
  it.each(ops)(
    "resolves only exact catalogue slots for %s",
    async (op) => {
      const failures: string[] = [];
      const target =
        op === "verify_current_condition_item"
          ? [item, "Which current condition item?"]
          : op.includes("countermeasure")
            ? [countermeasure, "Which countermeasure?"]
            : [statement, "Which hypothesis?"];
      const targets = [
        ["PS-0007", "Which case?"],
        ["Filler", "Which case?"],
        target,
        ...(op === "link_countermeasure_causes"
          ? [[cause, "Which causes?"]]
          : []),
      ];
      for (const [name, prompt] of targets) {
        const f =
          name === "Filler" ? fixture(op, { target: "Filler" }) : fixture(op);
        const request =
          name === "Filler"
            ? f.c.userTexts[0]!.replace("PS-0007", "Filler")
            : f.c.userTexts[0]!;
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
            const result = await prepareWorkspaceCauseCountermeasureDecision(
              f.c,
            );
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
  it.each(ops)("cancels every withdrawn %s request", async (op) => {
    const f = fixture(op);
    const request = f.c.userTexts[0]!;
    for (const phrase of cancelPhrases)
      for (const mode of cancelModes) {
        f.c.userTexts = cancelMessages(request, phrase, mode);
        expect(await prepareWorkspaceCauseCountermeasureDecision(f.c)).toEqual({
          ok: false,
          message: "OK, I won't make that change.",
        });
        expect(f.mutate).not.toHaveBeenCalled();
      }
  });
});

it("rejects a later nonexact case selection instead of falling back", async () => {
  const f = fixture("verify_cause_hypothesis");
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
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      false,
    );
    expect(f.mutate).not.toHaveBeenCalled();
  }
});

it.each(ops)(
  "keeps quoted withdrawal words as %s supplied content",
  async (op) => {
    for (const phrase of cancelPhrases) {
      const f = fixture(
        op,
        op === "link_countermeasure_causes"
          ? { causes: [phrase] }
          : { rationale: phrase },
      );
      if (op === "link_countermeasure_causes") f.verified.statement = phrase;
      f.c.userTexts = [
        f.c.userTexts[0]!.replace(
          op === "link_countermeasure_causes" ? cause : reason,
          '"' + phrase + '"',
        ),
      ];
      expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
        true,
      );
      expect(f.mutate).not.toHaveBeenCalled();
    }
  },
);

it.each(ops)(
  "accepts natural request before fake E2E fixture marker: %s",
  async (op) => {
    const f = fixture(op, { target: "Filler" });
    f.c.userTexts = [
      f.c.userTexts[0]!.replace("PS-0007", "Filler") +
        "\nfixture " +
        ["Filler", statement, item].join("|"),
    ];
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      true,
    );
  },
);

it("resolves an explicit list only when every cause is exact", async () => {
  const second = "Pressure difference causes leakage";
  const f = fixture("link_countermeasure_causes", { causes: [cause, second] });
  f.hypotheses.push({ ...f.verified, id: randomUUID(), statement: second });
  const request = f.c.userTexts[0]!;
  for (const value of [
    cause + " and " + second,
    '"' + cause + '", "' + second + '"',
  ]) {
    f.c.userTexts = [request.replace(cause, value)];
    expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
      true,
    );
  }
  f.c.userTexts = [request.replace(cause, cause + " and more and " + second)];
  expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
    false,
  );
  expect(f.mutate).not.toHaveBeenCalled();
});

describe("review natural requests and later corrections", () => {
  it.each(ops)(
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
        ...(request.includes("PS-0007: ")
          ? [request.replace("PS-0007: ", "PS-0007 - ")]
          : []),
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
        const result = await prepareWorkspaceCauseCountermeasureDecision(f.c);
        expect(result.ok, JSON.stringify({ message, result })).toBe(true);
        expect(f.mutate).not.toHaveBeenCalled();
      }
      for (const earlier of ["target: PS-0007", "The case is PS-0007"]) {
        f.c.userTexts = [
          earlier,
          request.replace("PS-0007", "the selected case"),
        ];
        const result = await prepareWorkspaceCauseCountermeasureDecision(f.c);
        expect(result.ok, JSON.stringify({ earlier, result })).toBe(true);
        expect(f.mutate).not.toHaveBeenCalled();
      }
      f.c.userTexts = [request.replace("PS-0007", namedCase + " (PS-0008)")];
      expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
        false,
      );
      expect(f.mutate).not.toHaveBeenCalled();
    },
    60000,
  );

  it.each(ops)(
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
        const result = await prepareWorkspaceCauseCountermeasureDecision(f.c);
        expect(result.ok, JSON.stringify({ correction, result })).toBe(false);
        expectUniqueReportCard(result);
        expect(f.mutate).not.toHaveBeenCalled();
      }
      f.c.userTexts = [request, 'Reason: "Actually use PS-0008 instead"'];
      expect((await prepareWorkspaceCauseCountermeasureDecision(f.c)).ok).toBe(
        true,
      );
      for (const followup of [
        "Use gloves when handling the seal",
        "Change gloves when handling the seal",
        "Select gloves when handling the seal",
      ]) {
        f.c.userTexts = [request, followup];
        const result = await prepareWorkspaceCauseCountermeasureDecision(f.c);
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
        const result = await prepareWorkspaceCauseCountermeasureDecision(
          correctedCase.c,
        );
        expect(result.ok, JSON.stringify({ correction, result })).toBe(true);
        expect(correctedCase.mutate).not.toHaveBeenCalled();
      }
    },
    60000,
  );

  it.each(ops)(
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
            const result = await prepareWorkspaceCauseCountermeasureDecision(
              f.c,
            );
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
