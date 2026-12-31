import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  emptyProjectMetricProposal,
  emptyProjectLifecycleProposal,
  parseWorkspaceRecordProposal,
  type WorkspaceProjectMetricProposal,
} from "@/platform/ai/workspace-interactive";
import { prepareWorkspaceCiProjectMetric } from "@/app/(platform)/platform/leanai/assistant/ci-project-metric-plan";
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
type OptionalValues = {
  unit: string | null;
  baseline: string | null;
  target_value: string | null;
};
const emptyValues: OptionalValues = {
  unit: null,
  baseline: null,
  target_value: null,
};
const measureName = "Good units per hour";

function proposal(
  values: OptionalValues = emptyValues,
  name = measureName,
): WorkspaceProjectMetricProposal {
  const p = parseWorkspaceRecordProposal({
    ...emptyProjectMetricProposal("project.add_metric"),
    project_metric: { target: number, name, ...values },
  });
  if (!p || p.type !== "project.add_metric")
    throw Error("Invalid success measure proposal");
  return p;
}

function fixture(
  values: OptionalValues = emptyValues,
  options: { status?: string; name?: string } = {},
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
  const project: Row = {
    id: randomUUID(),
    organisation_id: organisationId,
    site_unit_id: siteId,
    unit_id: unitId,
    project_number: number,
    title: "Guard retrofit",
    status: options.status ?? "draft",
    created_by_membership_id: randomUUID(),
    created_at: "2026-12-19T12:00:00Z",
    updated_at: "2026-12-19T12:00:00Z",
  };
  const metrics: Row[] = [];
  const tables: Record<string, Row[]> = {
    ci_projects: [project],
    ci_project_metrics: metrics,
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
        table === "ci_project_metrics" && unreadableAfterWrite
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
  const metricId = randomUUID();
  const write = vi.fn(async (name: string, args: Row) => {
    if (name !== "create_ci_project_metric")
      throw Error("Forbidden RPC " + name);
    if (mode.errorCode)
      return {
        data: null,
        error: { code: mode.errorCode, message: "Raw secret DB detail" },
      };
    if (mode.invalid) return { data: "not-a-uuid", error: null };
    if (!mode.noMutation) {
      const now = new Date(Date.now() + 10).toISOString();
      const metric = {
        id: metricId,
        organisation_id: organisationId,
        project_id: project.id,
        metric_key: args.target_metric_key,
        display_name: mode.changeName
          ? "Other metric"
          : args.target_display_name,
        unit_label: args.target_unit_label ?? null,
        baseline_value:
          args.target_baseline_value == null
            ? null
            : Number(args.target_baseline_value),
        target_value:
          args.target_target_value == null
            ? null
            : Number(args.target_target_value),
        archived_at: null,
        is_locked: false,
        created_by_membership_id: mode.wrongCreator
          ? randomUUID()
          : membershipId,
        created_at: now,
        updated_at: now,
      };
      metrics.push(metric);
      if (mode.duplicateKey) metrics.push({ ...metric, id: randomUUID() });
      if (mode.wrongStatus) project.status = "active";
    }
    if (mode.readLost) unreadableAfterWrite = true;
    if (mode.lost) throw Error("connection lost");
    return { data: metricId, error: null };
  });
  const rpc = vi.fn(async (name: string, args: Row) =>
    name === "get_current_organisation_billing"
      ? { data: [billing], error: null }
      : write(name, args),
  );
  const name = options.name ?? measureName;
  const fieldNames = {
    unit: "unit",
    baseline: "baseline",
    target_value: "target",
  } as const;
  const labelled = Object.entries(values)
    .filter(([, value]) => value !== null)
    .map(
      ([key, value]) =>
        ", " + fieldNames[key as keyof OptionalValues] + " " + value,
    )
    .join("");
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    organisationId,
    membershipId,
    site,
    proposal: proposal(values, name),
    userTexts: [`Add a success measure called ${name} to ${number}${labelled}`],
  };
  return {
    c,
    project,
    siteId,
    unitId,
    write,
    billing,
    mode,
    metrics,
    metricId,
    values,
    from,
    name,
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
  const r = await prepareWorkspaceCiProjectMetric(f.c);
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
  const plan = r.ciProjectMetricPlan;
  const token = signWorkspaceApproval(binding, { ciProjectMetricPlan: plan });
  expect(token).toBeTruthy();
  const input = { ...binding, approvalToken: token! };
  return {
    plan,
    binding,
    input,
    apply: () => applyValidatedWorkspaceProposal({ ...f.c, input }),
  };
}

describe("Step 40 signed success measure approval", () => {
  const masks = Array.from({ length: 8 }, (_, mask) => ({
    unit: mask & 1 ? "units / hour" : null,
    baseline: mask & 2 ? "-3.25" : null,
    target_value: mask & 4 ? "12.5" : null,
  }));
  it.each(masks)("sends only signed supplied arguments: %j", async (values) => {
    const f = fixture(values),
      a = await approval(f);
    expect(a.plan.metricKey).toMatch(/^metric-\d+-[a-z0-9]{6}$/);
    expect(await a.apply()).toMatchObject({
      ok: true,
      id: f.metricId,
      href: "/platform/projects/" + f.project.id,
      recordType: "project_metric_added",
    });
    expect(f.write).toHaveBeenCalledExactlyOnceWith(
      "create_ci_project_metric",
      {
        target_project_id: f.project.id,
        target_metric_key: a.plan.metricKey,
        target_display_name: f.name,
        ...(values.unit === null ? {} : { target_unit_label: values.unit }),
        ...(values.baseline === null
          ? {}
          : { target_baseline_value: values.baseline }),
        ...(values.target_value === null
          ? {}
          : { target_target_value: values.target_value }),
      },
    );
    expect(await a.apply()).toMatchObject({ ok: true, alreadyCreated: true });
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked((await import("next/cache")).revalidatePath).mock.calls.flat(),
    ).toEqual(
      expect.arrayContaining([
        "/platform/projects",
        "/platform/projects/" + f.project.id,
        "/platform/leanai",
      ]),
    );
  });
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
      { proposal: proposal({ ...emptyValues, target_value: "10" }) },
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
          organisationId: randomUUID(),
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
        ciProjectMetricPlan: { ...a.plan, name: "x".repeat(40000) },
      }),
    ).toBeNull();
    expect(f.write).not.toHaveBeenCalled();
  });
  it.each([
    "title",
    "status",
    "updated_at",
    "created_by_membership_id",
    "unit_id",
    "site_unit_id",
  ])("rejects stale project %s", async (key) => {
    const f = fixture(),
      a = await approval(f);
    f.project[key] = "changed";
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    "rejects a stale new measure (duplicate=%s)",
    async (duplicate) => {
      const f = fixture(),
        a = await approval(f);
      f.metrics.push({
        id: randomUUID(),
        organisation_id: f.c.organisationId,
        project_id: f.project.id,
        metric_key: "other-key",
        display_name: duplicate ? f.name.toUpperCase() : "Other measure",
        archived_at: null,
        updated_at: "2026-12-19T12:00:00Z",
      });
      expect((await a.apply()).ok).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
    },
  );
  it.each(["id", "metric_key", "display_name", "archived_at", "updated_at"])(
    "rejects changes to existing measure %s",
    async (key) => {
      const f = fixture();
      const existing: Row = {
        id: randomUUID(),
        organisation_id: f.c.organisationId,
        project_id: f.project.id,
        metric_key: "existing-key",
        display_name: "Existing measure",
        archived_at: null,
        updated_at: "2026-12-19T12:00:00Z",
      };
      f.metrics.push(existing);
      const a = await approval(f);
      existing[key] = "changed";
      expect((await a.apply()).ok).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
    },
  );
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
  it("serialises concurrent double approval", async () => {
    const f = fixture(),
      a = await approval(f);
    const results = await Promise.all([a.apply(), a.apply()]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(await a.apply()).toMatchObject({ ok: true, alreadyCreated: true });
  });
  it("recovers lost response once and fails closed for ambiguous/mismatched recovery", async () => {
    const f = fixture(),
      a = await approval(f);
    f.mode.lost = true;
    expect((await a.apply()).ok).toBe(true);
    expect(await a.apply()).toMatchObject({ ok: true, alreadyCreated: true });
    expect(f.write).toHaveBeenCalledTimes(1);
    for (const mode of [
      "noMutation",
      "changeName",
      "wrongCreator",
      "wrongStatus",
      "duplicateKey",
    ] as const) {
      const g = fixture(),
        b = await approval(g);
      g.mode.lost = true;
      g.mode[mode] = true;
      expect((await b.apply()).ok, mode).toBe(false);
      expect((await b.apply()).ok, mode).toBe(false);
      expect(g.write).toHaveBeenCalledTimes(1);
    }
    f.metrics[0]!.display_name = "Changed";
    expect((await a.apply()).ok).toBe(false);
  });
  it("rechecks entitlement before recovering a previously unreadable result", async () => {
    const f = fixture(),
      a = await approval(f);
    f.mode.lost = true;
    f.mode.readLost = true;
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
    f.restoreRead();
    entitlement.mockResolvedValue({ ok: false, error: "Not entitled" });
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
    entitlement.mockResolvedValue({ ok: true });
    expect(await a.apply()).toMatchObject({ ok: true, alreadyCreated: true });
    expect(f.write).toHaveBeenCalledTimes(1);
  });
  it("rejects a non-uuid response without repeating", async () => {
    const f = fixture(),
      a = await approval(f);
    f.mode.invalid = true;
    expect((await a.apply()).ok).toBe(false);
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
  });
  it.each(["42501", "P0002", "22023", "23505", "23514", "55000"])(
    "maps known database error %s without exposing raw details",
    async (errorCode) => {
      const f = fixture(),
        a = await approval(f);
      f.mode.errorCode = errorCode;
      const result = await a.apply();
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain("Raw secret DB detail");
      expect((await a.apply()).ok).toBe(false);
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["draft", "submitted", "approved"])(
    "allows a creator without manager permissions in %s and rechecks ownership on replay",
    async (status) => {
      const f = fixture(emptyValues, { status });
      f.project.created_by_membership_id = f.c.membershipId;
      permission.mockResolvedValue(false);
      scoped.mockResolvedValue(false);
      const a = await approval(f);
      expect((await a.apply()).ok).toBe(true);
      f.project.created_by_membership_id = randomUUID();
      expect((await a.apply()).ok).toBe(false);
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );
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
        if (gate === "readOnly") {
          trial.mockResolvedValue({
            active: true,
            readOnly: true,
            status: "provisioned",
            expiresAt: "2099-01-01",
          });
        }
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
