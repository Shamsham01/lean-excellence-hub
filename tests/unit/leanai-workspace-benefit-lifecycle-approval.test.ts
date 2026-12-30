import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  emptyBenefitLifecycleProposal,
  parseWorkspaceRecordProposal,
  type WorkspaceBenefitLifecycleProposal,
  type WorkspaceProjectLifecycleProposal,
} from "@/platform/ai/workspace-interactive";
import { prepareWorkspaceBenefitLifecycle } from "@/app/(platform)/platform/leanai/assistant/benefit-lifecycle-plan";
import {
  signWorkspaceApproval,
  applyValidatedWorkspaceProposal,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { scoped, permission, entitlement, readEntitlements, scope, trial } =
  vi.hoisted(() => ({
    scoped: vi.fn(),
    permission: vi.fn(),
    entitlement: vi.fn(),
    readEntitlements: vi.fn(),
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
vi.mock("@/modules/billing/load-current-entitlements", () => ({
  loadCurrentOrganisationEntitlements: readEntitlements,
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
const ops = ["return_to_draft", "withdraw", "cancel"] as const;
type Op = (typeof ops)[number];
const validStatus: Record<Op, string> = {
  return_to_draft: "submitted",
  withdraw: "submitted",
  cancel: "submitted",
};
const nextStatus: Record<Op, string> = {
  return_to_draft: "draft",
  withdraw: "withdrawn",
  cancel: "cancelled",
};
const rpcNames: Record<Op, string> = {
  return_to_draft: "return_benefit_to_draft",
  withdraw: "withdraw_benefit",
  cancel: "cancel_benefit",
};
const number = "BEN-2026-0007",
  otherNumber = "BEN-2026-0008",
  title = "Guard retrofit",
  otherTitle = "Energy reduction";
const request = (op: Op, name = number) =>
  op === "return_to_draft"
    ? "Return " + name + " to draft"
    : (op === "withdraw" ? "Withdraw " : "Cancel ") + name;
function proposal(
  op: Op,
  target: string | null = null,
): WorkspaceBenefitLifecycleProposal {
  const draft = emptyBenefitLifecycleProposal("benefit." + op);
  const p = parseWorkspaceRecordProposal({
    ...draft,
    benefit_lifecycle: { action: op, target },
  });
  if (!p) throw Error("Invalid fixture proposal");
  return p as WorkspaceBenefitLifecycleProposal;
}
function fixture(op: Op) {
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
  const makeBenefit = (name: string, n: string): Row => ({
    id: randomUUID(),
    organisation_id: organisationId,
    site_unit_id: siteId,
    organisational_unit_id: unitId,
    title: name,
    benefit_number: n,
    status: validStatus[op],
    benefit_class: "financial",
    owner_membership_id: membershipId,
    current_forecast_version_id: randomUUID(),
    reporting_currency_snapshot: "GBP",
    updated_at: "2026-12-19T12:00:00Z",
    created_at: "2026-12-19T12:00:00Z",
  });
  const row = makeBenefit(title, number),
    other = makeBenefit(otherTitle, otherNumber);
  const makeVersion = (b: Row): Row => ({
    id: b.current_forecast_version_id,
    organisation_id: organisationId,
    benefit_id: b.id,
    lifecycle: "submitted",
    version_number: 1,
    forecast_total_amount: 100,
    forecast_start_date: "2027-01-01",
    forecast_end_date: "2027-01-31",
    realisation_pattern: "one_off",
    submitted_at: "2026-12-19T12:00:00Z",
  });
  const version = makeVersion(row),
    otherVersion = makeVersion(other);
  const makePeriod = (v: Row): Row => ({
    id: randomUUID(),
    organisation_id: organisationId,
    forecast_version_id: v.id,
    display_order: 1,
    forecast_amount: 100,
    period_start: "2027-01-01",
    period_end: "2027-01-31",
  });
  const period = makePeriod(version);
  const tables: Record<string, Row[]> = {
    improvement_benefits: [row, other],
    organisation_units: [
      { id: siteId, organisation_id: organisationId, name: "Packing Site" },
      { id: unitId, organisation_id: organisationId, name: "Packing Line" },
    ],
    benefit_forecast_versions: [version, otherVersion],
    benefit_forecast_periods: [period, makePeriod(otherVersion)],
    benefit_status_history: [],
    benefit_validation_assignments: [
      {
        id: randomUUID(),
        organisation_id: organisationId,
        benefit_id: row.id,
        status: "active",
        completed_at: null,
      },
    ],
  };
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    let values = tables[table] ?? [];
    const q = {
      select: () => q,
      eq: (key: string, value: string) => {
        values = values.filter((r) => r[key] === value);
        return q;
      },
      in: (key: string, keys: string[]) => {
        values = values.filter((r) => keys.includes(String(r[key])));
        return q;
      },
      order: () => q,
      range: async (start: number, end: number) => ({
        data: structuredClone(values.slice(start, end + 1)),
        error: null,
      }),
    };
    return q;
  });
  const mode = { lost: false, invalid: false, noMutation: false };
  const billing = {
    organisation_id: organisationId,
    organisation_status: "active",
    plan_code: "professional",
    billing_state: "active",
  };
  const write = vi.fn(async (rpc: string, args: Row) => {
    if (rpc !== rpcNames[op]) throw Error("Forbidden RPC: " + rpc);
    if (mode.invalid) return { data: false, error: null };
    if (!mode.noMutation) {
      const at = new Date(Date.now() + 10).toISOString();
      const b = tables.improvement_benefits!.find(
        (x) => x.id === args.target_benefit_id,
      )!;
      if (op === "return_to_draft") {
        version.lifecycle = "draft";
        version.submitted_at = null;
      }
      if (b.status === "submitted") {
        for (const assignment of tables.benefit_validation_assignments!) {
          if (
            assignment.benefit_id === b.id &&
            assignment.status === "active"
          ) {
            assignment.status = "completed";
            assignment.completed_at = at;
          }
        }
      }
      tables.benefit_status_history!.push({
        id: randomUUID(),
        organisation_id: organisationId,
        benefit_id: b.id,
        from_status: b.status,
        to_status: nextStatus[op],
        reason: null,
        changed_at: at,
        changed_by_membership_id: membershipId,
      });
      b.status = nextStatus[op];
      b.updated_at = at;
    }
    if (mode.lost) throw Error("Connection lost");
    return { data: true, error: null };
  });
  const rpc = vi.fn(async (name: string, args: Row) =>
    name === "get_current_organisation_billing"
      ? { data: [billing], error: null }
      : write(name, args),
  );
  const c = {
    site,
    organisationId,
    membershipId,
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    proposal: proposal(op),
    userTexts: [request(op)],
  };
  return {
    c,
    row,
    other,
    version,
    period,
    tables,
    write,
    rpc,
    mode,
    billing,
    siteId,
    unitId,
  };
}
beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
  vi.resetAllMocks();
  scoped.mockResolvedValue(true);
  permission.mockResolvedValue(true);
  entitlement.mockResolvedValue({ ok: true });
  readEntitlements.mockResolvedValue({ modules: { benefits: true } });
  trial.mockResolvedValue({
    active: true,
    readOnly: false,
    status: "provisioned",
    expiresAt: "2099-01-01",
  });
});
afterEach(() => vi.unstubAllEnvs());
const prep = (
  f: ReturnType<typeof fixture>,
  texts: string[] = f.c.userTexts,
  target: string | null = null,
) =>
  prepareWorkspaceBenefitLifecycle({
    ...f.c,
    userTexts: texts,
    proposal: proposal(f.c.proposal.benefit_lifecycle.action as Op, target),
  });
async function prepared(f: ReturnType<typeof fixture>) {
  const result = await prep(f);
  if (!result.ok) throw Error(result.message);
  return result.benefitLifecyclePlan;
}

const typeNames = {
  return_to_draft: "benefit_returned_to_draft",
  withdraw: "benefit_withdrawn",
  cancel: "benefit_cancelled",
} as const;

async function approval(f: ReturnType<typeof fixture>) {
  const plan = await prepared(f);
  expect(f.write).not.toHaveBeenCalled();
  const binding = {
    ...f.c,
    siteMode: "site" as const,
    siteUnitId: f.siteId,
    sessionId: randomUUID(),
    turnId: randomUUID(),
    proposalKey: randomUUID(),
  };
  const token = signWorkspaceApproval(binding, { benefitLifecyclePlan: plan });
  expect(token).toBeTruthy();
  const input = { ...binding, approvalToken: token! };
  return {
    plan,
    input,
    binding,
    apply: () => applyValidatedWorkspaceProposal({ ...f.c, input }),
  };
}

describe.each(ops)("Step 38 signed %s", (op) => {
  it("prepares without writing; applies the exact public RPC once and revalidates then replays", async () => {
    const f = fixture(op);
    const a = await approval(f);
    expect(f.write).not.toHaveBeenCalled();
    expect(await a.apply()).toMatchObject({
      ok: true,
      id: f.row.id,
      recordType: typeNames[op],
    });
    expect(f.write).toHaveBeenCalledExactlyOnceWith(rpcNames[op], {
      target_benefit_id: f.row.id,
    });
    expect(f.row.status).toBe(nextStatus[op]);
    expect(f.tables.benefit_validation_assignments![0]!.status).toBe(
      "completed",
    );
    expect(await a.apply()).toMatchObject({
      ok: true,
      alreadyCreated: true,
      recordType: typeNames[op],
    });
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked((await import("next/cache")).revalidatePath).mock.calls.flat(),
    ).toEqual(
      expect.arrayContaining([
        "/platform/benefits",
        "/platform/benefits/" + f.row.id,
        "/platform/leanai",
      ]),
    );
    entitlement.mockResolvedValue({ ok: false, error: "Not entitled" });
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it("rejects stale assignment changes and refuses stale forecast state on return", async () => {
    const f = fixture(op);
    const a = await approval(f);
    f.tables.benefit_validation_assignments!.push({
      ...f.tables.benefit_validation_assignments![0],
      id: randomUUID(),
    });
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
    if (op === "return_to_draft") {
      const g = fixture(op);
      const b = await approval(g);
      g.version.lifecycle = "approved";
      expect((await b.apply()).ok).toBe(false);
      expect(g.write).not.toHaveBeenCalled();
    }
  });

  it("rejects invalid, cross-purpose, cross-member, cross-site, expired, oversized and withdrawn approvals", async () => {
    const f = fixture(op),
      a = await approval(f);
    for (const patch of [
      { approvalToken: "bad" },
      { approvalToken: a.input.approvalToken.slice(0, -2) + "xx" },
      { approvalToken: "x".repeat(65000) },
      { proposalKey: randomUUID() },
      { sessionId: randomUUID() },
      { turnId: randomUUID() },
      {
        proposal: proposal(
          op === "return_to_draft" ? "withdraw" : "return_to_draft",
        ),
      },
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
      .mockReturnValue(Date.now() + 31 * 60 * 1000);
    try {
      expect((await a.apply()).ok).toBe(false);
    } finally {
      clock.mockRestore();
    }
    expect(
      signWorkspaceApproval(a.binding, {
        benefitLifecyclePlan: {
          ...a.plan,
          original: {
            ...a.plan.original,
            benefit: { ...a.plan.original.benefit, title: "x".repeat(40000) },
          },
        },
      }),
    ).toBeNull();
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          input: a.input,
          sessionDetail: {
            messages: [
              { id: a.binding.turnId, role: "assistant", content: "Review" },
              { id: "later", role: "user", content: "Cancel that, thanks" },
            ],
          },
        })
      ).ok,
    ).toBe(false);
    for (const replacement of [
      "Cancel BEN-2026-0008",
      "Withdraw BEN-2026-0008",
      "Cancel the Energy reduction benefit",
      "Withdraw the request",
    ]) {
      expect(
        (
          await applyValidatedWorkspaceProposal({
            ...f.c,
            input: a.input,
            sessionDetail: {
              messages: [
                { id: a.binding.turnId, role: "assistant", content: "Review" },
                { id: "later", role: "user", content: replacement },
              ],
            },
          })
        ).ok,
        replacement,
      ).toBe(false);
    }
    expect(f.write).not.toHaveBeenCalled();
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          input: a.input,
          sessionDetail: {
            messages: [
              { id: a.binding.turnId, role: "assistant", content: "Review" },
              {
                id: "later",
                role: "user",
                content: "Show the Benefit BEN-2026-0007",
              },
            ],
          },
        })
      ).ok,
    ).toBe(true);
  });

  it("recovers a lost response only once; refuses ambiguous later history", async () => {
    const f = fixture(op),
      a = await approval(f);
    f.mode.lost = true;
    expect(await a.apply()).toMatchObject({ ok: true });
    expect(await a.apply()).toMatchObject({ ok: true, alreadyCreated: true });
    expect(f.write).toHaveBeenCalledTimes(1);
    f.tables.benefit_status_history!.push({
      ...f.tables.benefit_status_history![0],
      id: randomUUID(),
    });
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
    const bad = fixture(op),
      b = await approval(bad);
    bad.mode.lost = true;
    bad.mode.noMutation = true;
    expect((await b.apply()).ok).toBe(false);
    expect((await b.apply()).ok).toBe(false);
    expect(bad.write).toHaveBeenCalledTimes(1);
  });

  it("invalidates an explicit false RPC response, never repeats it or exposes raw errors", async () => {
    const f = fixture(op),
      a = await approval(f);
    f.mode.invalid = true;
    expect((await a.apply()).ok).toBe(false);
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it("rechecks entitlement, trial, active site and benefit owner on pending signed approval", async () => {
    const f = fixture(op),
      a = await approval(f);
    entitlement.mockResolvedValue({
      ok: false,
      error: "No benefits entitlement",
    });
    expect((await a.apply()).ok).toBe(false);
    entitlement.mockResolvedValue({ ok: true });
    trial.mockResolvedValue({
      active: true,
      readOnly: true,
      status: "provisioned",
      expiresAt: "2099-01-01",
    });
    expect((await a.apply()).ok).toBe(false);
    trial.mockResolvedValue({
      active: true,
      readOnly: false,
      status: "provisioned",
      expiresAt: "2099-01-01",
    });
    f.row.owner_membership_id = randomUUID();
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });

  it("requires manager or eligible owner at approval and replay", async () => {
    const f = fixture(op),
      a = await approval(f);
    scoped.mockResolvedValue(false);
    permission.mockResolvedValue(false);
    if (op === "cancel") {
      expect((await a.apply()).ok).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
    } else {
      expect(await a.apply()).toMatchObject({ ok: true });
      expect(await a.apply()).toMatchObject({ ok: true, alreadyCreated: true });
      expect(f.write).toHaveBeenCalledTimes(1);
    }
  });
});

