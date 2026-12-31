import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  emptyProjectCharterProposal,
  emptyProjectLifecycleProposal,
  parseWorkspaceRecordProposal,
  type WorkspaceProjectCharterProposal,
} from "@/platform/ai/workspace-interactive";
import { prepareWorkspaceCiProjectCharter } from "@/app/(platform)/platform/leanai/assistant/ci-project-charter-plan";
import {
  signWorkspaceApproval,
  applyValidatedWorkspaceProposal,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { permission, scoped, entitlement, scope, trial } = vi.hoisted(() => ({
  permission: vi.fn(),
  scoped: vi.fn(),
  entitlement: vi.fn(),
  scope: vi.fn(),
  trial: vi.fn(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: permission,
  currentMemberHasScopedPermission: scoped,
  currentMemberHasOrganisationScopedPermission: vi.fn(),
  currentMemberHasGrantPermission: vi.fn(),
}));
vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: entitlement,
}));
vi.mock("@/modules/trial/load", () => ({
  loadCurrentOrganisationTrial: trial,
}));
vi.mock("@/lib/organisation/portfolio-site-scope", async (original) => ({
  ...(await original<
    typeof import("@/lib/organisation/portfolio-site-scope")
  >()),
  resolveActiveSiteScope: scope,
}));
type Row = Record<string, unknown>;
const number = "PROJ-2026-0007";
const fieldCases = [
  ["title", "title", "New name"],
  ["problem_statement", "problem statement", "The machine leaks."],
  ["objective", "objective", "Cut waste by 15%."],
  ["expected_impact_summary", "expected impact", "Lower scrap, thanks."],
  ["scope_in", "scope in", "Production line 2"],
  ["scope_out", "scope out", "Line 1 stays unchanged"],
  ["baseline_summary", "baseline summary", "Current scrap: 15%"],
  ["target_summary", "target summary", "Target: scrap below 5%"],
  ["constraints_risks", "constraints and risks", "Access - limited"],
  ["sustainment_expectation", "sustainment expectation", "Review each week"],
  ["priority", "priority", "critical"],
] as const;
function proposal(
  field: string,
  value: string,
): WorkspaceProjectCharterProposal {
  const p = parseWorkspaceRecordProposal({
    ...emptyProjectCharterProposal("project.edit_charter"),
    project_charter: { field, target: number, value },
  });
  if (!p || p.type !== "project.edit_charter")
    throw Error("Invalid charter proposal");
  return p;
}
function fixture(
  field = "objective",
  phrase = "objective",
  value = "Reduce scrap by 5%.",
) {
  const organisationId = randomUUID(),
    membershipId = randomUUID(),
    siteId = randomUUID(),
    unitId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Packing", code: "PACK" }],
    locked: false,
  };
  const row: Row = {
    id: randomUUID(),
    organisation_id: organisationId,
    site_unit_id: siteId,
    unit_id: unitId,
    project_number: number,
    title: "Guard retrofit",
    status: "draft",
    created_by_membership_id: randomUUID(),
    created_at: "2026-12-19T12:00:00Z",
    updated_at: "2026-12-19T12:00:00Z",
    methodology_version_id: randomUUID(),
    planned_start_date: null,
    planned_end_date: null,
    problem_statement: "Leaks",
    objective: "Resolve leaks",
    expected_impact_summary: null,
    scope_in: null,
    scope_out: null,
    baseline_summary: null,
    target_summary: null,
    constraints_risks: null,
    sustainment_expectation: null,
    priority: "normal",
  };
  const tables: Record<string, Row[]> = {
    ci_projects: [row],
    organisation_units: [
      {
        id: siteId,
        organisation_id: organisationId,
        name: "Packing",
        status: "active",
      },
      {
        id: unitId,
        organisation_id: organisationId,
        name: "Line 2",
        status: "active",
      },
    ],
  };
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    if (!(table in tables)) throw Error("Unexpected table " + table);
    let values = tables[table]!;
    const q = {
      select: () => q,
      eq: (key: string, value: unknown) => {
        values = values.filter((r) => r[key] === value);
        return q;
      },
      in: (key: string, items: unknown[]) => {
        values = values.filter((r) => items.includes(r[key]));
        return q;
      },
      order: () => q,
      range: async (start: number, end: number) => ({
        data: structuredClone(values.slice(start, end + 1)),
        error: null,
      }),
      maybeSingle: async () => ({
        data: structuredClone(values[0] ?? null),
        error: null,
      }),
    };
    return q;
  });
  const mode = {
    lost: false,
    invalid: false,
    noMutation: false,
    otherChange: false,
  };
  const billing: Row = {
    organisation_id: organisationId,
    organisation_status: "active",
    plan_code: "professional",
    billing_state: "active",
  };
  const write = vi.fn(async (name: string, args: Row) => {
    if (name !== "update_ci_project_draft")
      throw Error("Forbidden RPC " + name);
    expect(args).toEqual({
      target_project_id: row.id,
      ["target_" + field]: value,
    });
    if (mode.invalid) return { data: false, error: null };
    if (!mode.noMutation) {
      row[field] = args["target_" + field];
      row.updated_at = new Date(Date.now() + 10).toISOString();
      if (mode.otherChange) row.planned_end_date = "2027-01-01";
    }
    if (mode.lost) throw Error("connection lost");
    return { data: true, error: null };
  });
  const rpc = vi.fn(async (name: string, args: Row) =>
    name === "get_current_organisation_billing"
      ? { data: [billing], error: null }
      : write(name, args),
  );
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    organisationId,
    membershipId,
    site,
    proposal: proposal(field, value),
    userTexts: [`Set the ${phrase} of ${number} to ${value}`],
  };
  return { c, row, siteId, unitId, write, billing, mode, field, value, from };
}
beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
  vi.resetAllMocks();
  scoped.mockResolvedValue(true);
  permission.mockResolvedValue(true);
  entitlement.mockResolvedValue({ ok: true });
  trial.mockResolvedValue({
    active: true,
    readOnly: false,
    status: "provisioned",
    expiresAt: "2099-01-01",
  });
});
afterEach(() => vi.unstubAllEnvs());
async function approval(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceCiProjectCharter(f.c);
  if (!r.ok) throw Error(r.message);
  expect(f.write).not.toHaveBeenCalled();
  const binding = {
    ...f.c,
    siteMode: "site",
    siteUnitId: f.siteId,
    sessionId: randomUUID(),
    turnId: randomUUID(),
    proposalKey: randomUUID(),
  };
  const plan = r.ciProjectCharterPlan;
  const token = signWorkspaceApproval(binding, { ciProjectCharterPlan: plan });
  expect(token).toBeTruthy();
  const input = { ...binding, approvalToken: token! };
  return {
    plan,
    binding,
    input,
    apply: () => applyValidatedWorkspaceProposal({ ...f.c, input }),
  };
}

