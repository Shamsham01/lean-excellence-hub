import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  emptyProjectMeasurementProposal,
  emptyProjectMetricProposal,
  parseWorkspaceRecordProposal,
} from "@/platform/ai/workspace-interactive";
import { prepareWorkspaceCiProjectMeasurement } from "@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan";
import { prepareWorkspaceCiProjectMetric } from "@/app/(platform)/platform/leanai/assistant/ci-project-metric-plan";
import {
  signWorkspaceApproval,
  applyValidatedWorkspaceProposal,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";

const { settle, permission, scoped, entitlement, scope, trial } = vi.hoisted(
  () => ({
    settle: vi.fn<(ms: number) => Promise<void>>(),
    permission: vi.fn(),
    scoped: vi.fn(),
    entitlement: vi.fn(),
    scope: vi.fn(),
    trial: vi.fn(),
  }),
);
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("node:timers/promises", async (original) => {
  const actual = await original<typeof import("node:timers/promises")>();
  return {
    ...actual,
    setTimeout: settle,
    default: { ...actual, setTimeout: settle },
  };
});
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
const duplicateWarning =
  "More than one matching measurement may have been recorded. Check the CI Project page.";
const uncertain =
  "I couldn't verify the measurement. Check the CI Project before trying again.";
const metricCollision =
  "A success measure with this name already exists, or the measure key is already in use. Request a new proposal.";
const projectNumber = "PROJ-2026-0007";
const measure = "Scrap";
function fixture(kind: "measurement" | "metric") {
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
    project_number: projectNumber,
    title: "Guard retrofit",
    status: kind === "metric" ? "draft" : "active",
    created_by_membership_id: randomUUID(),
    created_at: "2026-12-19T12:00:00Z",
    updated_at: "2026-12-19T12:00:00Z",
  };
  const metricId = randomUUID();
  const metrics: Row[] =
    kind === "metric"
      ? []
      : [
          {
            id: metricId,
            organisation_id: organisationId,
            project_id: project.id,
            display_name: measure,
            archived_at: null,
            unit_label: "kg",
            baseline_value: 10,
            target_value: 2,
            updated_at: "2026-12-19T12:00:00Z",
          },
        ];
  const measurements: Row[] = [];
  const tables: Record<string, Row[]> = {
    ci_projects: [project],
    ci_project_metrics: metrics,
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
  const from = vi.fn((table: string) => {
    if (!(table in tables)) throw Error("Unexpected table " + table);
    let rows = tables[table]!;
    const q = {
      select: () => q,
      eq: (key: string, value: unknown) => {
        rows = rows.filter((r) => r[key] === value);
        return q;
      },
      in: (key: string, values: unknown[]) => {
        rows = rows.filter((r) => values.includes(r[key]));
        return q;
      },
      is: (key: string, value: unknown) => {
        rows = rows.filter((r) => r[key] === value);
        return q;
      },
      order: () => q,
      range: async (start: number, end: number) => ({
        data: structuredClone(rows.slice(start, end + 1)),
        error: null,
      }),
      maybeSingle: async () => ({
        data: structuredClone(rows[0] ?? null),
        error: null,
      }),
    };
    return q;
  });
  const write =
    vi.fn<
      (
        name: string,
        args: Row,
      ) => Promise<{ data: string | null; error: { code: string } | null }>
    >();
  const rpc = vi.fn(async (name: string, args: Row) =>
    name === "get_current_organisation_billing"
      ? {
          data: [
            {
              organisation_id: organisationId,
              organisation_status: "active",
              plan_code: "professional",
              billing_state: "active",
            },
          ],
          error: null,
        }
      : write(name, args),
  );
  const context = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    organisationId,
    membershipId,
    site,
  };
  function insertMeasurement(args: Row, patch: Row = {}) {
    const now = new Date(Date.now() + 10).toISOString();
    const row = {
      id: randomUUID(),
      organisation_id: organisationId,
      metric_id: metricId,
      measured_value: Number(args.target_measured_value),
      measured_at: args.target_measured_at ?? now,
      note: null,
      recorded_by_membership_id: membershipId,
      created_at: now,
      ...patch,
    };
    measurements.push(row);
    return row.id as string;
  }
  function insertMetric(args: Row, patch: Row = {}) {
    const now = new Date(Date.now() + 10).toISOString();
    const row = {
      id: randomUUID(),
      organisation_id: organisationId,
      project_id: project.id,
      metric_key: args.target_metric_key,
      display_name: args.target_display_name,
      unit_label: args.target_unit_label ?? null,
      baseline_value: Number(args.target_baseline_value),
      target_value: Number(args.target_target_value),
      created_at: now,
      updated_at: now,
      archived_at: null,
      is_locked: false,
      created_by_membership_id: membershipId,
      ...patch,
    };
    metrics.push(row);
    return row.id as string;
  }
  return {
    context,
    siteId,
    project,
    metrics,
    measurements,
    write,
    insertMeasurement,
    insertMetric,
  };
}
type Fixture = ReturnType<typeof fixture>;
async function measurementApproval(
  f: Fixture,
  measuredOn: string | null,
  value = "7.50",
) {
  const proposal = parseWorkspaceRecordProposal({
    ...emptyProjectMeasurementProposal("project.record_measurement"),
    project_measurement: {
      target: projectNumber,
      measure,
      value,
      measured_on: measuredOn,
    },
  });
  if (!proposal || proposal.type !== "project.record_measurement")
    throw Error("Invalid measurement proposal");
  const r = await prepareWorkspaceCiProjectMeasurement({
    ...f.context,
    proposal,
    userTexts: [
      `Record ${measure} on ${projectNumber} as ${value}${measuredOn ? " on " + measuredOn : ""}`,
    ],
  });
  if (!r.ok) throw Error(r.message);
  const binding = {
    ...f.context,
    proposal,
    siteMode: "site",
    siteUnitId: f.siteId,
    sessionId: randomUUID(),
    turnId: randomUUID(),
    proposalKey: randomUUID(),
  };
  const token = signWorkspaceApproval(binding, {
    ciProjectMeasurementPlan: r.ciProjectMeasurementPlan,
  });
  expect(token).toBeTruthy();
  expect(f.write).not.toHaveBeenCalled();
  return { ...f.context, input: { ...binding, approvalToken: token! } };
}
async function metricApproval(f: Fixture) {
  const proposal = parseWorkspaceRecordProposal({
    ...emptyProjectMetricProposal("project.add_metric"),
    project_metric: {
      target: projectNumber,
      name: measure,
      unit: "kg",
      baseline: "10.00",
      target_value: "2.0",
    },
  });
  if (!proposal || proposal.type !== "project.add_metric")
    throw Error("Invalid metric proposal");
  const r = await prepareWorkspaceCiProjectMetric({
    ...f.context,
    proposal,
    userTexts: [
      `Add a success measure called ${measure} to ${projectNumber}, unit kg, baseline 10.00, target 2.0`,
    ],
  });
  if (!r.ok) throw Error(r.message);
  const binding = {
    ...f.context,
    proposal,
    siteMode: "site",
    siteUnitId: f.siteId,
    sessionId: randomUUID(),
    turnId: randomUUID(),
    proposalKey: randomUUID(),
  };
  const token = signWorkspaceApproval(binding, {
    ciProjectMetricPlan: r.ciProjectMetricPlan,
  });
  expect(token).toBeTruthy();
  expect(f.write).not.toHaveBeenCalled();
  return { ...f.context, input: { ...binding, approvalToken: token! } };
}
beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
  vi.resetAllMocks();
  settle.mockResolvedValue(undefined);
  permission.mockResolvedValue(true);
  scoped.mockResolvedValue(true);
  entitlement.mockResolvedValue({ ok: true });
  trial.mockResolvedValue({
    active: true,
    readOnly: false,
    status: "provisioned",
    expiresAt: "2099-01-01",
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
});
describe("Step 42 measure-name regression", () => {
  const start = `Add a success measure to ${projectNumber}`;
  function prepare(f: Fixture, userTexts: string[]) {
    const proposal = emptyProjectMetricProposal("project.add_metric");
    if (!proposal || proposal.type !== "project.add_metric")
      throw Error("Invalid metric proposal");
    return prepareWorkspaceCiProjectMetric({
      ...f.context,
      proposal,
      userTexts,
      awaiting: "project_metric_name",
    });
  }
  async function namePrompt(f: Fixture) {
    const r = await prepare(f, [start]);
    if (r.ok || !r.questionCard) throw Error("Expected a name question");
    const q = r.questionCard.questions[0]!;
    expect(q.field_key).toBe("project_metric_name");
    return q.prompt;
  }
  const card = (prompt: string, answer: string) =>
    `My answers: 1) ${prompt} → ${answer}`;

  it("preserves ordinary names, including courtesy and quoted text", async () => {
    const names = [
      "Target attainment",
      "Baseline stability",
      "Unit cost",
      "Units per hour",
      "Target hit rate %",
      "Baseline OEE",
    ].flatMap((name) => [name, name + " please", name + " thanks"]);
    names.push(
      "Target attainment 10",
      "target wrong",
      "baseline NaN",
      "unit %",
      "unit kg",
    );
    const f = fixture("metric");
    const prompt = await namePrompt(f);
    let count = 0;
    for (const [input, expected] of [
      ...names.map((name) => [name, name] as const),
      ['"Target: 10"', "Target: 10"],
      ['"Set unit kg"', "Set unit kg"],
      ['"target"', "target"],
    ]) {
      for (const reply of [input!, card(prompt, input!)]) {
        const r = await prepare(f, [start, reply]);
        if (!r.ok) throw Error(reply + ": " + r.message);
        expect(r.ciProjectMetricPlan).toMatchObject({
          name: expected,
          baseline: null,
          targetValue: null,
          unit: null,
        });
        count++;
      }
    }
    expect(f.write).not.toHaveBeenCalled();
    console.info("Step 42 literal name regression rows:", count);
  });

  it("retains explicit assignments and asks exactly the name question again", async () => {
    const assignments = [
      ["target 10", "targetValue", "10"],
      ["Target: 10", "targetValue", "10"],
      ["Set target to 10", "targetValue", "10"],
      ["baseline is 4.5", "baseline", "4.5"],
      ["unit = %", "unit", "%"],
      ["unit: kg", "unit", "kg"],
      ["Set unit kg", "unit", "kg"],
      ["Make unit kg", "unit", "kg"],
      ["target of 10", "targetValue", "10"],
      ["baseline -4.50", "baseline", "-4.50"],
      ["target 10 please", "targetValue", "10"],
    ] as const;
    const f = fixture("metric");
    const prompt = await namePrompt(f);
    let count = 0;
    for (const [input, key, expected] of assignments) {
      for (const reply of [input, card(prompt, input)]) {
        const pending = await prepare(f, [start, reply]);
        expect(pending.ok, reply).toBe(false);
        if (pending.ok || !pending.questionCard) throw Error(reply);
        expect(pending.questionCard.questions[0]).toMatchObject({
          field_key: "project_metric_name",
          prompt,
        });
        const r = await prepare(f, [start, reply, "Target attainment"]);
        if (!r.ok) throw Error(reply + ": " + r.message);
        expect(r.ciProjectMetricPlan).toMatchObject({
          name: "Target attainment",
          baseline: null,
          targetValue: null,
          unit: null,
          [key]: expected,
        });
        count++;
      }
    }
    expect(f.write).not.toHaveBeenCalled();
    console.info("Step 42 explicit assignment regression rows:", count);
  });

  it("asks for the name when only a numeric field label is supplied", async () => {
    const f = fixture("metric");
    const prompt = await namePrompt(f);
    for (const input of ["target", "baseline"]) {
      for (const reply of [input, card(prompt, input)]) {
        const pending = await prepare(f, [start, reply]);
        if (pending.ok || !pending.questionCard) throw Error(reply);
        expect(pending.questionCard.questions[0]).toMatchObject({
          field_key: "project_metric_name",
          prompt,
        });
        const r = await prepare(f, [start, reply, "Baseline stability"]);
        if (!r.ok) throw Error(reply + ": " + r.message);
        expect(r.ciProjectMetricPlan).toMatchObject({
          name: "Baseline stability",
          targetValue: null,
          baseline: null,
        });
      }
    }
    expect(f.write).not.toHaveBeenCalled();
  });
});

