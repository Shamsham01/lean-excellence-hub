import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  emptyBenefitLifecycleProposal,
  parseWorkspaceRecordProposal,
  type WorkspaceBenefitLifecycleProposal,
  type WorkspaceQuestionCard,
} from "@/platform/ai/workspace-interactive";
import {
  applyWorkspaceBenefitLifecycle,
  benefitLifecycleIntent,
  benefitLifecycleCourtesyCancellation,
  benefitLifecycleNamedAction,
  benefitLifecycleReplacementSince,
  benefitLifecycleRoutingIntent,
  benefitLifecycleOutOfScope,
  benefitLifecycleTargetSelection,
  prepareWorkspaceBenefitLifecycle,
  validateBenefitLifecycleReceipt,
  type BenefitLifecycleOperation,
} from "@/app/(platform)/platform/leanai/assistant/benefit-lifecycle-plan";
import {
  LIFECYCLE_REQUEST_OPENINGS,
  LIFECYCLE_REQUEST_ENDINGS,
} from "@/app/(platform)/platform/leanai/assistant/strict-name-match";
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
type Op = BenefitLifecycleOperation;
const ops = ["submit_forecast", "start_realisation", "mark_realised"] as const;
const newOps = ["return_to_draft", "withdraw", "cancel"] as const;
const validStatus = {
  submit_forecast: "draft",
  start_realisation: "approved",
  mark_realised: "realising",
  return_to_draft: "submitted",
  withdraw: "draft",
  cancel: "approved",
};
const nextStatus = {
  submit_forecast: "draft",
  start_realisation: "realising",
  mark_realised: "realised",
  return_to_draft: "draft",
  withdraw: "withdrawn",
  cancel: "cancelled",
};
const rpcNames = {
  submit_forecast: "submit_benefit_forecast",
  start_realisation: "start_benefit_realisation",
  mark_realised: "mark_benefit_realised",
  return_to_draft: "return_benefit_to_draft",
  withdraw: "withdraw_benefit",
  cancel: "cancel_benefit",
};
const number = "BEN-2026-0007",
  otherNumber = "BEN-2026-0008",
  title = "Guard retrofit",
  otherTitle = "Energy reduction";
