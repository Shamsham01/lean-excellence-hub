import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, revalidatePath } = vi.hoisted(() => ({
  rpc: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn(async () => true),
}));
vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: async () => ({ rpc }),
}));

import { createProjectPlannerAction } from "@/app/(platform)/platform/actions/actions";

const projectId = "22222222-2222-4222-8222-222222222222";

const input = {
  projectId,
  title: "  Trial new changeover kit ",
  description: "Run on line 3",
  dueAt: "2026-12-20T12:00:00.000Z",
  assigneeMembershipId: "member-1",
  labelIds: ["label-1"],
  checklistTitles: ["Book line time"],
};

describe("createProjectPlannerAction", () => {
  beforeEach(() => {
    rpc.mockReset();
    revalidatePath.mockReset();
    rpc.mockImplementation(async (fn: string) =>
      fn === "create_project_action"
        ? { data: "action-new", error: null }
        : {
            data: fn === "add_action_checklist_item" ? "item-1" : null,
            error: null,
          },
    );
  });

  it("creates through the project RPC so the action is linked to the project, then applies planner fields", async () => {
    await expect(createProjectPlannerAction(input)).resolves.toEqual({
      ok: true,
      id: "action-new",
    });

    expect(rpc).toHaveBeenNthCalledWith(1, "create_project_action", {
      target_title: "Trial new changeover kit",
      target_project_id: projectId,
      target_description: "Run on line 3",
      target_priority: "normal",
      target_due_at: "2026-12-20T12:00:00.000Z",
    });
    expect(rpc).not.toHaveBeenCalledWith("create_action", expect.anything());
    expect(rpc).not.toHaveBeenCalledWith(
      "link_action_to_ci_project",
      expect.anything(),
    );
    const calledFns = rpc.mock.calls.map(([fn]) => fn);
    expect(calledFns).toEqual(
      expect.arrayContaining([
        "set_action_assignee",
        "set_action_labels",
        "add_action_checklist_item",
      ]),
    );
    expect(revalidatePath).toHaveBeenCalledWith(
      `/platform/projects/${projectId}`,
    );
    expect(revalidatePath).toHaveBeenCalledWith("/platform/actions/action-new");
  });

  it("omits optional fields that were left empty", async () => {
    await createProjectPlannerAction({
      ...input,
      description: "   ",
      dueAt: null,
      assigneeMembershipId: null,
      labelIds: [],
      checklistTitles: [],
    });

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("create_project_action", {
      target_title: "Trial new changeover kit",
      target_project_id: projectId,
      target_priority: "normal",
    });
  });

  it("rejects a blank title without calling the database", async () => {
    await expect(
      createProjectPlannerAction({ ...input, title: "   " }),
    ).resolves.toEqual({ error: "Title is required." });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("returns a readable error when the project refuses the action", async () => {
    rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "42501",
        message: "project action creation is not authorised",
      },
    });

    const result = await createProjectPlannerAction(input);

    expect(result.error).toBeTruthy();
    expect(result).not.toHaveProperty("id");
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("reports a partial success when a planner field cannot be applied", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "create_project_action"
        ? { data: "action-new", error: null }
        : fn === "set_action_assignee"
          ? { data: null, error: { message: "Not allowed." } }
          : { data: null, error: null },
    );

    const result = await createProjectPlannerAction(input);

    expect(result).toMatchObject({ ok: true, id: "action-new" });
    expect(result.warning).toContain("Assignee could not be applied");
  });
});
