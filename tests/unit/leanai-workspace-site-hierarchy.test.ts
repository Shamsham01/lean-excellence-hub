import { randomUUID } from "node:crypto";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceRecordProposal,
} from "@/platform/ai/workspace-interactive";
import {
  prepareUnitHierarchy,
  applyUnitHierarchy,
} from "@/app/(platform)/platform/leanai/assistant/hierarchy-unit-plan";
import {
  loadWorkspaceSiteStructure,
  SITE_STRUCTURE_CAP,
} from "@/modules/leanai-context/workspace/site-structure";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { permission } = vi.hoisted(() => ({
  permission: vi.fn(async (_key: string, _id?: string) => true),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasScopedPermission: permission,
}));
const siteId = randomUUID(),
  orgId = randomUUID(),
  operations = randomUUID(),
  support = randomUUID();
const site: ActiveSiteContext = {
  mode: "site",
  activeSiteId: siteId,
  sites: [{ id: siteId, name: "Test site", code: "test" }],
  locked: false,
};
type Unit = {
  id: string;
  name: string;
  code: string;
  unit_type: string;
  parent_unit_id: string;
  organisation_id: string;
  status: string;
};
const row = (id: string, name: string, type: string, parent: string): Unit => ({
  id,
  name,
  code: name.toLowerCase().replaceAll(" ", "-"),
  unit_type: type,
  parent_unit_id: parent,
  organisation_id: orgId,
  status: "active",
});
const proposal = (
  units: Extract<
    WorkspaceRecordProposal,
    { type: "unit.create" }
  >["unit"]["units"],
): Extract<WorkspaceRecordProposal, { type: "unit.create" }> => ({
  type: "unit.create",
  suggestion: null,
  action: null,
  unit: { parent: "active_site", units },
  why: "Add missing units",
});
const batch = proposal([
  { name: "Line 1", unit_type: "line", parent: "Mixing" },
  { name: "Operations", unit_type: "department", parent: "site" },
  { name: "Mixing", unit_type: "area", parent: "Operations" },
]);
function fixture() {
  const rows = [
    row(operations, "Operations", "department", siteId),
    row(support, "Support", "department", siteId),
  ];
  const rpc = vi.fn(
    async (
      _name: string,
      args: {
        target_parent_unit_id: string;
        unit_name: string;
        unit_type: string;
        unit_code: string;
      },
    ) => {
      const value = {
        ...row(
          randomUUID(),
          args.unit_name,
          args.unit_type,
          args.target_parent_unit_id,
        ),
        code: args.unit_code,
      };
      rows.push(value);
      return { data: value.id, error: null };
    },
  );
  const from = vi.fn((table: string) => {
    let selected: (Unit | { descendant_unit_id: string })[] =
      table === "organisation_unit_closure"
        ? rows.map((r) => ({ descendant_unit_id: r.id }))
        : [...rows];
    const q = {
      select: vi.fn(() => q),
      eq: vi.fn((column: string, value: unknown) => {
        if (table !== "organisation_unit_closure")
          selected = selected.filter(
            (r) => (r as unknown as Record<string, unknown>)[column] === value,
          );
        return q;
      }),
      in: vi.fn((_column: string, values: string[]) => {
        selected = selected.filter((r) => values.includes((r as Unit).id));
        return q;
      }),
      order: vi.fn(() => q),
      range: vi.fn(async () => ({ data: selected, error: null })),
      then: (resolve: (v: unknown) => unknown) =>
        Promise.resolve(resolve({ data: selected, error: null })),
    };
    return q;
  });
  const supabase = { from, rpc } as unknown as SupabaseClient<Database>;
  const params = { supabase, site, organisationId: orgId };
  return {
    rows,
    rpc,
    from,
    params,
    prepare: (p = batch) => prepareUnitHierarchy({ ...params, proposal: p }),
  };
}
beforeEach(() => permission.mockReset().mockResolvedValue(true));
describe("workspace hierarchy", () => {
  it("parses legacy and nested shapes and rejects unsafe or duplicate parents", () => {
    expect(
      parseWorkspaceRecordProposal(
        proposal([{ name: "Packing", unit_type: "area" }]),
      ),
    ).toBeTruthy();
    expect(parseWorkspaceRecordProposal(batch)).toEqual(batch);
    expect(
      parseWorkspaceRecordProposal(
        proposal([
          { name: "Line", unit_type: "line", parent: "A" },
          { name: "Line", unit_type: "line", parent: "B" },
        ]),
      ),
    ).toBeTruthy();
    expect(
      parseWorkspaceRecordProposal(
        proposal([
          { name: "Line", unit_type: "line", parent: "A" },
          { name: "LINE", unit_type: "line", parent: "a" },
        ]),
      ),
    ).toBeUndefined();
    for (const parent of ["Line", randomUUID(), "<parent>"])
      expect(
        parseWorkspaceRecordProposal(
          proposal([{ name: "Line", unit_type: "line", parent }]),
        ),
      ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal(
        proposal(
          Array.from({ length: 26 }, (_, i) => ({
            name: "Line " + i,
            unit_type: "line",
            parent: "A",
          })),
        ),
      ),
    ).toBeUndefined();
  });
  it("reads only typed active descendants, ordered and without identifiers", async () => {
    const f = fixture();
    f.rows.push(
      row(randomUUID(), "Mixing", "area", operations),
      row(randomUUID(), "Foreign", "area", randomUUID()),
    );
    const scope = { unitIds: [siteId, ...f.rows.map((r) => r.id)] };
    const data = await loadWorkspaceSiteStructure(
      f.params.supabase,
      site,
      orgId,
      scope,
    );
    expect(data).toEqual({
      site: "Test site",
      canManage: true,
      unitCount: 3,
      shownCount: 3,
      units: [
        ["Operations", "department", "site"],
        ["Support", "department", "site"],
        ["Mixing", "area", "Operations"],
      ],
    });
    expect(JSON.stringify(data)).not.toContain(operations);
    permission.mockResolvedValue(false);
    expect(
      await loadWorkspaceSiteStructure(f.params.supabase, site, orgId, scope),
    ).toBeUndefined();
    expect(
      await loadWorkspaceSiteStructure(
        f.params.supabase,
        { ...site, mode: "all", activeSiteId: null },
        orgId,
        scope,
      ),
    ).toBeUndefined();
  });
  it("bounds large trees", async () => {
    const f = fixture();
    for (let i = 0; i < 80; i++)
      f.rows.push(
        row(randomUUID(), "Area " + i + "x".repeat(70), "area", operations),
      );
    const data = await loadWorkspaceSiteStructure(
      f.params.supabase,
      site,
      orgId,
      { unitIds: [siteId, ...f.rows.map((r) => r.id)] },
    );
    expect(data?.truncated).toBe(true);
    expect(data?.unitCount).toBe(82);
    expect(data?.shownCount).toBe(data?.units.length);
    expect(data?.units.slice(0, 2)).toEqual([
      ["Operations", "department", "site"],
      ["Support", "department", "site"],
    ]);
    expect(JSON.stringify(data).length).toBeLessThanOrEqual(SITE_STRUCTURE_CAP);
  });

  it("fits a typical 46-unit site, in breadth-first order even when a deep line sorts first", async () => {
    const f = fixture();
    const parents = [
      "Preparation",
      "Production",
      "Primary Packing",
      "Secondary Packing",
      "Warehouse & Logistics",
    ].map((name) => {
      const id = randomUUID();
      f.rows.push(row(id, name, "area", operations));
      return id;
    });
    for (let i = 0; i < 39; i++)
      f.rows.push(
        row(
          randomUUID(),
          "A line " + (i + 1),
          "line",
          parents[i % parents.length]!,
        ),
      );
    const data = await loadWorkspaceSiteStructure(
      f.params.supabase,
      site,
      orgId,
      { unitIds: [siteId, ...f.rows.map((r) => r.id)] },
    );
    expect(data?.unitCount).toBe(46);
    expect(data?.shownCount).toBe(46);
    expect(data?.truncated).toBeUndefined();
    expect(data?.units.slice(0, 7).every((unit) => unit[1] !== "line")).toBe(
      true,
    );
    expect(JSON.stringify(data).length).toBeLessThanOrEqual(SITE_STRUCTURE_CAP);
  });
  it("orders parents, reuses existing nodes, and resumes after lost response", async () => {
    const f = fixture();
    const prepared = await f.prepare();
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) throw Error(prepared.message);
    expect(prepared.unitPlan.entries.map((e) => e.name)).toEqual([
      "Operations",
      "Mixing",
      "Line 1",
    ]);
    expect(prepared.unitPlan.entries[0]?.reusedId).toBe(operations);
    expect(f.rpc).not.toHaveBeenCalled();
    // Simulate a committed RPC with a lost response.
    f.rpc.mockImplementationOnce(async (_name, args) => {
      f.rows.push({
        ...row(
          randomUUID(),
          args.unit_name,
          args.unit_type,
          args.target_parent_unit_id,
        ),
        code: args.unit_code,
      });
      throw Error("lost response");
    });
    const run = (completedIds: string[] = []) =>
      applyUnitHierarchy({
        ...f.params,
        proposal: batch,
        approvedPlan: prepared.unitPlan,
        completedIds,
        rememberIds: vi.fn(),
      });
    const first = await run();
    expect(first).toMatchObject({
      ok: true,
      outcome: { failed: "Mixing", completedIds: [operations] },
    });
    const second = await run([operations]);
    expect(second).toMatchObject({
      ok: true,
      outcome: {
        completedIds: [operations, expect.any(String), expect.any(String)],
      },
    });
    expect(f.rpc.mock.calls.map(([, args]) => args.unit_name)).toEqual([
      "Mixing",
      "Line 1",
    ]);
    expect(f.rows.find((r) => r.name === "Line 1")?.parent_unit_id).toBe(
      f.rows.find((r) => r.name === "Mixing")?.id,
    );
    await run();
    expect(f.rpc).toHaveBeenCalledTimes(2);
  });
  it("signs and revalidates parent references; repeated approvals return the receipt", async () => {
    const f = fixture();
    const prepared = await f.prepare();
    if (!prepared.ok) throw Error(prepared.message);
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-signing-secret");
    try {
      const binding = {
        proposal: batch,
        sessionId: randomUUID(),
        turnId: randomUUID(),
        proposalKey: randomUUID(),
        organisationId: orgId,
        membershipId: randomUUID(),
        siteUnitId: siteId,
        siteMode: "site",
      };
      const approvalToken = signWorkspaceApproval(binding, {
        unitPlan: prepared.unitPlan,
      });
      expect(approvalToken).toBeTruthy();
      const run = (token = approvalToken!) =>
        applyValidatedWorkspaceProposal({
          ...f.params,
          membershipId: binding.membershipId,
          input: {
            proposal: batch,
            sessionId: binding.sessionId,
            turnId: binding.turnId,
            proposalKey: binding.proposalKey,
            approvalToken: token,
          },
        });
      expect(await run(approvalToken + "a")).toMatchObject({ ok: false });
      expect(f.rpc).not.toHaveBeenCalled();
      expect(await run()).toMatchObject({
        ok: true,
        recordType: "unit",
        href: "/platform/settings/structure",
        label: expect.stringContaining("Reused existing: Operations"),
      });
      expect(await run()).toMatchObject({ ok: true, alreadyCreated: true });
      expect(f.rpc).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("rejects a changed parent and denied site permission at approval", async () => {
    const f = fixture();
    const prepared = await f.prepare();
    if (!prepared.ok) throw Error(prepared.message);
    const run = () =>
      applyUnitHierarchy({
        ...f.params,
        proposal: batch,
        approvedPlan: prepared.unitPlan,
        completedIds: [],
        rememberIds: vi.fn(),
      });
    permission.mockResolvedValue(false);
    expect(await run()).toMatchObject({ ok: false });
    permission.mockResolvedValue(true);
    f.rows[0]!.name = "Renamed";
    expect(await run()).toMatchObject({ ok: false });
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it("refuses missing, ambiguous, cyclic and mismatched existing hierarchy", async () => {
    const f = fixture();
    expect(
      await f.prepare(
        proposal([{ name: "Line", unit_type: "line", parent: "Unknown" }]),
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("Unknown parent"),
    });
    expect(
      await f.prepare(
        proposal([
          { name: "First", unit_type: "area", parent: "Second" },
          { name: "Second", unit_type: "area", parent: "First" },
        ]),
      ),
    ).toMatchObject({ ok: false, message: expect.stringContaining("cycle") });
    expect(
      await f.prepare(
        proposal([{ name: "Operations", unit_type: "area", parent: "site" }]),
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("different unit type"),
    });
    expect(
      await f.prepare(
        proposal([
          { name: "Operations", unit_type: "department", parent: "site" },
        ]),
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("already exist"),
    });
    f.rows.push(row(randomUUID(), "Operations", "area", support));
    expect(await f.prepare()).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });
});
