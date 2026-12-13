import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, revalidatePath, assertPlanModuleWrite } = vi.hoisted(() => ({
  rpc: vi.fn(),
  revalidatePath: vi.fn(),
  assertPlanModuleWrite: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn(async () => true),
}));
vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite,
}));
vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: async () => ({ rpc }),
}));

import { createProblemSolvingPlannerAction } from "@/app/(platform)/platform/actions/actions";

const caseId = "33333333-3333-4333-8333-333333333333";

const input = {
  caseId,
  contextRole: "countermeasure" as const,
  containmentId: null,
  countermeasureId: "cm-1",
  title: "  Replace the sealing jaw regulator ",
  description: "Line 3",
  expectedResult: " Seal defects fall below 2% ",
  dueAt: "2026-12-20T12:00:00.000Z",
  assigneeMembershipId: "member-1",
  labelIds: ["label-1"],
  checklistTitles: ["Order part"],
};

describe("createProblemSolvingPlannerAction", () => {
  beforeEach(() => {
    rpc.mockReset();
    revalidatePath.mockReset();
    assertPlanModuleWrite.mockReset();
    assertPlanModuleWrite.mockResolvedValue({ ok: true });
    rpc.mockImplementation(async (fn: string) =>
      fn === "create_problem_solving_action"
        ? { data: "action-new", error: null }
        : {
            data: fn === "add_action_checklist_item" ? "item-1" : null,
            error: null,
          },
    );
  });

  it("creates through the problem-solving RPC with the case links, then applies planner fields", async () => {
    await expect(createProblemSolvingPlannerAction(input)).resolves.toEqual({
      ok: true,
      id: "action-new",
    });

    expect(assertPlanModuleWrite).toHaveBeenCalledWith("problem_solving");
    expect(rpc).toHaveBeenNthCalledWith(1, "create_problem_solving_action", {
      target_title: "Replace the sealing jaw regulator",
      target_problem_solving_case_id: caseId,
      target_context_role: "countermeasure",
      target_countermeasure_id: "cm-1",
      target_description: "Line 3",
      target_expected_result: "Seal defects fall below 2%",
      target_due_at: "2026-12-20T12:00:00.000Z",
      target_assignee_membership_id: "member-1",
    });
    expect(rpc).not.toHaveBeenCalledWith("create_action", expect.anything());
    // The owner is set by the problem-solving RPC itself, as before.
    expect(rpc).not.toHaveBeenCalledWith(
      "set_action_assignee",
      expect.anything(),
    );
    const calledFns = rpc.mock.calls.map(([fn]) => fn);
    expect(calledFns).toEqual(
      expect.arrayContaining([
        "set_action_labels",
        "add_action_checklist_item",
      ]),
    );
    expect(revalidatePath).toHaveBeenCalledWith(
      `/platform/problem-solving/${caseId}`,
      "page",
    );
    expect(revalidatePath).toHaveBeenCalledWith("/platform/actions/action-new");
  });

  it("passes the containment id for containment actions and omits empty optional fields", async () => {
    await createProblemSolvingPlannerAction({
      ...input,
      contextRole: "containment",
      containmentId: "cont-1",
      countermeasureId: null,
      description: "   ",
      expectedResult: "  ",
      dueAt: null,
      assigneeMembershipId: null,
      labelIds: [],
      checklistTitles: [],
    });

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("create_problem_solving_action", {
      target_title: "Replace the sealing jaw regulator",
      target_problem_solving_case_id: caseId,
      target_context_role: "containment",
      target_containment_id: "cont-1",
    });
  });

  it("rejects a blank title without calling the database", async () => {
    await expect(
      createProblemSolvingPlannerAction({ ...input, title: "   " }),
    ).resolves.toEqual({ error: "Title is required." });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("keeps the problem-solving module gate", async () => {
    assertPlanModuleWrite.mockResolvedValueOnce({
      ok: false,
      error: "Problem Solving is not included in your plan.",
    });

    await expect(createProblemSolvingPlannerAction(input)).resolves.toEqual({
      error: "Problem Solving is not included in your plan.",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("returns the error when the case refuses the action", async () => {
    rpc.mockResolvedValueOnce({
      data: null,
      // supabase-js PostgrestError is an Error subclass.
      error: new Error("problem solving action creation is not authorised"),
    });

    const result = await createProblemSolvingPlannerAction(input);

    expect(result).toEqual({
      error: "problem solving action creation is not authorised",
    });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("reports a partial success when a planner field cannot be applied", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "create_problem_solving_action"
        ? { data: "action-new", error: null }
        : fn === "set_action_labels"
          ? { data: null, error: { message: "Not allowed." } }
          : { data: null, error: null },
    );

    const result = await createProblemSolvingPlannerAction(input);

    expect(result).toMatchObject({ ok: true, id: "action-new" });
    expect(result.warning).toContain("Labels could not be applied");
  });
});
