import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
import { prepareWorkspaceSetupProposal } from "@/app/(platform)/platform/leanai/assistant/setup-proposal";
import { groundWorkspaceQuestionCard } from "@/modules/leanai-context/workspace/form-grounding";
import {
  loadShopfloorStartOptions,
  loadShopfloorTemplates,
} from "@/modules/leanai-context/workspace/shopfloor-start-options";
import {
  parseWorkspaceQuestionCard,
  parseWorkspaceRecordProposal,
  type WorkspaceSetupProposal,
} from "@/platform/ai/workspace-interactive";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { Database } from "@/platform/supabase/database.types";

const { gate, permission, refresh } = vi.hoisted(() => ({
  gate: vi.fn(),
  permission: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: gate,
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn().mockResolvedValue(true),
  currentMemberHasScopedPermission: permission,
}));
vi.mock("@/modules/identity/schedule-invitation-email", () => ({
  scheduleAndDispatchOrganisationInvitationEmail: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: refresh }));
const proposal = (
  type: "five_s_audit.start" | "gemba_walk.start",
): WorkspaceSetupProposal => ({
  type,
  suggestion: null,
  action: null,
  unit: null,
  why: "Start the approved activity",
  setup: {
    name: null,
    names: null,
    areas: null,
    review_target_days: null,
    threshold_percent: null,
  },
});
type Row = Record<string, unknown>;
function fixture(
  type: "five_s_audit.start" | "gemba_walk.start" = "five_s_audit.start",
) {
  const organisationId = randomUUID(),
    membershipId = randomUUID(),
    siteId = randomUUID(),
    unitId = randomUUID(),
    foreignId = randomUUID(),
    templateId = randomUUID(),
    versionId = randomUUID(),
    recordId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    locked: false,
    sites: [{ id: siteId, name: "Bakery", code: "bakery" }],
  };
  const fiveS = type === "five_s_audit.start";
  const templateTable = fiveS ? "five_s_standards" : "gemba_definitions",
    versionTable = fiveS
      ? "five_s_standard_versions"
      : "gemba_definition_versions",
    linkTable = fiveS
      ? "five_s_standard_applicable_units"
      : "gemba_definition_applicable_units",
    parent = fiveS ? "standard_id" : "definition_id",
    recordTable = fiveS ? "five_s_audits" : "gemba_walks",
    versionColumn = fiveS ? "standard_version_id" : "definition_version_id";
  const row = (data: Row) => ({ organisation_id: organisationId, ...data });
  const tables: Record<string, Row[]> = {
    organisation_unit_closure: [
      row({ ancestor_unit_id: siteId, descendant_unit_id: siteId }),
      row({ ancestor_unit_id: siteId, descendant_unit_id: unitId }),
    ],
    organisation_units: [
      row({ id: siteId, name: "Bakery", status: "active" }),
      row({ id: unitId, name: "Packing", status: "active" }),
      row({ id: foreignId, name: "Other site", status: "active" }),
    ],
    [templateTable]: [
      row({
        id: templateId,
        display_name: fiveS ? "5S starter" : "Gemba starter",
        archived_at: null,
      }),
    ],
    [versionTable]: [
      row({
        id: versionId,
        [parent]: templateId,
        version_number: 1,
        status: "published",
      }),
    ],
    [linkTable]: [
      row({ id: randomUUID(), [parent]: templateId, unit_id: unitId }),
      row({ id: randomUUID(), [parent]: templateId, unit_id: foreignId }),
    ],
    [recordTable]: [],
  };
  let readError = false,
    lose = false,
    delayed = false;
  const from = vi.fn((table: string) => {
    let matched = [...(tables[table] ?? [])];
    const query = {
      select: () => query,
      eq: (key: string, value: unknown) => {
        matched = matched.filter((r) => r[key] === value);
        return query;
      },
      is: (key: string, value: unknown) => {
        matched = matched.filter((r) => r[key] === value);
        return query;
      },
      in: (key: string, values: unknown[]) => {
        matched = matched.filter((r) => values.includes(r[key]));
        return query;
      },
      or: (filter: string) => {
        if (filter.startsWith("site_unit_id.eq."))
          matched = matched.filter(
            (r) => r.site_unit_id === siteId || r.site_unit_id === null,
          );
        else if (filter.startsWith("started_at.gte.")) {
          const since = filter.split(",")[0]!.slice("started_at.gte.".length);
          matched = matched.filter(
            (r) => String(r.started_at ?? r.created_at) >= since,
          );
        }
        return query;
      },
      order: () => query,
      range: async (from: number, to: number) => ({
        data: matched.slice(from, to + 1),
        error: null,
      }),
      limit: (n: number) => {
        matched = matched.slice(0, n);
        return query;
      },
      maybeSingle: async () => ({ data: matched[0] ?? null, error: null }),
      then: (resolve: (r: unknown) => unknown) =>
        Promise.resolve({
          data: matched,
          error:
            readError && table === recordTable
              ? { message: "unavailable" }
              : null,
        }).then(resolve),
    };
    return query;
  });
  const saved = (overrides: Row = {}) =>
    row({
      id: recordId,
      [versionColumn]: versionId,
      unit_id: unitId,
      site_unit_id: siteId,
      created_by_membership_id: membershipId,
      started_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      schedule_occurrence_id: null,
      status: "in_progress",
      ...overrides,
    });
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    expect(name).toBe(fiveS ? "start_five_s_audit" : "start_gemba_walk");
    expect(args).toEqual({
      [fiveS ? "target_standard_id" : "target_definition_id"]: templateId,
      target_unit_id: unitId,
    });
    if (!delayed) tables[recordTable]!.push(saved());
    return lose
      ? { data: null, error: { message: "lost" } }
      : { data: recordId, error: null };
  });
  const supabase = { from, rpc } as unknown as SupabaseClient<Database>;
  const base = { supabase, organisationId, site, proposal: proposal(type) };
  const prepare = (
    overrides: Partial<
      Parameters<typeof prepareWorkspaceSetupProposal>[0]
    > = {},
  ) => prepareWorkspaceSetupProposal({ ...base, ...overrides });
  const sign = async () => {
    const p = await prepare();
    if (!p.ok) throw Error(p.message);
    const binding = {
      organisationId,
      membershipId,
      proposal: proposal(type),
      siteMode: site.mode,
      siteUnitId: siteId,
      sessionId: randomUUID(),
      turnId: randomUUID(),
      proposalKey: randomUUID(),
    };
    const approvalToken = signWorkspaceApproval(binding, { setupPlan: p.plan });
    return {
      plan: p.plan,
      apply: (setupRetryToken?: string) =>
        applyValidatedWorkspaceProposal({
          supabase,
          organisationId,
          membershipId,
          site,
          input: {
            ...binding,
            approvalToken: approvalToken!,
            ...(setupRetryToken ? { setupRetryToken } : {}),
          },
        }),
    };
  };
  return {
    type,
    site,
    organisationId,
    membershipId,
    unitId,
    siteId,
    foreignId,
    recordId,
    versionId,
    templateId,
    tables,
    templateTable,
    versionTable,
    linkTable,
    recordTable,
    record: saved,
    prepare,
    sign,
    rpc,
    supabase,
    from,
    loseResponse: (later = false) => {
      lose = true;
      delayed = later;
    },
    readError: () => {
      readError = true;
    },
  };
}
beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "test-shopfloor-signing-key");
  gate.mockReset().mockResolvedValue({ ok: true });
  permission.mockReset().mockResolvedValue(true);
  refresh.mockReset();
});
afterEach(() => vi.unstubAllEnvs());
it.each(["five_s_audit.start", "gemba_walk.start"] as const)(
  "offers Global %s on every permitted active unit for both purposes",
  async (type) => {
    const f = fixture(type);
    f.tables[f.templateTable]![0]!.visibility_scope = "org";
    f.tables[f.linkTable] = f.tables[f.linkTable]!.filter(
      (r) => r.unit_id === f.foreignId,
    );
    for (const purpose of ["start", "schedule"] as const) {
      const result = await loadShopfloorTemplates(
        f.supabase,
        f.organisationId,
        f.site,
        type === "five_s_audit.start" ? "fiveS" : "gemba",
        purpose,
      );
      expect(result).toHaveLength(1);
      expect(result[0]!.units.map((u) => u.id).sort()).toEqual(
        [f.siteId, f.unitId].sort(),
      );
    }
    permission.mockImplementation(async (_key, unit) => unit !== f.unitId);
    const filtered = await loadShopfloorTemplates(
      f.supabase,
      f.organisationId,
      f.site,
      type === "five_s_audit.start" ? "fiveS" : "gemba",
      "schedule",
    );
    expect(filtered[0]!.units.map((u) => u.id)).toEqual([f.siteId]);
  },
);
describe.each(["five_s_audit.start", "gemba_walk.start"] as const)(
  "%s",
  (type) => {
    it("loads only published, applicable and readable schedule units without perform permission", async () => {
      const f = fixture(type);
      permission.mockImplementation(async (p: string) => p.endsWith(".read"));
      gate.mockResolvedValue({
        ok: false,
        error: "Activity start not entitled",
      });
      const kind = type === "five_s_audit.start" ? "fiveS" : "gemba";
      expect(
        await loadShopfloorTemplates(
          f.supabase,
          f.organisationId,
          f.site,
          kind,
          "schedule",
        ),
      ).toMatchObject([
        { id: f.templateId, units: [{ id: f.unitId, name: "Packing" }] },
      ]);
      expect(
        await loadShopfloorTemplates(
          f.supabase,
          f.organisationId,
          f.site,
          kind,
        ),
      ).toEqual([]);
      f.tables[f.versionTable]![0]!.status = "draft";
      expect(
        await loadShopfloorTemplates(
          f.supabase,
          f.organisationId,
          f.site,
          kind,
          "schedule",
        ),
      ).toEqual([]);
    });

    it("strictly parses nullable template and one unit label only", () => {
      const p = proposal(type);
      expect(parseWorkspaceRecordProposal(p)).toMatchObject(p);
      const parse = (extra: object) =>
        parseWorkspaceRecordProposal({ ...p, setup: { ...p.setup, ...extra } });
      expect(parse({ name: "Starter", areas: ["Packing"] })).toBeTruthy();
      for (const extra of [
        { areas: "all_site_areas" },
        { areas: ["Packing", "Oven"] },
        { name: randomUUID() },
        { areas: [randomUUID()] },
        { name: "bad\nname" },
        { names: ["Extra"] },
        { threshold_percent: 80 },
        { unit_id: randomUUID() },
        { pack: "starter" },
      ])
        expect(parse(extra)).toBeFalsy();
    });
    it("only grounds published applicable options and does not expose identifiers", async () => {
      const f = fixture(type);
      const options = await loadShopfloorStartOptions(
        f.supabase,
        f.organisationId,
        f.site,
      );
      const field =
        type === "five_s_audit.start"
          ? "setup_five_s_standard"
          : "setup_gemba_definition";
      const card = parseWorkspaceQuestionCard({
        questions: [
          {
            id: "q1",
            prompt: "Template?",
            field_key: field,
            options: [{ value: "invented", label: "invented" }],
            allow_custom: true,
          },
          {
            id: "q2",
            prompt: "Unit?",
            field_key: "setup_shopfloor_unit",
            options: [],
            allow_custom: true,
          },
        ],
      });
      const grounded = groundWorkspaceQuestionCard(
        card,
        undefined,
        undefined,
        undefined,
        undefined,
        options,
      );
      expect(grounded.card?.questions.map((q) => q.options)).toEqual([
        [
          {
            value:
              type === "five_s_audit.start" ? "5S starter" : "Gemba starter",
            label:
              type === "five_s_audit.start" ? "5S starter" : "Gemba starter",
          },
        ],
        [{ value: "Packing", label: "Packing" }],
      ]);
      expect(JSON.stringify(grounded)).not.toContain(f.unitId);
      expect(grounded.card?.questions.every((q) => !q.allow_custom)).toBe(true);
    });
    it("refuses All sites, missing entitlement and perform permission", async () => {
      const f = fixture(type);
      expect(
        await f.prepare({
          site: { ...f.site, mode: "all", activeSiteId: null },
        }),
      ).toMatchObject({
        ok: false,
        message: expect.stringContaining("specific site"),
      });
      gate.mockResolvedValueOnce({ ok: false, error: "Not entitled" });
      expect(await f.prepare()).toMatchObject({
        ok: false,
        message: "Not entitled",
      });
      permission.mockImplementation(
        async (key: string) => !key.endsWith(".perform"),
      );
      expect(await f.prepare()).toMatchObject({ ok: false });
      expect(f.rpc).not.toHaveBeenCalled();
    });
    it("rejects ungrounded or ambiguous labels and unpublished options", async () => {
      const f = fixture(type),
        p = proposal(type);
      expect(
        await f.prepare({
          proposal: { ...p, setup: { ...p.setup, name: "Unknown" } },
        }),
      ).toMatchObject({ ok: false });
      expect(
        await f.prepare({
          proposal: { ...p, setup: { ...p.setup, areas: ["Other site"] } },
        }),
      ).toMatchObject({ ok: false });
      f.tables[f.linkTable]!.push({
        ...f.tables[f.linkTable]![0],
        unit_id: f.siteId,
      });
      expect(await f.prepare()).toMatchObject({
        ok: false,
        message: expect.stringContaining("one applicable unit"),
      });
      expect(
        await f.prepare({
          proposal: { ...p, setup: { ...p.setup, areas: ["Bakery"] } },
        }),
      ).toMatchObject({ ok: true, plan: { unitId: f.siteId } });
      f.tables[f.versionTable]![0]!.status = "draft";
      expect(await f.prepare()).toMatchObject({
        ok: false,
        message: expect.stringContaining("No published"),
      });
    });
    it("resolves single choices, writes once after approval and returns the direct link", async () => {
      const f = fixture(type),
        signed = await f.sign();
      expect(f.rpc).not.toHaveBeenCalled();
      expect(signed.plan).toMatchObject({
        unitId: f.unitId,
        templateId: f.templateId,
        templateVersionId: f.versionId,
        occurrenceId: null,
      });
      expect(await signed.apply()).toMatchObject({
        ok: true,
        id: f.recordId,
        href:
          type === "five_s_audit.start"
            ? "/platform/5s/audits/" + f.recordId
            : "/platform/gemba/walks/" + f.recordId,
      });
      expect(await signed.apply()).toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      expect(f.rpc).toHaveBeenCalledTimes(1);
    });
    it("recovers a lost response without a second start", async () => {
      const f = fixture(type),
        signed = await f.sign();
      f.loseResponse();
      expect(await signed.apply()).toMatchObject({
        ok: true,
        id: f.recordId,
        alreadyCreated: true,
      });
      expect(await signed.apply()).toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      expect(f.rpc).toHaveBeenCalledTimes(1);
    });
    it("recovers a delayed committed response on retry", async () => {
      const f = fixture(type),
        signed = await f.sign();
      f.loseResponse(true);
      expect(await signed.apply()).toMatchObject({ ok: false });
      f.tables[f.recordTable]!.push(f.record());
      expect(await signed.apply()).toMatchObject({
        ok: true,
        id: f.recordId,
        alreadyCreated: true,
      });
      expect(f.rpc).toHaveBeenCalledTimes(1);
    });
  },
);
it("resumes an in-progress Gemba walk with another leader, no start RPC", async () => {
  const f = fixture("gemba_walk.start");
  f.tables[f.recordTable]!.push(
    f.record({ created_by_membership_id: randomUUID() }),
  );
  const signed = await f.sign();
  expect(signed.plan).toMatchObject({ resumeWalkId: f.recordId });
  expect(await signed.apply()).toMatchObject({
    ok: true,
    id: f.recordId,
    alreadyCreated: true,
    recordType: "gemba_walk",
  });
  expect(f.rpc).not.toHaveBeenCalled();
});
it("allows a repeat 5S audit", async () => {
  const f = fixture();
  f.tables[f.recordTable]!.push(
    f.record({ id: randomUUID(), started_at: "2020-01-01T00:00:00Z" }),
  );
  const signed = await f.sign();
  expect(await signed.apply()).toMatchObject({ ok: true, id: f.recordId });
  expect(f.tables[f.recordTable]).toHaveLength(2);
});

