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
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  parseWorkspaceQuestionCard,
  type WorkspaceHypothesisProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceHypothesis,
  applyWorkspaceHypothesis,
} from "@/app/(platform)/platform/leanai/assistant/hypothesis-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { permission, scoped, entitlement, scope } = vi.hoisted(() => ({
  permission: vi.fn(),
  scoped: vi.fn(),
  entitlement: vi.fn(),
  scope: vi.fn(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: permission,
  currentMemberHasScopedPermission: scoped,
  currentMemberHasGrantPermission: vi.fn(),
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
type Draft = WorkspaceHypothesisProposal["hypothesis"];
function proposal(d: Partial<Draft> = {}): WorkspaceHypothesisProposal {
  return {
    type: "problem_solving.create_hypothesis",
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
    hypothesis: {
      target: "PS-0007",
      statement: "Worn seal causes leakage",
      category: null,
      rationale: null,
      ...d,
    },
    why: "Create proposed hypothesis",
  };
}
function fixture(d: Partial<Draft> = {}) {
  const siteId = randomUUID(),
    orgId = randomUUID(),
    member = randomUUID(),
    other = randomUUID(),
    unitId = randomUUID(),
    caseId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Packing", code: "PACK" }],
    locked: false,
  };
  const row = {
    id: caseId,
    organisation_id: orgId,
    site_unit_id: siteId,
    organisation_unit_id: unitId,
    owner_membership_id: member,
    facilitator_membership_id: member,
    case_number: "PS-0007" as string | null,
    title: "Leaking filler",
    status: "draft",
    updated_at: "2026-12-21T10:00:00Z",
  };
  const cases = [row],
    hypotheses: Record<string, unknown>[] = [];
  let snapshotFails = false,
    caseFails = false,
    visible = true,
    hypothesisVisible = true;
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    let data: Record<string, unknown>[] =
      table === "problem_solving_cases" && visible
        ? [...cases]
        : table === "problem_solving_hypotheses" && hypothesisVisible
          ? [...hypotheses]
          : [];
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
      order: () => q,
      range: async (a: number, b: number) => ({
        data: data.slice(a, b + 1),
        error: (table === "problem_solving_cases" ? caseFails : snapshotFails)
          ? { message: "read failed" }
          : null,
      }),
      maybeSingle: async () => ({
        data: data[0] ?? null,
        error: (table === "problem_solving_cases" ? caseFails : snapshotFails)
          ? { message: "read failed" }
          : null,
      }),
    };
    return q;
  });
  const mutate = vi.fn(
    async (
      args: Record<string, unknown>,
    ): Promise<{
      data: unknown;
      error: { code: string; message: string } | null;
    }> => {
      const id = randomUUID();
      hypotheses.push({
        id,
        organisation_id: orgId,
        problem_solving_case_id: args.target_problem_solving_case_id,
        created_by_membership_id: member,
        created_at: new Date(Date.now() + 1).toISOString(),
        statement: args.target_statement,
        category: args.target_category ?? null,
        parent_hypothesis_id: args.target_parent_hypothesis_id ?? null,
        rationale: args.target_rationale ?? null,
        status: "proposed",
      });
      return { data: id, error: null };
    },
  );
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "create_hypothesis") return mutate(args);
    throw Error(name);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(d),
    userTexts: ["Add hypothesis to PS-0007: Worn seal causes leakage"],
  };
  const seed = async (fields: Record<string, unknown> = {}) => {
    await mutate({
      target_problem_solving_case_id: caseId,
      target_statement: "Worn seal causes leakage",
      target_parent_hypothesis_id: null,
    });
    Object.assign(hypotheses.at(-1)!, fields);
    mutate.mockClear();
  };
  return {
    c,
    row,
    cases,
    hypotheses,
    mutate,
    rpc,
    caseId,
    siteId,
    unitId,
    member,
    other,
    seed,
    failSnapshot: () => {
      snapshotFails = true;
    },
    failCases: () => {
      caseFails = true;
    },
    hideCase: () => {
      visible = false;
    },
    hideHypothesiss: () => {
      hypothesisVisible = false;
    },
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceHypothesis(f.c);
  if (!r.ok) throw Error(r.message);
  return r.hypothesisPlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
});
describe("problem_solving.create_hypothesis", () => {
  it("strict parser and nullable schema preserve older proposals", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    const partial = proposal({ target: null, statement: null });
    expect(parseWorkspaceRecordProposal(partial)).toEqual(partial);
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("hypothesis");
    expect(schema.properties.type.enum).toContain(
      "problem_solving.create_hypothesis",
    );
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
      parseWorkspaceRecordProposal({ ...legacy, hypothesis: null }),
    ).toEqual(parseWorkspaceRecordProposal(legacy));
    expect(
      parseWorkspaceRecordProposal({
        ...legacy,
        hypothesis: proposal().hypothesis,
      }),
    ).toBeUndefined();
  });
  it("does not expose raw UUIDs in case label previews", async () => {
    const f = fixture();
    const rawId = randomUUID();
    f.row.title = "Filler reference " + rawId;
    const result = await prepareWorkspaceHypothesis(f.c);
    expect(result.ok).toBe(true);
    if (result.ok) expect(JSON.stringify(result.preview)).not.toContain(rawId);
  });
  it("keeps case draft parsing unchanged and permits long numbered options", () => {
    const draft = {
      type: "problem_solving_case.create",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      why: "Investigate",
      project: null,
      problem_solving_case: {
        title: "Defective seals",
        organisation_unit_id: randomUUID(),
        owner_membership_id: null,
        problem_statement: "Seal failure",
        priority: "medium",
        severity: "major",
        method_version_id: null,
      },
    };
    expect(parseWorkspaceRecordProposal(draft)?.type).toBe(
      "problem_solving_case.create",
    );
    expect(
      parseWorkspaceRecordProposal({ ...draft, hypothesis: null }),
    ).toEqual(parseWorkspaceRecordProposal(draft));
    expect(
      parseWorkspaceRecordProposal({
        ...draft,
        hypothesis: proposal().hypothesis,
      }),
    ).toBeUndefined();
    const question = {
      id: "case_q",
      field_key: "case_reference",
      prompt: "Which case?",
      allow_custom: true,
      options: [{ label: "PS-0007 · " + "x".repeat(130), value: "PS-0007" }],
    };
    expect(parseWorkspaceQuestionCard({ questions: [question] })).toEqual({
      questions: [question],
    });
  });
  it.each([
    { target: randomUUID() },
    { target: "x".repeat(161) },
    { statement: "x".repeat(2001) },
    { rationale: "x".repeat(4001) },
    { category: "x".repeat(201) },
    { parent_hypothesis_id: randomUUID() },
    { statement: "" },
    { statement: "bad\ntext" },
    { rationale: "<unsafe>" },
    { owner: "me" },
  ])("rejects %j", (d) =>
    expect(
      parseWorkspaceRecordProposal({
        ...proposal(),
        hypothesis: { ...proposal().hypothesis, ...d },
      }),
    ).toBeUndefined(),
  );
  it.each(["draft", "active"])(
    "allows %s on owner permission",
    async (status) => {
      const f = fixture();
      f.row.status = status;
      scoped.mockResolvedValue(false);
      expect(await prepare(f)).toMatchObject({
        caseId: f.caseId,
        status,
        unitId: f.unitId,
        statement: "Worn seal causes leakage",
        rationale: null,
      });
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(["closed", "cancelled"])("refuses %s", async (status) => {
    const f = fixture();
    f.row.status = status;
    expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("closed or cancelled"),
    });
  });
  it.each(["ps-0007", "Leaking  filler", "PS-0007 · Leaking filler"])(
    "matches %s",
    async (target) => {
      const f = fixture({ target });
      f.c.userTexts.push("Use " + target);
      expect(await prepare(f)).toMatchObject({ caseId: f.caseId });
    },
  );
  it("offers open cases by number or unique draft title, excludes closed and cross-site cases", async () => {
    const f = fixture({ target: null });
    f.cases.push(
      { ...f.row, id: randomUUID(), case_number: null, title: "Draft case" },
      { ...f.row, id: randomUUID(), case_number: "PS-0008", status: "closed" },
      {
        ...f.row,
        id: randomUUID(),
        case_number: "PS-0009",
        site_unit_id: randomUUID(),
      },
    );
    expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            field_key: "case_reference",
            allow_custom: true,
            options: [
              { label: "PS-0007 · Leaking filler", value: "PS-0007" },
              { label: "Draft case", value: "Draft case" },
            ],
          },
        ],
      },
    });
  });
  it("asks numbered options for ambiguity; refuses indistinguishable drafts", async () => {
    const f = fixture({ target: "Leaking filler" });
    f.c.userTexts.push("Leaking filler");
    f.cases.push({ ...f.row, id: randomUUID(), case_number: "PS-0008" });
    expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            field_key: "case_reference",
            options: [{ value: "PS-0007" }, { value: "PS-0008" }],
          },
        ],
      },
    });
    f.cases[1]!.case_number = null;
    expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
  });
  it("refuses unknown, other site, several references and unverified case list", async () => {
    const f = fixture({ target: "Unknown" });
    expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
    f.c.proposal = proposal();
    f.row.site_unit_id = randomUUID();
    expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
    f.row.site_unit_id = f.siteId;
    f.c.userTexts.push("PS-0007 and PS-0008");
    expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("one Problem Solving case"),
    });
    f.failCases();
    expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("cases could not be verified"),
    });
  });
  it("refuses model-invented case reference", async () => {
    const f = fixture();
    f.c.userTexts = ["Worn seal causes leakage"];
    expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "case_reference" }] },
    });
  });
  it("requires site and entitlement, permits organisation/scoped manage or owner only", async () => {
    const f = fixture();
    expect(
      await prepareWorkspaceHypothesis({
        ...f.c,
        site: { ...f.c.site, mode: "all", activeSiteId: null },
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("specific site"),
    });
    entitlement.mockResolvedValue({
      ok: false,
      error: "Problem solving is on Professional",
    });
    expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
      ok: false,
      message: "Problem solving is on Professional",
    });
    entitlement.mockResolvedValue({ ok: true });
    f.row.owner_membership_id = f.other;
    scoped.mockResolvedValue(false);
    permission.mockResolvedValue(true);
    scoped.mockImplementation(async (p) => p === "problem_solving.contribute");
    expect((await prepareWorkspaceHypothesis(f.c)).ok).toBe(false);
    scoped.mockResolvedValue(false);
    expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    scoped.mockImplementation(
      async (p, id) => p === "problem_solving.manage" && id === f.unitId,
    );
    expect((await prepareWorkspaceHypothesis(f.c)).ok).toBe(true);
    scoped.mockImplementation(
      async (p, id) => p === "problem_solving.manage" && !id,
    );
    expect((await prepareWorkspaceHypothesis(f.c)).ok).toBe(true);
  });
  it.each([null, "Invented", "What hypothesis statement should be added?"])(
    "asks for missing or fabricated statement %s",
    async (statement) => {
      const f = fixture({ statement });
      f.c.userTexts.push(
        "My answers: 1) What hypothesis statement should be added? → Worn seal causes leakage",
      );
      expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
        questionCard: {
          questions: [
            {
              field_key: "hypothesis_statement",
              prompt: "What hypothesis statement should be added?",
            },
          ],
        },
      });
    },
  );
  it("grounds statement in Question Card answers and drops invented rationale", async () => {
    const f = fixture({ rationale: "Invented" });
    f.c.userTexts = [
      "Add hypothesis",
      "My answers: 1) Which Problem Solving case is this hypothesis for? → PS-0007",
      "My answers: 1) What hypothesis statement should be added? → Worn seal causes leakage",
    ];
    expect(await prepare(f)).toMatchObject({
      rationale: null,
      statement: "Worn seal causes leakage",
    });
  });
  it("does not infer optional category or rationale from statement or prompt", async () => {
    const f = fixture({ category: "seal", rationale: "causes leakage" });
    f.c.userTexts.push("My answers: 1) Category: seal? → none");
    expect(await prepare(f)).toMatchObject({ category: null, rationale: null });
  });
  it("passes only separately supplied optional fields and explicit null parent", async () => {
    const f = fixture({ category: "machine", rationale: "Age-related wear" });
    f.c.userTexts.push("Category: machine; rationale: Age-related wear");
    const p = await prepare(f);
    expect((await applyWorkspaceHypothesis(f.c, p)).ok).toBe(true);
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith("create_hypothesis", {
      target_problem_solving_case_id: f.caseId,
      target_statement: "Worn seal causes leakage",
      target_parent_hypothesis_id: null,
      target_category: "machine",
      target_rationale: "Age-related wear",
    });
  });
  it("rejects a new child hypothesis during lost-response recovery", async () => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed({ parent_hypothesis_id: randomUUID() });
    expect((await applyWorkspaceHypothesis(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("warns of identical existing hypothesis and creates another only on approval", async () => {
    const f = fixture();
    await f.seed();
    const r = await prepareWorkspaceHypothesis(f.c);
    expect(r).toMatchObject({
      ok: true,
      preview: { note: expect.stringContaining("already has a hypothesis") },
    });
    const p = await prepare(f);
    expect(p.existingHypothesisIds).toHaveLength(1);
    const applied = await applyWorkspaceHypothesis(f.c, p);
    expect(applied).toMatchObject({
      ok: true,
      href: "/platform/problem-solving/" + f.caseId,
      label: "Worn seal causes leakage",
    });
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_problem_solving_case_id: f.caseId,
      target_statement: "Worn seal causes leakage",
      target_parent_hypothesis_id: null,
    });
    expect(f.hypotheses).toHaveLength(2);
    expect(f.row.status).toBe("draft");
    expect(await applyWorkspaceHypothesis(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("sends user-supplied rationale only", async () => {
    const f = fixture({ rationale: "Prevent cross contamination" });
    f.c.userTexts.push("Rationale: Prevent cross contamination");
    const p = await prepare(f);
    expect(await applyWorkspaceHypothesis(f.c, p)).toMatchObject({ ok: true });
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith("create_hypothesis", {
      target_problem_solving_case_id: f.caseId,
      target_statement: "Worn seal causes leakage",
      target_parent_hypothesis_id: null,
      target_rationale: "Prevent cross contamination",
    });
  });
  it("pages readable cases and hypotheses", async () => {
    const f = fixture();
    for (let i = 0; i < 505; i++)
      f.cases.unshift({
        ...f.row,
        id: randomUUID(),
        case_number: "PS-" + (10000 + i),
        title: "Other case",
      });
    await f.seed();
    for (let i = 0; i < 505; i++)
      f.hypotheses.push({ ...f.hypotheses[0], id: randomUUID() });
    expect((await prepare(f)).existingHypothesisIds).toHaveLength(506);
  });
  it("refuses failed hypothesis snapshot", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.failSnapshot();
    expect(await prepareWorkspaceHypothesis(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining(
        "existing hypotheses could not be verified",
      ),
    });
    expect((await applyWorkspaceHypothesis(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each(["closed", "active", "updated_at", "unit", "removed"] as const)(
    "refuses stale %s",
    async (change) => {
      const f = fixture();
      await f.seed();
      const p = await prepare(f);
      if (change === "updated_at") f.row.updated_at = "changed";
      else if (change === "unit") f.row.organisation_unit_id = f.siteId;
      else if (change === "removed") f.hypotheses.length = 0;
      else f.row.status = change;
      expect(await applyWorkspaceHypothesis(f.c, p)).toMatchObject({
        ok: false,
        message: expect.stringContaining("changed since"),
      });
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it("recovers exact new hypothesis after lost response, ignoring old hypothesis", async () => {
    const f = fixture();
    await f.seed();
    const p = await prepare(f),
      orig = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      await orig(args);
      throw Error("lost");
    });
    expect(await applyWorkspaceHypothesis(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(await applyWorkspaceHypothesis(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("never retries unclear result with empty readback", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.mutate.mockRejectedValueOnce(Error("lost"));
    expect((await applyWorkspaceHypothesis(f.c, p)).ok).toBe(false);
    expect((await applyWorkspaceHypothesis(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("never retries when recovery read fails", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.mutate.mockImplementationOnce(async () => {
      f.failSnapshot();
      throw Error("lost");
    });
    expect(await applyWorkspaceHypothesis(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("could not be verified"),
    });
    expect((await applyWorkspaceHypothesis(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each([
    { statement: "Other" },
    { rationale: "Other" },
    { created_at: "2020-01-01" },
  ])("refuses unrelated new caller hypothesis %j", async (fields) => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed(fields);
    expect((await applyWorkspaceHypothesis(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses several matches", async () => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed();
    await f.seed();
    expect((await applyWorkspaceHypothesis(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("ignores another member's new hypothesis", async () => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed({ created_by_membership_id: f.other });
    expect((await applyWorkspaceHypothesis(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["42501", "permission"],
    ["P0002", "couldn't find"],
    ["22023", "could not be added"],
    ["23514", "could not be added"],
    ["55000", "could not be added"],
  ])("maps %s", async (code, message) => {
    const f = fixture(),
      p = await prepare(f);
    f.mutate.mockResolvedValueOnce({
      data: null,
      error: { code, message: "failed" },
    });
    expect(await applyWorkspaceHypothesis(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining(message),
    });
  });
  it("known success warns on missing hypothesis and falls back to portfolio if case unreadable", async () => {
    const f = fixture(),
      p = await prepare(f),
      orig = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      const r = await orig(args);
      f.hideHypothesiss();
      f.hideCase();
      return r;
    });
    expect(await applyWorkspaceHypothesis(f.c, p)).toMatchObject({
      ok: true,
      href: "/platform/problem-solving",
      warning: expect.stringContaining("could not be verified on the case"),
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("binds signed approval and replays receipt", async () => {
    const f = fixture();
    const plan = await prepare(f);
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
    try {
      const binding = {
        proposal: f.c.proposal,
        organisationId: f.c.organisationId,
        membershipId: f.c.membershipId,
        siteMode: "site",
        siteUnitId: f.siteId,
        sessionId: randomUUID(),
        turnId: randomUUID(),
        proposalKey: randomUUID(),
      };
      const token = signWorkspaceApproval(binding, {
        hypothesisPlan: plan,
      })!;
      expect(token).toBeTruthy();
      const args = {
        input: { ...binding, approvalToken: token },
        supabase: f.c.supabase,
        site: f.c.site,
        organisationId: f.c.organisationId,
        membershipId: f.c.membershipId,
      };
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        recordType: "problem_solving_hypothesis",
      });
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      expect(f.mutate).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("required strict hypothesis name and withdrawal matrix", () => {
  it.each(["PS-0007", "Leaking filler"])(
    "resolves full case slots only: %s",
    async (target) => {
      const variants = [
        ...nameVariants(target),
        ...["0", "-B"].map((suffix) => ({ value: target + suffix, ok: false })),
        { value: "North " + target, ok: false },
      ];
      for (const variant of variants)
        for (const mode of nameModes) {
          const f = fixture({ target });
          const request = f.c.userTexts[0]!.replace("PS-0007", target);
          f.c.userTexts = nameMessages(
            request,
            target,
            variant.value,
            mode,
            "Which Problem Solving case?",
          );
          const r = await prepareWorkspaceHypothesis(f.c);
          expect(r.ok, JSON.stringify({ mode, variant, result: r })).toBe(
            variant.ok,
          );
          expectUniqueReportCard(r);
          expect(f.mutate).not.toHaveBeenCalled();
        }
      const f = fixture({ target });
      f.c.userTexts = [
        "Use " + target,
        ...f.c.userTexts.map((text) => text.replace("PS-0007", target)),
      ];
      expect((await prepareWorkspaceHypothesis(f.c)).ok).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    },
    60000,
  );
  it("accepts the displayed case label, including a shortened card label", async () => {
    for (const title of [
      "Leaking filler",
      "Leaking filler " + "diagnostic detail ".repeat(14),
    ]) {
      const displayed = ("PS-0007 · " + title).slice(0, 160).trim();
      const f = fixture({ target: displayed });
      f.row.title = title;
      const request = f.c.userTexts[0]!.replace("PS-0007", "");
      f.c.userTexts = [
        request,
        "My answers: 1) Which Problem Solving case? → " + displayed,
      ];
      expect((await prepareWorkspaceHypothesis(f.c)).ok, title).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
  });
  it("does not fall back to an earlier known case after an invalid explicit reply", async () => {
    for (const target of ["PS-0007", "Leaking filler"]) {
      for (const reply of [
        "My answers: 1) Which Problem Solving case should I use? → " +
          target +
          " Phase Two",
        "Use " + target + " Phase Two",
      ]) {
        const f = fixture({ target });
        f.c.userTexts = [f.c.userTexts[0]!.replace("PS-0007", target), reply];
        const r = await prepareWorkspaceHypothesis(f.c);
        expect(r.ok, reply).toBe(false);
        expectUniqueReportCard(r);
        expect(f.mutate).not.toHaveBeenCalled();
      }
    }
  });
  it("keeps a withdrawal until the user requests the operation again", async () => {
    const f = fixture();
    const request = f.c.userTexts[0]!;
    f.c.userTexts = [
      request,
      "Scratch that",
      "My answers: 1) Which Problem Solving case? → PS-0007",
    ];
    expect(await prepareWorkspaceHypothesis(f.c)).toEqual({
      ok: false,
      message: "OK, I won't make that change.",
    });
    f.c.userTexts.push(request);
    expect((await prepareWorkspaceHypothesis(f.c)).ok).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("cancels every withdrawal in all three modes", async () => {
    for (const phrase of cancelPhrases)
      for (const mode of cancelModes) {
        const f = fixture();
        f.c.userTexts = cancelMessages(f.c.userTexts[0]!, phrase, mode);
        const r = await prepareWorkspaceHypothesis(f.c);
        expect(r, JSON.stringify({ phrase, mode })).toMatchObject({
          ok: false,
          message: "OK, I won't make that change.",
        });
        expect(r).not.toHaveProperty("questionCard");
        expect(f.mutate).not.toHaveBeenCalled();
      }
  }, 60000);
  it("retains quoted withdrawal words as supplied content", async () => {
    for (const phrase of cancelPhrases) {
      const original = "Worn seal causes leakage";
      const f = fixture({ statement: original + ". " + phrase });
      f.c.userTexts = [
        f.c.userTexts[0]!.replace(
          original,
          '"' + original + ". " + phrase + '"',
        ),
      ];
      const r = await prepareWorkspaceHypothesis(f.c);
      expect(r.ok, phrase).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
  });
});

describe("review natural requests and later corrections", () => {
  it("preserves natural polite request and exact case variants", async () => {
    const f = fixture();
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
      const result = await prepareWorkspaceHypothesis(f.c);
      expect(result.ok, JSON.stringify({ message, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    for (const earlier of ["target: PS-0007", "The case is PS-0007"]) {
      f.c.userTexts = [
        earlier,
        request.replace("PS-0007", "the selected case"),
      ];
      const result = await prepareWorkspaceHypothesis(f.c);
      expect(result.ok, JSON.stringify({ earlier, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    f.c.userTexts = [request.replace("PS-0007", namedCase + " (PS-0008)")];
    expect((await prepareWorkspaceHypothesis(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  }, 60000);

  it("honours later case corrections without falling back", async () => {
    const f = fixture();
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
      const result = await prepareWorkspaceHypothesis(f.c);
      expect(result.ok, JSON.stringify({ correction, result })).toBe(false);
      expectUniqueReportCard(result);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    f.c.userTexts = [request, 'Reason: "Actually use PS-0008 instead"'];
    expect((await prepareWorkspaceHypothesis(f.c)).ok).toBe(true);
    for (const followup of [
      "Use gloves when handling the seal",
      "Change gloves when handling the seal",
      "Select gloves when handling the seal",
    ]) {
      f.c.userTexts = [request, followup];
      const result = await prepareWorkspaceHypothesis(f.c);
      expect(result.ok, JSON.stringify({ followup, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    const correctedCase = fixture({ target: "PS-0008" });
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
      const result = await prepareWorkspaceHypothesis(correctedCase.c);
      expect(result.ok, JSON.stringify({ correction, result })).toBe(true);
      expect(correctedCase.mutate).not.toHaveBeenCalled();
    }
  }, 60000);

  it("cancels polite withdrawals in every turn mode", async () => {
    const f = fixture();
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
          const result = await prepareWorkspaceHypothesis(f.c);
          expect(result, JSON.stringify({ phrase, mode })).toEqual({
            ok: false,
            message: "OK, I won't make that change.",
          });
          expect(f.mutate).not.toHaveBeenCalled();
        }
  }, 60000);
});

it("review natural supplied free text beginning Use is not a case correction", async () => {
  const text = "Use tape on bad batch";
  const f = fixture({ statement: text });
  f.c.userTexts = ["Add hypothesis to PS-0007", text];
  const result = await prepareWorkspaceHypothesis(f.c);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  expect(f.mutate).not.toHaveBeenCalled();
});