const forms: Record<Op, ((name: string) => string)[]> = {
  submit_forecast: [
    (x) => "Submit the forecast for " + x,
    (x) => "Submit " + x + " forecast",
    (x) => "Submit forecast " + x,
    (x) => "Submit forecast: " + x,
  ],
  start_realisation: [
    (x) => "Start realisation for " + x,
    (x) => "Start realising " + x,
    (x) => "Begin realisation of " + x,
  ],
  return_to_draft: [
    (x) => "Return " + x + " to draft",
    (x) => "Send " + x + " back to draft",
    (x) => "Move " + x + " back to draft",
    (x) => "Put " + x + " back to draft",
  ],
  withdraw: [
    (x) => "Withdraw " + x,
    (x) => "Withdraw the benefit " + x,
    (x) => "Withdraw the " + x + " benefit",
  ],
  cancel: [
    (x) => "Cancel " + x,
    (x) => "Cancel the benefit " + x,
    (x) => "Cancel the " + x + " benefit",
  ],
  mark_realised: [
    (x) => "Mark " + x + " as realised",
    (x) => "Mark " + x + " realised",
    (x) => "Set " + x + " to realised",
  ],
};
const request = (op: Op, name = number) => forms[op][0]!(name);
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
    lifecycle: "draft",
    version_number: 1,
    forecast_total_amount: 100,
    forecast_start_date: "2027-01-01",
    forecast_end_date: "2027-01-31",
    realisation_pattern: "one_off",
    submitted_at: null,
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
    benefit_validation_assignments: [],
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
      const at = new Date(Date.now() + 10).toISOString(),
        b =
          op === "submit_forecast"
            ? tables.improvement_benefits!.find(
                (x) =>
                  x.current_forecast_version_id ===
                  args.target_forecast_version_id,
              )!
            : tables.improvement_benefits!.find(
                (x) => x.id === args.target_benefit_id,
              )!;
      if (op === "submit_forecast") {
        const v = tables.benefit_forecast_versions!.find(
          (x) => x.id === args.target_forecast_version_id,
        )!;
        v.lifecycle = "submitted";
        v.submitted_at = at;
      } else {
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
        if (b.status === "submitted" && newOps.some((x) => x === op)) {
          for (const a of tables.benefit_validation_assignments!)
            if (a.benefit_id === b.id && a.status === "active") {
              a.status = "completed";
              a.completed_at = at;
            }
          if (op === "return_to_draft") {
            const v = tables.benefit_forecast_versions!.find(
              (x) => x.id === b.current_forecast_version_id,
            );
            if (v?.lifecycle === "submitted") {
              v.lifecycle = "draft";
              v.submitted_at = null;
            }
          }
        }
        b.status = nextStatus[op];
      }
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
function tally(matrix: string, rows: number) {
  console.info("Step 37 Benefit " + matrix + ": " + rows + " rows passed");
}
function assertQuestion(r: Awaited<ReturnType<typeof prep>>) {
  expect(r.ok).toBe(false);
  expect(r).toHaveProperty("questionCard");
  if ("questionCard" in r) {
    const labels = (r.questionCard as WorkspaceQuestionCard).questions.flatMap(
      (q) => q.options.map((o) => o.label),
    );
    expect(new Set(labels).size).toBe(labels.length);
  }
}
describe.each(ops)("Benefit %s", (op) => {
  it("generated name matrix: exact names, unknown longer references, card replies, duplicates", async () => {
    const f = fixture(op);
    let count = 0;
    for (const name of [
      number,
      number.toLowerCase(),
      title,
      title.toUpperCase(),
      "“" + title + "”",
      " Guard   retrofit ",
      title + ".",
    ]) {
      const r = await prep(f, [request(op, name)]);
      expect(r.ok, name).toBe(true);
      if (r.ok) expect(r.benefitLifecyclePlan.benefitId).toBe(f.row.id);
      count++;
    }
    for (const suffix of [
      " Phase Two",
      " Team B",
      " Project X",
      " Member Drive",
      " Extended",
      " (night)",
      " + North",
      " / North",
      " — North",
      " owner",
      " and more",
      " in progress",
    ]) {
      for (const value of [title + suffix, number + suffix]) {
        for (const texts of [
          [request(op, value)],
          [request(op, '"' + value + '"')],
          [request(op), "My answers: 1) Which Benefit? → " + value],
        ]) {
          assertQuestion(await prep(f, texts, title));
          count++;
        }
      }
    }
    for (const value of ["Unknown Benefit", "BEN-2026-9999"]) {
      assertQuestion(await prep(f, [request(op, value)]));
      count++;
    }
    const duplicate = {
      ...f.other,
      id: randomUUID(),
      title,
      benefit_number: null,
      status: "withdrawn",
      created_at: "2026-12-20",
    };
    f.tables.improvement_benefits!.push(duplicate);
    assertQuestion(await prep(f, [request(op, title)]));
    count++;
    f.row.title = "Operator's savings";
    expect((await prep(f, [request(op, "Operator’s savings")])).ok).toBe(true);
    count++;
    f.row.title = "Savings thank you";
    expect((await prep(f, [request(op, "Savings thank you")])).ok).toBe(true);
    count++;
    for (const status of ["realised", "withdrawn", "cancelled"]) {
      f.row.status = status;
      expect((await prep(f, [request(op, number)])).ok).toBe(false);
      count++;
    }
    expect((await prep(f, [request(op, "PROJ-2026-0007")])).ok).toBe(false);
    count++;
    expect(f.write).not.toHaveBeenCalled();
    tally(op + " names", count);
  }, 60000);
  it("generated everyday grammar and courtesy matrix", async () => {
    const f = fixture(op);
    let count = 0;
    const endings = [
      " ",
      ", ",
      ". ",
      " . ",
      "; ",
      "... ",
      "… ",
      " - ",
      "? ",
      "! ",
      "\n",
    ];
    for (const form of forms[op])
      for (const name of [number, title]) {
        for (const [i, opening] of LIFECYCLE_REQUEST_OPENINGS.entries()) {
          const text = opening + (i % 3 === 0 ? ", " : " ") + form(name);
          const r = await prep(f, [text]);
          expect(r.ok, text).toBe(true);
          if (r.ok) expect(r.benefitLifecyclePlan.benefitId).toBe(f.row.id);
          count++;
        }
        for (const [i, ending] of LIFECYCLE_REQUEST_ENDINGS.entries()) {
          const text =
            form(name) +
            endings[i % endings.length] +
            ending +
            (i % 3 === 0 ? "?" : i % 3 === 1 ? "!" : ".");
          const prepared = await prep(f, [text]);
          expect(prepared.ok, text).toBe(true);
          count++;
        }
        for (const punctuation of [".", " .", ";", "...", "…", "!", "?"]) {
          const text = form(name) + punctuation;
          expect((await prep(f, [text])).ok, text).toBe(true);
          count++;
        }
      }
    expect(f.write).not.toHaveBeenCalled();
    tally(op + " valid phrasing", count);
  }, 60000);
  it("generated withdrawal and quoted title controls", async () => {
    const f = fixture(op);
    let count = 0;
    for (const cancel of [
      "Actually, leave it",
      "Actually, cancel that",
      "Cancel that",
      "Scratch that",
      "No, cancel",
      "Never mind",
      "Forget it",
      "Don't bother",
      "Stop",
      "Leave it",
      "Cancel the request",
      "Cancel this request",
      "Hold off",
      "Not now",
      "No",
    ])
      for (const courtesy of ["", ", thanks", " please"]) {
        const end = cancel + courtesy;
        for (const texts of [
          [request(op) + ". " + end],
          [request(op), end],
          [request(op), "My answers: 1) Confirm? → " + end],
        ]) {
          const r = await prep(f, texts);
          expect(r.ok, texts.join(" | ")).toBe(false);
          expect(r).not.toHaveProperty("questionCard");
          count++;
        }
      }
    f.row.title = "Cancel that";
    expect((await prep(f, [request(op, '"Cancel that"')])).ok).toBe(true);
    count++;
    expect(f.write).not.toHaveBeenCalled();
    tally(op + " withdrawals", count);
  }, 60000);
  it("generated correction matrix, never falls back to original", async () => {
    const f = fixture(op);
    let count = 0;
    const prefixes = [
      "Actually use ",
      "No, use ",
      "Actually ",
      "Make it ",
      "Change it to ",
      "Change to ",
      "No, change it to ",
      "Actually change it to ",
    ];
    for (const prefix of prefixes)
      for (const value of [otherNumber, otherTitle, "BEN-2026-9999"])
        for (const courtesy of ["", ", thanks"]) {
          const correction = prefix + value + courtesy;
          for (const answer of [
            correction,
            "My answers: 1) Which Benefit? → " + correction,
          ]) {
            const valid = value !== "BEN-2026-9999";
            for (const target of [null, valid ? otherNumber : null, number]) {
              const r = await prep(f, [request(op), answer], target);
              if (valid && target !== number) {
                expect(r.ok, answer).toBe(true);
                if (r.ok)
                  expect(r.benefitLifecyclePlan.benefitId).toBe(f.other.id);
              } else assertQuestion(r);
              count++;
            }
          }
        }
    f.other.status = "withdrawn";
    for (const prefix of prefixes)
      for (const courtesy of ["", ", thanks"]) {
        const correction = prefix + otherNumber + courtesy;
        for (const answer of [
          correction,
          "My answers: 1) Which Benefit? → " + correction,
        ])
          for (const target of [null, otherNumber, number]) {
            const r = await prep(f, [request(op), answer], target);
            expect(r.ok, answer).toBe(false);
            if (target === number) assertQuestion(r);
            count++;
          }
      }
    f.other.status = validStatus[op];
    f.tables.improvement_benefits!.push({
      ...f.other,
      id: randomUUID(),
      benefit_number: null,
    });
    for (const prefix of prefixes)
      for (const courtesy of ["", ", thanks"]) {
        const correction = prefix + otherTitle + courtesy;
        for (const answer of [
          correction,
          "My answers: 1) Which Benefit? → " + correction,
        ])
          for (const target of [null, otherNumber, number]) {
            assertQuestion(await prep(f, [request(op), answer], target));
            count++;
          }
      }
    const unrelated = await prep(f, [
      request(op),
      "Use gloves when handling the seal",
    ]);
    expect(unrelated.ok).toBe(true);
    if (unrelated.ok)
      expect(unrelated.benefitLifecyclePlan.benefitId).toBe(f.row.id);
    count++;
    expect(f.write).not.toHaveBeenCalled();
    tally(op + " corrections", count);
  }, 60000);
  it("status, permissions, site, entitlement and stale snapshot gates", async () => {
    const f = fixture(op);
    for (const status of [
      "draft",
      "submitted",
      "approved",
      "realising",
      "realised",
      "rejected",
      "withdrawn",
      "cancelled",
    ]) {
      f.row.status = status;
      expect((await prep(f)).ok, status).toBe(status === validStatus[op]);
    }
    f.row.status = validStatus[op];
    const plan = await prepared(f);
    for (const permissionKey of ["benefits.create", "benefits.manage"])
      for (const allowedUnit of [undefined, f.unitId]) {
        scoped.mockImplementation(
          async (key, unit) => key === permissionKey && unit === allowedUnit,
        );
        expect((await prep(f)).ok).toBe(true);
      }
    scoped.mockImplementation(
      async (key, unit) => key === "benefits.manage" && unit === "elsewhere",
    );
    expect((await prep(f)).ok).toBe(false);
    scoped.mockResolvedValue(false);
    expect((await prep(f)).ok).toBe(false);
    expect(
      (await applyWorkspaceBenefitLifecycle(f.c, plan, randomUUID())).ok,
    ).toBe(false);
    scoped.mockResolvedValue(true);
    entitlement.mockResolvedValue({ ok: false, error: "Benefits unavailable" });
    expect((await prep(f)).ok).toBe(false);
    expect(
      (await applyWorkspaceBenefitLifecycle(f.c, plan, randomUUID())).ok,
    ).toBe(false);
    entitlement.mockResolvedValue({ ok: true });
    readEntitlements.mockResolvedValue({ modules: { benefits: false } });
    expect((await prep(f)).ok).toBe(false);
    readEntitlements.mockResolvedValue({ modules: { benefits: true } });
    for (const patch of [
      { readOnly: true },
      { expiresAt: "2000-01-01" },
      { status: "expired" },
    ]) {
      trial.mockResolvedValue({
        active: true,
        status: "provisioned",
        expiresAt: "2099-01-01",
        readOnly: false,
        ...patch,
      });
      expect((await prep(f)).ok).toBe(false);
      expect(
        (await applyWorkspaceBenefitLifecycle(f.c, plan, randomUUID())).ok,
      ).toBe(false);
    }
    trial.mockResolvedValue({ active: false });
    expect((await prep(f)).ok).toBe(true);
    f.billing.billing_state = "cancelled";
    expect((await prep(f)).ok).toBe(false);
    trial.mockResolvedValue({
      active: true,
      status: "provisioned",
      expiresAt: "2099-01-01",
      readOnly: false,
    });
    expect(
      (
        await prepareWorkspaceBenefitLifecycle({
          ...f.c,
          site: { ...f.c.site, mode: "all" },
        })
      ).ok,
    ).toBe(false);
    const wrongSite = randomUUID();
    expect(
      (
        await applyWorkspaceBenefitLifecycle(
          {
            ...f.c,
            site: {
              ...f.c.site,
              activeSiteId: wrongSite,
              sites: [{ id: wrongSite, name: "Other", code: "OTHER" }],
            },
          },
          plan,
          randomUUID(),
        )
      ).ok,
    ).toBe(false);
    f.row.organisation_id = randomUUID();
    assertQuestion(await prep(f));
    f.row.organisation_id = f.c.organisationId;
    f.row.site_unit_id = null;
    assertQuestion(await prep(f));
    f.row.site_unit_id = randomUUID();
    assertQuestion(await prep(f));
    expect(
      (await applyWorkspaceBenefitLifecycle(f.c, plan, randomUUID())).ok,
    ).toBe(false);
    f.row.site_unit_id = f.siteId;
    f.row.updated_at = "2026-12-20T12:00:00Z";
    expect(
      (await applyWorkspaceBenefitLifecycle(f.c, plan, randomUUID())).ok,
    ).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });
  it("preparation never writes; exact RPC arguments, lost responses, replay and recovery", async () => {
    for (const lost of [false, true]) {
      const f = fixture(op);
      const plan = await prepared(f);
      expect(f.write).not.toHaveBeenCalled();
      f.mode.lost = lost;
      const token = randomUUID();
      expect(
        await applyWorkspaceBenefitLifecycle(f.c, plan, token),
      ).toMatchObject({ ok: true, id: f.row.id });
      expect(f.write).toHaveBeenCalledExactlyOnceWith(
        rpcNames[op],
        op === "submit_forecast"
          ? { target_forecast_version_id: f.version.id }
          : { target_benefit_id: f.row.id },
      );
      expect(
        await applyWorkspaceBenefitLifecycle(f.c, plan, token),
      ).toMatchObject({ ok: true, alreadyCreated: true });
      expect(
        await validateBenefitLifecycleReceipt(f.c, plan, String(f.row.id)),
      ).toMatchObject({ ok: true });
      scoped.mockResolvedValue(false);
      expect(
        (await validateBenefitLifecycleReceipt(f.c, plan, String(f.row.id))).ok,
      ).toBe(false);
      scoped.mockResolvedValue(true);
      entitlement.mockResolvedValue({ ok: false, error: "Unavailable" });
      expect((await applyWorkspaceBenefitLifecycle(f.c, plan, token)).ok).toBe(
        false,
      );
      entitlement.mockResolvedValue({ ok: true });
      if (op === "submit_forecast") {
        f.period.forecast_amount = 90;
      } else {
        f.tables.benefit_status_history!.push({
          ...f.tables.benefit_status_history![0],
          id: randomUUID(),
        });
      }
      expect(
        (await validateBenefitLifecycleReceipt(f.c, plan, String(f.row.id))).ok,
      ).toBe(false);
      expect(f.write).toHaveBeenCalledTimes(1);
    }
    const bad = fixture(op),
      plan = await prepared(bad),
      token = randomUUID();
    bad.mode.invalid = true;
    expect((await applyWorkspaceBenefitLifecycle(bad.c, plan, token)).ok).toBe(
      false,
    );
    expect((await applyWorkspaceBenefitLifecycle(bad.c, plan, token)).ok).toBe(
      false,
    );
    expect(bad.write).toHaveBeenCalledTimes(1);
  });
  it("signed tokens bind operation, identity and site; withdrawal cannot apply", async () => {
    const f = fixture(op);
    const p = await prepared(f);
    const binding = {
      ...f.c,
      siteMode: "site" as const,
      siteUnitId: f.siteId,
      sessionId: randomUUID(),
      turnId: randomUUID(),
      proposalKey: randomUUID(),
    };
    const token = signWorkspaceApproval(binding, { benefitLifecyclePlan: p });
    expect(token).toBeTruthy();
    const input = { ...binding, approvalToken: token! };
    for (const patch of [
      { approvalToken: "bad" },
      {
        approvalToken: token!.slice(0, -1) + (token!.endsWith("a") ? "b" : "a"),
      },
      { approvalToken: "x".repeat(65000) },
      { proposalKey: randomUUID() },
      { sessionId: randomUUID() },
      { turnId: randomUUID() },
      {
        proposal: proposal(
          op === "submit_forecast" ? "start_realisation" : "submit_forecast",
        ),
      },
    ]) {
      expect(
        (
          await applyValidatedWorkspaceProposal({
            ...f.c,
            input: { ...input, ...patch },
          })
        ).ok,
      ).toBe(false);
    }
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          membershipId: randomUUID(),
          input,
        })
      ).ok,
    ).toBe(false);
    const now = Date.now();
    const time = vi.spyOn(Date, "now").mockReturnValue(now + 31 * 60000);
    try {
      expect(
        (await applyValidatedWorkspaceProposal({ ...f.c, input })).ok,
      ).toBe(false);
    } finally {
      time.mockRestore();
    }
    expect(
      signWorkspaceApproval(binding, {
        benefitLifecyclePlan: {
          ...p,
          original: {
            ...p.original,
            benefit: { ...p.original.benefit, title: "x".repeat(40000) },
          },
        },
      }),
    ).toBeNull();
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          input,
          sessionDetail: {
            messages: [
              { id: binding.turnId, role: "assistant", content: "Review" },
              { id: "later", role: "user", content: "Cancel that, thanks" },
            ],
          },
        })
      ).ok,
    ).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
    expect(
      await applyValidatedWorkspaceProposal({ ...f.c, input }),
    ).toMatchObject({ ok: true });
    expect(
      await applyValidatedWorkspaceProposal({ ...f.c, input }),
    ).toMatchObject({ ok: true, alreadyCreated: true });
    scoped.mockResolvedValue(false);
    expect((await applyValidatedWorkspaceProposal({ ...f.c, input })).ok).toBe(
      false,
    );
    expect(f.write).toHaveBeenCalledTimes(1);
  });
});
it("forecast lifecycle and financial period integrity; reason refused", async () => {
  const f = fixture("submit_forecast");
  for (const lifecycle of ["draft", "submitted", "approved", "superseded"]) {
    f.version.lifecycle = lifecycle;
    expect((await prep(f)).ok).toBe(lifecycle === "draft");
  }
  f.version.lifecycle = "draft";
  f.version.forecast_total_amount = null;
  expect((await prep(f)).ok).toBe(false);
  f.version.forecast_total_amount = 100;
  f.period.forecast_amount = 99;
  expect((await prep(f)).ok).toBe(false);
  f.period.forecast_amount = 99.99;
  expect((await prep(f)).ok).toBe(true);
  f.row.current_forecast_version_id = null;
  expect((await prep(f)).ok).toBe(false);
  const mark = fixture("mark_realised");
  expect(
    (
      await prep(mark, [
        request("mark_realised") + " because savings are confirmed",
      ])
    ).ok,
  ).toBe(false);
  expect(mark.write).not.toHaveBeenCalled();
});
it("routing matrix distinguishes lifecycle reads, non-Benefit writes and deferred forecast approval", async () => {
  const f = fixture("submit_forecast");
  let count = 0;
  for (const op of ops) {
    for (const form of forms[op]) {
      const text = form(number);
      expect(await benefitLifecycleRoutingIntent(f.c, text)).toBe(op);
      count++;
    }
  }
  for (const text of [
    "Is BEN-2026-0007 realised?",
    "Show me benefit " + number,
    "Start PROJ-2026-0007",
    "Approve the suggestion",
    "Start a 5S audit",
    "Start a Gemba walk",
    "Submit the formal maturity assessment",
    "Complete the phase of PROJ-2026-0007",
    "Create a Benefit draft",
    "Approve the forecast for " + number,
  ]) {
    expect(benefitLifecycleIntent(text), text).toBeNull();
    expect(await benefitLifecycleRoutingIntent(f.c, text), text).toBeNull();
    count++;
  }
  expect(await benefitLifecycleTargetSelection(f.c, title)).toBe(true);
  expect(await benefitLifecycleTargetSelection(f.c, title + " extended")).toBe(
    false,
  );
  expect(benefitLifecycleOutOfScope("Approve the forecast for " + number)).toBe(
    true,
  );
  const mixed = await prep(f, [
    request("submit_forecast") + " and start project PROJ-2026-0001",
  ]);
  assertQuestion(mixed);
  expect(mixed).toHaveProperty(
    "questionCard.questions.0.field_key",
    "benefit_lifecycle_action",
  );
  count++;
  tally("routing", count);
});