describe("Step 39 signed charter approval", () => {
  it.each(fieldCases)(
    "updates only %s, exactly once and replays",
    async (field, phrase, value) => {
      const f = fixture(field, phrase, value),
        a = await approval(f);
      expect(await a.apply()).toMatchObject({
        ok: true,
        id: f.row.id,
        recordType: "project_charter_updated",
      });
      expect(f.write).toHaveBeenCalledExactlyOnceWith(
        "update_ci_project_draft",
        { target_project_id: f.row.id, ["target_" + field]: value },
      );
      expect(f.row[field]).toBe(value);
      expect(await a.apply()).toMatchObject({ ok: true, alreadyCreated: true });
      expect(f.write).toHaveBeenCalledTimes(1);
      expect(
        vi
          .mocked((await import("next/cache")).revalidatePath)
          .mock.calls.flat(),
      ).toEqual(
        expect.arrayContaining([
          "/platform/projects",
          "/platform/projects/" + f.row.id,
          "/platform/leanai",
        ]),
      );
    },
  );
  it("rejects altered, expired, oversized, cross-purpose/member/site/session tokens", async () => {
    const f = fixture(),
      a = await approval(f);
    const otherProposal = emptyProjectLifecycleProposal(
      "project.submit_charter",
    );
    for (const patch of [
      { approvalToken: "bad" },
      { approvalToken: a.input.approvalToken.slice(0, -2) + "xx" },
      { approvalToken: "x".repeat(65000) },
      { proposalKey: randomUUID() },
      { sessionId: randomUUID() },
      { turnId: randomUUID() },
      { proposal: otherProposal },
      { proposal: proposal("objective", "User changed value") },
    ])
      expect(
        (
          await applyValidatedWorkspaceProposal({
            ...f.c,
            input: { ...a.input, ...patch },
          })
        ).ok,
      ).toBe(false);
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          membershipId: randomUUID(),
          input: a.input,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          site: { ...f.c.site, activeSiteId: randomUUID() },
          input: a.input,
        })
      ).ok,
    ).toBe(false);
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.now() + 31 * 60000);
    try {
      expect((await a.apply()).ok).toBe(false);
    } finally {
      clock.mockRestore();
    }
    expect(
      signWorkspaceApproval(a.binding, {
        ciProjectCharterPlan: {
          ...a.plan,
          data: "x".repeat(40000),
        } as typeof a.plan,
      }),
    ).toBeNull();
    expect(f.write).not.toHaveBeenCalled();
  });
  it.each([
    "objective",
    "title",
    "status",
    "priority",
    "methodology_version_id",
    "planned_start_date",
    "created_by_membership_id",
    "updated_at",
  ])("rejects stale %s changes", async (key) => {
    const f = fixture(),
      a = await approval(f);
    f.row[key] = "changed";
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });
  it("never writes after withdrawal or dismissal", async () => {
    const f = fixture(),
      a = await approval(f);
    for (const content of [
      "Cancel that, thanks",
      "Never mind",
      "My answers: 1) Confirm? → Cancel",
    ]) {
      expect(
        (
          await applyValidatedWorkspaceProposal({
            ...f.c,
            input: a.input,
            sessionDetail: {
              messages: [
                { id: a.binding.turnId, role: "assistant", content: "Review" },
                { id: "later", role: "user", content },
              ],
            },
          })
        ).ok,
        content,
      ).toBe(false);
    }
    expect(f.write).not.toHaveBeenCalled();
  });
  it("keeps approval valid after an unrelated read and serialises a concurrent double approval", async () => {
    const f = fixture(),
      a = await approval(f);
    const sessionDetail = {
      messages: [
        { id: a.binding.turnId, role: "assistant", content: "Review" },
        { id: "later", role: "user", content: "Show the status of " + number },
      ],
    };
    const apply = () =>
      applyValidatedWorkspaceProposal({
        ...f.c,
        input: a.input,
        sessionDetail,
      });
    const results = await Promise.all([apply(), apply()]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(await apply()).toMatchObject({ ok: true, alreadyCreated: true });
    expect(f.write).toHaveBeenCalledTimes(1);
  });
  it("recovers lost response once and refuses other changes or absent mutation", async () => {
    const f = fixture(),
      a = await approval(f);
    f.mode.lost = true;
    expect((await a.apply()).ok).toBe(true);
    expect(await a.apply()).toMatchObject({ ok: true, alreadyCreated: true });
    f.row.title = "Different";
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
    for (const mode of ["noMutation", "otherChange"] as const) {
      const g = fixture(),
        b = await approval(g);
      g.mode.lost = true;
      g.mode[mode] = true;
      expect((await b.apply()).ok).toBe(false);
      expect((await b.apply()).ok).toBe(false);
      expect(g.write).toHaveBeenCalledTimes(1);
    }
  });
  it("does not repeat an explicit false RPC response", async () => {
    const f = fixture(),
      a = await approval(f);
    f.mode.invalid = true;
    expect((await a.apply()).ok).toBe(false);
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
  });
  it("admits the creator without a manager grant, then rechecks creator or unit authority", async () => {
    const f = fixture();
    f.row.created_by_membership_id = f.c.membershipId;
    permission.mockResolvedValue(false);
    scoped.mockResolvedValue(false);
    const a = await approval(f);
    expect((await a.apply()).ok).toBe(true);
    f.row.created_by_membership_id = randomUUID();
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
  });
  it.each(["entitlement", "permission", "readOnly", "nonSubscribed"])(
    "checks %s at approval/replay",
    async (gate) => {
      const deny = (f: ReturnType<typeof fixture>) => {
        if (gate === "entitlement")
          entitlement.mockResolvedValue({ ok: false, error: "Not entitled" });
        if (gate === "permission") {
          permission.mockResolvedValue(false);
          scoped.mockResolvedValue(false);
        }
        if (gate === "readOnly")
          trial.mockResolvedValue({
            active: true,
            readOnly: true,
            status: "provisioned",
            expiresAt: "2099-01-01",
          });
        if (gate === "nonSubscribed") {
          trial.mockResolvedValue({ active: false });
          f.billing.billing_state = "cancelled";
        }
      };
      const f = fixture(),
        a = await approval(f),
        g = fixture(),
        b = await approval(g);
      expect((await b.apply()).ok).toBe(true);
      deny(f);
      deny(g);
      expect((await a.apply()).ok).toBe(false);
      expect((await b.apply()).ok).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
      expect(g.write).toHaveBeenCalledTimes(1);
    },
  );
});