describe("Step 42 approval hardening", () => {
  const dates = [null, "2026-12-30"] as const;
  it.each(dates)(
    "detects simultaneous appends on separate instances (%s)",
    async (date) => {
      const f = fixture("measurement"),
        input = await measurementApproval(f, date);
      // Reimport the actual approval entry point to create separate receipt, lock
      // and attempt maps while sharing the mocked database.
      vi.resetModules();
      const second = (
        await import("@/app/(platform)/platform/leanai/assistant/apply-proposal")
      ).applyValidatedWorkspaceProposal;
      let calls = 0;
      let bothEntered!: () => void;
      const entered = new Promise<void>((resolve) => {
        bothEntered = resolve;
      });
      let releaseSecond!: () => void;
      const secondInsert = new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      let secondInserted!: () => void;
      const inserted = new Promise<void>((resolve) => {
        secondInserted = resolve;
      });
      f.write.mockImplementation(async (name, args) => {
        expect(name).toBe("record_metric_measurement");
        const call = ++calls;
        if (calls === 2) bothEntered();
        await entered;
        if (call === 2) await secondInsert;
        const id = f.insertMeasurement(args);
        if (call === 2) secondInserted();
        return { data: id, error: null };
      });
      settle.mockImplementation(async (ms) => {
        expect(ms).toBe(1500);
        // The second insert is visible only during the settle interval.
        releaseSecond();
        await inserted;
      });
      const results = await Promise.all([
        applyValidatedWorkspaceProposal(input),
        second(input),
      ]);
      expect(results).toEqual([
        { ok: false, message: duplicateWarning },
        { ok: false, message: duplicateWarning },
      ]);
      expect(f.measurements).toHaveLength(2);
      expect(f.write).toHaveBeenCalledTimes(2);
      expect(settle).toHaveBeenCalledTimes(2);
      expect(await applyValidatedWorkspaceProposal(input)).toEqual({
        ok: false,
        message: duplicateWarning,
      });
      expect(await second(input)).toEqual({
        ok: false,
        message: duplicateWarning,
      });
      expect(f.write).toHaveBeenCalledTimes(2);
    },
  );

  const guardRows = dates.flatMap((date) =>
    [false, true].flatMap((lost) =>
      [0, 1, 2].map((count) => ({ date, lost, count })),
    ),
  );
  it.each(guardRows)(
    "settles and verifies %j without retry",
    async ({ date, lost, count }) => {
      const f = fixture("measurement"),
        input = await measurementApproval(f, date);
      f.write.mockImplementation(async (name, args) => {
        expect(name).toBe("record_metric_measurement");
        const ids = Array.from({ length: count }, () =>
          f.insertMeasurement(args),
        );
        if (lost) throw Error("Lost RPC response");
        return { data: ids[0] ?? randomUUID(), error: null };
      });
      const result = await applyValidatedWorkspaceProposal(input);
      if (count === 1)
        expect(result).toMatchObject({ ok: true, id: f.measurements[0]!.id });
      else
        expect(result).toEqual({
          ok: false,
          message: count === 2 ? duplicateWarning : uncertain,
        });
      expect(settle).toHaveBeenCalledWith(1500);
      const replay = await applyValidatedWorkspaceProposal(input);
      if (count === 1)
        expect(replay).toMatchObject({ ok: true, alreadyCreated: true });
      else expect(replay).toEqual(result);
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );

  it.each(dates)(
    "does not replay success if a late duplicate becomes visible (%s)",
    async (date) => {
      const f = fixture("measurement"),
        input = await measurementApproval(f, date);
      f.write.mockImplementation(async (_, args) => ({
        data: f.insertMeasurement(args),
        error: null,
      }));
      expect(await applyValidatedWorkspaceProposal(input)).toMatchObject({
        ok: true,
      });
      f.insertMeasurement(f.write.mock.calls[0]![1]);
      expect(await applyValidatedWorkspaceProposal(input)).toEqual({
        ok: false,
        message: duplicateWarning,
      });
      expect(f.write).toHaveBeenCalledTimes(1);
      expect(settle).toHaveBeenCalledTimes(2);
    },
  );

  it.each(dates)(
    "does not accept a unique matching row with a different returned id (%s)",
    async (date) => {
      const f = fixture("measurement"),
        input = await measurementApproval(f, date);
      f.write.mockImplementation(async (_, args) => {
        f.insertMeasurement(args);
        return { data: randomUUID(), error: null };
      });
      expect(await applyValidatedWorkspaceProposal(input)).toEqual({
        ok: false,
        message: uncertain,
      });
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );

  const decimalRows = [
    { signed: "0.07", stored: 0.7, ok: false },
    { signed: "-0.07", stored: -0.7, ok: false },
    { signed: "0.070", stored: 0.07, ok: true },
    { signed: "-0.070", stored: -0.07, ok: true },
    { signed: "0.070", stored: "7e-2", ok: true },
  ];
  it.each(decimalRows)(
    "matches decimals exactly: %j",
    async ({ signed, stored, ok }) => {
      const f = fixture("measurement"),
        input = await measurementApproval(f, null, signed);
      f.write.mockImplementation(async (_, args) => ({
        data: f.insertMeasurement(args, { measured_value: stored }),
        error: null,
      }));
      const result = await applyValidatedWorkspaceProposal(input);
      expect(result.ok).toBe(ok);
      if (!ok) expect(result).toEqual({ ok: false, message: uncertain });
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );

  it("recovers the losing concurrent metric insertion through its signed key", async () => {
    const f = fixture("metric"),
      input = await metricApproval(f);
    vi.resetModules();
    const second = (
      await import("@/app/(platform)/platform/leanai/assistant/apply-proposal")
    ).applyValidatedWorkspaceProposal;
    let entered!: () => void;
    const bothEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let calls = 0;
    f.write.mockImplementation(async (name, args) => {
      expect(name).toBe("create_ci_project_metric");
      if (++calls === 2) entered();
      await bothEntered;
      if (f.metrics.length === 0)
        return { data: f.insertMetric(args), error: null };
      return { data: null, error: { code: "23505" } };
    });
    const results = await Promise.all([
      applyValidatedWorkspaceProposal(input),
      second(input),
    ]);
    expect(f.metrics).toHaveLength(1);
    const id = f.metrics[0]!.id;
    expect(results).toEqual([
      expect.objectContaining({ ok: true, id }),
      expect.objectContaining({ ok: true, id }),
    ]);
    expect(results.filter((r) => r.ok && r.alreadyCreated)).toHaveLength(1);
    expect(f.write).toHaveBeenCalledTimes(2);
    expect(await applyValidatedWorkspaceProposal(input)).toMatchObject({
      ok: true,
      id,
      alreadyCreated: true,
    });
    expect(await second(input)).toMatchObject({
      ok: true,
      id,
      alreadyCreated: true,
    });
    expect(f.write).toHaveBeenCalledTimes(2);
  });

  const metricRows = [
    "exact",
    "wrong caller",
    "wrong name",
    "wrong unit",
    "wrong baseline",
    "wrong target",
    "wrong time",
    "archived",
    "ambiguous",
    "absent",
  ];
  it.each(metricRows)(
    "recovers a unique matching metric key on SQLSTATE 23505: %s",
    async (mode) => {
      const f = fixture("metric"),
        input = await metricApproval(f);
      // Another instance has inserted the signed key after this one's preflight.
      f.write.mockImplementation(async (name, args) => {
        expect(name).toBe("create_ci_project_metric");
        const patch: Row =
          mode === "wrong caller"
            ? { created_by_membership_id: randomUUID() }
            : mode === "wrong name"
              ? { display_name: "Other" }
              : mode === "wrong unit"
                ? { unit_label: "lbs" }
                : mode === "wrong baseline"
                  ? { baseline_value: 999 }
                  : mode === "wrong target"
                    ? { target_value: 999 }
                    : mode === "wrong time"
                      ? { created_at: "2000-01-01" }
                      : mode === "archived"
                        ? { archived_at: "2026-12-31" }
                        : {};
        if (mode !== "absent") f.insertMetric(args, patch);
        if (mode === "ambiguous") f.insertMetric(args);
        return { data: null, error: { code: "23505" } };
      });
      const result = await applyValidatedWorkspaceProposal(input);
      if (mode === "exact") {
        expect(result).toMatchObject({
          ok: true,
          id: f.metrics[0]!.id,
          alreadyCreated: true,
        });
        expect(await applyValidatedWorkspaceProposal(input)).toMatchObject({
          ok: true,
          alreadyCreated: true,
        });
      } else {
        expect(result).toEqual({ ok: false, message: metricCollision });
        expect((await applyValidatedWorkspaceProposal(input)).ok).toBe(false);
      }
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );
  it("prints matrix row counts", () => {
    console.info(
      "Step 42 guard matrix: " +
        (18 + decimalRows.length) +
        " rows; metric duplicate-key matrix: " +
        (metricRows.length + 1) +
        " rows.",
    );
  });
});