describe.each(ops)("Step 37 review %s", (op) => {
  it("never falls back after polite, plain or card-answer corrections", async () => {
    const f = fixture(op);
    const wrong = {
      ...f.other,
      id: randomUUID(),
      title: "Wrong status",
      benefit_number: "BEN-2026-0009",
      status: "withdrawn",
      current_forecast_version_id: null,
    };
    f.tables.improvement_benefits!.push(
      wrong,
      {
        ...f.other,
        id: randomUUID(),
        title: "Duplicate",
        benefit_number: null,
      },
      {
        ...f.other,
        id: randomUUID(),
        title: "Duplicate",
        benefit_number: null,
      },
    );
    const corrections = [
      (x: string) => "Use " + x,
      (x: string) => "Use " + x + " instead",
      (x: string) => "Please use " + x,
      (x: string) => "Could you use " + x + " please",
      (x: string) => "Can you use " + x + "?",
      (x: string) => "Can you change it to " + x + "?",
      (x: string) => "Could you change it to " + x + "?",
      (x: string) => "Can we change it to " + x + "?",
      (x: string) => "Could you make it " + x + "?",
      (x: string) => "Can you switch to " + x + "?",
      (x: string) => "Actually, can you change it to " + x + "?",
      (x: string) => "Change it to " + x,
      (x: string) => "No, use " + x,
      (x: string) => "Actually use " + x,
      (x: string) => "Make it " + x,
    ];
    let count = 0;
    for (const initial of [number, title])
      for (const correction of corrections)
        for (const x of [
          otherNumber,
          otherTitle,
          "BEN-2026-9999",
          otherTitle + " Phase Two",
          otherTitle + " (night)",
          otherTitle + " + North",
          "Duplicate",
          String(wrong.benefit_number),
          String(wrong.title),
        ])
          for (const answer of [
            correction(x),
            "My answers: 1) Which Benefit? → " + correction(x),
          ])
            for (const model of [null, number]) {
              const r = await prep(f, [request(op, initial), answer], model);
              if ((x === otherNumber || x === otherTitle) && model === null) {
                expect(r.ok, answer).toBe(true);
                if (r.ok)
                  expect(r.benefitLifecyclePlan.benefitId).toBe(f.other.id);
              } else if (
                (x === wrong.title || x === wrong.benefit_number) &&
                model === null
              ) {
                expect(r.ok, answer).toBe(false);
                expect(r).not.toHaveProperty("questionCard");
              } else assertQuestion(r);
              count++;
            }
    for (const follow of [
      "Thanks",
      "ok",
      "Use gloves when handling the seal",
    ]) {
      const r = await prep(f, [request(op), follow]);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.benefitLifecyclePlan.benefitId).toBe(f.row.id);
      count++;
    }
    f.other.title = "Use new equipment";
    for (const answer of [
      String(f.other.title),
      "My answers: 1) Which Benefit? → " + f.other.title,
    ]) {
      const r = await prep(f, [request(op), answer]);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.benefitLifecyclePlan.benefitId).toBe(f.other.id);
      count++;
    }
    expect(f.write).not.toHaveBeenCalled();
    tally("review correction " + op, count);
  }, 60000);
  it("accepts expanded grammar and terminal dash; refuses conditions and reasons", async () => {
    const f = fixture(op);
    const extra: Record<(typeof ops)[number], ((x: string) => string)[]> = {
      submit_forecast: [
        (x) => "Submit the benefit forecast for " + x,
        (x) => "Submit benefit forecast " + x,
        (x) => "Submit the benefits forecast for " + x,
        (x) => "Submit forecast: " + x,
      ],
      start_realisation: [
        (x) => "Begin realising " + x,
        (x) => "Begin realizing " + x,
        (x) => "Start the realisation for " + x,
        (x) => "Start realisation: " + x,
      ],
      mark_realised: [
        (x) => "Mark " + x + " as realised",
        (x) => "Mark " + x + " as realized",
      ],
    };
    let count = 0;
    for (const name of [number, title])
      for (const form of extra[op])
        for (const opening of ["", "Can we ", "Please "])
          for (const ending of ["", ".", "?", " please", " -", " - "]) {
            const text = opening + form(name) + ending;
            const r = await prep(f, [text]);
            expect(r.ok, text).toBe(true);
            if (r.ok) expect(r.benefitLifecyclePlan.benefitId).toBe(f.row.id);
            expect(await benefitLifecycleRoutingIntent(f.c, text)).toBe(op);
            count++;
          }
    for (const name of [number, title])
      for (const condition of [
        " if it is ready",
        " when approved",
        " unless it fails",
      ])
        for (const opening of ["", "Can we "]) {
          const r = await prep(f, [opening + request(op, name) + condition]);
          expect(r.ok).toBe(false);
          expect(r).not.toHaveProperty("questionCard");
          count++;
        }
    for (const conditionalWord of ["if", "when", "unless"]) {
      f.row.title = "Savings " + conditionalWord + " needed";
      const r = await prep(f, [request(op, '"' + f.row.title + '"')]);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.benefitLifecyclePlan.benefitId).toBe(f.row.id);
      count++;
    }
    if (op === "submit_forecast")
      for (const name of [number, title]) {
        expect(benefitLifecycleOutOfScope("Submit the benefit " + name)).toBe(
          true,
        );
        expect(
          benefitLifecycleOutOfScope(
            "Approve the benefits forecast for " + name,
          ),
        ).toBe(true);
        count += 2;
      }
    expect(f.write).not.toHaveBeenCalled();
    tally("review grammar " + op, count);
  }, 60000);
});

