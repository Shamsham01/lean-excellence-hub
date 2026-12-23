import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceProjectBenefitProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceProjectBenefit,
  applyWorkspaceProjectBenefit,
} from "@/app/(platform)/platform/leanai/assistant/project-benefit-plan";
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
type Draft = WorkspaceProjectBenefitProposal["project_benefit"];
function proposal(d: Partial<Draft> = {}): WorkspaceProjectBenefitProposal {
  return {
    type: "project.create_benefit",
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
    project_benefit: {
      target: "PROJ-2026-0007",
      benefit_class: "financial",
      benefit_type: null,
      title: null,
      description: null,
      ...d,
    },
    why: "Create linked Benefit",
  };
}
function fixture(d: Partial<Draft> = {}) {
  const siteId = randomUUID(),
    orgId = randomUUID(),
    member = randomUUID(),
    creator = randomUUID(),
    id = randomUUID(),
    unitId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Packing", code: "PACK" }],
    locked: false,
  };
  const row = {
    id,
    organisation_id: orgId,
    site_unit_id: siteId,
    unit_id: unitId,
    created_by_membership_id: creator,
    project_number: "PROJ-2026-0007",
    title: "Guard retrofit",
    status: "draft",
    updated_at: "2026-12-20T10:00:00Z",
    problem_statement: "Missing guard",
    objective: "Fit guard",
    expected_impact_summary: "Reduce failures",
  };
  const records = [row],
    benefits: Record<string, unknown>[] = [],
    links: Record<string, unknown>[] = [];
  let detailFails = false,
    snapshotFails = false,
    visible = true;
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    let data: Record<string, unknown>[] =
      table === "ci_projects"
        ? [...records]
        : table === "organisation_units"
          ? [{ id: unitId, organisation_id: orgId, name: "Line 2" }]
          : table === "improvement_benefits"
            ? visible
              ? [...benefits]
              : []
            : table === "benefit_source_links"
              ? visible
                ? [...links]
                : []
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
        error:
          table === "benefit_source_links" && snapshotFails
            ? { message: "snapshot failed" }
            : null,
      }),
      maybeSingle: async () => ({ data: data[0] ?? null, error: null }),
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
      const bid = randomUUID();
      const b = {
        id: bid,
        organisation_id: orgId,
        site_unit_id: siteId,
        organisational_unit_id: unitId,
        owner_membership_id: creator,
        created_by_membership_id: member,
        created_at: new Date(Date.now() + 1).toISOString(),
        title: args.target_title,
        description:
          args.target_description ??
          "Problem: Missing guard\n\nObjective: Fit guard\n\nExpected impact: Reduce failures",
        benefit_class: args.target_benefit_class,
        financial_type: args.target_financial_type ?? null,
        non_financial_type: args.target_non_financial_type ?? null,
        category_id: null,
        benefit_number: null,
        status: "draft",
      };
      benefits.push(b);
      links.push({
        id: randomUUID(),
        organisation_id: orgId,
        source_resource_id: id,
        benefit_id: bid,
        relationship_role: "primary",
        improvement_benefits: { id: bid, title: b.title, status: b.status },
      });
      return { data: bid, error: null };
    },
  );
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "get_project_benefits")
      return detailFails
        ? { data: null, error: { code: "XX000", message: "failed" } }
        : {
            data: {
              items: visible
                ? links.map((l) => ({
                    ...(l.improvement_benefits as object),
                    relationship_role: l.relationship_role,
                  }))
                : [],
            },
            error: null,
          };
    if (name === "create_benefit_from_ci_project") return mutate(args);
    throw Error(name);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(d),
    userTexts: ["Create a financial Benefit for PROJ-2026-0007"],
  };
  return {
    c,
    row,
    records,
    benefits,
    links,
    mutate,
    rpc,
    id,
    siteId,
    unitId,
    creator,
    failDetail: () => {
      detailFails = true;
    },
    failSnapshot: () => {
      snapshotFails = true;
    },
    hide: () => {
      visible = false;
    },
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceProjectBenefit(f.c);
  if (!r.ok) throw Error(r.message);
  return r.projectBenefitPlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
});
describe("project.create_benefit", () => {
  it("strict parser and nullable schema preserve older proposals", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    const partial = proposal({ target: null, benefit_class: null });
    expect(parseWorkspaceRecordProposal(partial)).toEqual(partial);
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("project_benefit");
    expect(schema.properties.type.enum).toContain("project.create_benefit");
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
      parseWorkspaceRecordProposal({ ...legacy, project_benefit: null }),
    ).toEqual(parseWorkspaceRecordProposal(legacy));
    expect(
      parseWorkspaceRecordProposal({
        ...legacy,
        project_benefit: proposal().project_benefit,
      }),
    ).toBeUndefined();
  });
  it.each([
    { target: randomUUID() },
    { target: "<id>" },
    { target: "x".repeat(161) },
    { title: "x".repeat(201) },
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
        project_benefit: { ...proposal().project_benefit, ...d },
      }),
    ).toBeUndefined(),
  );
  it.each([
    "draft",
    "submitted",
    "approved",
    "active",
    "on_hold",
    "completed",
    "cancelled",
  ])("allows status %s", async (status) => {
    const f = fixture();
    f.row.status = status;
    const p = await prepare(f);
    expect(p).toMatchObject({
      projectId: f.id,
      unitId: f.unitId,
      ownerId: f.creator,
      benefitClass: "financial",
      benefitType: "hard_saving",
      title: "PROJ-2026-0007 benefit",
      description:
        "Problem: Missing guard\n\nObjective: Fit guard\n\nExpected impact: Reduce failures",
      status,
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each([
    "proj-2026-0007",
    "guard  retrofit",
    "PROJ-2026-0007 · Guard retrofit",
  ])("resolves %s", async (target) => {
    const f = fixture({ target });
    expect(await prepare(f)).toMatchObject({ projectId: f.id });
  });
  it("asks target, disambiguates title, refuses duplicate reference", async () => {
    const f = fixture({ target: null });
    expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            field_key: "project_reference",
            options: [{ value: "PROJ-2026-0007" }],
          },
        ],
      },
    });
    f.records.push({
      ...f.row,
      id: randomUUID(),
      project_number: "PROJ-2026-0008",
    });
    f.c.proposal = proposal({ target: "Guard retrofit" });
    expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            options: expect.arrayContaining([
              {
                value: "PROJ-2026-0008",
                label: "PROJ-2026-0008 · Guard retrofit",
              },
            ]),
          },
        ],
      },
    });
    f.records[1]!.project_number = f.row.project_number;
    expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
  });
  it("requires explicit class even with type, chooses correct default and accepts label", async () => {
    const f = fixture({ benefit_class: null, benefit_type: "safety" });
    expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            field_key: "benefit_class",
            options: [
              { label: "Financial", value: "financial" },
              { label: "Non-financial", value: "non_financial" },
            ],
          },
        ],
      },
    });
    f.c.proposal = proposal({ benefit_class: "non_financial" });
    expect(await prepare(f)).toMatchObject({ benefitType: "quality" });
    f.c.proposal = proposal({
      benefit_type: "Cost Avoidance" as Draft["benefit_type"],
    });
    expect(await prepare(f)).toMatchObject({ benefitType: "cost_avoidance" });
    f.c.proposal = proposal({ benefit_type: "quality" });
    expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            field_key: "benefit_type",
            options: expect.arrayContaining([
              { label: "Hard Saving", value: "hard_saving" },
            ]),
          },
        ],
      },
    });
  });
  it("refuses unknown, another site and multiple references", async () => {
    const f = fixture({ target: "Unknown" });
    expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
    f.c.proposal = proposal();
    f.row.site_unit_id = randomUUID();
    expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
    f.row.site_unit_id = f.siteId;
    f.c.userTexts = ["Create Benefits for PROJ-2026-0007 and PROJ-2026-0008"];
    expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("one CI Project"),
    });
  });
  it("requires site, both entitlements, grant and jurisdiction permission", async () => {
    const f = fixture();
    expect(
      await prepareWorkspaceProjectBenefit({
        ...f.c,
        site: { ...f.c.site, mode: "all", activeSiteId: null },
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("specific site"),
    });
    for (const mod of ["benefits", "projects"]) {
      entitlement.mockImplementation(async (m) =>
        m === mod ? { ok: false, error: "Upgrade" } : { ok: true },
      );
      expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
        ok: false,
        message: "Upgrade",
      });
    }
    entitlement.mockResolvedValue({ ok: true });
    permission.mockResolvedValue(false);
    expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    permission.mockResolvedValue(true);
    scoped.mockResolvedValue(false);
    expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    scoped.mockResolvedValue(true);
    f.row.unit_id = randomUUID();
    expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("outside this site"),
    });
  });
  it("allows existing linked Benefits, lists them in preview, creates another with new approval", async () => {
    const f = fixture();
    await f.mutate({
      target_title: "Previous",
      target_benefit_class: "financial",
      target_financial_type: "hard_saving",
    });
    const r = await prepareWorkspaceProjectBenefit(f.c);
    expect(r).toMatchObject({
      ok: true,
      preview: { note: expect.stringContaining("Previous (Draft)") },
    });
    const p = await prepare(f);
    expect(p.linkedBenefitIds).toHaveLength(1);
    f.mutate.mockClear();
    const applied = await applyWorkspaceProjectBenefit(f.c, p);
    expect(applied).toMatchObject({
      ok: true,
      href: expect.stringContaining("/platform/benefits/"),
    });
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_project_id: f.id,
      target_benefit_class: "financial",
      target_title: "PROJ-2026-0007 benefit",
      target_financial_type: "hard_saving",
    });
    expect(f.benefits).toHaveLength(2);
    expect(f.row.status).toBe("draft");
    expect(await applyWorkspaceProjectBenefit(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("sends only selected non-financial type and explicit description", async () => {
    const f = fixture({
      benefit_class: "non_financial",
      benefit_type: "safety",
      title: "Guard benefit",
      description: "Safer guarding",
    });
    const p = await prepare(f);
    expect(await applyWorkspaceProjectBenefit(f.c, p)).toMatchObject({
      ok: true,
    });
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_project_id: f.id,
      target_benefit_class: "non_financial",
      target_title: "Guard benefit",
      target_description: "Safer guarding",
      target_non_financial_type: "safety",
    });
  });
  it.each(["detail", "snapshot"])(
    "fails closed on %s read failure",
    async (which) => {
      const f = fixture();
      if (which === "detail") f.failDetail();
      else f.failSnapshot();
      expect(await prepareWorkspaceProjectBenefit(f.c)).toMatchObject({
        ok: false,
        message: expect.stringContaining("verified safely"),
      });
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(["status", "updated_at"])("refuses stale %s", async (field) => {
    const f = fixture();
    const p = await prepare(f);
    if (field === "status") f.row.status = "active";
    else f.row.updated_at = "changed";
    expect(await applyWorkspaceProjectBenefit(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed since"),
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("recovers lost response exactly once through new primary link", async () => {
    const f = fixture();
    const p = await prepare(f);
    const orig = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      await orig(args);
      throw Error("lost");
    });
    expect(await applyWorkspaceProjectBenefit(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(await applyWorkspaceProjectBenefit(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("never retries when readback fails after uncertain write", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.mutate.mockImplementationOnce(async () => {
      f.failSnapshot();
      throw Error("lost");
    });
    expect(await applyWorkspaceProjectBenefit(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    expect((await applyWorkspaceProjectBenefit(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("refuses an unrelated new link without writing", async () => {
    const f = fixture();
    const p = await prepare(f);
    await f.mutate({
      target_title: "Other",
      target_benefit_class: "financial",
      target_financial_type: "hard_saving",
    });
    f.mutate.mockClear();
    expect(await applyWorkspaceProjectBenefit(f.c, p)).toMatchObject({
      ok: false,
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each([
    ["42501", "permission"],
    ["P0002", "no longer available"],
    ["22023", "check the benefit details"],
  ])("maps %s", async (code, message) => {
    const f = fixture();
    const p = await prepare(f);
    f.mutate.mockResolvedValueOnce({
      data: null,
      error: { code, message: "failed" },
    });
    expect(await applyWorkspaceProjectBenefit(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining(message),
    });
  });
  it("returns overview on known success if unreadable", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.hide();
    expect(await applyWorkspaceProjectBenefit(f.c, p)).toMatchObject({
      ok: true,
      href: "/platform/benefits",
    });
    expect(await applyWorkspaceProjectBenefit(f.c, p)).toMatchObject({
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
        projectBenefitPlan: plan,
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
