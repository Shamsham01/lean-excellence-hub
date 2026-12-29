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
  type WorkspaceProblemSolvingActionProposal,
} from "@/platform/ai/workspace-interactive";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceProblemSolvingAction,
  applyWorkspaceProblemSolvingAction,
} from "@/app/(platform)/platform/leanai/assistant/problem-solving-action-plan";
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
type Draft = WorkspaceProblemSolvingActionProposal["problem_solving_action"];
function proposal(
  d: Partial<Draft> = {},
): WorkspaceProblemSolvingActionProposal {
  return {
    type: "problem_solving.create_action",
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
    problem_solving_action: {
      target: "PS-0007",
      title: "Replace the worn seal",
      description: null,
      expected_result: null,
      context_role: "containment",
      linked_item: "Inspect the filler",
      assignee: null,
      priority: null,
      due_date: null,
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
  const itemId = randomUUID();
  const parents = [
    {
      id: itemId,
      description: "Inspect the filler",
      title: "Inspect the filler",
      what: "Inspect the filler",
      case_id: caseId,
      organisation_id: orgId,
      problem_solving_case_id: caseId,
    },
  ];
  const links: Record<string, unknown>[] = [];
  const assignments: Record<string, unknown>[] = [];
  let snapshotFails = false,
    caseFails = false,
    visible = true,
    itemVisible = true;
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    let data: Record<string, unknown>[] =
      table === "problem_solving_cases" && visible
        ? [...cases]
        : table === "actions" && itemVisible
          ? [...items]
          : table === "action_assignees"
            ? assignments
            : table === "problem_solving_action_context"
              ? [...links]
              : [
                    "problem_solving_containments",
                    "problem_solving_countermeasures",
                    "problem_solving_sustainment_items",
                  ].includes(table)
                ? parents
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
        problem_solving_case_id: args.target_problem_solving_case_id,
        created_by_membership_id: member,
        unit_id: unitId,
        created_at: new Date(Date.now() + 1).toISOString(),
        title: args.target_title,
        description: args.target_description ?? null,
        expected_result: args.target_expected_result ?? null,
        due_at: args.target_due_at ?? null,
        priority: args.target_priority,
        status: "proposed",
      });
      assignments.push({
        action_id: id,
        organisation_id: orgId,
        membership_id: args.target_assignee_membership_id,
      });
      links.push({
        action_id: id,
        organisation_id: orgId,
        problem_solving_case_id: caseId,
        context_role: args.target_context_role,
        created_by_membership_id: member,
        containment_id: args.target_containment_id ?? null,
        countermeasure_id: args.target_countermeasure_id ?? null,
        sustainment_item_id: args.target_sustainment_item_id ?? null,
      });
      return { data: id, error: null };
    },
  );
  const directory = [
    { membership_id: other, display_name: "Jane", status: "active" },
  ];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "create_problem_solving_action") return mutate(args);
    if (name === "get_people_directory")
      return {
        data: {
          people: directory,
          total_count: directory.length,
          page_size: 100,
        },
        error: null,
      };
    throw Error(name);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(d),
    userTexts: [
      "Add containment action to PS-0007 item Inspect the filler: Replace the worn seal",
    ],
  };
  const seed = async (fields: Record<string, unknown> = {}) => {
    await mutate({
      target_problem_solving_case_id: caseId,
      target_context_role: "containment",
      target_containment_id: itemId,
      target_priority: "normal",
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
    parents,
    links,
    directory,
    itemId,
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
  const r = await prepareWorkspaceProblemSolvingAction(f.c);
  if (!r.ok) throw Error(r.message);
  return r.problemSolvingActionPlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
});
describe("problem_solving.create_action", () => {
  it("strict nullable proposal", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    expect(
      parseWorkspaceRecordProposal(proposal({ context_role: null })),
    ).toEqual(proposal({ context_role: null }));
    expect(
      parseWorkspaceRecordProposal(proposal({ title: randomUUID() })),
    ).toBeUndefined();
    expect(
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1]
        .required,
    ).toContain("problem_solving_action");
  });
  it("plans without writing and creates only matching linked FK once", async () => {
    const f = fixture();
    const p = await prepare(f);
    expect(f.mutate).not.toHaveBeenCalled();
    const r = await applyWorkspaceProblemSolvingAction(f.c, p);
    expect(r.ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledWith({
      target_problem_solving_case_id: f.caseId,
      target_context_role: "containment",
      target_containment_id: f.itemId,
      target_title: p.title,
      target_priority: "normal",
      target_assignee_membership_id: f.member,
    });
    expect((await applyWorkspaceProblemSolvingAction(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("asks for ungrounded role, parent or title", async () => {
    const f = fixture({ context_role: null });
    expect(await prepareWorkspaceProblemSolvingAction(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "ps_action_context" }] },
    });
    const g = fixture({ linked_item: null });
    expect(await prepareWorkspaceProblemSolvingAction(g.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "ps_action_item" }] },
    });
    const h = fixture({ title: "invented" });
    expect(await prepareWorkspaceProblemSolvingAction(h.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "action_title" }] },
    });
  });
  it.each(["closed", "cancelled"])("refuses %s", async (status) => {
    const f = fixture();
    f.row.status = status;
    expect((await prepareWorkspaceProblemSolvingAction(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("requires both permission gates", async () => {
    const f = fixture();
    scoped.mockResolvedValue(false);
    expect((await prepareWorkspaceProblemSolvingAction(f.c)).ok).toBe(false);
    f.row.owner_membership_id = f.other;
    scoped.mockImplementation(async (p: string) => p === "actions.create");
    expect((await prepareWorkspaceProblemSolvingAction(f.c)).ok).toBe(false);
  });
  it("refuses stale case", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.row.updated_at = "changed";
    expect((await applyWorkspaceProblemSolvingAction(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("recovers a lost response from the matching context and action", async () => {
    const f = fixture();
    const p = await prepare(f);
    const original = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      await original(args);
      throw Error("response lost");
    });
    expect((await applyWorkspaceProblemSolvingAction(f.c, p)).ok).toBe(true);
    expect((await applyWorkspaceProblemSolvingAction(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each(["42501", "P0002", "22023", "23514", "55000"])(
    "maps %s",
    async (code) => {
      const f = fixture();
      const p = await prepare(f);
      f.mutate.mockResolvedValueOnce({
        data: null,
        error: { code, message: "raw private error" },
      });
      expect(await applyWorkspaceProblemSolvingAction(f.c, p)).toMatchObject({
        ok: false,
      });
    },
  );
  it.each(["containment", "countermeasure", "sustainment"] as const)(
    "links only the matching FK for %s",
    async (role) => {
      const f = fixture({ context_role: role });
      f.c.userTexts.push(role);
      const p = await prepare(f);
      expect((await applyWorkspaceProblemSolvingAction(f.c, p)).ok).toBe(true);
      expect(f.mutate.mock.calls[0]?.[0]).toMatchObject({
        target_context_role: role,
        ["target_" +
        (role === "sustainment" ? "sustainment_item" : role) +
        "_id"]: f.itemId,
      });
      for (const other of [
        "containment",
        "countermeasure",
        "sustainment_item",
      ].filter(
        (v) => v !== (role === "sustainment" ? "sustainment_item" : role),
      ))
        expect(f.mutate.mock.calls[0]?.[0]).not.toHaveProperty(
          "target_" + other + "_id",
        );
    },
  );
  it.each(["draft", "active"])(
    "allows %s case owner with actions.create",
    async (status) => {
      const f = fixture();
      f.row.status = status;
      scoped.mockImplementation(async (p) => p === "actions.create");
      expect((await prepareWorkspaceProblemSolvingAction(f.c)).ok).toBe(true);
    },
  );
  it("allows scoped manage plus scoped actions.create; refuses unit outside site", async () => {
    const f = fixture();
    f.row.owner_membership_id = f.other;
    scoped.mockImplementation(
      async (p, id) =>
        ["problem_solving.manage", "actions.create"].includes(p) &&
        id === f.unitId,
    );
    expect((await prepareWorkspaceProblemSolvingAction(f.c)).ok).toBe(true);
    f.row.organisation_unit_id = randomUUID();
    expect((await prepareWorkspaceProblemSolvingAction(f.c)).ok).toBe(false);
  });
  it("asks for a site in all sites mode and refuses missing entitlement", async () => {
    const f = fixture();
    expect(
      (
        await prepareWorkspaceProblemSolvingAction({
          ...f.c,
          site: { ...f.c.site, mode: "all", activeSiteId: null },
        })
      ).ok,
    ).toBe(false);
    entitlement.mockResolvedValue({
      ok: false,
      error: "Professional required",
    });
    expect(await prepareWorkspaceProblemSolvingAction(f.c)).toMatchObject({
      ok: false,
      message: "Professional required",
    });
  });
  it("rejects mismatched or renamed parent without writing", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.parents[0]!.description = "Changed";
    expect((await applyWorkspaceProblemSolvingAction(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("never retries uncertain attempt without a visible matching row", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.mutate.mockRejectedValueOnce(Error("transport"));
    expect((await applyWorkspaceProblemSolvingAction(f.c, p)).ok).toBe(false);
    expect((await applyWorkspaceProblemSolvingAction(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("refuses model-invented title or question prompt text", async () => {
    const f = fixture({ title: "What action title should be added?" });
    f.c.userTexts.push(
      "My answers: 1) What action title should be added? → Correct title",
    );
    expect(await prepareWorkspaceProblemSolvingAction(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "action_title" }] },
    });
  });
  it("requires grounded date and assignee", async () => {
    const f = fixture({ due_date: "2027-01-01" });
    expect(await prepareWorkspaceProblemSolvingAction(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "due_date" }] },
    });
    const h = fixture({ assignee: "invented" });
    expect(await prepareWorkspaceProblemSolvingAction(h.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "action_assignee" }] },
    });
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
        problemSolvingActionPlan: plan,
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
        recordType: "problem_solving_action",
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
  it("resolves explicitly supplied active assignee, due date, priority and expected result", async () => {
    const f = fixture({
      assignee: "Jane",
      due_date: "2027-01-01",
      priority: "high",
      description: "Inspect both seals",
      expected_result: "No leaks",
    });
    f.c.userTexts.push(
      "Assign Jane, due 2027-01-01, high priority. Description Inspect both seals. Expected result No leaks.",
    );
    const p = await prepare(f);
    expect(p).toMatchObject({
      assigneeId: f.other,
      dueAt: "2027-01-01T12:00:00.000Z",
      priority: "high",
      description: "Inspect both seals",
      expectedResult: "No leaks",
    });
    expect((await applyWorkspaceProblemSolvingAction(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        target_assignee_membership_id: f.other,
        target_due_at: "2027-01-01T12:00:00.000Z",
        target_priority: "high",
        target_description: "Inspect both seals",
        target_expected_result: "No leaks",
      }),
    );
  });
  it("refuses assignee whose site-directory membership is no longer active", async () => {
    const f = fixture({ assignee: "Jane" });
    f.c.userTexts.push("Assign Jane");
    const p = await prepare(f);
    f.directory[0]!.status = "inactive";
    expect((await applyWorkspaceProblemSolvingAction(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("fails closed on ambiguous fresh caller links", async () => {
    const f = fixture();
    const p = await prepare(f);
    await f.seed();
    await f.seed();
    expect((await applyWorkspaceProblemSolvingAction(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses duplicate case numbers and cross-case parent references", async () => {
    const f = fixture();
    f.c.userTexts.push("PS-0007 and PS-0019");
    expect((await prepareWorkspaceProblemSolvingAction(f.c)).ok).toBe(false);
    const h = fixture();
    h.parents[0]!.problem_solving_case_id = randomUUID();
    expect((await prepareWorkspaceProblemSolvingAction(h.c)).ok).toBe(false);
  });
  it("does not recycle case or linked item labels into action fields", async () => {
    const f = fixture({ title: "Inspect the filler" });
    expect(await prepareWorkspaceProblemSolvingAction(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "action_title" }] },
    });
    const g = fixture({
      description: "Replace the worn seal",
      expected_result: "Inspect the filler",
    });
    const p = await prepare(g);
    expect(p.description).toBeNull();
    expect(p.expectedResult).toBeNull();
    const h = fixture({ assignee: "filler" });
    expect(await prepareWorkspaceProblemSolvingAction(h.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "action_assignee" }] },
    });
    const role = fixture({
      context_role: "containment",
      linked_item: "containment item",
    });
    role.parents[0]!.description = "containment item";
    role.c.userTexts = ["PS-0007 containment item: Replace the worn seal"];
    expect(await prepareWorkspaceProblemSolvingAction(role.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "ps_action_context" }] },
    });
  });
});

describe("required strict linked action name and withdrawal matrix", () => {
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
          const r = await prepareWorkspaceProblemSolvingAction(f.c);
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
      expect((await prepareWorkspaceProblemSolvingAction(f.c)).ok).toBe(true);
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
      expect((await prepareWorkspaceProblemSolvingAction(f.c)).ok, title).toBe(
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
        const r = await prepareWorkspaceProblemSolvingAction(f.c);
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
    expect(await prepareWorkspaceProblemSolvingAction(f.c)).toEqual({
      ok: false,
      message: "OK, I won't make that change.",
    });
    f.c.userTexts.push(request);
    expect((await prepareWorkspaceProblemSolvingAction(f.c)).ok).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("cancels every withdrawal in all three modes", async () => {
    for (const phrase of cancelPhrases)
      for (const mode of cancelModes) {
        const f = fixture();
        f.c.userTexts = cancelMessages(f.c.userTexts[0]!, phrase, mode);
        const r = await prepareWorkspaceProblemSolvingAction(f.c);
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
      const r = await prepareWorkspaceProblemSolvingAction(f.c);
      expect(r.ok, phrase).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
  });
  it("checks every complete linked_item name slot", async () => {
    for (const variant of nameVariants("Inspect the filler"))
      for (const mode of nameModes) {
        const f = fixture();
        f.c.userTexts = nameMessages(
          f.c.userTexts[0]!,
          "Inspect the filler",
          variant.value,
          mode,
          "Which exact linked item should this action belong to?",
        );
        const r = await prepareWorkspaceProblemSolvingAction(f.c);
        expect(r.ok, JSON.stringify({ mode, variant, result: r })).toBe(
          variant.ok,
        );
        expectUniqueReportCard(r);
        expect(f.mutate).not.toHaveBeenCalled();
      }
  }, 60000);
  it("checks complete assignee name slots", async () => {
    for (const variant of nameVariants("Jane"))
      for (const mode of nameModes) {
        const f = fixture({ assignee: "Jane" });
        f.c.userTexts = [
          ...f.c.userTexts,
          ...nameMessages(
            "Assign Jane",
            "Jane",
            variant.value,
            mode,
            "Who should be assigned?",
          ),
        ];
        const r = await prepareWorkspaceProblemSolvingAction(f.c);
        expect(r.ok, JSON.stringify({ mode, variant, result: r })).toBe(
          variant.ok,
        );
        expectUniqueReportCard(r);
        expect(f.mutate).not.toHaveBeenCalled();
      }
  }, 60000);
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
      const result = await prepareWorkspaceProblemSolvingAction(f.c);
      expect(result.ok, JSON.stringify({ message, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    for (const earlier of ["target: PS-0007", "The case is PS-0007"]) {
      f.c.userTexts = [
        earlier,
        request.replace("PS-0007", "the selected case"),
      ];
      const result = await prepareWorkspaceProblemSolvingAction(f.c);
      expect(result.ok, JSON.stringify({ earlier, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    f.c.userTexts = [request.replace("PS-0007", namedCase + " (PS-0008)")];
    expect((await prepareWorkspaceProblemSolvingAction(f.c)).ok).toBe(false);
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
      const result = await prepareWorkspaceProblemSolvingAction(f.c);
      expect(result.ok, JSON.stringify({ correction, result })).toBe(false);
      expectUniqueReportCard(result);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    f.c.userTexts = [request, 'Reason: "Actually use PS-0008 instead"'];
    expect((await prepareWorkspaceProblemSolvingAction(f.c)).ok).toBe(true);
    for (const followup of [
      "Use gloves when handling the seal",
      "Change gloves when handling the seal",
      "Select gloves when handling the seal",
    ]) {
      f.c.userTexts = [request, followup];
      const result = await prepareWorkspaceProblemSolvingAction(f.c);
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
      const result = await prepareWorkspaceProblemSolvingAction(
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
          const result = await prepareWorkspaceProblemSolvingAction(f.c);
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
  f.c.userTexts = [
    "Add containment action to PS-0007 item Inspect the filler",
    text,
  ];
  const result = await prepareWorkspaceProblemSolvingAction(f.c);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  expect(f.mutate).not.toHaveBeenCalled();
});