describe.each(newOps)("Step 38 %s", (op) => {
  it("generated phrasing, strict name and correction matrix", async () => {
    const f = fixture(op);
    let count = 0;
    const positive = async (text: string, target = f.row.id) => {
      const r = await prep(f, [text]);
      expect(r.ok, text).toBe(true);
      if (r.ok) expect(r.benefitLifecyclePlan.benefitId).toBe(target);
      count++;
    };
    for (const form of forms[op])
      for (const name of [number, title]) {
        for (const [i, opening] of LIFECYCLE_REQUEST_OPENINGS.entries())
          await positive(opening + (i % 2 ? ", " : " ") + form(name));
        for (const [i, ending] of LIFECYCLE_REQUEST_ENDINGS.entries())
          await positive(
            form(name) +
              [" ", ", ", ". ", "; ", "... ", "… ", " - ", "? ", "! ", "\n"][
                i % 10
              ] +
              ending +
              [".", "!", "?"][i % 3],
          );
        for (const suffix of [".", "?", "!", ";", "...", "…", " -"])
          await positive(form(name) + suffix);
      }
    for (const name of [
      number.toLowerCase(),
      title.toUpperCase(),
      '"' + title + '"',
      title.replace(" ", "  "),
    ])
      await positive(request(op, name));
    for (const name of [
      "Guard retrofit Phase Two",
      "Guard retrofit (night)",
      "Guard retrofit + North",
      "BEN-2026-9999",
      "PROJ-2026-0007",
    ]) {
      expect(
        (await prep(f, [request(op, "the benefit " + name)], number)).ok,
      ).toBe(false);
      count++;
    }
    const correctionForms = [
      (x: string) => "Actually use " + x,
      (x: string) => "No, use " + x,
      (x: string) => "Actually " + x,
      (x: string) => "Make it " + x,
      (x: string) => "Change it to " + x,
      (x: string) => "Change to " + x,
      (x: string) => "Can you change it to " + x + "?",
      (x: string) => "Could you use " + x + " please",
      (x: string) => "Please use " + x,
      (x: string) => "Use " + x,
      (x: string) => "Use " + x + " instead",
      (x: string) => "Actually, can you change it to " + x + "?",
    ];
    for (const correction of correctionForms)
      for (const value of [
        otherNumber,
        otherTitle,
        "BEN-2026-9999",
        otherTitle + " Phase Two",
        otherTitle + " (night)",
        otherTitle + " + North",
      ])
        for (const courtesy of ["", ", thanks"])
          for (const target of [null, number])
            for (const prefix of ["", "My answers: 1) Which Benefit? → "]) {
              const r = await prep(
                f,
                [request(op), prefix + correction(value) + courtesy],
                target,
              );
              if (
                [otherNumber, otherTitle].includes(value) &&
                target === null
              ) {
                expect(r.ok, correction(value)).toBe(true);
                if (r.ok)
                  expect(r.benefitLifecyclePlan.benefitId).toBe(f.other.id);
              } else expect(r.ok, correction(value)).toBe(false);
              count++;
            }
    f.other.status = "withdrawn";
    for (const correction of correctionForms) {
      expect((await prep(f, [request(op), correction(otherNumber)])).ok).toBe(
        false,
      );
      count++;
    }
    f.other.status = validStatus[op];
    f.tables.improvement_benefits!.push({
      ...f.other,
      id: randomUUID(),
      benefit_number: null,
    });
    for (const correction of correctionForms) {
      expect((await prep(f, [request(op), correction(otherTitle)])).ok).toBe(
        false,
      );
      count++;
    }
    for (const text of ["Thanks", "Use the Benefit page"]) {
      const r = await prep(f, [request(op), text]);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.benefitLifecyclePlan.benefitId).toBe(f.row.id);
      count++;
    }
    expect(f.write).not.toHaveBeenCalled();
    console.info(
      "Step 38 " + op + " name/phrasing/correction:",
      count,
      "passed",
    );
  }, 60000);
  it("generated withdrawal clash, status, scope, permissions and recovery", async () => {
    const f = fixture(op);
    let count = 0;
    for (const phrase of [
      "Cancel that",
      "Cancel the request",
      "Cancel this request",
      "Hold off",
      "Not now",
      "Never mind",
      "No",
      "Withdraw the request",
      "Withdraw that",
      "Cancel the request for " + number,
    ])
      for (const courtesy of ["", ", thanks", " please"])
        for (const texts of [
          [request(op) + ". " + phrase + courtesy],
          [request(op), phrase + courtesy],
          [request(op), "My answers: 1) Confirm? → " + phrase + courtesy],
        ]) {
          const r = await prep(f, texts);
          expect(r.ok, texts.join("|")).toBe(false);
          expect(r).not.toHaveProperty("questionCard");
          count++;
        }
    for (const name of ["Never mind", "Cancel that"]) {
      f.row.title = name;
      for (const target of ['"' + name + '"', "the " + name + " benefit"]) {
        expect((await prep(f, [request(op, target)])).ok).toBe(true);
        count++;
      }
    }
    f.row.title = title;
    for (const status of [
      "draft",
      "submitted",
      "approved",
      "realising",
      "realised",
      "withdrawn",
      "cancelled",
      "rejected",
    ]) {
      f.row.status = status;
      expect((await prep(f)).ok, status).toBe(
        op === "return_to_draft"
          ? status === "submitted"
          : op === "withdraw"
            ? ["draft", "submitted"].includes(status)
            : [
                "draft",
                "submitted",
                "approved",
                "realising",
                "rejected",
              ].includes(status),
      );
      count++;
    }
    f.row.status = validStatus[op];
    for (const ending of [
      " because it's a duplicate",
      ", it's a duplicate",
      "; it's a duplicate",
    ]) {
      const r = await prep(f, [request(op) + ending]);
      expect(r).toMatchObject({
        ok: false,
        message: expect.stringMatching(/reasons/i),
      });
      count++;
    }
    scoped.mockResolvedValue(false);
    expect((await prep(f)).ok).toBe(op !== "cancel");
    count++;
    f.row.owner_membership_id = randomUUID();
    expect((await prep(f)).ok).toBe(false);
    count++;
    scoped.mockResolvedValue(true);
    f.row.status = "submitted";
    f.version.lifecycle = "submitted";
    f.version.submitted_at = "2026-12-20T00:00:00Z";
    f.tables.benefit_validation_assignments!.push({
      id: randomUUID(),
      organisation_id: f.c.organisationId,
      benefit_id: f.row.id,
      status: "active",
    });
    const plan = await prepared(f);
    const token = randomUUID();
    f.mode.lost = true;
    expect((await applyWorkspaceBenefitLifecycle(f.c, plan, token)).ok).toBe(
      true,
    );
    expect(
      (await validateBenefitLifecycleReceipt(f.c, plan, String(f.row.id))).ok,
    ).toBe(true);
    expect((await applyWorkspaceBenefitLifecycle(f.c, plan, token)).ok).toBe(
      true,
    );
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.write).toHaveBeenCalledWith(rpcNames[op], {
      target_benefit_id: f.row.id,
    });
    count += 3;
    expect(f.tables.benefit_validation_assignments![0]!.status).toBe(
      "completed",
    );
    if (op === "return_to_draft") expect(f.version.lifecycle).toBe("draft");
    console.info(
      "Step 38 " + op + " withdrawal/status/access/recovery:",
      count,
      "passed",
    );
  }, 60000);
});
it("Step 38 leftovers: condition words in literal names and Benefit page followup", async () => {
  let count = 0;
  for (const op of [...ops, ...newOps]) {
    const f = fixture(op);
    for (const word of ["if", "when", "unless"]) {
      f.row.title = "Check " + word + " ready";
      const r = await prep(f, [request(op, String(f.row.title))]);
      expect(r.ok, request(op, String(f.row.title))).toBe(true);
      count++;
    }
    expect((await prep(f, [request(op), "Use the Benefit page"])).ok).toBe(
      true,
    );
    count++;
  }
  console.info("Step 38 leftovers:", count, "passed");
});

