import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceUnitUpdate,
  type WorkspaceUnitUpdateProposal,
} from "@/platform/ai/workspace-interactive";
import {
  prepareWorkspaceUnitUpdate,
  applyWorkspaceUnitUpdate,
} from "@/app/(platform)/platform/leanai/assistant/unit-update-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { StructureUnit } from "@/modules/leanai-context/workspace/site-structure";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import { workspaceReplyCards } from "@/components/leanai/leanai-workspace-cards";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { permit, read } = vi.hoisted(() => ({
  permit: vi.fn(async (...args: [string, string]) => args.length === 2),
  read: vi.fn(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasScopedPermission: permit,
}));
vi.mock("@/modules/leanai-context/workspace/site-structure", () => ({
  readActiveSiteUnits: read,
}));
const siteId = randomUUID(),
  orgId = randomUUID(),
  memberId = randomUUID(),
  ops = randomUUID(),
  support = randomUUID();
const site: ActiveSiteContext = {
  mode: "site",
  activeSiteId: siteId,
  sites: [{ id: siteId, code: "test", name: "Deserts Deluxe E2E" }],
  locked: false,
};
const names = [
  "Preparation",
  "Production",
  "Primary Packing",
  "Secondary Packing",
  "Warehouse & Logistics",
];
const change = (
  name: string,
  extra: Partial<WorkspaceUnitUpdate> = {},
): WorkspaceUnitUpdate => ({
  name,
  unit_type: "department",
  new_name: null,
  parent: null,
  current_parent: null,
  ...extra,
});
const proposal = (
  updates: WorkspaceUnitUpdate[],
): WorkspaceUnitUpdateProposal => ({
  type: "unit.update",
  suggestion: null,
  action: null,
  unit: { updates },
  why: "Reclassify existing areas",
});
const batch = proposal(names.map((name) => change(name)));
const row = (
  id: string,
  name: string,
  unit_type: string,
  parent_unit_id: string,
): StructureUnit => ({ id, name, unit_type, parent_unit_id, code: id });
function fixture() {
  const rows = [
    row(ops, "Operations", "function", siteId),
    row(support, "Site Support", "function", siteId),
    ...names.map((n) => row(randomUUID(), n, "area", ops)),
  ];
  read.mockImplementation(async () => rows.map((r) => ({ ...r })));
  const rpc = vi.fn(async (kind: string, args: Record<string, string>) => {
    const r = rows.find((r) => r.id === args.target_unit_id)!;
    if (kind === "update_organisation_unit") {
      r.name = args.unit_name!;
      r.unit_type = args.unit_type!;
    }
    if (kind === "move_organisation_unit")
      r.parent_unit_id = args.target_parent_unit_id!;
    return { data: true, error: null };
  });
  const ctx = {
    supabase: { rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
  };
  const prepare = (p = batch) =>
    prepareWorkspaceUnitUpdate({ ...ctx, proposal: p });
  return { rows, rpc, ctx, prepare };
}
beforeEach(() => {
  permit.mockReset().mockResolvedValue(true);
  read.mockReset();
  vi.stubEnv("SUPABASE_SECRET_KEY", "unit-test-signing-key");
});
describe("unit.update", () => {
  it("parses strict updates, rejects noops, extra keys, UUIDs, site types and duplicates", () => {
    expect(parseWorkspaceRecordProposal(batch)).toEqual(batch);
    expect(
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1]
        .properties.type.enum,
    ).toContain("unit.update");
    for (const item of [
      change("Preparation", { unit_type: null }),
      change("Preparation", { parent: "Preparation" }),
      change(randomUUID()),
      change("Preparation", { new_name: "<bad>" }),
      { ...change("Preparation"), unit_type: "site" },
      { ...change("Preparation"), id: randomUUID() },
    ])
      expect(
        parseWorkspaceRecordProposal(proposal([item as WorkspaceUnitUpdate])),
      ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal(
        proposal([change("Preparation"), change("preparation")]),
      ),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal(
        proposal(Array.from({ length: 26 }, (_, i) => change("Unit " + i))),
      ),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal(
        proposal([
          change("Line", { current_parent: "A" }),
          change("Line", { current_parent: "B" }),
        ]),
      ),
    ).toBeDefined();
  });
  it("prepares the five existing areas, without any writes, displays update card", async () => {
    const f = fixture(),
      p = await f.prepare();
    expect(p.ok).toBe(true);
    if (!p.ok) throw Error(p.message);
    expect(p.preview.changes).toEqual(
      names.map((label) => ({ label, value: "Area → Department" })),
    );
    expect(f.rpc).not.toHaveBeenCalled();
    const cards = workspaceReplyCards(
      "turn",
      {
        message: "Review",
        record_proposal: batch,
        follow_up_prompts: [],
        suggested_next_step: null,
        permission_note: null,
      },
      {
        token: "signed",
        turnId: "turn",
        proposalKey: "key",
        preview: p.preview,
      },
      "session",
    );
    expect(cards[0]).toMatchObject({
      note: "Nothing is saved until you click Approve & Update.",
      approval: { proposal: batch },
    });
  });
  it("refuses all sites, missing site/unit/parent permissions, unknown and site units", async () => {
    const f = fixture();
    expect(
      await prepareWorkspaceUnitUpdate({
        ...f.ctx,
        site: { ...site, mode: "all", activeSiteId: null },
        proposal: batch,
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("Choose a specific site"),
    });
    for (const permission of ["hierarchy.manage", "hierarchy.read"]) {
      permit.mockImplementation(
        async (p, id) => p !== permission || id !== siteId,
      );
      expect(await f.prepare()).toMatchObject({ ok: false });
    }
    permit.mockImplementation(async (_p, id) => id !== f.rows[2]!.id);
    expect(await f.prepare()).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    permit.mockImplementation(async (_p, id) => id !== support);
    expect(
      await f.prepare(
        proposal([change("Preparation", { parent: "Site Support" })]),
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    permit.mockResolvedValue(true);
    for (const n of ["Deserts Deluxe E2E", "Unknown"])
      expect(await f.prepare(proposal([change(n)]))).toMatchObject({
        ok: false,
      });
    f.rows.push(row(randomUUID(), "Bad site", "plant", ops));
    expect(await f.prepare(proposal([change("Bad site")]))).toMatchObject({
      ok: false,
      message: expect.stringContaining("Site units"),
    });
  });
  it("resolves ambiguity by current parent, rejects unknown/ambiguous parents, cycles and collisions", async () => {
    const f = fixture();
    f.rows.push(row(randomUUID(), "Preparation", "area", support));
    expect(await f.prepare(proposal([change("Preparation")]))).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
    expect(
      await f.prepare(
        proposal([change("Preparation", { current_parent: "Operations" })]),
      ),
    ).toMatchObject({ ok: true });
    expect(
      await f.prepare(
        proposal([change("Production", { parent: "Preparation" })]),
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
    expect(
      await f.prepare(proposal([change("Production", { parent: "Unknown" })])),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("Unknown parent"),
    });
    expect(
      await f.prepare(
        proposal([change("Operations", { parent: "Production" })]),
      ),
    ).toMatchObject({ ok: false, message: expect.stringContaining("cycle") });
    expect(
      await f.prepare(
        proposal([change("Production", { new_name: "Preparation" })]),
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("already exists"),
    });
    expect(
      await f.prepare(
        proposal([
          change("Preparation", {
            current_parent: "Operations",
            parent: "Site Support",
          }),
        ]),
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("already exists"),
    });
    expect(
      await f.prepare(
        proposal([
          change("Preparation", {
            current_parent: "Operations",
            unit_type: "area",
          }),
        ]),
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("up to date"),
    });
  });
  it("signs update plan, applies name+type then move, retries a lost response without duplicate audit writes, returns receipt", async () => {
    const f = fixture(),
      p = proposal([
        change("Preparation", { new_name: "Prep", parent: "Site Support" }),
        change("Production"),
      ]);
    const prepared = await f.prepare(p);
    if (!prepared.ok) throw Error(prepared.message);
    const binding = {
      proposal: p,
      sessionId: randomUUID(),
      turnId: randomUUID(),
      proposalKey: randomUUID(),
      organisationId: orgId,
      membershipId: memberId,
      siteMode: "site",
      siteUnitId: siteId,
    };
    const approvalToken = signWorkspaceApproval(binding, {
      unitUpdatePlan: prepared.unitUpdatePlan,
    })!;
    const input = { ...binding, approvalToken };
    // Commit rename/type but lose the reply. Fresh reads recover exact state.
    f.rpc.mockImplementationOnce(async (_kind, args) => {
      const r = f.rows.find((r) => r.id === args.target_unit_id)!;
      r.name = args.unit_name!;
      r.unit_type = args.unit_type!;
      throw Error("lost response");
    });
    const apply = (extra: { unitRetryToken?: string } = {}) =>
      applyValidatedWorkspaceProposal({
        ...f.ctx,
        membershipId: memberId,
        input: { ...input, ...extra },
      });
    const first = await apply();
    expect(first).toMatchObject({
      ok: false,
      unitRetryToken: expect.any(String),
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
    expect(f.rpc).toHaveBeenNthCalledWith(1, "update_organisation_unit", {
      target_organisation_id: orgId,
      target_unit_id: f.rows[2]!.id,
      unit_name: "Prep",
      unit_type: "department",
    });
    if (first.ok || !first.unitRetryToken)
      throw Error("Expected partial failure with signed retry");
    const success = await apply({ unitRetryToken: first.unitRetryToken });
    expect(success).toMatchObject({
      ok: true,
      recordType: "unit",
      unitUpdated: true,
      href: "/platform/settings/structure",
    });
    expect(f.rpc).toHaveBeenNthCalledWith(2, "move_organisation_unit", {
      target_organisation_id: orgId,
      target_unit_id: f.rows[2]!.id,
      target_parent_unit_id: support,
    });
    expect(f.rpc).toHaveBeenCalledTimes(3);
    expect(await apply()).toMatchObject({ ok: true, alreadyCreated: true });
    expect(f.rpc).toHaveBeenCalledTimes(3);
  });
  it("refuses a changed plan, and skips steps already at target", async () => {
    const f = fixture(),
      p = await f.prepare();
    if (!p.ok) throw Error(p.message);
    f.rows[2]!.unit_type = "team";
    const apply = () =>
      applyWorkspaceUnitUpdate({
        ...f.ctx,
        plan: p.unitUpdatePlan,
        progress: [],
        rememberProgress: vi.fn(),
      });
    expect(await apply()).toMatchObject({
      ok: false,
      message: expect.stringContaining("plan changed"),
    });
    expect(f.rpc).not.toHaveBeenCalled();
    f.rows[2]!.unit_type = "department";
    expect(await apply()).toMatchObject({ ok: true });
    expect(f.rpc).toHaveBeenCalledTimes(4);
  });
});
