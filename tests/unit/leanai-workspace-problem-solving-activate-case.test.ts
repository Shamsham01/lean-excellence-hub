import { REQUEST_COURTESY_PHRASES } from "@/app/(platform)/platform/leanai/assistant/strict-name-match";
import {
  nameVariants,
  nameModes,
  nameMessages,
  cancelPhrases,
  cancelModes,
  cancelMessages,
  expectUniqueReportCard,
} from "../fixtures/leanai-name-review-matrix";
import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceCaseActivationProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceCaseActivation,
  applyWorkspaceCaseActivation,
} from "@/app/(platform)/platform/leanai/assistant/case-activation-plan";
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
type Draft = WorkspaceCaseActivationProposal["case_activation"];
function proposal(d: Partial<Draft> = {}): WorkspaceCaseActivationProposal {
  return {
    type: "problem_solving.activate_case",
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
    standalone_benefit: null,
    containment: null,
    current_condition_item: null,
    hypothesis: null,
    countermeasure: null,
    case_activation: {
      target: "PS-0007",
      method: "A3",
      ...d,
    },
    why: "Activate case",
  };
}

function fixture(d: Partial<Draft> = {}) {
  const siteId = randomUUID(),
    orgId = randomUUID(),
    member = randomUUID(),
    unitId = randomUUID(),
    caseId = randomUUID(),
    methodId = randomUUID(),
    versionId = randomUUID(),
    stageId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Packing", code: "PACK" }],
    locked: false,
  };
  const row = {
    id: caseId,
    organisation_id: orgId,
    site_unit_id: siteId,
    organisation_unit_id: unitId,
    owner_membership_id: member,
    case_number: "PS-0007",
    title: "Leaking filler",
    status: "draft",
    updated_at: "2026-12-21T10:00:00Z",
    method_version_id: null as string | null,
    current_method_stage_id: null as string | null,
    activated_at: null as string | null,
  };
  const method = {
    id: methodId,
    organisation_id: orgId,
    name: "A3",
    code: "A3",
    builtin_code: null,
  };
  const version = {
    id: versionId,
    organisation_id: orgId,
    method_id: methodId,
    status: "published",
    version_number: 1,
  };
  const stage = {
    id: stageId,
    organisation_id: orgId,
    method_version_id: versionId,
    title: "Define",
    display_order: 1,
  };
  const history: Record<string, unknown>[] = [];
  const rows: Record<string, Record<string, unknown>[]> = {
    problem_solving_cases: [row],
    problem_solving_methods: [method],
    problem_solving_method_versions: [version],
    problem_solving_method_stages: [stage],
    problem_solving_status_history: history,
  };
  let failTable = "";
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    let data = [...(rows[table] ?? [])];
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
      order: (key: string, options?: { ascending: boolean }) => {
        data.sort(
          (a, b) =>
            String(a[key]).localeCompare(String(b[key])) *
            (options?.ascending === false ? -1 : 1),
        );
        return q;
      },
      limit: (n: number) => {
        data = data.slice(0, n);
        return q;
      },
      range: async (a: number, b: number) => ({
        data: data.slice(a, b + 1),
        error: table === failTable ? { message: "failed" } : null,
      }),
      maybeSingle: async () => ({
        data: data[0] ?? null,
        error: table === failTable ? { message: "failed" } : null,
      }),
    };
    return q;
  });
  type MutationResult = {
    data: boolean | null;
    error: { code: string; message: string } | null;
  };
  const mutate = vi.fn(async (): Promise<MutationResult> => {
    const now = new Date(Date.now() + 1).toISOString();
    Object.assign(row, {
      status: "active",
      method_version_id: versionId,
      current_method_stage_id: stageId,
      activated_at: now,
      updated_at: now,
    });
    history.push({
      id: randomUUID(),
      organisation_id: orgId,
      case_id: caseId,
      from_status: "draft",
      to_status: "active",
      changed_by_membership_id: member,
      changed_at: now,
    });
    return { data: true, error: null };
  });
  const rpc = vi.fn(async (name: string) => {
    if (name === "activate_problem_solving_case") return mutate();
    throw Error(name);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(d),
    userTexts: ["Activate PS-0007 with A3"],
  };
  return {
    c,
    row,
    method,
    version,
    stage,
    history,
    rows,
    mutate,
    rpc,
    siteId,
    orgId,
    member,
    unitId,
    caseId,
    methodId,
    versionId,
    stageId,
    fail: (table: string) => {
      failTable = table;
    },
  };
}
async function plan(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceCaseActivation(f.c);
  if (!r.ok) throw Error(r.message);
  return r.caseActivationPlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
});
describe("problem_solving.activate_case", () => {
  it("strict payload and schema", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    expect(
      parseWorkspaceRecordProposal(proposal({ target: null, method: null })),
    ).toEqual(proposal({ target: null, method: null }));
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("case_activation");
    expect(schema.properties.type.enum).toContain(
      "problem_solving.activate_case",
    );
    const old = {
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
      parseWorkspaceRecordProposal({ ...old, case_activation: null }),
    ).toEqual(parseWorkspaceRecordProposal(old));
    expect(
      parseWorkspaceRecordProposal({
        ...old,
        case_activation: proposal().case_activation,
      }),
    ).toBeUndefined();
  });
  it.each([
    { target: randomUUID() },
    { method: randomUUID() },
    { target: "x".repeat(161) },
    { method: "<A3>" },
    { method: "A3\n" },
    { other: "x" },
  ])("rejects invalid %j", (d) =>
    expect(
      parseWorkspaceRecordProposal({
        ...proposal(),
        case_activation: { ...proposal().case_activation, ...d },
      }),
    ).toBeUndefined(),
  );
  it("uses owner and published method's first stage", async () => {
    const f = fixture();
    scoped.mockResolvedValue(false);
    const p = await plan(f);
    expect(p).toMatchObject({
      caseId: f.caseId,
      methodId: f.methodId,
      methodVersionId: f.versionId,
      firstStageId: f.stageId,
      firstStageTitle: "Define",
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("honors a non-draft pinned version, including archived", async () => {
    const f = fixture();
    f.row.method_version_id = f.versionId;
    f.version.status = "archived";
    expect(await plan(f)).toMatchObject({ pinnedVersionId: f.versionId });
  });
  it("refuses draft pinned version", async () => {
    const f = fixture();
    f.row.method_version_id = f.versionId;
    f.version.status = "draft";
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("not published"),
    });
  });
  it("refuses mismatched pinned method", async () => {
    const f = fixture({ method: "DMAIC" });
    f.row.method_version_id = f.versionId;
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("pinned"),
    });
  });
  it.each(["active", "closed", "cancelled"])("refuses %s", async (status) => {
    const f = fixture();
    f.row.status = status;
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("draft"),
    });
  });
  it("requires site", async () => {
    const f = fixture();
    scope.mockResolvedValue({ unitIds: [] });
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      ok: false,
    });
  });
  it("requires entitlement", async () => {
    const f = fixture();
    entitlement.mockResolvedValue({
      ok: false,
      error: "Problem solving is on Professional",
    });
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      ok: false,
      message: "Problem solving is on Professional",
    });
  });
  it("requires owner or scoped manage", async () => {
    const f = fixture();
    f.row.owner_membership_id = randomUUID();
    scoped.mockResolvedValue(false);
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    scoped.mockImplementation(
      async (p, u) => p === "problem_solving.manage" && u === f.unitId,
    );
    expect((await plan(f)).caseId).toBe(f.caseId);
  });
  it("refuses out-of-site unit", async () => {
    const f = fixture();
    f.row.organisation_unit_id = randomUUID();
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      ok: false,
    });
  });
  it("asks for missing case or method", async () => {
    const f = fixture({ target: null });
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "case_reference" }] },
    });
    f.c.proposal = proposal({ method: null });
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            field_key: "case_activation_method",
            options: [{ label: "A3", value: "A3" }],
          },
        ],
      },
    });
  });
  it("does not accept prompt text as method", async () => {
    const f = fixture();
    f.c.userTexts = ["Activate PS-0007", "My answers: 1) A3 → Other"];
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "case_activation_method" }] },
    });
  });
  it("refuses several case numbers", async () => {
    const f = fixture();
    f.c.userTexts = ["Activate PS-0007 and PS-0008 with A3"];
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("one Problem Solving case"),
    });
  });
  it("refuses or asks for ambiguous case titles", async () => {
    const f = fixture({ target: "Leaking filler" });
    f.c.userTexts = ["Activate Leaking filler with A3"];
    f.rows.problem_solving_cases!.push({
      ...f.row,
      id: randomUUID(),
      case_number: "PS-0008",
    });
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            field_key: "case_reference",
            options: expect.arrayContaining([
              { label: expect.any(String), value: "PS-0007" },
              { label: expect.any(String), value: "PS-0008" },
            ]),
          },
        ],
      },
    });
  });
  it("asks for ambiguity between methods with distinct codes", async () => {
    const f = fixture();
    const otherId = randomUUID();
    f.method.code = "A3-A";
    f.rows.problem_solving_methods!.push({
      ...f.method,
      id: otherId,
      code: "A3-B",
    });
    f.rows.problem_solving_method_versions!.push({
      ...f.version,
      id: randomUUID(),
      method_id: otherId,
    });
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "case_activation_method" }] },
    });
  });
  it("does not expose raw IDs in the preview", async () => {
    const f = fixture();
    const rawId = randomUUID();
    f.row.title += " " + rawId;
    f.stage.title += " " + rawId;
    const prepared = await prepareWorkspaceCaseActivation(f.c);
    expect(prepared.ok).toBe(true);
    if (prepared.ok)
      expect(JSON.stringify(prepared.preview)).not.toContain(rawId);
  });
  it("refuses a coincidental activation by another member", async () => {
    const f = fixture();
    const p = await plan(f);
    await f.mutate();
    f.history[0]!.changed_by_membership_id = randomUUID();
    expect(await applyWorkspaceCaseActivation(f.c, p)).toMatchObject({
      ok: false,
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("recovers a lost response after the boolean RPC commits", async () => {
    const f = fixture();
    const p = await plan(f);
    const original = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async () => {
      await original();
      throw Error("transport");
    });
    expect(await applyWorkspaceCaseActivation(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it("refuses missing stages", async () => {
    const f = fixture();
    f.rows.problem_solving_method_stages = [];
    expect(await prepareWorkspaceCaseActivation(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("starting stage"),
    });
  });
  it("uses exact boolean RPC and only once", async () => {
    const f = fixture();
    const p = await plan(f);
    expect(await applyWorkspaceCaseActivation(f.c, p)).toMatchObject({
      ok: true,
      id: f.caseId,
      label: "A3 · Define",
    });
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith(
      "activate_problem_solving_case",
      { target_case_id: f.caseId, target_method_id: f.methodId },
    );
    expect(await applyWorkspaceCaseActivation(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it("recovers lost response from case and caller history", async () => {
    const f = fixture();
    const p = await plan(f);
    await f.mutate();
    f.mutate.mockClear();
    expect(await applyWorkspaceCaseActivation(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("refuses stale case or changed pinned version", async () => {
    const f = fixture();
    const p = await plan(f);
    f.row.updated_at = "2026-12-22T10:00:00Z";
    expect(await applyWorkspaceCaseActivation(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed"),
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("refuses newer published version", async () => {
    const f = fixture();
    const p = await plan(f);
    f.rows.problem_solving_method_versions!.push({
      ...f.version,
      id: randomUUID(),
      version_number: 2,
    });
    expect(await applyWorkspaceCaseActivation(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed"),
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("does not retry uncertainty", async () => {
    const f = fixture();
    const p = await plan(f);
    f.mutate.mockRejectedValueOnce(Error("transport"));
    expect(await applyWorkspaceCaseActivation(f.c, p)).toMatchObject({
      ok: false,
    });
    expect(await applyWorkspaceCaseActivation(f.c, p)).toMatchObject({
      ok: false,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["42501", "permission"],
    ["P0002", "published version"],
    ["22023", "pinned"],
    ["55000", "draft"],
  ])("maps %s", async (code, message) => {
    const f = fixture();
    const p = await plan(f);
    f.mutate.mockResolvedValueOnce({
      data: null,
      error: { code, message: "db" },
    });
    expect(await applyWorkspaceCaseActivation(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining(message),
    });
  });
  it("signed receipt replay", async () => {
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
    try {
      const f = fixture();
      const p = await plan(f);
      const binding = {
        proposal: f.c.proposal,
        turnId: randomUUID(),
        sessionId: randomUUID(),
        proposalKey: randomUUID(),
        organisationId: f.orgId,
        membershipId: f.member,
        siteUnitId: f.siteId,
        siteMode: "site" as const,
      };
      const token = signWorkspaceApproval(binding, { caseActivationPlan: p });
      expect(token).toBeTruthy();
      const input = { ...binding, approvalToken: token! };
      const context = {
        supabase: f.c.supabase,
        site: f.c.site,
        organisationId: f.orgId,
        membershipId: f.member,
      };
      expect(
        await applyValidatedWorkspaceProposal({ ...context, input }),
      ).toMatchObject({
        ok: true,
        recordType: "problem_solving_case_activation",
      });
      expect(
        await applyValidatedWorkspaceProposal({ ...context, input }),
      ).toMatchObject({ ok: true, alreadyCreated: true });
      expect(f.rpc).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("required strict case activation name and withdrawal matrix", () => {
  it.each(["PS-0007", "Leaking filler"])(
    "resolves full case slots only: %s",
    async (target) => {
      const variants = [
        ...nameVariants(target),
        ...["0", "-B"].map((suffix) => ({ value: target + suffix, ok: false })),
        { value: "North " + target, ok: false },
      ];
      for (const variant of variants)
        for (const mode of nameModes) {
          const f = fixture({ target });
          const request = f.c.userTexts[0]!.replace("PS-0007", target);
          f.c.userTexts = nameMessages(
            request,
            target,
            variant.value,
            mode,
            "Which Problem Solving case?",
          );
          const r = await prepareWorkspaceCaseActivation(f.c);
          expect(r.ok, JSON.stringify({ mode, variant, result: r })).toBe(
            variant.ok,
          );
          expectUniqueReportCard(r);
          expect(f.mutate).not.toHaveBeenCalled();
        }
      const f = fixture({ target });
      f.c.userTexts = [
        "Use " + target,
        ...f.c.userTexts.map((text) => text.replace("PS-0007", target)),
      ];
      expect((await prepareWorkspaceCaseActivation(f.c)).ok).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    },
    60000,
  );
  it("accepts the displayed case label, including a shortened card label", async () => {
    for (const title of [
      "Leaking filler",
      "Leaking filler " + "diagnostic detail ".repeat(14),
    ]) {
      const displayed = ("PS-0007 · " + title).slice(0, 160).trim();
      const f = fixture({ target: displayed });
      f.row.title = title;
      const request = f.c.userTexts[0]!.replace("PS-0007", "");
      f.c.userTexts = [
        request,
        "My answers: 1) Which Problem Solving case? → " + displayed,
      ];
      expect((await prepareWorkspaceCaseActivation(f.c)).ok, title).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
  });
  it("does not fall back to an earlier known case after an invalid explicit reply", async () => {
    for (const target of ["PS-0007", "Leaking filler"]) {
      for (const reply of [
        "My answers: 1) Which Problem Solving case should I use? → " +
          target +
          " Phase Two",
        "Use " + target + " Phase Two",
      ]) {
        const f = fixture({ target });
        f.c.userTexts = [f.c.userTexts[0]!.replace("PS-0007", target), reply];
        const r = await prepareWorkspaceCaseActivation(f.c);
        expect(r.ok, reply).toBe(false);
        expectUniqueReportCard(r);
        expect(f.mutate).not.toHaveBeenCalled();
      }
    }
  });
  it("keeps a withdrawal until the user requests the operation again", async () => {
    const f = fixture();
    const request = f.c.userTexts[0]!;
    f.c.userTexts = [
      request,
      "Scratch that",
      "My answers: 1) Which Problem Solving case? → PS-0007",
    ];
    expect(await prepareWorkspaceCaseActivation(f.c)).toEqual({
      ok: false,
      message: "OK, I won't make that change.",
    });
    f.c.userTexts.push(request);
    expect((await prepareWorkspaceCaseActivation(f.c)).ok).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("cancels every withdrawal in all three modes", async () => {
    for (const phrase of cancelPhrases)
      for (const mode of cancelModes) {
        const f = fixture();
        f.c.userTexts = cancelMessages(f.c.userTexts[0]!, phrase, mode);
        const r = await prepareWorkspaceCaseActivation(f.c);
        expect(r, JSON.stringify({ phrase, mode })).toMatchObject({
          ok: false,
          message: "OK, I won't make that change.",
        });
        expect(r).not.toHaveProperty("questionCard");
        expect(f.mutate).not.toHaveBeenCalled();
      }
  }, 60000);
  it("checks every complete method name slot", async () => {
    for (const variant of nameVariants("A3"))
      for (const mode of nameModes) {
        const f = fixture();
        f.c.userTexts = nameMessages(
          f.c.userTexts[0]!,
          "A3",
          variant.value,
          mode,
          "Which Problem Solving method?",
        );
        const r = await prepareWorkspaceCaseActivation(f.c);
        expect(r.ok, JSON.stringify({ mode, variant, result: r })).toBe(
          variant.ok,
        );
        expectUniqueReportCard(r);
        expect(f.mutate).not.toHaveBeenCalled();
      }
  }, 60000);
});

describe("review natural requests and later corrections", () => {
  it("preserves natural polite request and exact case variants", async () => {
    const f = fixture();
    const request = f.c.userTexts[0]!;
    const namedCase = String(f.row.title);
    for (const message of [
      "Could you " + request[0]!.toLowerCase() + request.slice(1) + "?",
      request + ". Thanks",
      request + " please",
      request + ", thank you",
      request.replace("PS-0007", namedCase + " (PS-0007)"),
      ...["case number ", "case #", "problem solving case "].map((prefix) =>
        request.replace("PS-0007", prefix + "PS-0007"),
      ),
      request + ". Please proceed",
      request + ", Go ahead",
      request + " pls",
      request + "!",
      "Please, " + request,
      "Kindly " + request,
      ...REQUEST_COURTESY_PHRASES.flatMap((courtesy) =>
        [" ", ", ", ". ", "! ", "\n"].flatMap((separator) => [
          request + separator + courtesy,
          courtesy + separator + request,
        ]),
      ),
    ]) {
      f.c.userTexts = [message];
      const result = await prepareWorkspaceCaseActivation(f.c);
      expect(result.ok, JSON.stringify({ message, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    for (const earlier of ["target: PS-0007", "The case is PS-0007"]) {
      f.c.userTexts = [
        earlier,
        request.replace("PS-0007", "the selected case"),
      ];
      const result = await prepareWorkspaceCaseActivation(f.c);
      expect(result.ok, JSON.stringify({ earlier, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    f.c.userTexts = [request.replace("PS-0007", namedCase + " (PS-0008)")];
    expect((await prepareWorkspaceCaseActivation(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  }, 60000);

  it("honours later case corrections without falling back", async () => {
    const f = fixture();
    const request = f.c.userTexts[0]!;
    f.rows.problem_solving_cases!.push({
      ...f.row,
      id: randomUUID(),
      case_number: "PS-0008",
      title: "Different filler",
    });
    for (const correction of [
      ...[
        "No, use",
        "Actually",
        "Make it",
        "Sorry",
        "Instead",
        "Rather",
        "Switch to",
        "Change to",
        "Use",
        "I mean",
        "I meant",
        "Select",
      ].flatMap((word) =>
        ["PS-0008", "PS-0009", "Different filler"].map(
          (value) => word + " " + value,
        ),
      ),
      "My answers: 1) Confirm? → PS-0008",
      "Actually use PS-0008",
      "Actually, use PS-0008 instead",
      "Use PS-0008 instead",
      "I meant PS-0008",
      "Actually use PS-0009",
      "Actually, use Unknown Filler instead",
      "Switch to PS-0008 please",
      "My answers: 1) Which Problem Solving case? → Actually, use PS-0008 instead",
    ]) {
      f.c.userTexts = [request, correction];
      const result = await prepareWorkspaceCaseActivation(f.c);
      expect(result.ok, JSON.stringify({ correction, result })).toBe(false);
      expectUniqueReportCard(result);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    f.c.userTexts = [request, 'Reason: "Actually use PS-0008 instead"'];
    expect((await prepareWorkspaceCaseActivation(f.c)).ok).toBe(true);
    for (const followup of [
      "Use gloves when handling the seal",
      "Change gloves when handling the seal",
      "Select gloves when handling the seal",
    ]) {
      f.c.userTexts = [request, followup];
      const result = await prepareWorkspaceCaseActivation(f.c);
      expect(result.ok, JSON.stringify({ followup, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    const correctedCase = fixture({ target: "PS-0008" });
    const original = correctedCase.c.userTexts[0]!;
    correctedCase.row.case_number = "PS-0008";
    correctedCase.rows.problem_solving_cases!.push({
      ...correctedCase.row,
      id: randomUUID(),
      case_number: "PS-0007",
      title: "Old filler",
    });
    for (const correction of [
      "Actually use PS-0008",
      "Actually, use PS-0008 instead",
      "I meant PS-0008",
      "My answers: 1) Which Problem Solving case? → Actually, use PS-0008 instead",
    ]) {
      correctedCase.c.userTexts = [original, correction];
      const result = await prepareWorkspaceCaseActivation(correctedCase.c);
      expect(result.ok, JSON.stringify({ correction, result })).toBe(true);
      expect(correctedCase.mutate).not.toHaveBeenCalled();
    }
  }, 60000);

  it("cancels polite withdrawals in every turn mode", async () => {
    const f = fixture();
    const request = f.c.userTexts[0]!;
    for (const phrase of cancelPhrases)
      for (const cancellation of [
        ...REQUEST_COURTESY_PHRASES.flatMap((word) => [
          phrase + ", " + word,
          word + ", " + phrase,
        ]),
        phrase + " please",
      ])
        for (const mode of cancelModes) {
          f.c.userTexts = cancelMessages(request, cancellation + ".", mode);
          const result = await prepareWorkspaceCaseActivation(f.c);
          expect(result, JSON.stringify({ phrase, mode })).toEqual({
            ok: false,
            message: "OK, I won't make that change.",
          });
          expect(f.mutate).not.toHaveBeenCalled();
        }
  }, 60000);
});

it.each([
  ["Leaking filler", "Activate the Leaking filler case with A3"],
  ["Leaking filler", "Activate draft case PS-0007 with A3"],
  ["Leaking filler", "Activate Leaking filler (PS-0007) with A3"],
  ["Leaking filler with delay", "Activate Leaking filler with delay with A3"],
  ["Leaking filler with delay", 'Activate "Leaking filler with delay" with A3'],
])("review natural paired activation case %s", async (title, message) => {
  const f = fixture();
  f.row.title = title;
  f.c.userTexts = [message];
  const result = await prepareWorkspaceCaseActivation(f.c);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  expect(f.mutate).not.toHaveBeenCalled();
});
it("review natural exact activation title ending case or courtesy", async () => {
  const f = fixture();
  f.rows.problem_solving_cases!.push({
    ...f.row,
    id: randomUUID(),
    case_number: "PS-0008",
    title: "Leaking filler case",
  });
  f.c.userTexts = ["Activate the Leaking filler case with A3"];
  expect((await prepareWorkspaceCaseActivation(f.c)).ok).toBe(false);
  f.rows.problem_solving_cases!.at(-1)!.title = "Leaking filler please";
  f.c.userTexts = ["Activate Leaking filler please with A3"];
  expect((await prepareWorkspaceCaseActivation(f.c)).ok).toBe(false);
  f.rows.problem_solving_cases!.at(-1)!.title = "Leaking filler?";
  f.c.userTexts = ["Activate Leaking filler? with A3"];
  expect((await prepareWorkspaceCaseActivation(f.c)).ok).toBe(false);
  f.rows.problem_solving_cases!.at(-1)!.title = "Leaking filler with delay";
  f.c.userTexts = ["Activate Leaking filler with delay with A3"];
  expect((await prepareWorkspaceCaseActivation(f.c)).ok).toBe(false);
  expect(f.mutate).not.toHaveBeenCalled();
});

it("review natural longest valid paired case when shorter case also exists", async () => {
  const f = fixture({ target: "PS-0008" });
  f.row.case_number = "PS-0008";
  f.row.title = "Leaking filler with delay";
  f.rows.problem_solving_cases!.push({
    ...f.row,
    id: randomUUID(),
    case_number: "PS-0007",
    title: "Leaking filler",
  });
  f.c.userTexts = ["Activate Leaking filler with delay with A3"];
  expect((await prepareWorkspaceCaseActivation(f.c)).ok).toBe(true);
  expect(f.mutate).not.toHaveBeenCalled();
});

it("accepts complete method slots with as and exterior method nouns", async () => {
  const f = fixture();
  for (const boundary of ["as", "with", "using"])
    for (const method of ["A3", "A3 method", "the A3 method"])
      for (const courtesy of [
        "",
        "!",
        ". Please proceed",
        ", Go ahead",
        " pls",
      ]) {
        const message = `Activate PS-0007 ${boundary} ${method}${courtesy}`;
        f.c.userTexts = [message];
        const result = await prepareWorkspaceCaseActivation(f.c);
        expect(result.ok, JSON.stringify({ message, result })).toBe(true);
        expect(f.mutate).not.toHaveBeenCalled();
      }
}, 60000);