it("a named Benefit cancel or withdrawal supersedes a signed CI Project approval", async () => {
  const f = fixture("cancel");
  const { emptyProjectLifecycleProposal } =
    await import("@/platform/ai/workspace-interactive");
  const { prepareWorkspaceCiProjectLifecycle } =
    await import("@/app/(platform)/platform/leanai/assistant/ci-project-lifecycle-plan");
  const project = {
    id: randomUUID(),
    organisation_id: f.c.organisationId,
    site_unit_id: f.siteId,
    unit_id: f.unitId,
    project_number: "PROJ-2026-0007",
    title: "Another CI Project",
    status: "active",
    methodology_version_id: null,
    updated_at: "2026-12-19T12:00:00Z",
    created_at: "2026-12-19T12:00:00Z",
  };
  f.tables.ci_projects = [project];
  const proposal = emptyProjectLifecycleProposal(
    "project.hold",
  )! as WorkspaceProjectLifecycleProposal;
  const c = { ...f.c, proposal, userTexts: ["Hold PROJ-2026-0007"] };
  const prepared = await prepareWorkspaceCiProjectLifecycle(c);
  if (!prepared.ok) throw Error(prepared.message);
  const binding = {
    ...c,
    siteMode: "site" as const,
    siteUnitId: f.siteId,
    sessionId: randomUUID(),
    turnId: randomUUID(),
    proposalKey: randomUUID(),
  };
  const approvalToken = signWorkspaceApproval(binding, {
    ciProjectLifecyclePlan: prepared.ciProjectLifecyclePlan,
  })!;
  expect(approvalToken).toBeTruthy();
  for (const text of [
    "Cancel BEN-2026-0008",
    "Withdraw BEN-2026-0008",
    "Cancel the Energy reduction benefit",
    "Withdraw the request",
  ]) {
    expect(
      await applyValidatedWorkspaceProposal({
        ...c,
        input: { ...binding, approvalToken },
        sessionDetail: {
          messages: [
            { id: binding.turnId, role: "assistant", content: "Review" },
            { id: "later", role: "user", content: text },
          ],
        },
      }),
      text,
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("approval is no longer valid"),
    });
  }
  expect(f.write).not.toHaveBeenCalled();
});
