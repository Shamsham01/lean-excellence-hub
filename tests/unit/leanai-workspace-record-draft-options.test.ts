import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { loadRecordDraftOptions } from "@/modules/leanai-context/workspace/record-draft-options";

const { gate, grant, scoped, selectors, methods } = vi.hoisted(() => ({
  gate: vi.fn(),
  grant: vi.fn(),
  scoped: vi.fn(),
  selectors: vi.fn(),
  methods: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: gate,
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasGrantPermission: grant,
  currentMemberHasScopedPermission: scoped,
}));
vi.mock("@/lib/organisation/selector-options", () => ({
  loadSiteScopedSelectorOptions: selectors,
}));
vi.mock("@/lib/problem-solving/supabase-untyped", () => ({
  callProblemSolvingRpc: methods,
}));

const site: ActiveSiteContext = {
  mode: "site",
  activeSiteId: "site-a",
  sites: [{ id: "site-a", name: "Site A", code: "a" }],
  locked: false,
};
const from = vi.fn();
const input = {
  site,
  organisationId: "org",
  membershipId: "me",
  supabase: { from } as unknown as SupabaseClient<Database>,
};
describe("workspace record-draft live options", () => {
  beforeEach(() => {
    gate.mockReset().mockResolvedValue({ ok: true });
    grant.mockReset().mockResolvedValue(true);
    scoped
      .mockReset()
      .mockImplementation(async (_key, unit) => unit === "site-a");
    selectors.mockReset().mockResolvedValue({
      context: site,
      requiresSiteSelection: false,
      units: [
        { id: "site-a", name: "Site A" },
        { id: "outside-grant", name: "Restricted" },
      ],
      people: [
        { id: "me", name: "Owner" },
        { id: "colleague", name: "Colleague" },
      ],
    });
    methods.mockReset().mockResolvedValue({
      data: {
        items: [
          {
            name: "A3",
            status: "active",
            current_version: {
              id: "a3",
              version_number: 1,
              status: "published",
            },
          },
          {
            name: "Draft",
            status: "active",
            current_version: {
              id: "draft",
              status: "draft",
              version_number: 1,
            },
          },
        ],
      },
      error: null,
    });
    from.mockReset().mockImplementation((table: string) => ({
      select: () => ({
        eq: () => ({
          eq: async () => ({
            data:
              table === "ci_project_methodologies"
                ? [{ id: "m", name: "DMAIC" }]
                : [
                    { id: "published", methodology_id: "m", version_number: 1 },
                    {
                      id: "orphan",
                      methodology_id: "archived",
                      version_number: 2,
                    },
                  ],
            error: null,
          }),
        }),
      }),
    }));
  });
  it("queries only available modules, and rejects wildcard scope, missing entitlement, and denied writes", async () => {
    expect(
      await loadRecordDraftOptions(
        { ...input, site: { ...site, mode: "all", activeSiteId: null } },
        "projects",
      ),
    ).toMatchObject({
      unavailable: true,
      reason: expect.stringContaining("specific site"),
    });
    expect(gate).not.toHaveBeenCalled();
    gate.mockResolvedValueOnce({ ok: false, error: "Upgrade billing" });
    expect(await loadRecordDraftOptions(input, "projects")).toEqual({
      unavailable: true,
      reason: "Upgrade billing",
    });
    grant.mockResolvedValueOnce(false);
    expect(await loadRecordDraftOptions(input, "projects")).toMatchObject({
      unavailable: true,
    });
    scoped.mockResolvedValue(false);
    expect(
      await loadRecordDraftOptions(input, "problem_solving"),
    ).toMatchObject({ unavailable: true });
    expect(from).not.toHaveBeenCalled();
    expect(methods).not.toHaveBeenCalled();
  });
  it("returns only permitted units and published method versions, with Me first", async () => {
    const result = await loadRecordDraftOptions(input, "problem_solving");
    expect(result).toMatchObject({
      canCreate: true,
      units: [{ id: "site-a", name: "Site A" }],
      owners: [
        { membershipId: "me", displayName: "Me" },
        { membershipId: "colleague", displayName: "Colleague" },
      ],
      methods: [{ methodVersionId: "a3", name: "A3", versionNumber: 1 }],
    });
    expect(methods).toHaveBeenCalledExactlyOnceWith(
      input.supabase,
      "get_problem_solving_methods",
    );
    methods.mockResolvedValueOnce({ error: { message: "unavailable" } });
    expect(
      await loadRecordDraftOptions(input, "problem_solving"),
    ).toMatchObject({ canCreate: true, methods: [], methodsUnavailable: true });
  });
  it("filters published project methods to active catalogues", async () => {
    expect(await loadRecordDraftOptions(input, "projects")).toMatchObject({
      canCreate: true,
      methodologies: [{ methodologyVersionId: "published", label: "DMAIC v1" }],
    });
  });
});
