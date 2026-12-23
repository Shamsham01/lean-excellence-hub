import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceStandaloneBenefitProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceStandaloneBenefit,
  applyWorkspaceStandaloneBenefit,
} from "@/app/(platform)/platform/leanai/assistant/standalone-benefit-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { permission, scoped, entitlement, scope } = vi.hoisted(() => ({
  permission: vi.fn(),
  scoped: vi.fn(),
  entitlement: vi.fn(),
  scope: vi.fn(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: permission,
  currentMemberHasScopedPermission: scoped,
  currentMemberHasGrantPermission: vi.fn(),
}));
vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: entitlement,
}));
vi.mock("@/lib/organisation/portfolio-site-scope", async (original) => ({
  ...(await original<
    typeof import("@/lib/organisation/portfolio-site-scope")
  >()),
  resolveActiveSiteScope: scope,
}));
type Draft = WorkspaceStandaloneBenefitProposal["standalone_benefit"];
function proposal(d: Partial<Draft> = {}): WorkspaceStandaloneBenefitProposal {
  return {
    type: "benefit.create_standalone",
    suggestion: null,
    action: null,
    unit: null,
    setup: null,
    problem_solving_case: null,
    project: null,
    schedule: null,
    suggestion_review: null,
    recognition: null,
    suggestion_implementation: null,
    suggestion_project: null,
    suggestion_action: null,
    project_benefit: null,
    project_action: null,
    standalone_benefit: {
      unit: null,
      benefit_class: "financial",
      benefit_type: null,
      title: "Reduce scrap",
      description: null,
      ...d,
    },
    why: "Create standalone Benefit",
  };
}
function fixture(d: Partial<Draft> = {}) {
  const siteId = randomUUID(),
    orgId = randomUUID(),
    member = randomUUID(),
    other = randomUUID(),
    childId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Packing", code: "PACK" }],
    locked: false,
  };
  const unit = {
    id: siteId,
    organisation_id: orgId,
    name: "Packing",
    status: "active",
  };
  const benefits: Record<string, unknown>[] = [];
  let snapshotFails = false,
    unitFails = false,
    visible = true;
  scope.mockResolvedValue({ unitIds: [siteId, childId] });
  const from = vi.fn((table: string) => {
    let data: Record<string, unknown>[] =
      table === "organisation_units"
        ? [unit]
        : table === "improvement_benefits" && visible
          ? [...benefits]
          : [];
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => {
        data = data.filter((r) => r[k] === v);
        return q;
      },
      in: (k: string, v: unknown[]) => {
        data = data.filter((r) => v.includes(r[k]));
        return q;
      },
      order: () => q,
      range: async (a: number, b: number) => ({
        data: data.slice(a, b + 1),
        error: snapshotFails ? { message: "snapshot failed" } : null,
      }),
      maybeSingle: async () => ({
        data: data[0] ?? null,
        error: unitFails ? { message: "unit failed" } : null,
      }),
    };
    return q;
  });
  const mutate = vi.fn(
    async (
      args: Record<string, unknown>,
    ): Promise<{
      data: unknown;
      error: { code: string; message: string } | null;
    }> => {
      const id = randomUUID();
      benefits.push({
        id,
        organisation_id: orgId,
        site_unit_id: siteId,
        organisational_unit_id: args.target_organisational_unit_id,
        owner_membership_id: member,
        created_by_membership_id: member,
        created_at: new Date(Date.now() + 1).toISOString(),
        title: args.target_title,
        description: args.target_description ?? null,
        benefit_class: args.target_benefit_class,
        financial_type: args.target_financial_type ?? null,
        non_financial_type: args.target_non_financial_type ?? null,
        category_id: null,
        benefit_number: null,
        status: "draft",
        is_standalone_initiative: args.target_is_standalone_initiative,
      });
      return { data: id, error: null };
    },
  );
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "create_benefit_draft") return mutate(args);
    throw Error(name);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(d),
    userTexts: ["Create a standalone financial Benefit called Reduce scrap"],
  };
  const seed = async (fields: Record<string, unknown> = {}) => {
    await mutate({
      target_title: "Reduce scrap",
      target_organisational_unit_id: siteId,
      target_benefit_class: "financial",
      target_financial_type: "hard_saving",
      target_is_standalone_initiative: true,
    });
    Object.assign(benefits.at(-1)!, fields);
    mutate.mockClear();
  };
  return {
    c,
    unit,
    benefits,
    mutate,
    rpc,
    siteId,
    childId,
    member,
    other,
    seed,
    failSnapshot: () => {
      snapshotFails = true;
    },
    failUnit: () => {
      unitFails = true;
    },
    hide: () => {
      visible = false;
    },
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceStandaloneBenefit(f.c);
  if (!r.ok) throw Error(r.message);
  return r.standaloneBenefitPlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
});
describe("benefit.create_standalone", () => {
  it("strict parser and nullable schema preserve older proposals", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    const partial = proposal({ unit: null, benefit_class: null, title: null });
    expect(parseWorkspaceRecordProposal(partial)).toEqual(partial);
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("standalone_benefit");
    expect(schema.properties.type.enum).toContain("benefit.create_standalone");
    const legacy = {
      type: "action.create",
      suggestion: null,
      unit: null,
      why: "Create",
      action: {
        title: "Inspect",
        description: null,
        due_date: null,
        priority: "normal",
        assignee_membership_id: null,
      },
    };
    expect(
      parseWorkspaceRecordProposal({ ...legacy, standalone_benefit: null }),
    ).toEqual(parseWorkspaceRecordProposal(legacy));
    expect(
      parseWorkspaceRecordProposal({
        ...legacy,
        standalone_benefit: proposal().standalone_benefit,
      }),
    ).toBeUndefined();
  });
  it.each([
    { unit: randomUUID() },
    { title: "<unsafe>" },
    { unit: "x".repeat(161) },
    { title: "x".repeat(201) },
    { title: "" },
    { description: "x".repeat(1001) },
    { description: "bad\ntext" },
    { benefit_class: "unknown" },
    { benefit_type: "quality" },
    { benefit_type: "unknown" },
    { owner: "me" },
  ])("rejects %j", (d) =>
    expect(
      parseWorkspaceRecordProposal({
        ...proposal(),
        standalone_benefit: { ...proposal().standalone_benefit, ...d },
      }),
    ).toBeUndefined(),
  );
  it("asks for missing or invented title", async () => {
    for (const title of [null, "Invented title"]) {
      const f = fixture({ title });
      expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
        questionCard: {
          questions: [
            {
              field_key: "title",
              prompt: "What should the Benefit be called?",
            },
          ],
        },
      });
    }
  });
  it("asks class rather than inferring it from type or invented payload", async () => {
    for (const cls of [null, "financial"] as const) {
      const f = fixture({ benefit_class: cls, benefit_type: "hard_saving" });
      f.c.userTexts = ["Create standalone Benefit called Reduce scrap"];
      expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
        questionCard: {
          questions: [
            {
              field_key: "benefit_class",
              options: [{ value: "financial" }, { value: "non_financial" }],
            },
          ],
        },
      });
    }
  });
  it("does not treat class words in a title as an explicit class choice", async () => {
    const f = fixture({ title: "Financial waste" });
    f.c.userTexts = ["Create standalone benefit called Financial waste"];
    expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "benefit_class" }] },
    });
  });
  it("does not treat generated Question Card text as the title", async () => {
    const f = fixture({ title: "What should the Benefit be called?" });
    f.c.userTexts = [
      "My answers: 1) What should the Benefit be called? → Reduce scrap",
    ];
    expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "title" }] },
    });
  });
  it("accepts class answer from Question Card, ignoring the question's alternative", async () => {
    const f = fixture({ benefit_class: "non_financial" });
    f.c.userTexts = [
      "Create standalone Benefit called Reduce scrap",
      "My answers: 1) Is this Benefit financial or non-financial? → Non-financial",
    ];
    expect(await prepare(f)).toMatchObject({
      benefitClass: "non_financial",
      benefitType: "quality",
    });
  });
  it("defaults financial type, drops invented description, uses site and caller", async () => {
    const f = fixture({
      description: "Invented description",
      unit: " packing ",
    });
    expect(await prepare(f)).toMatchObject({
      siteId: f.siteId,
      unitId: f.siteId,
      ownerId: f.member,
      title: "Reduce scrap",
      description: null,
      benefitClass: "financial",
      benefitType: "hard_saving",
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("uses the supplied description and type", async () => {
    const f = fixture({
      description: "Reduce material losses",
      benefit_type: "cost_avoidance",
    });
    f.c.userTexts.push(
      "Use cost avoidance. Description: Reduce material losses",
    );
    const p = await prepare(f);
    expect(p).toMatchObject({
      description: "Reduce material losses",
      benefitType: "cost_avoidance",
    });
    expect(await applyWorkspaceStandaloneBenefit(f.c, p)).toMatchObject({
      ok: true,
      href: expect.stringContaining("/platform/benefits/"),
    });
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_title: "Reduce scrap",
      target_description: "Reduce material losses",
      target_organisational_unit_id: f.siteId,
      target_benefit_class: "financial",
      target_financial_type: "cost_avoidance",
      target_is_standalone_initiative: true,
    });
  });
  it("creates non-financial draft with no source, category, or owner override", async () => {
    const f = fixture({
      benefit_class: "non_financial",
      benefit_type: "safety",
    });
    f.c.userTexts = [
      "Create standalone non-financial safety Benefit called Reduce scrap",
    ];
    const p = await prepare(f);
    expect(await applyWorkspaceStandaloneBenefit(f.c, p)).toMatchObject({
      ok: true,
    });
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_title: "Reduce scrap",
      target_organisational_unit_id: f.siteId,
      target_benefit_class: "non_financial",
      target_non_financial_type: "safety",
      target_is_standalone_initiative: true,
    });
    expect(await applyWorkspaceStandaloneBenefit(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("accepts type label or asks on unknown type", async () => {
    const f = fixture({
      benefit_type: "Cost Avoidance" as Draft["benefit_type"],
    });
    expect(await prepare(f)).toMatchObject({ benefitType: "cost_avoidance" });
    f.c.proposal = proposal({ benefit_type: "quality" });
    expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "benefit_type" }] },
    });
  });
  it("refuses other unit, inactive or unreadable site, unresolved and All sites", async () => {
    const f = fixture({ unit: "Line 2" });
    expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("selected site"),
    });
    f.c.proposal = proposal();
    f.unit.status = "inactive";
    expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("not active"),
    });
    f.unit.status = "active";
    f.failUnit();
    expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    scope.mockResolvedValue({ unitIds: [] });
    expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("active site could not be verified"),
    });
    expect(
      await prepareWorkspaceStandaloneBenefit({
        ...f.c,
        site: { ...f.c.site, mode: "all", activeSiteId: null },
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("specific site"),
    });
  });
  it("requires entitlement and create permission, and accepts scoped manage or create", async () => {
    const f = fixture();
    entitlement.mockResolvedValue({ ok: false, error: "Upgrade Benefits" });
    expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
      ok: false,
      message: "Upgrade Benefits",
    });
    entitlement.mockResolvedValue({ ok: true });
    permission.mockResolvedValue(false);
    expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    permission.mockResolvedValue(true);
    scoped.mockResolvedValue(false);
    expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    scoped.mockImplementation(
      async (p, id) => p === "benefits.manage" && id === f.siteId,
    );
    expect((await prepareWorkspaceStandaloneBenefit(f.c)).ok).toBe(true);
  });
  it("warns on same-title existing Benefit but allows a new approved one; filters other site and linked", async () => {
    const f = fixture();
    await f.seed();
    await f.seed({ site_unit_id: randomUUID() });
    await f.seed({ is_standalone_initiative: false });
    const r = await prepareWorkspaceStandaloneBenefit(f.c);
    expect(r).toMatchObject({
      ok: true,
      preview: { note: expect.stringContaining("already exists at this site") },
    });
    const p = await prepare(f);
    expect(p.existingBenefitIds).toHaveLength(1);
    expect((await applyWorkspaceStandaloneBenefit(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("pages all 500+ standalone Benefits", async () => {
    const f = fixture();
    await f.seed();
    const b = f.benefits[0]!;
    for (let i = 0; i < 505; i++) f.benefits.push({ ...b, id: randomUUID() });
    expect((await prepare(f)).existingBenefitIds).toHaveLength(506);
  });
  it("refuses failed snapshot at prepare and apply", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.failSnapshot();
    expect(await prepareWorkspaceStandaloneBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining(
        "existing Benefits could not be verified",
      ),
    });
    expect((await applyWorkspaceStandaloneBenefit(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses site becoming inactive or disappearance of existing Benefit", async () => {
    const f = fixture();
    await f.seed();
    const p = await prepare(f);
    f.unit.status = "inactive";
    expect(await applyWorkspaceStandaloneBenefit(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed since"),
    });
    f.unit.status = "active";
    f.benefits.length = 0;
    expect(await applyWorkspaceStandaloneBenefit(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed since"),
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("recovers exact standalone draft after lost response; no duplicate", async () => {
    const f = fixture(),
      p = await prepare(f);
    const orig = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      await orig(args);
      throw Error("lost");
    });
    expect(await applyWorkspaceStandaloneBenefit(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(await applyWorkspaceStandaloneBenefit(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("never resends after unclear error with empty readback", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.mutate.mockRejectedValueOnce(Error("lost"));
    expect((await applyWorkspaceStandaloneBenefit(f.c, p)).ok).toBe(false);
    expect((await applyWorkspaceStandaloneBenefit(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("never resends after readback failure", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.mutate.mockImplementationOnce(async () => {
      f.failSnapshot();
      throw Error("lost");
    });
    expect((await applyWorkspaceStandaloneBenefit(f.c, p)).ok).toBe(false);
    expect((await applyWorkspaceStandaloneBenefit(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each([
    { title: "Other" },
    { status: "submitted" },
    { category_id: randomUUID() },
    { owner_membership_id: randomUUID() },
    { description: "Other" },
  ])("refuses nonmatching new caller benefit %j", async (fields) => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed(fields);
    expect(await applyWorkspaceStandaloneBenefit(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses multiple matching new Benefits", async () => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed();
    await f.seed();
    expect((await applyWorkspaceStandaloneBenefit(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("ignores new Benefits created by another caller", async () => {
    const f = fixture(),
      p = await prepare(f);
    await f.seed({ created_by_membership_id: f.other });
    expect((await applyWorkspaceStandaloneBenefit(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["42501", "permission"],
    ["P0002", "no longer available"],
    ["22023", "check the benefit details"],
  ])("maps %s", async (code, message) => {
    const f = fixture(),
      p = await prepare(f);
    f.mutate.mockResolvedValueOnce({
      data: null,
      error: { code, message: "failed" },
    });
    expect(await applyWorkspaceStandaloneBenefit(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining(message),
    });
  });
  it("known success falls back to overview when readback unavailable", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.hide();
    expect(await applyWorkspaceStandaloneBenefit(f.c, p)).toMatchObject({
      ok: true,
      href: "/platform/benefits",
      warning: expect.stringContaining("could not be verified"),
    });
    expect(await applyWorkspaceStandaloneBenefit(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("binds signed approval and replays receipt", async () => {
    const f = fixture();
    const plan = await prepare(f);
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
    try {
      const binding = {
        proposal: f.c.proposal,
        organisationId: f.c.organisationId,
        membershipId: f.c.membershipId,
        siteMode: "site",
        siteUnitId: f.siteId,
        sessionId: randomUUID(),
        turnId: randomUUID(),
        proposalKey: randomUUID(),
      };
      const token = signWorkspaceApproval(binding, {
        standaloneBenefitPlan: plan,
      })!;
      expect(token).toBeTruthy();
      const args = {
        input: { ...binding, approvalToken: token },
        supabase: f.c.supabase,
        site: f.c.site,
        organisationId: f.c.organisationId,
        membershipId: f.c.membershipId,
      };
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        recordType: "benefit",
      });
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      expect(f.mutate).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
