import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
import { prepareWorkspaceSetupProposal } from "@/app/(platform)/platform/leanai/assistant/setup-proposal";
import { groundWorkspaceQuestionCard } from "@/modules/leanai-context/workspace/form-grounding";
import { loadMaturityAssessmentOptions } from "@/modules/leanai-context/workspace/maturity-assessment-options";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  parseWorkspaceQuestionCard,
  type WorkspaceSetupProposal,
} from "@/platform/ai/workspace-interactive";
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
const proposal: WorkspaceSetupProposal = {
  type: "maturity_assessment.start",
  suggestion: null,
  action: null,
  unit: null,
  why: "Start a site assessment",
  setup: {
    names: null,
    name: "formal",
    review_target_days: null,
    threshold_percent: null,
    areas: null,
  },
};
const organisationId = randomUUID();
const membershipId = randomUUID();
function fixture(assessmentType: "formal" | "self" = "formal") {
  const selectedProposal = {
    ...proposal,
    setup: { ...proposal.setup, name: assessmentType },
  };
  const siteId = randomUUID(),
    versionId = randomUUID(),
    assessmentId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    locked: false,
    sites: [{ id: siteId, name: "Packing", code: "packing" }],
  };
  type Row = Record<string, unknown>;
  const tables: Record<string, Row[]> = {
    maturity_model_versions: [
      {
        organisation_id: organisationId,
        id: versionId,
        display_name: "Excellence",
        version_number: 1,
        status: "published",
      },
    ],
    maturity_model_version_assessment_scopes: [
      {
        organisation_id: organisationId,
        model_version_id: versionId,
        scope_type: "site",
      },
    ],
    maturity_assessments: [],
    organisation_unit_closure: [
      {
        organisation_id: organisationId,
        ancestor_unit_id: siteId,
        descendant_unit_id: siteId,
      },
    ],
  };
  const from = vi.fn((table: string) => {
    let matching = [...(tables[table] ?? [])];
    const query = {
      select: () => query,
      eq: (key: string, value: unknown) => {
        matching = matching.filter((row) => row[key] === value);
        return query;
      },
      in: (key: string, values: unknown[]) => {
        matching = matching.filter((row) => values.includes(row[key]));
        return query;
      },
      or: () => {
        matching = matching.filter(
          (row) =>
            row.site_unit_id === siteId ||
            (row.site_unit_id === null && row.unit_id === siteId),
        );
        return query;
      },
      order: () => query,
      range: async () => ({ data: matching, error: null }),
      limit: async (n: number) => ({ data: matching.slice(0, n), error: null }),
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: matching, error: null }).then(resolve),
    };
    return query;
  });
  let eligible = true,
    losesResponse = false,
    notVisibleUntilRetry = false;
  const row = () => ({
    id: assessmentId,
    organisation_id: organisationId,
    site_unit_id: siteId,
    unit_id: siteId,
    model_version_id: versionId,
    assessment_type: assessmentType,
    assessment_scope_type: "site",
    created_by_membership_id: membershipId,
    started_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
  });
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "list_maturity_assessment_scope_entities")
      return { data: eligible ? [{ unit_id: siteId }] : [], error: null };
    if (name !== "start_maturity_assessment")
      throw Error("Unexpected RPC " + name);
    expect(args).toEqual({
      target_model_version_id: versionId,
      target_unit_id: siteId,
      target_assessment_type: assessmentType,
      target_assessment_scope_type: "site",
    });
    if (!notVisibleUntilRetry) tables.maturity_assessments!.push(row());
    return losesResponse
      ? { data: null, error: { message: "lost" } }
      : { data: assessmentId, error: null };
  });
  const supabase = { from, rpc } as unknown as SupabaseClient<Database>;
  const base = { supabase, organisationId, site, proposal: selectedProposal };
  const prepare = (
    overrides: Partial<
      Parameters<typeof prepareWorkspaceSetupProposal>[0]
    > = {},
  ) => prepareWorkspaceSetupProposal({ ...base, ...overrides });
  const sign = async () => {
    const prepared = await prepare();
    if (!prepared.ok) throw Error(prepared.message);
    const binding = {
      organisationId,
      membershipId,
      proposal: selectedProposal,
      siteMode: site.mode,
      siteUnitId: siteId,
      sessionId: randomUUID(),
      turnId: randomUUID(),
      proposalKey: randomUUID(),
    };
    const approvalToken = signWorkspaceApproval(binding, {
      setupPlan: prepared.plan,
    });
    expect(approvalToken).toBeTruthy();
    return {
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
      plan: prepared.plan,
    };
  };
  return {
    tables,
    site,
    versionId,
    assessmentId,
    row,
    prepare,
    sign,
    rpc,
    from,
    supabase,
    ineligible: () => {
      eligible = false;
    },
    loseResponse: (delayed = false) => {
      losesResponse = true;
      notVisibleUntilRetry = delayed;
    },
    starts: () =>
      rpc.mock.calls.filter(([name]) => name === "start_maturity_assessment"),
  };
}

beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "maturity-test-signing");
  gate.mockReset().mockResolvedValue({ ok: true });
  permission.mockReset().mockResolvedValue(true);
  refresh.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("site Maturity assessment", () => {
  it("parses only a site assessment type and optional single safe framework label", () => {
    expect(parseWorkspaceRecordProposal(proposal)).toMatchObject(proposal);
    const withSetup = (extra: object) =>
      parseWorkspaceRecordProposal({
        ...proposal,
        setup: { ...proposal.setup, ...extra },
      });
    expect(
      withSetup({ name: "self", names: ["Excellence (Version 1)"] }),
    ).toBeTruthy();
    for (const extra of [
      { name: "area" },
      { names: [] },
      { names: ["One", "Two"] },
      { names: [randomUUID()] },
      { names: ["<script>"] },
      { names: ["x".repeat(201)] },
      { areas: "all_site_areas" },
      { email: "private@example.test" },
      { versionId: randomUUID() },
    ])
      expect(withSetup(extra)).toBeUndefined();
  });
  it("grounds both question fields without IDs or model-provided options", async () => {
    const f = fixture();
    permission.mockImplementation(
      async (key) => key !== "maturity.assess.self",
    );
    const options = await loadMaturityAssessmentOptions(
      f.supabase,
      organisationId,
      f.site,
    );
    expect(options).toEqual({ types: ["formal"], frameworks: ["Excellence"] });
    const card = parseWorkspaceQuestionCard({
      questions: [
        "setup_maturity_assessment_type",
        "setup_maturity_framework",
      ].map((field_key, id) => ({
        id: "q" + id,
        field_key,
        prompt: "Choose",
        options: [],
        allow_custom: false,
      })),
    });
    const grounded = groundWorkspaceQuestionCard(
      card,
      undefined,
      undefined,
      undefined,
      options,
    );
    expect(grounded.card?.questions.map((q) => q.options)).toEqual([
      [{ label: "Formal assessment", value: "formal" }],
      [{ label: "Excellence", value: "Excellence" }],
    ]);
  });
  it("refuses all sites, missing entitlement and unavailable chosen permission", async () => {
    const f = fixture();
    expect(await f.prepare({ site: { ...f.site, mode: "all" } })).toMatchObject(
      { ok: false, message: expect.stringContaining("specific site") },
    );
    gate.mockResolvedValueOnce({ ok: false, error: "Upgrade" });
    expect(await f.prepare()).toMatchObject({ ok: false, message: "Upgrade" });
    permission.mockResolvedValueOnce(false);
    expect(await f.prepare()).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    expect(permission).toHaveBeenCalledWith(
      "maturity.assess.formal",
      f.site.activeSiteId,
    );
    expect(f.from).not.toHaveBeenCalled();
  });
  it("requires a site-enabled published framework, exact unambiguous label, and eligible site", async () => {
    const f = fixture();
    const original = f.tables.maturity_model_version_assessment_scopes!;
    f.tables.maturity_model_version_assessment_scopes = [
      { ...original[0], scope_type: "area" },
    ];
    expect(await f.prepare()).toMatchObject({
      ok: false,
      href: "/platform/maturity/models",
    });
    f.tables.maturity_model_version_assessment_scopes = original;
    const otherId = randomUUID();
    f.tables.maturity_model_versions!.push({
      ...f.tables.maturity_model_versions![0],
      id: otherId,
      version_number: 2,
    });
    original.push({ ...original[0], model_version_id: otherId });
    expect(await f.prepare()).toMatchObject({
      ok: false,
      message: expect.stringContaining("unambiguous"),
    });
    expect(
      await f.prepare({
        proposal: {
          ...proposal,
          setup: { ...proposal.setup, names: ["Unknown"] },
        },
      }),
    ).toMatchObject({ ok: false });
    const chosen = {
      ...proposal,
      setup: { ...proposal.setup, names: ["Excellence (Version 2)"] },
    };
    expect(await f.prepare({ proposal: chosen })).toMatchObject({
      ok: true,
      plan: { modelVersionId: otherId },
    });
    f.ineligible();
    expect(await f.prepare({ proposal: chosen })).toMatchObject({
      ok: false,
      message: expect.stringContaining("not eligible"),
    });
  });
  it("refuses any old assessment and writes nothing in an explicit preview", async () => {
    const f = fixture();
    expect(await f.prepare()).toMatchObject({
      ok: true,
      plan: {
        assessmentType: "formal",
        modelVersionId: f.versionId,
        scopeType: "site",
        leadAssessor: "actor",
      },
    });
    expect(f.starts()).toHaveLength(0);
    f.tables.maturity_assessments!.push({
      ...f.row(),
      created_by_membership_id: randomUUID(),
    });
    expect(await f.prepare()).toMatchObject({
      ok: false,
      href: "/platform/maturity/assessments",
    });
  });
  it("starts exactly once after approval and returns a direct link on double approval", async () => {
    const f = fixture();
    const { apply } = await f.sign();
    const result = {
      ok: true,
      recordType: "maturity_assessment",
      id: f.assessmentId,
      href: "/platform/maturity/assessments/" + f.assessmentId,
    };
    expect(await apply()).toMatchObject(result);
    expect(await apply()).toMatchObject({ ...result, alreadyCreated: true });
    expect(f.starts()).toHaveLength(1);
    expect(refresh).toHaveBeenCalledWith("/platform/maturity/assessments");
  });
  it("starts a Self assessment with no lead assessor", async () => {
    const f = fixture("self");
    const { apply, plan } = await f.sign();
    expect(plan).toMatchObject({ assessmentType: "self", leadAssessor: null });
    expect(await apply()).toMatchObject({
      ok: true,
      recordType: "maturity_assessment",
    });
    expect(f.starts()).toHaveLength(1);
  });
  it("recovers a lost response now or on retry without a second start", async () => {
    for (const delayed of [false, true]) {
      const f = fixture();
      const { apply } = await f.sign();
      f.loseResponse(delayed);
      const result = await apply();
      if (delayed) {
        expect(result).toMatchObject({ ok: false });
        f.tables.maturity_assessments!.push(f.row());
      } else expect(result).toMatchObject({ ok: true, alreadyCreated: true });
      expect(await apply()).toMatchObject({
        ok: true,
        id: f.assessmentId,
        alreadyCreated: true,
      });
      expect(f.starts()).toHaveLength(1);
    }
  });
  it("signs a known-record retry after a post-start failure and never starts again", async () => {
    const f = fixture();
    const { apply } = await f.sign();
    refresh.mockImplementationOnce(() => {
      throw Error("refresh lost");
    });
    const result = await apply();
    expect(result).toMatchObject({
      ok: false,
      setupRetryToken: expect.any(String),
    });
    if (result.ok || !result.setupRetryToken)
      throw Error("Expected signed retry");
    expect(await apply(result.setupRetryToken)).toMatchObject({
      ok: true,
      alreadyCreated: true,
      id: f.assessmentId,
    });
    expect(f.starts()).toHaveLength(1);
  });
  it("serialises different approvals for the same site within the process", async () => {
    const f = fixture();
    const first = await f.sign(),
      second = await f.sign();
    const outcomes = await Promise.all([first.apply(), second.apply()]);
    expect(outcomes.some((o) => o.ok)).toBe(true);
    expect(f.starts()).toHaveLength(1);
  });
  it("does not treat another member's assessment or an older matching assessment as a recovered approval", async () => {
    const f = fixture();
    const { apply } = await f.sign();
    f.tables.maturity_assessments!.push({
      ...f.row(),
      started_at: "2020-01-01T00:00:00Z",
    });
    expect(await apply()).toMatchObject({
      ok: false,
      assessmentHref: "/platform/maturity/assessments",
    });
    expect(f.starts()).toHaveLength(0);
  });
  it("does not start when the signed framework or eligibility changes", async () => {
    const f = fixture();
    const { apply } = await f.sign();
    f.tables.maturity_model_versions![0]!.status = "archived";
    expect(await apply()).toMatchObject({ ok: false });
    expect(f.starts()).toHaveLength(0);
  });
});
