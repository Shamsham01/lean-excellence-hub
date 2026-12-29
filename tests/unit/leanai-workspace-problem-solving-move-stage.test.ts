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
  type WorkspaceStageMoveProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceStageMove,
  applyWorkspaceStageMove,
} from "@/app/(platform)/platform/leanai/assistant/stage-move-plan";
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
type Draft = WorkspaceStageMoveProposal["stage_move"];
function proposal(d: Partial<Draft> = {}): WorkspaceStageMoveProposal {
  return {
    type: "problem_solving.move_stage",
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
    case_activation: null,
    stage_move: {
      target: "PS-0007",
      stage: "Analyze",
      ...d,
    },
    why: "Move stage",
  };
}
function fixture(d: Partial<Draft> = {}) {
  const siteId = randomUUID(),
    orgId = randomUUID(),
    member = randomUUID(),
    other = randomUUID(),
    unitId = randomUUID(),
    caseId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Packing", code: "PACK" }],
    locked: false,
  };
  const version = randomUUID(),
    start = randomUUID(),
    end = randomUUID();
  const row = {
    id: caseId,
    organisation_id: orgId,
    site_unit_id: siteId,
    organisation_unit_id: unitId,
    owner_membership_id: member,
    facilitator_membership_id: other,
    method_version_id: version as string | null,
    current_method_stage_id: start as string | null,
    case_number: "PS-0007" as string | null,
    title: "Leaking filler",
    status: "active",
    updated_at: "2026-12-21T10:00:00Z",
  };
  const cases = [row],
    items: Record<string, unknown>[] = [],
    participants: Record<string, unknown>[] = [];
  const stages = [
    {
      id: start,
      organisation_id: orgId,
      method_version_id: version,
      title: "Define",
      semantic_stage_key: "define",
    },
    {
      id: end,
      organisation_id: orgId,
      method_version_id: version,
      title: "Analyze",
      semantic_stage_key: "analyze",
    },
  ];
  let snapshotFails = false,
    caseFails = false,
    visible = true,
    itemVisible = true;
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    let data: Record<string, unknown>[] =
      table === "problem_solving_cases" && visible
        ? [...cases]
        : table === "problem_solving_stage_history" && itemVisible
          ? [...items]
          : table === "problem_solving_method_stages"
            ? [...stages]
            : table === "problem_solving_participants"
              ? [...participants]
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
      is: (k: string, v: unknown) => {
        data = data.filter((r) => r[k] === v);
        return q;
      },
      limit: (n: number) => {
        data = data.slice(0, n);
        return q;
      },
      range: async (a: number, b: number) => ({
        data: data.slice(a, b + 1),
        error: (table === "problem_solving_cases" ? caseFails : snapshotFails)
          ? { message: "read failed" }
          : null,
      }),
      maybeSingle: async () => ({
        data: data[0] ?? null,
        error: (table === "problem_solving_cases" ? caseFails : snapshotFails)
          ? { message: "read failed" }
          : null,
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
      items.push({
        id: randomUUID(),
        organisation_id: orgId,
        case_id: caseId,
        from_stage_id: row.current_method_stage_id,
        to_stage_id: args.target_stage_id,
        changed_by_membership_id: member,
        changed_at: new Date(Date.now() + 1).toISOString(),
      });
      row.current_method_stage_id = String(args.target_stage_id);
      row.updated_at = new Date(Date.now() + 1).toISOString();
      return { data: true, error: null };
    },
  );
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "move_problem_solving_stage") return mutate(args);
    throw Error(name);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(d),
    userTexts: ["Move PS-0007 to Analyze"],
  };
  return {
    c,
    row,
    cases,
    items,
    participants,
    mutate,
    rpc,
    caseId,
    siteId,
    unitId,
    member,
    other,
    start,
    end,
    stages,
    failSnapshot: () => {
      snapshotFails = true;
    },
    failCases: () => {
      caseFails = true;
    },
    hideCase: () => {
      visible = false;
    },
    hideItems: () => {
      itemVisible = false;
    },
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceStageMove(f.c);
  if (!r.ok) throw Error(r.message);
  return r.stageMovePlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
});
describe("problem_solving.move_stage", () => {
  it("accepts strict payload and requires null on other proposals", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    expect(
      parseWorkspaceRecordProposal(proposal({ stage: null, target: null })),
    ).toEqual(proposal({ stage: null, target: null }));
    expect(
      parseWorkspaceRecordProposal(proposal({ stage: randomUUID() })),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...proposal(),
        stage_move: { ...proposal().stage_move, uuid: "bad" },
      }),
    ).toBeUndefined();
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("stage_move");
    expect(schema.properties.type.enum).toContain("problem_solving.move_stage");
  });
  it.each(["draft", "closed", "cancelled"])(
    "refuses %s case",
    async (status) => {
      const f = fixture();
      f.row.status = status;
      expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
        ok: false,
        message: expect.stringContaining("Only an active"),
      });
    },
  );
  it("requires owner or scoped manage permission", async () => {
    const f = fixture();
    f.row.owner_membership_id = f.other;
    scoped.mockResolvedValue(false);
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    scoped.mockImplementation(
      async (key: string, unit?: string) =>
        key === "problem_solving.manage" && unit === f.unitId,
    );
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({ ok: true });
  });
  it("asks for exact case and stage, refuses no-op", async () => {
    const f = fixture({ target: null });
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "case_reference" }] },
    });
    f.c.proposal = proposal({ stage: null });
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "case_stage" }] },
    });
    f.c.proposal = proposal({ stage: "Define" });
    f.c.userTexts = ["Move PS-0007 to Define"];
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("already"),
    });
  });
  it("never invents stage and accepts exact semantic stage key", async () => {
    const f = fixture({ stage: "analyze" });
    f.c.userTexts = ["Move PS-0007"];
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "case_stage" }] },
    });
    f.c.userTexts = ["Move PS-0007 to analyze"];
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({ ok: true });
  });
  it("refuses multiple cases and out of site", async () => {
    const f = fixture();
    f.c.userTexts = ["Move PS-0007 and PS-0008 to Analyze"];
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("one Problem Solving case"),
    });
    f.c.userTexts = ["Move PS-0007 to Analyze"];
    f.row.site_unit_id = randomUUID();
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
  });
  it("does not use generated question prompts or partial stage words", async () => {
    const f = fixture();
    f.c.userTexts = ["Move PS-0007", "My answers: 1) Analyze → not sure"];
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "case_stage" }] },
    });
    f.c.userTexts = ["Move PS-0007 to Analyzed"];
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({ ok: false });
  });
  it("does not ground a stage solely from the case title", async () => {
    const f = fixture({ target: "Analyze the defect" });
    f.row.title = "Analyze the defect";
    f.c.userTexts = ["Move Analyze the defect"];
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "case_stage" }] },
    });
    f.c.userTexts = ["Move Analyze the defect to Analyze"];
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({ ok: true });
  });
  it("asks to choose unique semantic key for ambiguous stage title", async () => {
    const f = fixture();
    f.stages.push({
      ...f.stages[1]!,
      id: randomUUID(),
      semantic_stage_key: "analyze_2",
    });
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "case_stage" }] },
    });
  });
  it("refuses an unrelated actor's update after an uncertain RPC response", async () => {
    const f = fixture();
    const plan = await prepare(f);
    const mutation = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      await mutation(args);
      f.items[0]!.changed_by_membership_id = f.other;
      throw Error("lost");
    });
    expect(await applyWorkspaceStageMove(f.c, plan)).toMatchObject({
      ok: false,
    });
    expect(await applyWorkspaceStageMove(f.c, plan)).toMatchObject({
      ok: false,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it("requires selected site and a pinned version", async () => {
    const f = fixture();
    f.row.method_version_id = null;
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("pinned"),
    });
    f.c.site = { ...f.c.site, mode: "all" } as ActiveSiteContext;
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("Choose a specific site"),
    });
  });
  it("allows a pinned active case with no current stage", async () => {
    const f = fixture();
    f.row.current_method_stage_id = null;
    const plan = await prepare(f);
    expect(plan).toMatchObject({
      fromStageId: null,
      fromTitle: "No current stage",
    });
    expect(await applyWorkspaceStageMove(f.c, plan)).toMatchObject({
      ok: true,
    });
  });
  it("requires entitlement", async () => {
    const f = fixture();
    entitlement.mockResolvedValue({
      ok: false,
      error: "Professional module required",
    });
    expect(await prepareWorkspaceStageMove(f.c)).toMatchObject({
      ok: false,
      message: "Professional module required",
    });
  });
  it("approves exact boolean RPC, no duplicate", async () => {
    const f = fixture();
    const plan = await prepare(f);
    expect(await applyWorkspaceStageMove(f.c, plan)).toMatchObject({
      ok: true,
      id: f.caseId,
      label: "Define → Analyze",
    });
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith(
      "move_problem_solving_stage",
      { target_case_id: f.caseId, target_stage_id: f.end },
    );
    expect(await applyWorkspaceStageMove(f.c, plan)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it("rechecks stale case and pinned version", async () => {
    const f = fixture();
    const plan = await prepare(f);
    f.row.updated_at = "2026-12-22T12:00:00Z";
    expect(await applyWorkspaceStageMove(f.c, plan)).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed"),
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("recovers lost response from matching stage history", async () => {
    const f = fixture();
    const plan = await prepare(f);
    const mutation = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      await mutation(args);
      throw Error("lost");
    });
    expect(await applyWorkspaceStageMove(f.c, plan)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it("refuses ambiguous stage change and uncertain retry", async () => {
    const f = fixture();
    const plan = await prepare(f);
    f.mutate.mockRejectedValueOnce(Error("lost"));
    expect(await applyWorkspaceStageMove(f.c, plan)).toMatchObject({
      ok: false,
    });
    expect(await applyWorkspaceStageMove(f.c, plan)).toMatchObject({
      ok: false,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["42501", "permission"],
    ["P0002", "couldn't find"],
    ["22023", "pinned method"],
    ["55000", "Only an active"],
  ])("maps %s", async (code, part) => {
    const f = fixture();
    const plan = await prepare(f);
    f.mutate.mockResolvedValueOnce({
      data: null,
      error: { code, message: "internal" },
    });
    expect(await applyWorkspaceStageMove(f.c, plan)).toMatchObject({
      ok: false,
      message: expect.stringContaining(part),
    });
  });
  it("binds approval and replays receipt", async () => {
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
      const approvalToken = signWorkspaceApproval(binding, {
        stageMovePlan: plan,
      })!;
      const args = {
        input: { ...binding, approvalToken },
        supabase: f.c.supabase,
        site: f.c.site,
        organisationId: f.c.organisationId,
        membershipId: f.c.membershipId,
      };
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        recordType: "problem_solving_stage_move",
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

describe("required strict stage move name and withdrawal matrix", () => {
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
          const r = await prepareWorkspaceStageMove(f.c);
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
      expect((await prepareWorkspaceStageMove(f.c)).ok).toBe(true);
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
      expect((await prepareWorkspaceStageMove(f.c)).ok, title).toBe(true);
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
        const r = await prepareWorkspaceStageMove(f.c);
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
    expect(await prepareWorkspaceStageMove(f.c)).toEqual({
      ok: false,
      message: "OK, I won't make that change.",
    });
    f.c.userTexts.push(request);
    expect((await prepareWorkspaceStageMove(f.c)).ok).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("cancels every withdrawal in all three modes", async () => {
    for (const phrase of cancelPhrases)
      for (const mode of cancelModes) {
        const f = fixture();
        f.c.userTexts = cancelMessages(f.c.userTexts[0]!, phrase, mode);
        const r = await prepareWorkspaceStageMove(f.c);
        expect(r, JSON.stringify({ phrase, mode })).toMatchObject({
          ok: false,
          message: "OK, I won't make that change.",
        });
        expect(r).not.toHaveProperty("questionCard");
        expect(f.mutate).not.toHaveBeenCalled();
      }
  }, 60000);
  it("checks every complete stage name slot", async () => {
    for (const variant of nameVariants("Analyze"))
      for (const mode of nameModes) {
        const f = fixture();
        f.c.userTexts = nameMessages(
          f.c.userTexts[0]!,
          "Analyze",
          variant.value,
          mode,
          "Which stage?",
        );
        const r = await prepareWorkspaceStageMove(f.c);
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
      const result = await prepareWorkspaceStageMove(f.c);
      expect(result.ok, JSON.stringify({ message, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    for (const earlier of ["target: PS-0007", "The case is PS-0007"]) {
      f.c.userTexts = [
        earlier,
        request.replace("PS-0007", "the selected case"),
      ];
      const result = await prepareWorkspaceStageMove(f.c);
      expect(result.ok, JSON.stringify({ earlier, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    f.c.userTexts = [request.replace("PS-0007", namedCase + " (PS-0008)")];
    expect((await prepareWorkspaceStageMove(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  }, 60000);

  it("honours later case corrections without falling back", async () => {
    const f = fixture();
    const request = f.c.userTexts[0]!;
    f.cases.push({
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
      const result = await prepareWorkspaceStageMove(f.c);
      expect(result.ok, JSON.stringify({ correction, result })).toBe(false);
      expectUniqueReportCard(result);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    f.c.userTexts = [request, 'Reason: "Actually use PS-0008 instead"'];
    expect((await prepareWorkspaceStageMove(f.c)).ok).toBe(true);
    for (const followup of [
      "Use gloves when handling the seal",
      "Change gloves when handling the seal",
      "Select gloves when handling the seal",
    ]) {
      f.c.userTexts = [request, followup];
      const result = await prepareWorkspaceStageMove(f.c);
      expect(result.ok, JSON.stringify({ followup, result })).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    const correctedCase = fixture({ target: "PS-0008" });
    const original = correctedCase.c.userTexts[0]!;
    correctedCase.row.case_number = "PS-0008";
    correctedCase.cases.push({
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
      const result = await prepareWorkspaceStageMove(correctedCase.c);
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
          const result = await prepareWorkspaceStageMove(f.c);
          expect(result, JSON.stringify({ phrase, mode })).toEqual({
            ok: false,
            message: "OK, I won't make that change.",
          });
          expect(f.mutate).not.toHaveBeenCalled();
        }
  }, 60000);
});

it("review natural paired stage case title containing to", async () => {
  const f = fixture();
  f.row.title = "Reduce leaks to filler";
  f.c.userTexts = ["Move Reduce leaks to filler to Analyze"];
  const result = await prepareWorkspaceStageMove(f.c);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  f.c.userTexts = ['Move "Reduce leaks to filler" to Analyze'];
  expect((await prepareWorkspaceStageMove(f.c)).ok).toBe(true);
  expect(f.mutate).not.toHaveBeenCalled();
});

it("review natural longest valid stage case when shorter case also exists", async () => {
  const f = fixture({ target: "PS-0008" });
  f.row.case_number = "PS-0008";
  f.row.title = "Reduce leaks to filler";
  f.cases.push({
    ...f.row,
    id: randomUUID(),
    case_number: "PS-0007",
    title: "Reduce leaks",
  });
  f.c.userTexts = ["Move Reduce leaks to filler to Analyze"];
  expect((await prepareWorkspaceStageMove(f.c)).ok).toBe(true);
  expect(f.mutate).not.toHaveBeenCalled();
});