it("Step 38 missing action card respects owner-only and manager permissions", async () => {
  const f = fixture("cancel");
  f.row.status = "submitted";
  scoped.mockResolvedValue(false);
  const r = await prep(f, ["Change the status of " + number]);
  expect(r).toHaveProperty("questionCard.questions.0.options", [
    { label: "Return Benefit to Draft", value: "Return Benefit to Draft" },
    { label: "Withdraw Benefit", value: "Withdraw Benefit" },
  ]);
  scoped.mockResolvedValue(true);
  const manager = await prep(f, ["Change the status of " + number]);
  expect(manager).toHaveProperty("questionCard.questions.0.options", [
    { label: "Return Benefit to Draft", value: "Return Benefit to Draft" },
    { label: "Withdraw Benefit", value: "Withdraw Benefit" },
    { label: "Cancel Benefit", value: "Cancel Benefit" },
  ]);
  expect(f.write).not.toHaveBeenCalled();
});
it("Step 38 withdrawal clash routing across prior and current actions", async () => {
  let count = 0;
  for (const op of [...ops, ...newOps]) {
    const f = fixture(op);
    for (const text of [
      "Cancel " + number,
      "Withdraw " + number,
      "Cancel the " + title + " benefit",
      "Withdraw the benefit " + number,
    ]) {
      expect(await benefitLifecycleRoutingIntent(f.c, text)).toBe(
        /^cancel/i.test(text) ? "cancel" : "withdraw",
      );
      count++;
    }
    for (const text of [
      "Cancel PROJ-2026-0001",
      "Return PROJ-2026-0001 to draft",
      "Withdraw PROJ-2026-0001",
      "Show me " + number,
      "Start a Gemba walk",
      "Start 5S audit",
      "Create a Benefit draft",
      "Submit formal maturity assessment",
      "Cancel action ACT-2026-001",
    ]) {
      expect(await benefitLifecycleRoutingIntent(f.c, text)).toBeNull();
      count++;
    }
    for (const [text, a] of [
      ["Withdraw", "withdraw"],
      ["Withdraw the benefit", "withdraw"],
      ["Cancel the benefit", "cancel"],
    ] as const) {
      expect(await benefitLifecycleRoutingIntent(f.c, text)).toBe(a);
      count++;
    }
    for (const title of ["Never mind", "Cancel that"]) {
      f.row.title = title;
      for (const target of ['"' + title + '"', "the " + title + " benefit"]) {
        expect(
          await benefitLifecycleRoutingIntent(f.c, "Cancel " + target),
        ).toBe("cancel");
        expect(
          await benefitLifecycleRoutingIntent(f.c, "Withdraw " + target),
        ).toBe("withdraw");
        count += 2;
      }
    }
    for (const phrase of [
      "Cancel that",
      "Cancel that, thanks",
      "Withdraw that",
      "Withdraw the request",
      "Cancel the request for " + number,
      "Never mind",
      "No",
    ]) {
      expect(await benefitLifecycleRoutingIntent(f.c, phrase)).toBeNull();
      expect(
        await benefitLifecycleRoutingIntent(f.c, request(op) + ". " + phrase),
      ).toBeNull();
      count += 2;
    }
    expect(f.write).not.toHaveBeenCalled();
  }
  console.info("Step 38 cross-action routing:", count, "passed");
});

