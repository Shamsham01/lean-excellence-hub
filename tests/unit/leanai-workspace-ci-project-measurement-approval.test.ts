import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  emptyProjectMeasurementProposal,
  emptyProjectLifecycleProposal,
  parseWorkspaceRecordProposal,
  type WorkspaceProjectMeasurementProposal,
} from "@/platform/ai/workspace-interactive";
import { prepareWorkspaceCiProjectMeasurement } from "@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan";
import {
  signWorkspaceApproval,
  applyValidatedWorkspaceProposal,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// The settle interval itself is asserted in the Step 42 race tests.
vi.mock("node:timers/promises", async (original) => {
  const actual = await original<typeof import("node:timers/promises")>();
  const setTimeout = vi.fn(async () => {});
  return { ...actual, setTimeout, default: { ...actual, setTimeout } };
});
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
const measureName = "Good units per hour";
function proposal(
  value: string,
  measured_on: string | null,
): WorkspaceProjectMeasurementProposal {
  const p = parseWorkspaceRecordProposal({
    ...emptyProjectMeasurementProposal("project.record_measurement"),
    project_measurement: {
      target: number,
      measure: measureName,
      value,
      measured_on,
    },
  });
  if (!p || p.type !== "project.record_measurement")
    throw Error("Invalid proposal");
  return p;
}
function fixture(value = "-3.25", measuredOn: string | null = null) {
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
  const project: Row = {
    id: randomUUID(),
    organisation_id: organisationId,
    site_unit_id: siteId,
    unit_id: unitId,
    project_number: number,
    title: "Guard retrofit",
    status: "active",
    created_by_membership_id: randomUUID(),
    created_at: "2026-12-19T12:00:00Z",
    updated_at: "2026-12-19T12:00:00Z",
  };
  const metricId = randomUUID(),
    measurementId = randomUUID();
  const metric = {
    id: metricId,
    organisation_id: organisationId,
    project_id: project.id,
    display_name: measureName,
    unit_label: "units",
    baseline_value: 10,
    target_value: 20,
    archived_at: null,
    updated_at: "2026-12-19T12:00:00Z",
  };
  const measurements: Row[] = [];

  const tables: Record<string, Row[]> = {
    ci_projects: [project],
    ci_project_metrics: [metric],
    ci_project_metric_measurements: measurements,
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
  let unreadableAfterWrite = false;
  const from = vi.fn((table: string) => {
    if (!(table in tables)) throw Error("Unexpected table " + table);
    let rows = tables[table]!;
    const q = {
      select: () => q,
      eq: (key: string, value: unknown) => {
        rows = rows.filter((r) => r[key] === value);
        return q;
      },
      in: (key: string, items: unknown[]) => {
        rows = rows.filter((r) => items.includes(r[key]));
        return q;
      },
      is: (key: string, value: unknown) => {
        rows = rows.filter((r) => r[key] === value);
        return q;
      },
      order: () => q,
      range: async (start: number, end: number) =>
        table === "ci_project_metric_measurements" && unreadableAfterWrite
          ? { data: null, error: { code: "42501", message: "Read denied" } }
          : { data: structuredClone(rows.slice(start, end + 1)), error: null },
      maybeSingle: async () => ({
        data: structuredClone(rows[0] ?? null),
        error: null,
      }),
    };
    return q;
  });
  const mode = {
    lost: false,
    invalid: false,
    noMutation: false,
    readLost: false,
    changeName: false,
    wrongCreator: false,
    wrongStatus: false,
    duplicateKey: false,
    errorCode: null as string | null,
  };
  const billing: Row = {
    organisation_id: organisationId,
    organisation_status: "active",
    plan_code: "professional",
    billing_state: "active",
  };
  const write = vi.fn(async (name: string, args: Row) => {
    if (name !== "record_metric_measurement")
      throw Error("Forbidden RPC " + name);
    if (mode.errorCode)
      return {
        data: null,
        error: { code: mode.errorCode, message: "Raw secret DB detail" },
      };
    if (mode.invalid) return { data: "not-a-uuid", error: null };
    if (!mode.noMutation) {
      const now = new Date(Date.now() + 10).toISOString();
      const row = {
        id: measurementId,
        organisation_id: organisationId,
        metric_id: metricId,
        measured_value: mode.changeName
          ? 999
          : Number(args.target_measured_value),
        measured_at: args.target_measured_at ?? now,
        note: null,
        recorded_by_membership_id: mode.wrongCreator
          ? randomUUID()
          : membershipId,
        created_at: now,
      };
      measurements.push(row);
      if (mode.duplicateKey) measurements.push({ ...row, id: randomUUID() });
    }
    if (mode.readLost) unreadableAfterWrite = true;
    if (mode.lost) throw Error("connection lost");
    return { data: measurementId, error: null };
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
    proposal: proposal(value, measuredOn),
    userTexts: [
      `record ${measureName} on ${number} as ${value}${measuredOn ? " on " + measuredOn : ""}`,
    ],
  };
  return {
    c,
    project,
    siteId,
    unitId,
    write,
    billing,
    mode,
    metric,
    metricId,
    measurementId,
    measurements,
    value,
    measuredOn,
    from,
    restoreRead: () => {
      unreadableAfterWrite = false;
    },
  };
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
  const r = await prepareWorkspaceCiProjectMeasurement(f.c);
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
  const plan = r.ciProjectMeasurementPlan;
  const token = signWorkspaceApproval(binding, {
    ciProjectMeasurementPlan: plan,
  });
  expect(token).toBeTruthy();
  const input = { ...binding, approvalToken: token! };
  return {
    plan,
    binding,
    input,
    apply: () => applyValidatedWorkspaceProposal({ ...f.c, input }),
  };
}

describe("Step 41 signed append-only measurements", () => {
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
      ).toBe(false);
    }
    expect(f.write).not.toHaveBeenCalled();
  });
  it.each([
    ["Add a note: checked", true],
    ["7.", true],
    ["on 2020-02-30", true],
    ["Change the value to seven", true],
    ["Thanks", true],
    ["on 2020-12-20", false],
    ["5.50", false],
    ["Change the value to 6", false],
    ["My answers: 1) Enter the measured value as a number → 7.50", false],
    ["Cancel that", false],
  ] as const)(
    "Step 42 signed prior approval after %s is usable: %s",
    async (content, allowed) => {
      const f = fixture();
      const a = await approval(f);
      const result = await applyValidatedWorkspaceProposal({
        ...f.c,
        input: a.input,
        sessionDetail: {
          messages: [
            { id: a.binding.turnId, role: "assistant", content: "Review" },
            { id: "followup", role: "user", content },
          ],
        },
      });
      expect(result.ok).toBe(allowed);
      if (allowed) expect(f.write).toHaveBeenCalledTimes(1);
      else {
        expect(f.write).not.toHaveBeenCalled();
        expect(result).toMatchObject({
          message: expect.stringContaining("no longer valid"),
        });
      }
    },
  );
  it("serialises concurrent double approval", async () => {
    const f = fixture(),
      a = await approval(f);
    expect(
      (await Promise.all([a.apply(), a.apply()])).filter((r) => r.ok),
    ).toHaveLength(1);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(await a.apply()).toMatchObject({ ok: true, alreadyCreated: true });
  });
  it("recovers read failure only after access checks", async () => {
    const f = fixture(),
      a = await approval(f);
    f.mode.readLost = true;
    expect((await a.apply()).ok).toBe(false);
    f.restoreRead();
    scoped.mockResolvedValue(false);
    expect((await a.apply()).ok).toBe(false);
    scoped.mockResolvedValue(true);
    expect(await a.apply()).toMatchObject({ ok: true, alreadyCreated: true });
    expect(f.write).toHaveBeenCalledTimes(1);
  });
  it("refuses project creator without manage grant", async () => {
    const f = fixture();
    f.project.created_by_membership_id = f.c.membershipId;
    scoped.mockResolvedValue(false);
    expect((await prepareWorkspaceCiProjectMeasurement(f.c)).ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });
  it("rechecks non-subscribed site at approval and replay", async () => {
    const f = fixture(),
      a = await approval(f);
    trial.mockResolvedValue({ active: false });
    f.billing.billing_state = "cancelled";
    expect((await a.apply()).ok).toBe(false);
    f.billing.billing_state = "active";
    expect((await a.apply()).ok).toBe(true);
    f.billing.billing_state = "cancelled";
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it.each([null, "2026-12-30"])(
    "passes exact value and optional date only (%s)",
    async (date) => {
      const f = fixture("-3.25", date),
        a = await approval(f);
      expect(await a.apply()).toMatchObject({
        ok: true,
        id: f.measurementId,
        recordType: "project_measurement_recorded",
      });
      expect(f.write).toHaveBeenCalledExactlyOnceWith(
        "record_metric_measurement",
        {
          target_metric_id: f.metricId,
          target_measured_value: "-3.25",
          ...(date ? { target_measured_at: date + "T12:00:00.000Z" } : {}),
        },
      );
      expect(await a.apply()).toMatchObject({ ok: true, alreadyCreated: true });
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    "lost",
    "noMutation",
    "duplicateKey",
    "wrongCreator",
    "changeName",
    "invalid",
  ] as const)("fails closed or recovers once: %s", async (mode) => {
    const f = fixture(),
      a = await approval(f);
    f.mode.lost = true;
    f.mode[mode] = true;
    if (mode === "invalid") f.mode.lost = false;
    expect((await a.apply()).ok).toBe(mode === "lost");
    expect((await a.apply()).ok).toBe(mode === "lost");
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it.each([null, "2026-12-30"])(
    "fails closed on a matching post-snapshot append without a recorded attempt: %s",
    async (date) => {
      const f = fixture("-3.25", date),
        a = await approval(f);
      const now = new Date(Date.now() + 10).toISOString();
      f.measurements.push({
        id: randomUUID(),
        organisation_id: f.c.organisationId,
        metric_id: f.metricId,
        measured_value: -3.25,
        measured_at: date ? date + "T12:00:00.000Z" : now,
        created_at: now,
        note: null,
        recorded_by_membership_id: f.c.membershipId,
      });
      expect(await a.apply()).toMatchObject({
        ok: false,
        message:
          "I couldn't verify the measurement. Check the CI Project before trying again.",
      });
      expect((await a.apply()).ok).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
    },
  );
  it("does not make other members' appended measurements stale", async () => {
    const f = fixture(),
      a = await approval(f);
    f.measurements.push({
      id: randomUUID(),
      metric_id: f.metricId,
      organisation_id: f.c.organisationId,
      measured_value: -3.25,
      measured_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      note: null,
      recorded_by_membership_id: randomUUID(),
    });
    expect((await a.apply()).ok).toBe(true);
  });
  it.each([
    "project",
    "metric",
    "archived",
    "permission",
    "entitlement",
    "trial",
    "site",
  ])("rechecks %s before writing", async (gate) => {
    const f = fixture(),
      a = await approval(f);
    if (gate === "project") f.project.title = "changed";
    if (gate === "metric") f.metric.display_name = "changed";
    if (gate === "archived")
      Object.assign(f.metric, { archived_at: "2026-12-31" });
    if (gate === "permission") scoped.mockResolvedValue(false);
    if (gate === "entitlement")
      entitlement.mockResolvedValue({ ok: false, error: "Denied" });
    if (gate === "trial")
      trial.mockResolvedValue({ active: true, readOnly: true });
    if (gate === "site") scope.mockResolvedValue({ unitIds: [] });
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });
  it("rechecks permission and entitlement on receipt replay", async () => {
    const f = fixture(),
      a = await approval(f);
    expect((await a.apply()).ok).toBe(true);
    scoped.mockResolvedValue(false);
    expect((await a.apply()).ok).toBe(false);
    scoped.mockResolvedValue(true);
    entitlement.mockResolvedValue({ ok: false, error: "Denied" });
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
  });
  it("rejects tampered, cross-purpose, cross-binding and expired tokens", async () => {
    const f = fixture(),
      a = await approval(f);
    for (const patch of [
      { approvalToken: "bad" },
      { approvalToken: a.input.approvalToken + "x" },
      { approvalToken: "x".repeat(65000) },
      { proposalKey: randomUUID() },
      { turnId: randomUUID() },
      { sessionId: randomUUID() },
      { proposal: emptyProjectLifecycleProposal("project.start") },
    ]) {
      expect(
        (
          await applyValidatedWorkspaceProposal({
            ...f.c,
            input: { ...a.input, ...patch },
          })
        ).ok,
      ).toBe(false);
    }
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
        ciProjectMeasurementPlan: { ...a.plan, value: "1".repeat(40000) },
      }),
    ).toBeNull();
    expect(f.write).not.toHaveBeenCalled();
  });
  it.each(["42501", "P0002", "22023", "23514", "55000"])(
    "maps %s and never retries",
    async (code) => {
      const f = fixture(),
        a = await approval(f);
      f.mode.errorCode = code;
      const r = await a.apply();
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain("Raw secret DB detail");
      expect((await a.apply()).ok).toBe(false);
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );
});
