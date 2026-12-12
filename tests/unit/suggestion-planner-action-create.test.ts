import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, from, eq, lookup, revalidatePath } = vi.hoisted(() => {
  // Only `actions` is readable by the authenticated role; the
  // suggestion_action_context table is not (SELECT revoked), so any read of it
  // fails here exactly as it does on the hosted database.
  const lookup: {
    rows: { id: string }[];
    error: { message: string } | null;
  } = { rows: [], error: null };
  const eq = vi.fn(async () =>
    lookup.error
      ? { data: null, error: lookup.error }
      : { data: lookup.rows, error: null },
  );
  const deniedEq = vi.fn(async () => ({
    data: null,
    error: { message: "permission denied for table suggestion_action_context" },
  }));
  const from = vi.fn((table: string) => ({
    select: vi.fn(() => ({ eq: table === "actions" ? eq : deniedEq })),
  }));
  return { rpc: vi.fn(), from, eq, lookup, revalidatePath: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn(async () => true),
}));
vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: async () => ({ rpc, from }),
}));

import { createSuggestionPlannerAction } from "@/app/(platform)/platform/actions/actions";

const suggestionId = "11111111-1111-4111-8111-111111111111";

const input = {
  suggestionId,
  title: "  Action: Pre-stage tooling ",
  description: "Use a pre-stage trolley",
  dueAt: "2026-12-01T12:00:00.000Z",
  assigneeMembershipId: "member-1",
  labelIds: ["label-1"],
  checklistTitles: ["Measure the line"],
};

describe("createSuggestionPlannerAction", () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockClear();
    eq.mockClear();
    revalidatePath.mockReset();
    lookup.rows = [];
    lookup.error = null;
    rpc.mockImplementation(async (fn: string) =>
      fn === "create_suggestion_action"
        ? { data: "action-new", error: null }
        : {
            data: fn === "add_action_checklist_item" ? "item-1" : null,
            error: null,
          },
    );
  });

  it("creates through the suggestion RPC so the action stays linked, then applies planner fields", async () => {
    lookup.rows = [{ id: "action-unrelated" }];

    await expect(createSuggestionPlannerAction(input)).resolves.toEqual({
      ok: true,
      id: "action-new",
    });

    expect(from).toHaveBeenCalledWith("actions");
    expect(from).not.toHaveBeenCalledWith("suggestion_action_context");
    expect(eq).toHaveBeenCalledWith("source_resource_id", suggestionId);
    expect(rpc).toHaveBeenNthCalledWith(1, "create_suggestion_action", {
      target_suggestion_id: suggestionId,
      target_title: "Action: Pre-stage tooling",
      target_description: "Use a pre-stage trolley",
      target_priority: "normal",
      target_due_at: "2026-12-01T12:00:00.000Z",
    });
    expect(rpc).not.toHaveBeenCalledWith("create_action", expect.anything());
    const calledFns = rpc.mock.calls.map(([fn]) => fn);
    expect(calledFns).toEqual(
      expect.arrayContaining([
        "set_action_assignee",
        "set_action_labels",
        "add_action_checklist_item",
      ]),
    );
    expect(revalidatePath).toHaveBeenCalledWith(
      `/platform/suggestions/${suggestionId}`,
    );
  });

  it("never applies the dialog fields to an action the suggestion already had", async () => {
    lookup.rows = [{ id: "action-new" }];

    const result = await createSuggestionPlannerAction(input);

    expect(result).toMatchObject({
      ok: true,
      id: "action-new",
      existing: true,
    });
    expect(result.warning).toMatch(/already has a linked action/);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(
      "create_suggestion_action",
      expect.anything(),
    );
  });

  it("fails closed when the existing-action lookup errors", async () => {
    lookup.error = { message: "permission denied" };

    const result = await createSuggestionPlannerAction(input);

    expect(result.ok).toBeUndefined();
    expect(result.id).toBeUndefined();
    expect(result.error).toMatch(/Nothing was created/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("surfaces RPC errors without touching planner fields", async () => {
    rpc.mockResolvedValueOnce({
      data: null,
      error: { message: "suggestion is not eligible for action creation" },
    });

    await expect(createSuggestionPlannerAction(input)).resolves.toEqual({
      error: "suggestion is not eligible for action creation",
    });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