it("Step 39 Benefit card title grammar across all lifecycle operations", async () => {
  const bare: Record<Op, string[]> = {
    submit_forecast: ["Submit the forecast"],
    start_realisation: ["Start realisation"],
    mark_realised: ["Mark the benefit as realised"],
    return_to_draft: ["Return the benefit to draft"],
    withdraw: ["Withdraw", "Withdraw the benefit", "Withdraw benefit"],
    cancel: ["Cancel the benefit", "Cancel benefit"],
  };
  let count = 0;
  for (const op of [...ops, ...newOps]) {
    const f = fixture(op);
    for (const opening of bare[op]) {
      assertQuestion(await prep(f, [opening]));
      for (const target of [
        title,
        number,
        "the " + title + " benefit",
        "the " + title + " benefit.",
      ]) {
        for (const model of [null, title, target]) {
          const r = await prep(
            f,
            [opening, "My answers: 1) Which Benefit? → " + target],
            model,
          );
          expect(r.ok, opening + " / " + target + " / " + model).toBe(true);
          if (r.ok) expect(r.benefitLifecyclePlan.benefitId).toBe(f.row.id);
          count++;
        }
      }
      for (const target of [
        "the " + title + " Phase Two benefit",
        "the Unknown benefit",
      ]) {
        assertQuestion(
          await prep(
            f,
            [opening, "My answers: 1) Which Benefit? → " + target],
            title,
          ),
        );
        count++;
      }
    }
    expect(f.write).not.toHaveBeenCalled();
  }
  console.info("Step 39 Benefit decorated card titles:", count, "passed");
});

