import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolveActiveSiteContext } from "@/modules/organisation/site-context";

const { rpc, loadActiveSiteContext, canCreate, revalidatePath } = vi.hoisted(
  () => ({
    rpc: vi.fn(),
    loadActiveSiteContext: vi.fn(),
    canCreate: vi.fn(),
    revalidatePath: vi.fn(),
  }),
);

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/modules/organisation/site-context-server", () => ({
  loadActiveSiteContext,
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: canCreate,
}));
vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: async () => ({ rpc }),
}));

import {
  createAction,
  createPlannerAction,
} from "@/app/(platform)/platform/actions/actions";

const sites = [
  { id: "site-a", name: "Site A", code: "a" },
  { id: "site-b", name: "Site B", code: "b" },
];

const createManually = () => {
  const form = new FormData();
  form.set("title", "Check the line");
  return createAction(form);
};

const createFromPlanner = () =>
  createPlannerAction({
    title: "Check the line",
    description: "",
    dueAt: null,
    assigneeMembershipId: null,
    labelIds: [],
    checklistTitles: [],
  });

describe.each([
  ["manual creation", createManually],
  ["planner creation", createFromPlanner],
] as const)("%s site ownership", (_name, create) => {
  beforeEach(() => {
    vi.resetAllMocks();
    canCreate.mockResolvedValue(true);
    rpc.mockResolvedValue({ data: "action-1", error: null });
  });

  it.each([
    ["single site", sites.slice(0, 1), null, "site-a"],
    ["selected site", sites, "site-b", "site-b"],
    ["all sites", sites, "all", null],
    ["legacy", [], null, null],
    ["inaccessible site", sites, "site-other", null],
  ] as const)(
    "uses only the resolved active unit in %s mode",
    async (_case, accessible, requested, expected) => {
      loadActiveSiteContext.mockResolvedValue({
        context: resolveActiveSiteContext([...accessible], requested),
      });

      await expect(create()).resolves.toEqual({ ok: true, id: "action-1" });
      expect(rpc).toHaveBeenCalledExactlyOnceWith("create_action", {
        target_title: "Check the line",
        target_priority: "normal",
        ...(expected ? { target_unit_id: expected } : {}),
      });
    },
  );

  it("does not retry as an unscoped action if the database rejects the site", async () => {
    loadActiveSiteContext.mockResolvedValue({
      context: resolveActiveSiteContext(sites, "site-b"),
    });
    rpc.mockResolvedValue({ data: null, error: { code: "42501" } });

    await expect(create()).resolves.toEqual({
      error: "You do not have permission to change this action.",
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
