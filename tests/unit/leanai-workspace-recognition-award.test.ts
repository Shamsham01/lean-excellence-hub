import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceRecognitionDraft,
  type WorkspaceRecognitionProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceRecognitionAward,
  applyWorkspaceRecognitionAward,
} from "@/app/(platform)/platform/leanai/assistant/recognition-award-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { permission, scoped, entitlement, scope, selectors } = vi.hoisted(
  () => ({
    permission: vi.fn(),
    scoped: vi.fn(),
    entitlement: vi.fn(),
    scope: vi.fn(),
    selectors: vi.fn(),
  }),
);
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
vi.mock("@/lib/organisation/selector-options", () => ({
  loadSiteScopedSelectorOptions: selectors,
}));
function proposal(
  overrides: Partial<WorkspaceRecognitionDraft> = {},
): WorkspaceRecognitionProposal {
  return {
    type: "recognition.award",
    suggestion: null,
    action: null,
    unit: null,
    setup: null,
    project: null,
    problem_solving_case: null,
    schedule: null,
    suggestion_review: null,
    why: "Recognise a colleague",
    recognition: {
      recipient: "Adriana",
      recognition_type: null,
      title: "Great changeover support",
      message: "Thanks for staying late.",
      unit: null,
      ...overrides,
    },
  };
}
function fixture(overrides: Partial<WorkspaceRecognitionDraft> = {}) {
  const siteId = randomUUID(),
    orgId = randomUUID(),
    member = randomUUID(),
    unitId = randomUUID(),
    recipientId = randomUUID(),
    typeId = randomUUID(),
    outside = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Packing", code: "PACK" }],
    locked: false,
  };
  const people = [
    {
      id: recipientId,
      name: "Adriana",
      label: "Adriana (Operator · Line 2)",
      placementUnitId: unitId,
    },
    {
      id: randomUUID(),
      name: "Outside",
      label: "Outside (Other site)",
      placementUnitId: outside,
    },
  ];
  const units = [
    { id: siteId, name: "Packing" },
    { id: unitId, name: "Line 2" },
    { id: outside, name: "Other site" },
  ];
  const types = [
    { id: typeId, name: "Kaizen", organisation_id: orgId, status: "active" },
  ];
  const awards: Record<string, unknown>[] = [];
  const recipients: Record<string, unknown>[] = [];
  let lookupFails = false,
    visible = true;
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  selectors.mockImplementation(async () => ({
    context: site,
    people,
    units,
    requiresSiteSelection: false,
  }));
  const from = vi.fn((table: string) => {
    let data: Record<string, unknown>[] =
      table === "recognition_types"
        ? types
        : table === "recognition_awards"
          ? visible
            ? awards
            : []
          : recipients;
    const error =
      lookupFails && table === "recognition_awards"
        ? { message: "could not read" }
        : null;
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => {
        data = data.filter((r) => r[k] === v);
        return q;
      },
      is: (k: string, v: unknown) => {
        data = data.filter((r) => r[k] === v);
        return q;
      },
      gte: (k: string, v: string) => {
        data = data.filter((r) => String(r[k]) >= v);
        return q;
      },
      order: () => q,
      range: async (a: number, b: number) => ({
        data: data.slice(a, b + 1),
        error,
      }),
      limit: async (n: number) => ({ data: data.slice(0, n), error }),
      maybeSingle: async () => ({ data: data[0] ?? null, error }),
    };
    return q;
  });
  const rpc = vi.fn(
    async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<{
      data: unknown;
      error: { code: string; message: string } | null;
    }> => {
      if (name !== "award_recognition") throw Error(name);
      const id = randomUUID();
      awards.push({
        id,
        organisation_id: orgId,
        site_unit_id: siteId,
        awarded_by_membership_id: member,
        recognition_type_id: args.target_recognition_type_id,
        title: args.target_title,
        message: args.target_message,
        organisational_unit_id: args.target_organisational_unit_id,
        visibility: args.target_visibility,
        source_resource_id: null,
        created_at: new Date(Date.now() + 1).toISOString(),
      });
      recipients.push({
        organisation_id: orgId,
        recognition_award_id: id,
        membership_id: (args.target_recipient_membership_ids as string[])[0],
        contribution_summary: null,
      });
      return { data: id, error: null };
    },
  );
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(overrides),
    userTexts: [
      "Recognise Adriana. Title: Great changeover support. Message: Thanks for staying late.",
    ],
  };
  return {
    c,
    siteId,
    unitId,
    recipientId,
    typeId,
    people,
    units,
    types,
    awards,
    recipients,
    rpc,
    failReads: () => {
      lookupFails = true;
    },
    hideAwards: () => {
      visible = false;
    },
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const p = await prepareWorkspaceRecognitionAward(f.c);
  if (!p.ok) throw Error(p.message);
  return p.recognitionAwardPlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
  selectors.mockReset();
});
describe("recognition.award", () => {
  it("parses full and partial proposals strictly with a required nullable schema key", () => {
    for (const p of [
      proposal(),
      proposal({
        recipient: null,
        recognition_type: null,
        title: null,
        message: null,
        unit: null,
      }),
    ])
      expect(parseWorkspaceRecordProposal(p)).toEqual(p);
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("recognition");
    expect(schema.properties.type.enum).toContain("recognition.award");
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
      parseWorkspaceRecordProposal({ ...legacy, recognition: null }),
    ).toEqual(parseWorkspaceRecordProposal(legacy));
    expect(
      parseWorkspaceRecordProposal({
        ...legacy,
        recognition: proposal().recognition,
      }),
    ).toBeUndefined();
  });
  it.each([
    { recipient: randomUUID() },
    { recognition_type: "<id>" },
    { title: "" },
    { message: "bad\ntext" },
    { unit: "x".repeat(121) },
    { message: "x".repeat(501) },
    { recipient: ["A", "B"] },
    { visibility: "organisation" },
    { source_resource_id: randomUUID() },
  ])("rejects invalid fields %j", (d) =>
    expect(
      parseWorkspaceRecordProposal(
        proposal(d as Partial<WorkspaceRecognitionDraft>),
      ),
    ).toBeUndefined(),
  );
  it("resolves one recipient/type and defaults to active site", async () => {
    const f = fixture();
    const r = await prepareWorkspaceRecognitionAward(f.c);
    expect(r).toMatchObject({
      ok: true,
      recognitionAwardPlan: {
        recipientId: f.recipientId,
        typeId: f.typeId,
        unitId: f.siteId,
      },
      preview: { note: expect.stringContaining("recipient is notified") },
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("resolves by full label and explicit unit/type", async () => {
    const f = fixture({
      recipient: "adriana (operator · line 2)",
      unit: "line 2",
      recognition_type: "kaizen",
    });
    expect(await prepare(f)).toMatchObject({
      unitId: f.unitId,
      recipientId: f.recipientId,
      typeId: f.typeId,
    });
  });
  it.each([
    { recipient: null },
    { title: null },
    { message: null },
    { title: "Invented title" },
    { message: "Invented praise" },
  ])("asks for missing or ungrounded user fields %j", async (d) => {
    const f = fixture(d);
    const field =
      d.recipient === null
        ? "recognition_recipient"
        : "title" in d
          ? "recognition_title"
          : "recognition_message";
    expect(await prepareWorkspaceRecognitionAward(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: field }] },
    });
  });
  it("refuses no active types and asks if several or unknown", async () => {
    const f = fixture();
    f.types.push({ ...f.types[0]!, id: randomUUID(), name: "Teamwork" });
    expect(await prepareWorkspaceRecognitionAward(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "recognition_type" }] },
    });
    f.c.proposal = proposal({ recognition_type: "Unknown" });
    expect(await prepareWorkspaceRecognitionAward(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "recognition_type" }] },
    });
    f.types.length = 0;
    expect(await prepareWorkspaceRecognitionAward(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("No active recognition types"),
    });
  });
  it("asks using unique full labels, refuses still ambiguous, other site and multiple colleagues", async () => {
    const f = fixture();
    f.people.push({
      id: randomUUID(),
      name: "Adriana",
      label: "Adriana (Manager · Line 2)",
      placementUnitId: f.unitId,
    });
    expect(await prepareWorkspaceRecognitionAward(f.c)).toMatchObject({
      ok: false,
      questionCard: {
        questions: [
          {
            field_key: "recognition_recipient",
            options: [
              { value: "Adriana (Operator · Line 2)" },
              { value: "Adriana (Manager · Line 2)" },
            ],
          },
        ],
      },
    });
    f.people[2]!.label = f.people[0]!.label;
    expect(await prepareWorkspaceRecognitionAward(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
    for (const target of ["Outside", "Unknown", "Adriana and Sarah"]) {
      f.c.proposal = proposal({ recipient: target });
      expect((await prepareWorkspaceRecognitionAward(f.c)).ok).toBe(false);
    }
  });
  it("asks for a unit when active site not selectable and rejects unknown or other-site unit", async () => {
    const f = fixture();
    f.units.shift();
    expect(await prepareWorkspaceRecognitionAward(f.c)).toMatchObject({
      ok: false,
      questionCard: {
        questions: [
          { field_key: "recognition_unit", options: [{ value: "Line 2" }] },
        ],
      },
    });
    for (const unit of ["Unknown", "Other site"]) {
      f.c.proposal = proposal({ unit });
      expect((await prepareWorkspaceRecognitionAward(f.c)).ok).toBe(false);
    }
  });
  it("refuses All sites, entitlement, grant or unit permission", async () => {
    const f = fixture();
    expect(
      (
        await prepareWorkspaceRecognitionAward({
          ...f.c,
          site: {
            mode: "all",
            sites: f.c.site.sites,
            locked: false,
          } as ActiveSiteContext,
        })
      ).ok,
    ).toBe(false);
    entitlement.mockResolvedValueOnce({ ok: false, error: "Upgrade" });
    expect(await prepareWorkspaceRecognitionAward(f.c)).toMatchObject({
      ok: false,
      message: "Upgrade",
    });
    permission.mockResolvedValueOnce(false);
    expect(await prepareWorkspaceRecognitionAward(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    scoped.mockResolvedValue(false);
    expect(await prepareWorkspaceRecognitionAward(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
  });
  it("calls one product RPC with the exact unit-visibility arguments and readback link", async () => {
    const f = fixture();
    const p = await prepare(f);
    const s = await applyWorkspaceRecognitionAward(f.c, p);
    expect(s).toMatchObject({
      ok: true,
      href: "/platform/recognition/" + f.awards[0]!.id,
    });
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith("award_recognition", {
      target_recognition_type_id: f.typeId,
      target_title: p.title,
      target_message: p.message,
      target_organisational_unit_id: f.siteId,
      target_visibility: "unit",
      target_recipient_membership_ids: [f.recipientId],
    });
    expect(await applyWorkspaceRecognitionAward(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it.each(["person", "type", "unit"])(
    "revalidates %s availability before apply",
    async (which) => {
      const f = fixture();
      const p = await prepare(f);
      if (which === "person") f.people.shift();
      if (which === "type") f.types.length = 0;
      if (which === "unit") f.units.shift();
      expect((await applyWorkspaceRecognitionAward(f.c, p)).ok).toBe(false);
      expect(f.rpc).not.toHaveBeenCalled();
    },
  );
  it("recovers a lost response without a second write", async () => {
    const f = fixture();
    const p = await prepare(f);
    const original = f.rpc.getMockImplementation()!;
    f.rpc.mockImplementationOnce(async (name, args) => {
      await original(name, args);
      throw Error("lost response");
    });
    expect(await applyWorkspaceRecognitionAward(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(await applyWorkspaceRecognitionAward(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it("fails closed on lookup failure", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.failReads();
    expect(await applyWorkspaceRecognitionAward(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("refuses ambiguous matching awards without another write", async () => {
    const f = fixture();
    const p = await prepare(f);
    const args = {
      target_recognition_type_id: f.typeId,
      target_title: p.title,
      target_message: p.message,
      target_organisational_unit_id: f.siteId,
      target_visibility: "unit",
      target_recipient_membership_ids: [f.recipientId],
    };
    await f.rpc("award_recognition", args);
    await f.rpc("award_recognition", args);
    f.rpc.mockClear();
    expect(await applyWorkspaceRecognitionAward(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("fails closed when readback fails after dispatch", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.rpc.mockImplementationOnce(async () => {
      f.failReads();
      throw Error("lost");
    });
    expect(await applyWorkspaceRecognitionAward(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    expect((await applyWorkspaceRecognitionAward(f.c, p)).ok).toBe(false);
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it("does not retry an unverified transport failure", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.rpc.mockRejectedValueOnce(Error("lost"));
    expect((await applyWorkspaceRecognitionAward(f.c, p)).ok).toBe(false);
    expect((await applyWorkspaceRecognitionAward(f.c, p)).ok).toBe(false);
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["42501", "permission"],
    ["P0002", "no longer available"],
    ["22023", "not valid"],
    ["23514", "not valid"],
  ])("maps RPC error %s", async (code, message) => {
    const f = fixture();
    const p = await prepare(f);
    f.rpc.mockResolvedValueOnce({
      data: null,
      error: { code, message: "rejected" },
    });
    expect(await applyWorkspaceRecognitionAward(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining(message),
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it("uses the recognition overview when the detail is unreadable and replays the result", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.hideAwards();
    expect(await applyWorkspaceRecognitionAward(f.c, p)).toMatchObject({
      ok: true,
      href: "/platform/recognition",
    });
    expect(await applyWorkspaceRecognitionAward(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it("signs recognition purpose and replays double approval", async () => {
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
        recognitionAwardPlan: plan,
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
        recordType: "recognition",
        href: "/platform/recognition/" + f.awards[0]!.id,
      });
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      expect(f.rpc).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