it("Step 39 standalone courtesy cancellation and pending withdrawal controls", async () => {
  const f = fixture("cancel");
  let count = 0;
  for (const name of ["Thanks", "Please", "Now", "OK", "Cheers", "Today"]) {
    f.row.title = name;
    for (const text of [
      "Cancel " + name,
      "Cancel " + name.toLowerCase() + ".",
      "Could you cancel " + name + "?",
    ]) {
      expect(await benefitLifecycleCourtesyCancellation(f.c, text)).toBe(true);
      const accepted = await prep(f, [text], name);
      expect(accepted.ok, text).toBe(true);
      if (accepted.ok)
        expect(accepted.benefitLifecyclePlan.benefitId).toBe(f.row.id);
      for (const history of [
        [request("cancel"), text],
        [request("cancel"), "My answers: 1) Which Benefit? → " + text],
      ]) {
        const refused = await prep(f, history);
        expect(refused.ok, history.join(" / ")).toBe(false);
        expect(refused).not.toHaveProperty("questionCard");
        count++;
      }
      f.other.title = name;
      expect(await benefitLifecycleCourtesyCancellation(f.c, text)).toBe(false);
      const ambiguous = await prep(f, [text]);
      expect(ambiguous.ok).toBe(false);
      expect(ambiguous).not.toHaveProperty("questionCard");
      f.other.title = otherTitle;
      f.tables.ci_projects = [
        {
          id: randomUUID(),
          organisation_id: f.c.organisationId,
          site_unit_id: f.siteId,
          unit_id: f.unitId,
          title: name,
          project_number: "PROJ-2026-0010",
          status: "draft",
        },
      ];
      expect(await benefitLifecycleCourtesyCancellation(f.c, text)).toBe(false);
      expect((await prep(f, [text])).ok).toBe(false);
      f.tables.ci_projects = [];
      count += 3;
    }
    f.row.title = title;
    expect(
      await benefitLifecycleCourtesyCancellation(f.c, "Cancel " + name),
    ).toBe(false);
    expect((await prep(f, ["Cancel " + name])).ok).toBe(false);
    count++;
  }
  expect(await benefitLifecycleCourtesyCancellation(f.c, "Cancel")).toBe(false);
  expect((await prep(f, ["Cancel"])).ok).toBe(false);
  expect(f.write).not.toHaveBeenCalled();
  console.info("Step 39 Benefit courtesy cancellation:", count + 1, "passed");
});

it("Step 39 named replacements invalidate the old approval across all Benefit operations", async () => {
  const f = fixture("cancel");
  let count = 0;
  for (const op of [...ops, ...newOps]) {
    for (const text of forms[op].flatMap((form) => [
      form(number),
      form(title),
    ])) {
      expect(benefitLifecycleNamedAction(text), text).toBe(true);
      expect(
        await benefitLifecycleReplacementSince(
          {
            messages: [
              { id: "old", role: "user", content: request("cancel") },
              { id: "new", role: "user", content: text },
            ],
          },
          "old",
          f.c,
        ),
        text,
      ).toBe(true);
      count++;
    }
  }
  for (const text of [
    "Withdraw",
    "Cancel the benefit",
    "Return to draft",
    "Submit the forecast",
    "Start realisation",
    "Thanks",
  ]) {
    expect(benefitLifecycleNamedAction(text), text).toBe(false);
    count++;
  }
  console.info("Step 39 Benefit named replacements:", count, "passed");
});
