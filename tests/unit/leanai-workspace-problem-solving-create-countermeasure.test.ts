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
  type WorkspaceCountermeasureProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceCountermeasure,
  applyWorkspaceCountermeasure,
} from "@/app/(platform)/platform/leanai/assistant/countermeasure-plan";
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
type Draft = WorkspaceCountermeasureProposal["countermeasure"];
function proposal(d: Partial<Draft> = {}): WorkspaceCountermeasureProposal {
  return {
    type: "problem_solving.create_countermeasure",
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
    countermeasure: {
      target: "PS-0007",
      title: "Replace the worn seal",
      description: null,
      rationale: null,
      ...d,
    },
    why: "Add countermeasure",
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
    status: "active",
    updated_at: "2026-12-21T10:00:00Z",
  };
  const cases = [row],
    items: Record<string, unknown>[] = [],
    participants: Record<string, unknown>[] = [];
  let snapshotFails = false,
    caseFails = false,
    visible = true,
    itemVisible = true;
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    let data: Record<string, unknown>[] =
      table === "problem_solving_cases" && visible
        ? [...cases]
        : table === "problem_solving_countermeasures" && itemVisible
          ? [...items]
          : table === "problem_solving_participants"
            ? [...participants]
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
      is: (k: string, v: unknown) => {
        data = data.filter((r) => r[k] === v);
        return q;
      },
      limit: (n: number) => {
        data = data.slice(0, n);
        return q;
      },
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
        problem_solving_case_id: args.target_case_id,
        proposed_by_membership_id: member,
        created_at: new Date(Date.now() + 1).toISOString(),
        title: args.target_title,
        description: args.target_description ?? null,
        rationale: args.target_rationale ?? null,
        status: "proposed",
      });
      return { data: id, error: null };
    },
  );
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "create_countermeasure") return mutate(args);
    throw Error(name);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(d),
    userTexts: ["Add countermeasure to PS-0007: Replace the worn seal"],
  };
  const seed = async (fields: Record<string, unknown> = {}) => {
    await mutate({
      target_case_id: caseId,
      target_title: "Replace the worn seal",
    });
    Object.assign(items.at(-1)!, fields);
    mutate.mockClear();
  };
  return {
    c,
    row,
    cases,
    items,
    participants,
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
  const r = await prepareWorkspaceCountermeasure(f.c);
  if (!r.ok) throw Error(r.message);
  return r.countermeasurePlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
});
describe("problem_solving.create_countermeasure", () => {
  it("strict parser and nullable schema preserve older proposals", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    const partial = proposal({
      target: null,
      title: null,
      description: null,
      rationale: null,
    });
    expect(parseWorkspaceRecordProposal(partial)).toEqual(partial);
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("countermeasure");
    expect(schema.properties.type.enum).toContain(
      "problem_solving.create_countermeasure",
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
      parseWorkspaceRecordProposal({ ...legacy, countermeasure: null }),
    ).toEqual(parseWorkspaceRecordProposal(legacy));
    expect(
      parseWorkspaceRecordProposal({
        ...legacy,
        countermeasure: proposal().countermeasure,
      }),
    ).toBeUndefined();
  });
  it("requires the earlier hypothesis payload to be null and preserves old parsed approvals", () => {
    expect(
      parseWorkspaceRecordProposal({
        ...proposal(),
        hypothesis: {
          target: "PS-0007",
          statement: "Old hypothesis",
          category: null,
          rationale: null,
        },
      }),
    ).toBeUndefined();
    const oldFields = { ...proposal() } as Record<string, unknown>;
    delete oldFields.countermeasure;
    delete oldFields.hypothesis;
    const old = {
      ...oldFields,
      type: "problem_solving.create_hypothesis",
      hypothesis: {
        target: "PS-0007",
        statement: "Seal damaged",
        category: null,
        rationale: null,
      },
    };
    expect(parseWorkspaceRecordProposal(old)?.type).toBe(
      "problem_solving.create_hypothesis",
    );
    expect(
      parseWorkspaceRecordProposal({ ...old, countermeasure: null }),
    ).toEqual(parseWorkspaceRecordProposal(old));
    expect(
      parseWorkspaceRecordProposal({
        ...old,
        countermeasure: proposal().countermeasure,
      }),
    ).toBeUndefined();
  });
  it("keeps database UUIDs out of visible case labels", async () => {
    const f = fixture();
    const rawId = randomUUID();
    f.row.title = "Filler reference " + rawId;
    const p = await prepareWorkspaceCountermeasure(f.c);
    expect(p.ok).toBe(true);
    if (p.ok) expect(JSON.stringify(p.preview)).not.toContain(rawId);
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
      parseWorkspaceRecordProposal({ ...draft, countermeasure: null }),
    ).toEqual(parseWorkspaceRecordProposal(draft));
    expect(
      parseWorkspaceRecordProposal({
        ...draft,
        countermeasure: proposal().countermeasure,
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
    { title: "x".repeat(201) },
    { description: "x".repeat(8001) },
    { rationale: "x".repeat(4001) },
    { title: "" },
    { title: "bad\ntext" },
    { rationale: "<unsafe>" },
    { owner: "me" },
  ])("rejects %j", (d) =>
    expect(
      parseWorkspaceRecordProposal({
        ...proposal(),
        countermeasure: { ...proposal().countermeasure, ...d },
      }),
    ).toBeUndefined(),
  );
  it.each(["active"])("allows %s on owner permission", async (status) => {
    const f = fixture();
    f.row.status = status;
    scoped.mockResolvedValue(false);
    expect(await prepare(f)).toMatchObject({
      caseId: f.caseId,
      status,
      unitId: f.unitId,
      title: "Replace the worn seal",
      description: null,
      rationale: null,
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each(["draft", "closed", "cancelled"])("refuses %s", async (status) => {
    const f = fixture();
    f.row.status = status;
    expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("Only an active"),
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
  it("offers only active cases, excludes draft, closed and cross-site cases", async () => {
    const f = fixture({ target: null });
    f.cases.push(
      {
        ...f.row,
        id: randomUUID(),
        case_number: null,
        title: "Draft case",
        status: "draft",
      },
      { ...f.row, id: randomUUID(), case_number: "PS-0008", status: "closed" },
      {
        ...f.row,
        id: randomUUID(),
        case_number: "PS-0009",
        site_unit_id: randomUUID(),
      },
    );
    expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            field_key: "case_reference",
            allow_custom: true,
            options: [{ label: "PS-0007 · Leaking filler", value: "PS-0007" }],
          },
        ],
      },
    });
  });
  it("asks numbered options for ambiguity; refuses indistinguishable drafts", async () => {
    const f = fixture({ target: "Leaking filler" });
    f.c.userTexts.push("Leaking filler");
    f.cases.push({ ...f.row, id: randomUUID(), case_number: "PS-0008" });
    expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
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
    expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
  });
  it("refuses unknown, other site, several references and unverified case list", async () => {
    const f = fixture({ target: "Unknown" });
    expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
    f.c.proposal = proposal();
    f.row.site_unit_id = randomUUID();
    expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
    f.row.site_unit_id = f.siteId;
    f.c.userTexts.push("PS-0007 and PS-0008");
    expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("one Problem Solving case"),
    });
    f.failCases();
    expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("cases could not be verified"),
    });
  });
  it("refuses model-invented case reference", async () => {
    const f = fixture();
    f.c.userTexts = ["Replace the worn seal"];
    expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "case_reference" }] },
    });
  });
  it("requires a site and entitlement", async () => {
    const f = fixture();
    expect(
      await prepareWorkspaceCountermeasure({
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
    expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
      ok: false,
      message: "Problem solving is on Professional",
    });
  });
  it.each(["unit", "org"])("allows contribute at %s only", async (level) => {
    const f = fixture();
    f.row.owner_membership_id = f.other;
    scoped.mockImplementation(
      async (p, id) =>
        p === "problem_solving.contribute" &&
        (level === "org" ? !id : id === f.unitId),
    );
    expect((await prepareWorkspaceCountermeasure(f.c)).ok).toBe(true);
    f.row.organisation_unit_id = randomUUID();
    expect((await prepareWorkspaceCountermeasure(f.c)).ok).toBe(false);
  });
  it("refuses manage-only and generic permission when not otherwise eligible", async () => {
    const f = fixture();
    f.row.owner_membership_id = f.other;
    scoped.mockImplementation(async (p) => p === "problem_solving.manage");
    permission.mockResolvedValue(true);
    expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("allows facilitator with no scoped permission", async () => {
    const f = fixture();
    f.row.owner_membership_id = f.other;
    f.row.facilitator_membership_id = f.member;
    scoped.mockResolvedValue(false);
    expect((await prepareWorkspaceCountermeasure(f.c)).ok).toBe(true);
  });
  it("allows only the caller's active participant row and rechecks at apply", async () => {
    const f = fixture();
    f.row.owner_membership_id = f.other;
    scoped.mockResolvedValue(false);
    const participant = {
      id: randomUUID(),
      organisation_id: f.c.organisationId,
      case_id: f.caseId,
      membership_id: f.member,
      removed_at: null,
    };
    f.participants.push(
      { ...participant, organisation_id: randomUUID() },
      { ...participant, case_id: randomUUID() },
      { ...participant, membership_id: f.other },
      { ...participant, removed_at: "2026-12-21" },
    );
    expect((await prepareWorkspaceCountermeasure(f.c)).ok).toBe(false);
    f.participants.push(participant);
    const p = await prepare(f);
    f.participants.pop();
    expect((await applyWorkspaceCountermeasure(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
    f.participants.push(participant);
    expect((await applyWorkspaceCountermeasure(f.c, p)).ok).toBe(true);
  });
  it.each([null, "Invented", "What countermeasure title should be added?"])(
    "asks for missing or fabricated title %s",
    async (title) => {
      const f = fixture({ title });
      f.c.userTexts.push(
        "My answers: 1) What countermeasure title should be added? → Replace the worn seal",
      );
      expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
        questionCard: {
          questions: [
            {
              field_key: "countermeasure_title",
              prompt: "What countermeasure title should be added?",
            },
          ],
        },
      });
    },
  );
  it("grounds title and optional details in actual user words, not question prompts", async () => {
    const f = fixture({
      description: "Install spare seal",
      rationale: "Prevent leaks",
    });
    f.c.userTexts = [
      "Add countermeasure",
      "My answers: 1) Which case? → PS-0007",
      "My answers: 1) What title? → Replace the worn seal",
      "My answers: 1) Install spare seal? → Not yet",
    ];
    expect(await prepare(f)).toMatchObject({
      title: "Replace the worn seal",
      description: null,
      rationale: null,
    });
    f.c.userTexts.push("Install spare seal. Prevent leaks");
    const p = await prepare(f);
    expect(p).toMatchObject({
      description: "Install spare seal",
      rationale: "Prevent leaks",
    });
    expect((await applyWorkspaceCountermeasure(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_case_id: f.caseId,
      target_title: "Replace the worn seal",
      target_description: "Install spare seal",
      target_rationale: "Prevent leaks",
    });
  });
  it("warns of identical existing item and creates another only on approval", async () => {
    const f = fixture();
    await f.seed();
    const r = await prepareWorkspaceCountermeasure(f.c);
    expect(r).toMatchObject({
      ok: true,
      preview: {
        note: expect.stringContaining("already has a proposed countermeasure"),
      },
    });
    const p = await prepare(f);
    expect(p.existingCountermeasureIds).toHaveLength(1);
    const applied = await applyWorkspaceCountermeasure(f.c, p);
    expect(applied).toMatchObject({
      ok: true,
      href: "/platform/problem-solving/" + f.caseId,
      label: "Replace the worn seal",
    });
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_case_id: f.caseId,
      target_title: "Replace the worn seal",
    });
    expect(f.items).toHaveLength(2);
    expect(f.row.status).toBe("active");
    expect(await applyWorkspaceCountermeasure(f.c, p)).toMatchObject({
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
    expect((await prepare(f)).existingCountermeasureIds).toHaveLength(506);
  });
  it("refuses failed item snapshot", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.failSnapshot();
    expect(await prepareWorkspaceCountermeasure(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining(
        "existing countermeasures could not be verified",
      ),
    });
    expect((await applyWorkspaceCountermeasure(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each(["closed", "draft", "updated_at", "unit", "removed"] as const)(
    "refuses stale %s",
    async (change) => {
      const f = fixture();
      await f.seed();
      const p = await prepare(f);
      if (change === "updated_at") f.row.updated_at = "changed";
      else if (change === "unit") f.row.organisation_unit_id = f.siteId;
      else if (change === "removed") f.items.length = 0;
      else f.row.status = change;
      expect(await applyWorkspaceCountermeasure(f.c, p)).toMatchObject({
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
    expect(await applyWorkspaceCountermeasure(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(await applyWorkspaceCountermeasure(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("never retries unclear result with empty readback", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.mutate.mockRejectedValueOnce(Error("lost"));
    expect((await applyWorkspaceCountermeasure(f.c, p)).ok).toBe(false);
    expect((await applyWorkspaceCountermeasure(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("never retries when recovery read fails", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.mutate.mockImplementationOnce(async () => {
      f.failSnapshot();
      throw Error("lost");
    });
    expect(await applyWorkspaceCountermeasure(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("could not be verified"),
    });
    expect((await applyWorkspaceCountermeasure(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each([
    { title: "Other" },
    { rationale: "Other" },
    { created_at: "2020-01-01" },
  ])("refuses unrelated new caller item %j", async (fields) => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed(fields);
    expect((await applyWorkspaceCountermeasure(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses several matches", async () => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed();
    await f.seed();
    expect((await applyWorkspaceCountermeasure(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("ignores another member's new item", async () => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed({ proposed_by_membership_id: f.other });
    expect((await applyWorkspaceCountermeasure(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["42501", "permission"],
    ["P0002", "couldn't find"],
    ["22023", "could not be added"],
    ["23514", "could not be added"],
    ["55000", "Only an active"],
  ])("maps %s", async (code, message) => {
    const f = fixture(),
      p = await prepare(f);
    f.mutate.mockResolvedValueOnce({
      data: null,
      error: { code, message: "failed" },
    });
    expect(await applyWorkspaceCountermeasure(f.c, p)).toMatchObject({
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
    expect(await applyWorkspaceCountermeasure(f.c, p)).toMatchObject({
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
        countermeasurePlan: plan,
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
        recordType: "problem_solving_countermeasure",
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

describe("required strict countermeasure name and withdrawal matrix", () => {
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
          const r = await prepareWorkspaceCountermeasure(f.c);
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
      expect((await prepareWorkspaceCountermeasure(f.c)).ok).toBe(true);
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
      expect((await prepareWorkspaceCountermeasure(f.c)).ok, title).toBe(true);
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
        const r = await prepareWorkspaceCountermeasure(f.c);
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
    expect(await prepareWorkspaceCountermeasure(f.c)).toEqual({
      ok: false,
      message: "OK, I won't make that change.",
    });
    f.c.userTexts.push(request);
    expect((await prepareWorkspaceCountermeasure(f.c)).ok).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("cancels every withdrawal in all three modes", async () => {
    for (const phrase of cancelPhrases)
      for (const mode of cancelModes) {
        const f = fixture();
        f.c.userTexts = cancelMessages(f.c.userTexts[0]!, phrase, mode);
        const r = await prepareWorkspaceCountermeasure(f.c);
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
      const original = "Replace the worn seal";
      const f = fixture({ title: original + ". " + phrase });
      f.c.userTexts = [
        f.c.userTexts[0]!.replace(
          original,
          '"' + original + ". " + phrase + '"',
        ),
      ];
      const r = await prepareWorkspaceCountermeasure(f.c);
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
      const result = await prepareWorkspaceCountermeasure(f.c);
      expect(result.ok, JSON.stringify({ message, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    for (const earlier of ["target: PS-0007", "The case is PS-0007"]) {
      f.c.userTexts = [
        earlier,
        request.replace("PS-0007", "the selected case"),
      ];
      const result = await prepareWorkspaceCountermeasure(f.c);
      expect(result.ok, JSON.stringify({ earlier, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    f.c.userTexts = [request.replace("PS-0007", namedCase + " (PS-0008)")];
    expect((await prepareWorkspaceCountermeasure(f.c)).ok).toBe(false);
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
      const result = await prepareWorkspaceCountermeasure(f.c);
      expect(result.ok, JSON.stringify({ correction, result })).toBe(false);
      expectUniqueReportCard(result);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    f.c.userTexts = [request, 'Reason: "Actually use PS-0008 instead"'];
    expect((await prepareWorkspaceCountermeasure(f.c)).ok).toBe(true);
    for (const followup of [
      "Use gloves when handling the seal",
      "Change gloves when handling the seal",
      "Select gloves when handling the seal",
    ]) {
      f.c.userTexts = [request, followup];
      const result = await prepareWorkspaceCountermeasure(f.c);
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
      const result = await prepareWorkspaceCountermeasure(correctedCase.c);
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
          const result = await prepareWorkspaceCountermeasure(f.c);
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
  const f = fixture({ title: text });
  f.c.userTexts = ["Add countermeasure to PS-0007", text];
  const result = await prepareWorkspaceCountermeasure(f.c);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  expect(f.mutate).not.toHaveBeenCalled();
});