it("signs a known record when response finalisation fails and verifies it on retry", async () => {
  const f = fixture(),
    signed = await f.sign();
  refresh.mockImplementationOnce(() => {
    throw Error("refresh failed");
  });
  const result = await signed.apply();
  expect(result).toMatchObject({
    ok: false,
    setupRetryToken: expect.any(String),
  });
  if (result.ok) throw Error("Expected retry");
  expect(await signed.apply(result.setupRetryToken)).toMatchObject({
    ok: true,
    id: f.recordId,
    alreadyCreated: true,
  });
  expect(f.rpc).toHaveBeenCalledTimes(1);
});

it("refuses an ambiguous recovery before dispatch and rejects a stale published version", async () => {
  const f = fixture(),
    signed = await f.sign();
  f.tables[f.recordTable]!.push(f.record(), f.record({ id: randomUUID() }));
  expect(await signed.apply()).toMatchObject({ ok: false });
  expect(f.rpc).not.toHaveBeenCalled();
  const g = fixture("gemba_walk.start"),
    stale = await g.sign();
  g.tables[g.versionTable]!.push({
    ...g.tables[g.versionTable]![0],
    id: randomUUID(),
    version_number: 2,
  });
  expect(await stale.apply()).toMatchObject({
    ok: false,
    message: expect.stringContaining("changed"),
  });
  expect(g.rpc).not.toHaveBeenCalled();
});
