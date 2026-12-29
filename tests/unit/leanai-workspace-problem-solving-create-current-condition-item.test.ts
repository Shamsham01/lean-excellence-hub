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
  type WorkspaceCurrentConditionItemProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceCurrentConditionItem,
  applyWorkspaceCurrentConditionItem,
} from "@/app/(platform)/platform/leanai/assistant/current-condition-item-plan";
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
type Draft = WorkspaceCurrentConditionItemProposal["current_condition_item"];
function proposal(
  d: Partial<Draft> = {},
): WorkspaceCurrentConditionItemProposal {
  return {
    type: "problem_solving.create_current_condition_item",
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
    current_condition_item: {
      target: "PS-0007",
      statement: "Filler seal leaks during start-up",
      category: "observation",
      ...d,
    },
    why: "Add current condition item",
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
    facilitator_membership_id: other,
    case_number: "PS-0007" as string | null,
    title: "Leaking filler",
    status: "draft",
    updated_at: "2026-12-21T10:00:00Z",
  };
  const cases = [row],
    items: Record<string, unknown>[] = [];
  let snapshotFails = false,
    caseFails = false,
    visible = true,
    itemVisible = true;
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    let data: Record<string, unknown>[] =
      table === "problem_solving_cases" && visible
        ? [...cases]
        : table === "problem_solving_current_condition_items" && itemVisible
          ? [...items]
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
      items.push({
        id,
        organisation_id: orgId,
        case_id: args.target_case_id,
        created_by_membership_id: member,
        created_at: new Date(Date.now() + 1).toISOString(),
        statement: args.target_statement,
        category: args.target_category,
        status: "active",
      });
      return { data: id, error: null };
    },
  );
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "create_current_condition_item") return mutate(args);
    throw Error(name);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(d),
    userTexts: [
      "Add current condition item to PS-0007 observation: Filler seal leaks during start-up",
    ],
  };
  const seed = async (fields: Record<string, unknown> = {}) => {
    await mutate({
      target_case_id: caseId,
      target_statement: "Filler seal leaks during start-up",
      target_category: "observation",
    });
    Object.assign(items.at(-1)!, fields);
    mutate.mockClear();
  };
  return {
    c,
    row,
    cases,
    items,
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
    hideItems: () => {
      itemVisible = false;
    },
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceCurrentConditionItem(f.c);
  if (!r.ok) throw Error(r.message);
  return r.currentConditionItemPlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
});
describe("problem_solving.create_current_condition_item", () => {
  it("strict parser and nullable schema preserve older proposals", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    const partial = proposal({ target: null, statement: null, category: null });
    expect(parseWorkspaceRecordProposal(partial)).toEqual(partial);
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("current_condition_item");
    expect(schema.properties.type.enum).toContain(
      "problem_solving.create_current_condition_item",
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
    expect(parseWorkspaceRecordProposal(legacy)?.type).toBe("action.create");
    expect(
      parseWorkspaceRecordProposal({ ...legacy, current_condition_item: null }),
    ).toEqual(parseWorkspaceRecordProposal(legacy));
    expect(
      parseWorkspaceRecordProposal({
        ...legacy,
        current_condition_item: proposal().current_condition_item,
      }),
    ).toBeUndefined();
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
      parseWorkspaceRecordProposal({ ...draft, current_condition_item: null }),
    ).toEqual(parseWorkspaceRecordProposal(draft));
    expect(
      parseWorkspaceRecordProposal({
        ...draft,
        current_condition_item: proposal().current_condition_item,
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
    { category: "unknown" },
    { statement: "" },
    { statement: "bad\ntext" },
    { category: "<unsafe>" },
    { owner: "me" },
  ])("rejects %j", (d) =>
    expect(
      parseWorkspaceRecordProposal({
        ...proposal(),
        current_condition_item: { ...proposal().current_condition_item, ...d },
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
        statement: "Filler seal leaks during start-up",
        category: "observation",
      });
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(["closed", "cancelled"])("refuses %s", async (status) => {
    const f = fixture();
    f.row.status = status;
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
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
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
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
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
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
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
  });
  it("refuses unknown, other site, several references and unverified case list", async () => {
    const f = fixture({ target: "Unknown" });
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
    f.c.proposal = proposal();
    f.row.site_unit_id = randomUUID();
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
    f.row.site_unit_id = f.siteId;
    f.c.userTexts.push("PS-0007 and PS-0008");
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("one Problem Solving case"),
    });
    f.failCases();
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("cases could not be verified"),
    });
  });
  it("refuses model-invented case reference", async () => {
    const f = fixture();
    f.c.userTexts = ["Filler seal leaks during start-up"];
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "case_reference" }] },
    });
  });
  it("requires site and entitlement, permits organisation/scoped manage or owner", async () => {
    const f = fixture();
    expect(
      await prepareWorkspaceCurrentConditionItem({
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
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      ok: false,
      message: "Problem solving is on Professional",
    });
    entitlement.mockResolvedValue({ ok: true });
    f.row.owner_membership_id = f.other;
    f.row.facilitator_membership_id = f.other;
    scoped.mockResolvedValue(false);
    permission.mockResolvedValue(true);
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    scoped.mockImplementation(
      async (p, id) => p === "problem_solving.manage" && id === f.unitId,
    );
    expect((await prepareWorkspaceCurrentConditionItem(f.c)).ok).toBe(true);
    scoped.mockImplementation(
      async (p, id) => p === "problem_solving.manage" && !id,
    );
    expect((await prepareWorkspaceCurrentConditionItem(f.c)).ok).toBe(true);
  });
  it.each([
    null,
    "Invented",
    "What current condition statement should be added?",
  ])("asks for missing or fabricated statement %s", async (statement) => {
    const f = fixture({ statement });
    f.c.userTexts.push(
      "My answers: 1) What current condition statement should be added? → Filler seal leaks during start-up",
    );
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            field_key: "current_condition_statement",
            prompt: "What current condition statement should be added?",
          },
        ],
      },
    });
  });
  it("grounds category and statement only in actual Question Card answers", async () => {
    const f = fixture();
    f.c.userTexts = [
      "Add current condition item",
      "My answers: 1) Which case? → PS-0007",
      "My answers: 1) Which category? → Observation",
      "My answers: 1) What statement? → Filler seal leaks during start-up",
    ];
    expect(await prepare(f)).toMatchObject({
      category: "observation",
      statement: "Filler seal leaks during start-up",
    });
    f.c.userTexts[2] =
      "My answers: 1) Observation or measured fact? → Recorded fact";
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      questionCard: {
        questions: [{ field_key: "current_condition_category" }],
      },
    });
  });
  it.each([
    "observation",
    "measured_fact",
    "recorded_fact",
    "assumption",
    "constraint_context",
  ] as const)("accepts explicitly supplied %s", async (category) => {
    const f = fixture({ category });
    f.c.userTexts.push("Category: " + category);
    expect(await prepare(f)).toMatchObject({ category });
  });
  it("does not infer a category from the statement or accept an older conflicting choice", async () => {
    const f = fixture({ statement: "This observation was recorded on Monday" });
    f.c.userTexts = ["PS-0007: This observation was recorded on Monday"];
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      questionCard: {
        questions: [{ field_key: "current_condition_category" }],
      },
    });
    f.c.userTexts.push("Observation", "Measured fact");
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      questionCard: {
        questions: [{ field_key: "current_condition_category" }],
      },
    });
  });
  it("asks for category with all five exact choices", async () => {
    const f = fixture({ category: null });
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            field_key: "current_condition_category",
            allow_custom: false,
            options: [
              { label: "Observation", value: "observation" },
              { label: "Measured fact", value: "measured_fact" },
              { label: "Recorded fact", value: "recorded_fact" },
              { label: "Assumption", value: "assumption" },
              { label: "Constraint / context", value: "constraint_context" },
            ],
          },
        ],
      },
    });
  });
  it.each(["problem_solving.contribute", "problem_solving.manage"])(
    "permits %s only on org or case unit",
    async (permission) => {
      const f = fixture();
      f.row.owner_membership_id = f.other;
      scoped.mockImplementation(
        async (p, id) => p === permission && id === f.unitId,
      );
      expect((await prepareWorkspaceCurrentConditionItem(f.c)).ok).toBe(true);
      scoped.mockImplementation(async (p, id) => p === permission && !id);
      expect((await prepareWorkspaceCurrentConditionItem(f.c)).ok).toBe(true);
      f.row.organisation_unit_id = randomUUID();
      expect((await prepareWorkspaceCurrentConditionItem(f.c)).ok).toBe(false);
    },
  );
  it("allows facilitator with no scoped permission", async () => {
    const f = fixture();
    f.row.owner_membership_id = f.other;
    f.row.facilitator_membership_id = f.member;
    scoped.mockResolvedValue(false);
    expect((await prepareWorkspaceCurrentConditionItem(f.c)).ok).toBe(true);
  });
  it("warns of identical existing item and creates another only on approval", async () => {
    const f = fixture();
    await f.seed();
    const r = await prepareWorkspaceCurrentConditionItem(f.c);
    expect(r).toMatchObject({
      ok: true,
      preview: { note: expect.stringContaining("already has an active item") },
    });
    const p = await prepare(f);
    expect(p.existingItemIds).toHaveLength(1);
    const applied = await applyWorkspaceCurrentConditionItem(f.c, p);
    expect(applied).toMatchObject({
      ok: true,
      href: "/platform/problem-solving/" + f.caseId,
      label: "Filler seal leaks during start-up",
    });
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_case_id: f.caseId,
      target_statement: "Filler seal leaks during start-up",
      target_category: "observation",
    });
    expect(f.items).toHaveLength(2);
    expect(f.row.status).toBe("draft");
    expect(await applyWorkspaceCurrentConditionItem(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("pages readable cases and items", async () => {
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
      f.items.push({ ...f.items[0], id: randomUUID() });
    expect((await prepare(f)).existingItemIds).toHaveLength(506);
  });
  it("refuses failed item snapshot", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.failSnapshot();
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining(
        "existing current condition items could not be verified",
      ),
    });
    expect((await applyWorkspaceCurrentConditionItem(f.c, p)).ok).toBe(false);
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
      else if (change === "removed") f.items.length = 0;
      else f.row.status = change;
      expect(await applyWorkspaceCurrentConditionItem(f.c, p)).toMatchObject({
        ok: false,
        message: expect.stringContaining("changed since"),
      });
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it("recovers exact new item after lost response, ignoring an old item", async () => {
    const f = fixture();
    await f.seed();
    const p = await prepare(f),
      orig = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      await orig(args);
      throw Error("lost");
    });
    expect(await applyWorkspaceCurrentConditionItem(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(await applyWorkspaceCurrentConditionItem(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("never retries unclear result with empty readback", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.mutate.mockRejectedValueOnce(Error("lost"));
    expect((await applyWorkspaceCurrentConditionItem(f.c, p)).ok).toBe(false);
    expect((await applyWorkspaceCurrentConditionItem(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("never retries when recovery read fails", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.mutate.mockImplementationOnce(async () => {
      f.failSnapshot();
      throw Error("lost");
    });
    expect(await applyWorkspaceCurrentConditionItem(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("could not be verified"),
    });
    expect((await applyWorkspaceCurrentConditionItem(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each([
    { statement: "Other" },
    { category: "Other" },
    { created_at: "2020-01-01" },
  ])("refuses unrelated new caller item %j", async (fields) => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed(fields);
    expect((await applyWorkspaceCurrentConditionItem(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses several matches", async () => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed();
    await f.seed();
    expect((await applyWorkspaceCurrentConditionItem(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("ignores another member's new item", async () => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed({ created_by_membership_id: f.other });
    expect((await applyWorkspaceCurrentConditionItem(f.c, p)).ok).toBe(true);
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
    expect(await applyWorkspaceCurrentConditionItem(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining(message),
    });
  });
  it("known success warns on missing item and falls back to portfolio if case unreadable", async () => {
    const f = fixture(),
      p = await prepare(f),
      orig = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      const r = await orig(args);
      f.hideItems();
      f.hideCase();
      return r;
    });
    expect(await applyWorkspaceCurrentConditionItem(f.c, p)).toMatchObject({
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
        currentConditionItemPlan: plan,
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
        recordType: "problem_solving_current_condition_item",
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

describe("required strict current condition name and withdrawal matrix", () => {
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
          const r = await prepareWorkspaceCurrentConditionItem(f.c);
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
      expect((await prepareWorkspaceCurrentConditionItem(f.c)).ok).toBe(true);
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
      expect((await prepareWorkspaceCurrentConditionItem(f.c)).ok, title).toBe(
        true,
      );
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
        const r = await prepareWorkspaceCurrentConditionItem(f.c);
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
    expect(await prepareWorkspaceCurrentConditionItem(f.c)).toEqual({
      ok: false,
      message: "OK, I won't make that change.",
    });
    f.c.userTexts.push(request);
    expect((await prepareWorkspaceCurrentConditionItem(f.c)).ok).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("cancels every withdrawal in all three modes", async () => {
    for (const phrase of cancelPhrases)
      for (const mode of cancelModes) {
        const f = fixture();
        f.c.userTexts = cancelMessages(f.c.userTexts[0]!, phrase, mode);
        const r = await prepareWorkspaceCurrentConditionItem(f.c);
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
      const original = "Filler seal leaks during start-up";
      const f = fixture({ statement: original + ". " + phrase });
      f.c.userTexts = [
        f.c.userTexts[0]!.replace(
          original,
          '"' + original + ". " + phrase + '"',
        ),
      ];
      const r = await prepareWorkspaceCurrentConditionItem(f.c);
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
      const result = await prepareWorkspaceCurrentConditionItem(f.c);
      expect(result.ok, JSON.stringify({ message, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    for (const earlier of ["target: PS-0007", "The case is PS-0007"]) {
      f.c.userTexts = [
        earlier,
        request.replace("PS-0007", "the selected case"),
      ];
      const result = await prepareWorkspaceCurrentConditionItem(f.c);
      expect(result.ok, JSON.stringify({ earlier, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    f.c.userTexts = [request.replace("PS-0007", namedCase + " (PS-0008)")];
    expect((await prepareWorkspaceCurrentConditionItem(f.c)).ok).toBe(false);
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
      const result = await prepareWorkspaceCurrentConditionItem(f.c);
      expect(result.ok, JSON.stringify({ correction, result })).toBe(false);
      expectUniqueReportCard(result);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    f.c.userTexts = [request, 'Reason: "Actually use PS-0008 instead"'];
    expect((await prepareWorkspaceCurrentConditionItem(f.c)).ok).toBe(true);
    for (const followup of [
      "Use gloves when handling the seal",
      "Change gloves when handling the seal",
      "Select gloves when handling the seal",
    ]) {
      f.c.userTexts = [request, followup];
      const result = await prepareWorkspaceCurrentConditionItem(f.c);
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
      const result = await prepareWorkspaceCurrentConditionItem(
        correctedCase.c,
      );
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
          const result = await prepareWorkspaceCurrentConditionItem(f.c);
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
  f.c.userTexts = ["Add current condition item to PS-0007 observation:", text];
  const result = await prepareWorkspaceCurrentConditionItem(f.c);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  expect(f.mutate).not.toHaveBeenCalled();
});
