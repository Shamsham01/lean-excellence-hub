/**
 * @vitest-environment node
 *
 * Proves the LeanAI workspace assistant resolves its conversation against the
 * server-owned active site, so a thread held on one site can never be loaded
 * or continued from another site.
 */
import { LEANAI_COST_CAP_MESSAGE } from "@/modules/billing/leanai-cost-cap-denial";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { resetPermissionResolutionStoreForTests } from "@/modules/platform-shell/permission-resolution-store";

const rpc = vi.fn();
const from = vi.fn();
const loadActiveSiteContext = vi.fn();

vi.mock("server-only", () => ({}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({ rpc, from })),
}));

vi.mock("@/modules/organisation/site-context-server", () => ({
  loadActiveSiteContext: () => loadActiveSiteContext(),
}));

vi.mock("@/modules/leanai-context/assistant/load", () => ({
  loadLeanAiAssistantView: vi.fn(),
}));

vi.mock("@/modules/leanai-context/workspace/knowledge-snapshot", () => ({
  loadLeanAiWorkspaceKnowledge: vi.fn(async () => ({
    scope: { mode: "site", activeSiteName: "Deserts Deluxe LTD" },
    modules: { actions: { permitted: true, counts: { open: 0 } } },
  })),
}));

vi.mock("@/modules/leanai-context/queries", () => ({
  loadLeanAiContextualSnapshot: vi.fn(),
}));

vi.mock("@/modules/leanai-context/coach/eligibility", () => ({
  assessCoachAiEligibility: vi.fn(async () => ({ ok: true })),
  mapCoachRpcError: vi.fn(() => "provider_error"),
}));

vi.mock("@/modules/leanai-context/interventions/load", () => ({
  loadLeanAiInterventionPermissions: vi.fn(async () => ({})),
}));

vi.mock("@/modules/trial/load", () => ({
  loadCurrentOrganisationTrial: vi.fn(async () => ({ active: false })),
}));

vi.mock("@/platform/ai/coach-orchestrator", () => ({
  runCoachAiTurn: vi.fn(),
}));

vi.mock(
  "@/app/(platform)/platform/leanai/assistant/record-draft-proposal",
  () => ({
    prepareWorkspaceDraftProposal: vi.fn(),
  }),
);

vi.mock(
  "@/app/(platform)/platform/leanai/assistant/recognition-award-plan",
  () => ({
    prepareWorkspaceRecognitionAward: vi.fn(),
    applyWorkspaceRecognitionAward: vi.fn(),
  }),
);

vi.mock(
  "@/app/(platform)/platform/leanai/assistant/suggestion-implement-plan",
  () => ({
    prepareWorkspaceSuggestionImplement: vi.fn(),
    applyWorkspaceSuggestionImplement: vi.fn(),
  }),
);

vi.mock(
  "@/app/(platform)/platform/leanai/assistant/suggestion-project-plan",
  () => ({
    prepareWorkspaceSuggestionProject: vi.fn(),
    applyWorkspaceSuggestionProject: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/suggestion-action-plan",
  () => ({
    prepareWorkspaceSuggestionAction: vi.fn(),
    applyWorkspaceSuggestionAction: vi.fn(),
  }),
);
vi.mock("@/app/(platform)/platform/leanai/assistant/containment-plan", () => ({
  prepareWorkspaceContainment: vi.fn(),
  applyWorkspaceContainment: vi.fn(),
}));
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/case-activation-plan",
  () => ({
    prepareWorkspaceCaseActivation: vi.fn(),
    applyWorkspaceCaseActivation: vi.fn(),
  }),
);
vi.mock("@/app/(platform)/platform/leanai/assistant/stage-move-plan", () => ({
  prepareWorkspaceStageMove: vi.fn(),
  applyWorkspaceStageMove: vi.fn(),
}));
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/problem-solving-action-plan",
  () => ({
    prepareWorkspaceProblemSolvingAction: vi.fn(),
    applyWorkspaceProblemSolvingAction: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/countermeasure-plan",
  () => ({
    prepareWorkspaceCountermeasure: vi.fn(),
    applyWorkspaceCountermeasure: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/current-condition-item-plan",
  () => ({
    prepareWorkspaceCurrentConditionItem: vi.fn(),
    applyWorkspaceCurrentConditionItem: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan",
  async (original) => ({
    ...(await original<
      typeof import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan")
    >()),
    prepareWorkspaceCiProjectBenefit: vi.fn(),
    applyWorkspaceCiProjectBenefit: vi.fn(),
    validateCiProjectBenefitReceipt: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/benefit-lifecycle-plan",
  async (original) => ({
    ...(await original<
      typeof import("@/app/(platform)/platform/leanai/assistant/benefit-lifecycle-plan")
    >()),
    prepareWorkspaceBenefitLifecycle: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan",
  async (original) => ({
    ...(await original<
      typeof import("@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan")
    >()),
    prepareWorkspaceCiProjectMeasurement: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/training-session-participant-plan",
  async (original) => ({
    ...(await original<
      typeof import("@/app/(platform)/platform/leanai/assistant/training-session-participant-plan")
    >()),
    prepareWorkspaceTrainingParticipant: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/ci-project-metric-plan",
  async (original) => ({
    ...(await original<
      typeof import("@/app/(platform)/platform/leanai/assistant/ci-project-metric-plan")
    >()),
    prepareWorkspaceCiProjectMetric: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/ci-project-charter-plan",
  async (original) => ({
    ...(await original<
      typeof import("@/app/(platform)/platform/leanai/assistant/ci-project-charter-plan")
    >()),
    prepareWorkspaceCiProjectCharter: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/ci-project-lifecycle-plan",
  async (original) => ({
    ...(await original<
      typeof import("@/app/(platform)/platform/leanai/assistant/ci-project-lifecycle-plan")
    >()),
    prepareWorkspaceCiProjectLifecycle: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/ci-project-benefit-read",
  async (original) => ({
    ...(await original<
      typeof import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-read")
    >()),
    readWorkspaceCiProjectBenefit: vi.fn(),
  }),
);
vi.mock("@/app/(platform)/platform/leanai/assistant/gemba-walk-plan", () => ({
  prepareWorkspaceGembaWalk: vi.fn(),
  applyWorkspaceGembaWalk: vi.fn(),
  validateGembaWalkReceipt: vi.fn(),
}));
vi.mock("@/app/(platform)/platform/leanai/assistant/five-s-audit-plan", () => ({
  prepareWorkspaceFiveSAudit: vi.fn(),
  applyWorkspaceFiveSAudit: vi.fn(),
  validateFiveSAuditReceipt: vi.fn(),
}));
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/case-sustain-closure-plan",
  () => ({
    prepareWorkspaceCaseSustainClosure: vi.fn(),
    applyWorkspaceCaseSustainClosure: vi.fn(),
    validateCaseSustainClosureReceipt: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/cause-countermeasure-decision-plan",
  () => ({
    prepareWorkspaceCauseCountermeasureDecision: vi.fn(),
    applyWorkspaceCauseCountermeasureDecision: vi.fn(),
    validateCauseCountermeasureDecisionReceipt: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/hypothesis-test-plan",
  () => ({
    prepareWorkspaceHypothesisTest: vi.fn(),
    applyWorkspaceHypothesisTest: vi.fn(),
    validateHypothesisTestReceipt: vi.fn(),
  }),
);
vi.mock("@/app/(platform)/platform/leanai/assistant/hypothesis-plan", () => ({
  prepareWorkspaceHypothesis: vi.fn(),
  applyWorkspaceHypothesis: vi.fn(),
}));
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/standalone-benefit-plan",
  () => ({
    prepareWorkspaceStandaloneBenefit: vi.fn(),
    applyWorkspaceStandaloneBenefit: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/project-action-plan",
  () => ({
    prepareWorkspaceProjectAction: vi.fn(),
    applyWorkspaceProjectAction: vi.fn(),
  }),
);
vi.mock(
  "@/app/(platform)/platform/leanai/assistant/project-benefit-plan",
  () => ({
    prepareWorkspaceProjectBenefit: vi.fn(),
    applyWorkspaceProjectBenefit: vi.fn(),
  }),
);
function siteContext(mode: "site" | "all", activeSiteId: string | null) {
  return {
    units: [],
    context: { mode, activeSiteId, locked: false, sites: [] },
  };
}

function coachSessionDetail(siteUnitId: string | null, membershipId = "mem-a") {
  return {
    session: {
      id: "session-1",
      context_type: "coach",
      problem_solving_case_id: null,
      module_key: "platform",
      intervention_key: "workspace_assistant",
      site_unit_id: siteUnitId,
      created_by_membership_id: membershipId,
      status: "active",
    },
    messages: [
      {
        id: "message-1",
        role: "user",
        content: "Skill Standards question",
        created_at: "2026-10-02T12:00:00.000Z",
      },
    ],
  };
}

import type { LeanAiAssistantView } from "@/modules/leanai-context/assistant/types";
import type { LeanAiContextualSnapshot } from "@/modules/leanai-context/types";
import type { RunCoachAiTurnResult } from "@/platform/ai/coach-orchestrator";
import type {
  WorkspaceRecordProposal,
  WorkspaceDraftProposal,
} from "@/platform/ai/workspace-interactive";

const assistantView: LeanAiAssistantView = {
  organisationId: "org-a",
  membershipId: "mem-a",
  organisation: { name: "Harbourfield Foods Group" },
  capabilities: { webSearchEnabled: false },
  applicationAiAvailable: true,
  conversationAvailable: true,
  conversationUnavailableReason: null,
  conversationUnavailableCta: null,
  contextLabel: "Maturity",
  page: {
    module: "maturity",
    workflow: "maturity_overview",
    route: "/platform/maturity",
    pageTitle: "Maturity",
    authoringStep: null,
    entityValidated: false,
  },
  site: { mode: "site", activeSiteName: "Deserts Deluxe LTD" },
  terminology: [],
  starterPrompts: [],
  summary: "Maturity overview",
  remainingSetup: [],
  relevantState: {},
  allowedActions: [],
  fieldGuidance: [],
  guidanceFacts: [],
  recommendation: null,
};

const snapshot: LeanAiContextualSnapshot = {
  readiness: {
    organisationId: "org-a",
    evaluatedAt: "2026-10-02T12:00:00.000Z",
    readyCount: 0,
    totalCount: 0,
    items: [],
  },
  journey: {
    organisationId: "org-a",
    membershipId: "mem-a",
    recentModuleKey: null,
    recentModuleOpenedAt: null,
    onboardingStatus: "completed",
    lastOnboardingStepKey: null,
    lastOnboardingEventKey: null,
    lastOnboardingAt: null,
    lastInterventionKey: null,
    lastInterventionEventKey: null,
    lastInterventionAt: null,
    interventionStates: [],
  },
  retention: { eventRetentionDays: 90, cleanupAvailable: true },
  applicationAiAvailable: true,
  proactiveAssistanceEnabled: true,
  webSearchEnabled: false,
};

describe("LeanAI assistant site-scoped conversation loading", () => {
  // Warm the large server-action module in fixture setup, so the site-scope
  // assertions measure the request, not cold Vite transformation under load.
  beforeAll(async () => {
    await import("@/app/(platform)/platform/leanai/assistant/actions");
  }, 30000);
  beforeEach(() => {
    rpc.mockReset();
    loadActiveSiteContext.mockReset();
  });

  it("rejects a thread stored against another site", async () => {
    loadActiveSiteContext.mockResolvedValue(
      siteContext("site", "site-deserts-deluxe"),
    );
    rpc.mockResolvedValue({
      data: coachSessionDetail("site-harbourfield"),
      error: null,
    });

    const { loadLeanAiAssistantConversationAction } =
      await import("@/app/(platform)/platform/leanai/assistant/actions");
    const result = await loadLeanAiAssistantConversationAction({
      sessionId: "session-1",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("no longer available");
    }
  });

  it("rejects an unscoped thread when a site is active", async () => {
    loadActiveSiteContext.mockResolvedValue(
      siteContext("site", "site-deserts-deluxe"),
    );
    rpc.mockResolvedValue({ data: coachSessionDetail(null), error: null });

    const { loadLeanAiAssistantConversationAction } =
      await import("@/app/(platform)/platform/leanai/assistant/actions");
    const result = await loadLeanAiAssistantConversationAction({
      sessionId: "session-1",
    });

    expect(result.ok).toBe(false);
  });

  it("loads the thread that belongs to the active site", async () => {
    loadActiveSiteContext.mockResolvedValue(
      siteContext("site", "site-deserts-deluxe"),
    );
    rpc.mockResolvedValue({
      data: coachSessionDetail("site-deserts-deluxe"),
      error: null,
    });

    const { loadLeanAiAssistantConversationAction } =
      await import("@/app/(platform)/platform/leanai/assistant/actions");
    const result = await loadLeanAiAssistantConversationAction({
      sessionId: "session-1",
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.messages).toHaveLength(1);
      expect(result.messages[0]?.content).toBe("Skill Standards question");
    }
  });

  it("binds a sent message to the active site rather than a client value", async () => {
    loadActiveSiteContext.mockResolvedValue(
      siteContext("site", "site-deserts-deluxe"),
    );
    const { loadLeanAiAssistantView } =
      await import("@/modules/leanai-context/assistant/load");
    vi.mocked(loadLeanAiAssistantView).mockResolvedValue(assistantView);
    const { loadLeanAiContextualSnapshot } =
      await import("@/modules/leanai-context/queries");
    vi.mocked(loadLeanAiContextualSnapshot).mockResolvedValue(snapshot);
    const { runCoachAiTurn } = await import("@/platform/ai/coach-orchestrator");
    vi.mocked(runCoachAiTurn).mockResolvedValue({
      runId: "run-1",
      assistantMessageId: "assistant-1",
      envelope: {
        message: "Scoped answer",
        suggested_next_step: { label: "Continue", route: "/platform/maturity" },
        permission_note: null,
        follow_up_prompts: [],
      },
      model: "test-model",
      logicalModelClass: "standard",
      externalSources: [],
      usedWebSearch: false,
    } satisfies RunCoachAiTurnResult);

    const rpcCalls: Array<{ name: string; args: unknown }> = [];
    rpc.mockImplementation((name: string, args: unknown) => {
      rpcCalls.push({ name, args });
      if (name === "create_ai_coach_session") {
        return Promise.resolve({ data: "session-1", error: null });
      }
      if (name === "get_ai_session_detail") {
        return Promise.resolve({
          data: coachSessionDetail("site-deserts-deluxe"),
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const { sendLeanAiAssistantMessageAction } =
      await import("@/app/(platform)/platform/leanai/assistant/actions");
    const result = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/maturity",
      message: "What next?",
    });

    expect(result.ok).toBe(true);
    const created = rpcCalls.find(
      (call) => call.name === "create_ai_coach_session",
    );
    expect(created?.args).toMatchObject({
      target_site_unit_id: "site-deserts-deluxe",
    });
    expect(runCoachAiTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        task: "setup_conversation",
        context: expect.not.objectContaining({
          workspaceKnowledge: expect.anything(),
          workspaceProductKnowledge: expect.anything(),
        }),
      }),
    );
  });
  it("rejects changed workspace scope before resolving the session or invoking AI", async () => {
    loadActiveSiteContext.mockResolvedValue(siteContext("site", "site-new"));
    const { loadLeanAiAssistantView } =
      await import("@/modules/leanai-context/assistant/load");
    vi.mocked(loadLeanAiAssistantView).mockResolvedValue({
      ...assistantView,
      page: { ...assistantView.page, route: "/platform/leanai" },
    });
    const { loadLeanAiContextualSnapshot } =
      await import("@/modules/leanai-context/queries");
    vi.mocked(loadLeanAiContextualSnapshot).mockResolvedValue(snapshot);
    const { runCoachAiTurn } = await import("@/platform/ai/coach-orchestrator");
    vi.mocked(runCoachAiTurn).mockClear();
    const { sendLeanAiAssistantMessageAction } =
      await import("@/app/(platform)/platform/leanai/assistant/actions");

    expect(
      await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: "Draft a checklist",
        expectedWorkspaceScope: {
          organisationId: "org-a",
          membershipId: "mem-a",
          siteUnitId: "site-old",
        },
      }),
    ).toMatchObject({ ok: false, reason: "scope_changed", scopeChanged: true });
    expect(rpc).not.toHaveBeenCalled();
    expect(runCoachAiTurn).not.toHaveBeenCalled();
  });
});

describe("dedicated workspace action", () => {
  async function setup(
    policy: boolean,
    sessionSite = "site-current",
    membershipId = "mem-a",
  ) {
    rpc.mockReset();
    from.mockReset();
    resetPermissionResolutionStoreForTests();
    loadActiveSiteContext.mockResolvedValue(
      siteContext("site", "site-current"),
    );
    const { loadLeanAiAssistantView } =
      await import("@/modules/leanai-context/assistant/load");
    vi.mocked(loadLeanAiAssistantView).mockResolvedValue({
      ...assistantView,
      capabilities: { webSearchEnabled: policy },
      page: { ...assistantView.page, route: "/platform/leanai" },
    });
    const { loadLeanAiContextualSnapshot } =
      await import("@/modules/leanai-context/queries");
    vi.mocked(loadLeanAiContextualSnapshot).mockResolvedValue(snapshot);
    const { runCoachAiTurn } = await import("@/platform/ai/coach-orchestrator");
    vi.mocked(runCoachAiTurn)
      .mockReset()
      .mockResolvedValue({
        runId: "run-1",
        assistantMessageId: "assistant-1",
        envelope: {
          message: "Deserts Deluxe LTD has zero open actions.",
          suggested_next_step: null,
          permission_note: null,
          follow_up_prompts: [],
        },
        model: "test-model",
        logicalModelClass: "economy",
        externalSources: [],
        usedWebSearch: false,
      });
    const { loadLeanAiWorkspaceKnowledge } =
      await import("@/modules/leanai-context/workspace/knowledge-snapshot");
    vi.mocked(loadLeanAiWorkspaceKnowledge).mockClear();
    rpc.mockImplementation(
      async (name: string, args?: { target_permission_keys?: string[] }) => ({
        data:
          name === "create_ai_coach_session"
            ? "session-1"
            : name === "current_organisation_id"
              ? "org-a"
              : name === "get_current_organisation_billing"
                ? []
                : name === "has_scoped_permission"
                  ? false
                  : name === "member_has_permissions" ||
                      name === "member_has_grant_permissions"
                    ? Object.fromEntries(
                        (args?.target_permission_keys ?? []).map((key) => [
                          key,
                          key === "actions.read" || key === "suggestions.read",
                        ]),
                      )
                    : coachSessionDetail(sessionSite, membershipId),
        error: null,
      }),
    );
    const {
      applyLeanAiProposalAction,
      sendLeanAiAssistantMessageAction,
      getLeanAiWorkspaceScopeAction,
    } = await import("@/app/(platform)/platform/leanai/assistant/actions");
    return {
      applyLeanAiProposalAction,
      sendLeanAiAssistantMessageAction,
      getLeanAiWorkspaceScopeAction,
      runCoachAiTurn,
      loadLeanAiWorkspaceKnowledge,
    };
  }

  it.each(["Cancel", "Never mind", "No", "Actually, leave it"])(
    "cancels Maturity before using a proposal-free model reply: %s",
    async (value) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const detail = coachSessionDetail("site-current");
      detail.messages[0]!.content = "Submit the formal maturity assessment";
      const previous = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, ...args) =>
        name === "get_ai_session_detail"
          ? { data: detail, error: null }
          : previous(name, ...args),
      );
      const response = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: "My answers: 1) Which assessment? → " + value,
      });
      expect(response).toMatchObject({
        ok: true,
        envelope: { message: "Maturity request cancelled." },
      });
      expect(response).not.toHaveProperty("recordApproval");
      expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
        "submit_maturity_assessment",
      );
    },
  );
  it.each([
    ["Start a Gemba walk before the maturity assessment", "gemba"],
    ["Start a 5S audit for the maturity assessment area", "five_s"],
    ["Start a skills assessment for the maturity assessment", "skills"],
    ["Show 5S audit results for the maturity assessment site", "read"],
  ] as const)(
    "preserves the non-Maturity main object via assistant service: %s",
    async (message, module) => {
      const { sendLeanAiAssistantMessageAction, runCoachAiTurn } =
        await setup(false);
      const gemba = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/gemba-walk-plan")
        ).prepareWorkspaceGembaWalk,
      );
      const fiveS = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/five-s-audit-plan")
        ).prepareWorkspaceFiveSAudit,
      );
      gemba
        .mockReset()
        .mockResolvedValue({ ok: false, message: "Gemba planner reached" });
      fiveS
        .mockReset()
        .mockResolvedValue({ ok: false, message: "5S planner reached" });
      const prior = await vi.mocked(runCoachAiTurn).getMockImplementation()!(
        {} as never,
      );
      vi.mocked(runCoachAiTurn).mockResolvedValueOnce({
        ...prior,
        envelope: {
          ...prior.envelope,
          ...(module === "gemba"
            ? { record_proposal: gembaWalkProposals[0] }
            : module === "five_s"
              ? { record_proposal: fiveSAuditProposals[0] }
              : {}),
        },
      });
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message,
      });
      expect(result).toMatchObject({ ok: true });
      expect(runCoachAiTurn).toHaveBeenCalled();
      if (module === "gemba") expect(gemba).toHaveBeenCalled();
      if (module === "five_s") expect(fiveS).toHaveBeenCalled();
      if (result.ok) {
        expect(
          result.envelope.question_card?.questions.some(
            (q) => q.field_key === "maturity_assessment_type",
          ),
        ).not.toBe(true);
        expect(
          result.envelope.record_proposal?.type.startsWith("maturity."),
        ).not.toBe(true);
      }
    },
  );
  it.each([
    "Start a Gemba walk and a maturity assessment",
    "Start a Gemba walk, then start the maturity assessment",
  ])(
    "does not let Maturity take over coordinated actions: %s",
    async (message) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message,
      });
      expect(result).toMatchObject({
        ok: true,
        envelope: {
          question_card: {
            questions: [
              {
                options: [
                  "Maturity assessment",
                  "5S audit",
                  "Gemba walk",
                  "Skills assessment",
                ].map((value) => ({ label: value, value })),
              },
            ],
          },
        },
      });
      expect(result).not.toHaveProperty("recordApproval");
    },
  );

  it("returns a genuine ambiguity module card through the assistant service", async () => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    const result = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message:
        "Score the self assessment question Are checks visible? to 3 based on the 5S audit",
    });
    expect(result).toMatchObject({
      ok: true,
      envelope: {
        question_card: {
          questions: [
            {
              options: [
                "Maturity assessment",
                "5S audit",
                "Gemba walk",
                "Skills assessment",
              ].map((value) => ({ label: value, value })),
            },
          ],
        },
      },
    });
  });
  it.each([
    "5S / Workplace Organisation",
    "Gemba Management",
    "5S Audits",
    "Gemba Walks",
    "Skill Development",
  ])("retains Maturity routing for criterion name %s", async (criterion) => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    const planner =
      await import("@/app/(platform)/platform/leanai/assistant/lean-maturity-plan");
    const access = vi
      .spyOn(planner, "checkMaturityAccess")
      .mockResolvedValue(null);
    const prepare = vi
      .spyOn(planner, "prepareWorkspaceLeanMaturity")
      .mockResolvedValue({
        ok: false,
        message: "Maturity planner reached",
        href: "/platform/maturity/assessments",
      });
    try {
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message:
          "Add a criterion note for " +
          criterion +
          " in the formal maturity assessment: Check tomorrow",
      });
      expect(result).toMatchObject({ ok: true });
      expect(prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          proposal: expect.objectContaining({
            type: "maturity.upsert_maturity_assessment_note",
          }),
        }),
      );
    } finally {
      access.mockRestore();
      prepare.mockRestore();
    }
  });
  it("continues the original Maturity answer via a picked ambiguity module", async () => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    const planner =
      await import("@/app/(platform)/platform/leanai/assistant/lean-maturity-plan");
    const detail = coachSessionDetail("site-current");
    detail.messages[0]!.content =
      "Score the self assessment question Are checks visible? to 3 based on the 5S audit";
    const previous = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name, ...args) =>
      name === "get_ai_session_detail"
        ? { data: detail, error: null }
        : previous(name, ...args),
    );
    planner.rememberMaturityCard(
      "session-1",
      "message-1",
      planner.modulePrompt,
    );
    const access = vi
      .spyOn(planner, "checkMaturityAccess")
      .mockResolvedValue(null);
    const prepare = vi
      .spyOn(planner, "prepareWorkspaceLeanMaturity")
      .mockResolvedValue({
        ok: false,
        message: "Maturity planner reached",
        href: "/platform/maturity/assessments",
      });
    try {
      const response = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message:
          "My answers: 1) " + planner.modulePrompt + " → Maturity assessment",
      });
      expect(response).toMatchObject({
        ok: true,
        envelope: {
          message: expect.stringContaining("Maturity planner reached"),
        },
      });
      expect(prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          proposal: expect.objectContaining({
            type: "maturity.upsert_maturity_assessment_answer",
          }),
        }),
      );
    } finally {
      access.mockRestore();
      prepare.mockRestore();
      planner.rememberMaturityCard(
        "session-1",
        "different-turn",
        "test finished",
      );
    }
  });
  it.each([false, true])(
    "maps cap refusals safely (attachments: %s)",
    async (withFile) => {
      const { runCoachAiTurn } = await setup(true);
      vi.mocked(runCoachAiTurn).mockRejectedValueOnce({
        code: "42501",
        message: "leanai credit allowance exceeded for this period",
      });
      const { sendLeanAiAssistantMessage } =
        await import("@/app/(platform)/platform/leanai/assistant/assistant-service");
      expect(
        await sendLeanAiAssistantMessage(
          {
            pathname: withFile ? "/platform/leanai" : "/platform/actions",
            message: "Review",
          },
          withFile
            ? [
                {
                  kind: "text",
                  name: "notes.txt",
                  mimeType: "text/plain",
                  sizeBytes: 7,
                  excerpt: "private",
                  truncated: false,
                },
              ]
            : undefined,
        ),
      ).toMatchObject({
        ok: false,
        reason: "usage_limit",
        message: LEANAI_COST_CAP_MESSAGE,
      });
    },
  );

  it("passes validated attachments only to dedicated turns and turns web search off", async () => {
    const { runCoachAiTurn } = await setup(true);
    const { sendLeanAiAssistantMessage } =
      await import("@/app/(platform)/platform/leanai/assistant/assistant-service");
    const attachments = [
      {
        kind: "text" as const,
        name: "defects.csv",
        mimeType: "text/plain",
        sizeBytes: 7,
        excerpt: "a,b\n1,2",
        truncated: false,
      },
    ];
    expect(
      await sendLeanAiAssistantMessage(
        {
          pathname: "/platform/leanai",
          message: "",
          webSearchRequested: true,
        },
        attachments,
      ),
    ).toMatchObject({ ok: true });
    expect(runCoachAiTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        task: "workspace_assistant",
        userMessage: "Please review the attached files.",
        attachments,
        webSearchEnabled: false,
        context: expect.objectContaining({
          capabilities: expect.objectContaining({ webSearchEnabled: false }),
        }),
      }),
    );
    vi.mocked(runCoachAiTurn).mockClear();
    expect(
      await sendLeanAiAssistantMessage(
        { pathname: "/platform/actions", message: "Review" },
        attachments,
      ),
    ).toMatchObject({ ok: false, reason: "permission_denied" });
    expect(runCoachAiTurn).not.toHaveBeenCalled();
  });

  const caseProposal: WorkspaceDraftProposal = {
    type: "problem_solving_case.create",
    suggestion: null,
    action: null,
    unit: null,
    setup: null,
    project: null,
    why: "Investigate the defect",
    problem_solving_case: {
      title: "Inspect the packing defect",
      organisation_unit_id: null,
      owner_membership_id: null,
      problem_statement: "Packing defects were observed.",
      priority: "high",
      severity: null,
      method_version_id: null,
    },
  };
  const caseAttachments = [
    {
      kind: "text" as const,
      name: "defects.txt",
      mimeType: "text/plain",
      sizeBytes: 7,
      excerpt: "private",
      truncated: false,
    },
  ];
  const hypothesisTestProposals: WorkspaceRecordProposal[] = [
    {
      type: "problem_solving.create_hypothesis_test",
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
      stage_move: null,
      problem_solving_action: null,
      why: "Hypothesis test",
      hypothesis_test_create: {
        target: "PS-0007",
        hypothesis: null,
        test_question: null,
        expected_result: null,
        method: null,
        owner: null,
        planned_date: null,
      },
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
    },
    {
      type: "problem_solving.complete_hypothesis_test",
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
      stage_move: null,
      problem_solving_action: null,
      why: "Hypothesis test",
      hypothesis_test_create: null,
      hypothesis_test_complete: {
        target: "PS-0007",
        hypothesis: null,
        test: null,
        actual_result: null,
        conclusion: null,
      },
      hypothesis_test_cancel: null,
    },
    {
      type: "problem_solving.cancel_hypothesis_test",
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
      stage_move: null,
      problem_solving_action: null,
      why: "Hypothesis test",
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: {
        target: "PS-0007",
        hypothesis: null,
        test: null,
        reason: null,
      },
    },
  ];
  const causeDecisionProposals: WorkspaceRecordProposal[] = [
    {
      ...hypothesisTestProposals[0],
      type: "problem_solving.verify_cause_hypothesis",
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      cause_verify: { target: "PS-0007", hypothesis: null, rationale: null },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      type: "problem_solving.reject_cause_hypothesis",
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      cause_reject: { target: "PS-0007", hypothesis: null, rationale: null },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      type: "problem_solving.verify_current_condition_item",
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      current_condition_verify: {
        target: "PS-0007",
        item: null,
        rationale: null,
      },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      type: "problem_solving.select_countermeasure",
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      countermeasure_select: {
        target: "PS-0007",
        countermeasure: null,
        rationale: null,
      },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      type: "problem_solving.reject_countermeasure",
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      countermeasure_reject: {
        target: "PS-0007",
        countermeasure: null,
        rationale: null,
      },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      type: "problem_solving.link_countermeasure_causes",
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      countermeasure_cause_links: {
        target: "PS-0007",
        countermeasure: null,
        causes: null,
      },
    } as WorkspaceRecordProposal,
  ];
  const sustainClosureProposals: WorkspaceRecordProposal[] = [
    {
      ...hypothesisTestProposals[0],
      type: "problem_solving.update_problem_solving_problem_statement",
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      problem_statement_update: {
        target: "PS-0007",
        problem_statement: null,
        edit_mode: null,
        find_text: null,
      },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      type: "problem_solving.update_problem_solving_target_condition",
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      target_condition_update: {
        target: "PS-0007",
        target_condition: null,
        edit_mode: null,
        find_text: null,
      },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      type: "problem_solving.upsert_problem_solving_sustain_plan",
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      sustain_plan_upsert: {
        target: "PS-0007",
        standardised: null,
        owner: null,
        monitoring: null,
        review_date: null,
      },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      type: "problem_solving.create_problem_solving_lessons_learned",
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      lessons_learned_create: {
        target: "PS-0007",
        what_happened: null,
        what_learned: null,
        standardise: null,
        apply_elsewhere: null,
        notes: null,
      },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      type: "problem_solving.close_problem_solving_case",
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      case_close: { target: "PS-0007", closure_outcome: null, rationale: null },
    } as WorkspaceRecordProposal,
  ];
  const fiveSAuditProposals: WorkspaceRecordProposal[] = [
    [
      "start_five_s_audit",
      "five_s_audit_start",
      { standard: null, area: null, schedule: null },
    ],
    [
      "upsert_five_s_audit_answer",
      "five_s_answer_upsert",
      { target: null, question: null, answer: null, not_applicable: null },
    ],
    [
      "create_five_s_finding",
      "five_s_finding_create",
      {
        target: null,
        observation: null,
        section: null,
        question: null,
        severity: null,
        priority: null,
        action_required: null,
      },
    ],
    [
      "create_five_s_action",
      "five_s_action_create",
      {
        target: null,
        title: null,
        description: null,
        assignee: null,
        due_date: null,
        priority: null,
        section: null,
        question: null,
        finding: null,
      },
    ],
    ["complete_five_s_audit", "five_s_audit_complete", { target: null }],
  ].map(
    ([op, field, value]) =>
      ({
        ...hypothesisTestProposals[0],
        type: "five_s." + op,
        hypothesis_test_create: null,
        hypothesis_test_complete: null,
        hypothesis_test_cancel: null,
        [field as string]: value,
      }) as WorkspaceRecordProposal,
  );
  const gembaWalkProposals: WorkspaceRecordProposal[] = [
    [
      "start_gemba_walk",
      "gemba_walk_start",
      { definition: null, area: null, schedule: null },
    ],
    [
      "upsert_gemba_walk_answer",
      "gemba_answer_upsert",
      { target: null, question: null, answer: null, not_applicable: null },
    ],
    [
      "create_gemba_observation",
      "gemba_observation_create",
      {
        target: null,
        observation: null,
        section: null,
        question: null,
        severity: null,
        priority: null,
        observation_type: null,
      },
    ],
    [
      "create_gemba_action",
      "gemba_action_create",
      {
        target: null,
        title: null,
        description: null,
        assignee: null,
        due_date: null,
        priority: null,
        section: null,
        question: null,
        observation: null,
      },
    ],
    [
      "complete_gemba_walk",
      "gemba_walk_complete",
      { target: null, summary: null },
    ],
  ].map(
    ([op, field, value]) =>
      ({
        ...hypothesisTestProposals[0],
        type: "gemba." + op,
        hypothesis_test_create: null,
        hypothesis_test_complete: null,
        hypothesis_test_cancel: null,
        [field as string]: value,
      }) as WorkspaceRecordProposal,
  );
  const maturityProposals: WorkspaceRecordProposal[] = [
    {
      ...hypothesisTestProposals[0],
      hypothesis_test_create: null,
      type: "maturity.start_maturity_assessment",
      maturity_assessment_start: {
        framework: null,
        unit: null,
        assessment_type: null,
      },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      hypothesis_test_create: null,
      type: "maturity.upsert_maturity_assessment_answer",
      maturity_answer_upsert: {
        target: null,
        question: null,
        answer: null,
        not_applicable: null,
      },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      hypothesis_test_create: null,
      type: "maturity.upsert_maturity_assessment_note",
      maturity_note_upsert: {
        target: null,
        note_kind: null,
        item: null,
        note: null,
      },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      hypothesis_test_create: null,
      type: "maturity.create_maturity_action",
      maturity_action_create: {
        target: null,
        title: null,
        description: null,
        priority: null,
        due_date: null,
        pillar: null,
        criterion: null,
        question: null,
      },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      hypothesis_test_create: null,
      type: "maturity.complete_self_assessment",
      maturity_self_complete: { target: null },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      hypothesis_test_create: null,
      type: "maturity.submit_maturity_assessment",
      maturity_formal_submit: { target: null },
    } as WorkspaceRecordProposal,
  ];
  const ciProjectBenefitProposals: WorkspaceRecordProposal[] = [
    {
      ...hypothesisTestProposals[0],
      hypothesis_test_create: null,
      type: "project.assign_team_member",
      project_team_member_assign: { target: null, person: null, role: null },
    } as WorkspaceRecordProposal,
    {
      ...hypothesisTestProposals[0],
      hypothesis_test_create: null,
      type: "project.complete_phase",
      project_phase_complete: { target: null, phase: null },
    } as WorkspaceRecordProposal,
  ];
  const blockedProposals: WorkspaceRecordProposal[] = [
    {
      type: "recognition.award",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: {
        recipient: "Adriana",
        recognition_type: null,
        title: "Thanks",
        message: "Great support",
        unit: null,
      },
      why: "Recognise the colleague",
    },
    {
      type: "suggestion.implement",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: {
        target: "IDEA-2026-0007",
        implementation_summary: null,
        employee_outcome: "Installed the board.",
      },
      why: "Mark implemented",
    },
    {
      type: "suggestion.create_project",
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
      suggestion_project: { target: "IDEA-2026-0007" },
      why: "Create project",
    },
    {
      type: "suggestion.create_action",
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
      suggestion_action: {
        target: "IDEA-2026-0007",
        title: null,
        description: null,
        due_date: null,
      },
      why: "Create action",
    },
    {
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
      },
      why: "Create benefit",
    },
    {
      type: "project.create_action",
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
      project_action: {
        target: "PROJ-2026-0007",
        due_date: null,
        title: null,
        description: null,
      },
      why: "Create project action",
    },
    {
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
        title: null,
        description: null,
      },
      why: "Create standalone benefit",
    },
    {
      type: "problem_solving.create_containment",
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
      containment: {
        target: "PS-0007",
        rationale: null,
        description: null,
      },
      why: "Create containment",
    },
    {
      type: "problem_solving.create_current_condition_item",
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
      current_condition_item: {
        target: "PS-0007",
        category: null,
        statement: null,
      },
      why: "Create containment",
    },
    {
      type: "problem_solving.create_hypothesis",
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
      hypothesis: {
        target: "PS-0007",
        category: null,
        rationale: null,
        statement: null,
      },
      why: "Create containment",
    },
    {
      type: "suggestion.review",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      why: "Claim the idea",
      suggestion_review: {
        operation: "claim",
        target: "IDEA-2026-0012",
        impact: null,
        effort: null,
        reviewer_notes: null,
        employee_feedback: null,
        implementation_recommendation: null,
      },
    },
    ...(["five_s_audit.start", "gemba_walk.start"] as const).map((type) => ({
      type,
      suggestion: null,
      action: null,
      unit: null,
      setup: {
        names: null,
        name: null,
        review_target_days: null,
        threshold_percent: null,
        areas: null,
      },
      why: "Start activity",
    })),
    {
      type: "maturity_assessment.start",
      suggestion: null,
      action: null,
      unit: null,
      setup: {
        names: null,
        name: "self",
        review_target_days: null,
        threshold_percent: null,
        areas: null,
      },
      why: "Start the assessment",
    },
    {
      type: "project.create",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      why: "Improve flow",
      project: {
        title: "Improve packing",
        unit_id: null,
        owner_membership_id: null,
        problem_statement: null,
        priority: null,
        objective: null,
        expected_impact_summary: null,
        methodology_version_id: null,
      },
    },
    {
      type: "action.update",
      suggestion: null,
      unit: null,
      action: {
        updates: [
          {
            action: "ACT-000001",
            status: "completed",
            due_date: null,
            clear_due_date: false,
            priority: null,
            assignee: null,
          },
        ],
      },
      why: "Complete Action",
    },
    {
      type: "unit.update",
      suggestion: null,
      action: null,
      setup: null,
      unit: {
        updates: [
          {
            name: "Packing",
            unit_type: "department",
            parent: null,
            current_parent: null,
            new_name: null,
          },
        ],
      },
      why: "Reclassify the area",
    },
    {
      type: "unit.create",
      suggestion: null,
      action: null,
      unit: {
        parent: "active_site",
        units: [{ name: "Packing", unit_type: "area" }],
      },
      setup: null,
      why: "Set up the site",
    },
    {
      type: "suggestion_categories.create",
      suggestion: null,
      action: null,
      unit: null,
      setup: {
        names: ["Safety"],
        name: null,
        review_target_days: null,
        threshold_percent: null,
        areas: null,
        email: null,
        display_name: null,
        access: null,
        pack: null,
      },
      why: "Prepare the catalogue",
    },
    {
      type: "problem_solving.create_countermeasure",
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
      countermeasure: {
        target: "PS-0007",
        title: null,
        description: null,
        rationale: null,
      },
      why: "Add countermeasure",
    },
    {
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
      case_activation: { target: "PS-0007", method: null },
      why: "Activate case",
    },
    {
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
      stage_move: { target: "PS-0007", stage: null },
      why: "Move stage",
    },
    {
      type: "problem_solving.create_action",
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
      stage_move: null,
      problem_solving_action: {
        target: "PS-0007",
        title: null,
        description: null,
        expected_result: null,
        context_role: null,
        linked_item: null,
        priority: null,
        due_date: null,
        assignee: null,
      },
      why: "Add linked action",
    },
    ...hypothesisTestProposals,
    ...causeDecisionProposals,
    ...sustainClosureProposals,
    ...fiveSAuditProposals,
    ...gembaWalkProposals,
    ...maturityProposals,
    ...ciProjectBenefitProposals,
    {
      type: "project.record_measurement",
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
      stage_move: null,
      problem_solving_action: null,
      why: "Record one measurement",
      project_measurement: {
        target: "PROJ-2026-0001",
        measure: "Scrap",
        value: "4.50",
        measured_on: null,
      },
    },
  ];
  async function attachmentDraftTurn(
    proposal: WorkspaceRecordProposal,
    withAttachment = true,
  ) {
    const { runCoachAiTurn } = await setup(false);
    const { prepareWorkspaceDraftProposal } =
      await import("@/app/(platform)/platform/leanai/assistant/record-draft-proposal");
    vi.mocked(prepareWorkspaceDraftProposal).mockReset();
    vi.mocked(runCoachAiTurn).mockResolvedValueOnce({
      runId: "run-1",
      assistantMessageId: "assistant-1",
      envelope: {
        message: "Review the draft.",
        suggested_next_step: null,
        permission_note: null,
        follow_up_prompts: [],
        record_proposal: proposal,
      },
      model: "test-model",
      logicalModelClass: "economy",
      externalSources: [],
      usedWebSearch: false,
    });
    const { sendLeanAiAssistantMessage } =
      await import("@/app/(platform)/platform/leanai/assistant/assistant-service");
    return {
      prepareWorkspaceDraftProposal,
      send: () =>
        sendLeanAiAssistantMessage(
          { pathname: "/platform/leanai", message: "Review the attachment" },
          withAttachment ? caseAttachments : [],
        ),
    };
  }

  it("prepares a scoped Problem Solving attachment case without writing it or linking evidence", async () => {
    const { prepareWorkspaceDraftProposal, send } =
      await attachmentDraftTurn(caseProposal);
    vi.mocked(prepareWorkspaceDraftProposal).mockResolvedValueOnce({
      ok: true,
      proposal: caseProposal,
      preview: {
        title: "Review new Problem Solving case draft",
        target: "Problem Solving",
        changes: [],
      },
    });
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-approval-signing-key");
    try {
      await expect(send()).resolves.toMatchObject({
        ok: true,
        envelope: {
          record_proposal: caseProposal,
          message: expect.stringContaining("not saved as evidence"),
        },
        recordApproval: { token: expect.any(String) },
      });
      expect(prepareWorkspaceDraftProposal).toHaveBeenCalledWith(
        expect.objectContaining({
          organisationId: "org-a",
          membershipId: "mem-a",
          site: expect.objectContaining({ activeSiteId: "site-current" }),
          proposal: caseProposal,
        }),
      );
      expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
        "create_problem_solving_case_draft",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(blockedProposals)(
    "blocks attachment proposal $type",
    async (proposal) => {
      const { prepareWorkspaceDraftProposal, send } =
        await attachmentDraftTurn(proposal);
      const result = await send();
      expect(result).toMatchObject({
        ok: true,
        envelope: {
          message: expect.stringContaining(
            "Attachment turns can draft a Suggestion, Action or Problem Solving case only. Ask about other drafts or setup in a separate turn.",
          ),
        },
      });
      expect(result).not.toHaveProperty("recordApproval");
      expect(result).not.toHaveProperty("envelope.record_proposal");
      expect(prepareWorkspaceDraftProposal).not.toHaveBeenCalled();
      expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
        "create_improvement_project",
      );
    },
  );

  it.each(hypothesisTestProposals)(
    "blocks read-only preparation for $type",
    async (proposal) => {
      const { send } = await attachmentDraftTurn(proposal, false);
      const { loadCurrentOrganisationTrial } =
        await import("@/modules/trial/load");
      const { prepareWorkspaceHypothesisTest } =
        await import("@/app/(platform)/platform/leanai/assistant/hypothesis-test-plan");
      vi.mocked(prepareWorkspaceHypothesisTest).mockClear();
      vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
        active: true,
        daysLeft: 0,
        expiresAt: "2026-12-18T00:00:00Z",
        leanAiCreditCap: 0,
        nextStep: null,
        planCode: "trial",
        readOnly: true,
        setup: [],
        siteLimit: 1,
        status: "expired",
      });
      expect(await send()).toMatchObject({
        ok: true,
        envelope: { message: expect.stringContaining("read-only") },
      });
      expect(prepareWorkspaceHypothesisTest).not.toHaveBeenCalled();
    },
  );
  it.each(causeDecisionProposals)(
    "blocks read-only preparation for $type",
    async (proposal) => {
      const { send } = await attachmentDraftTurn(proposal, false);
      const { loadCurrentOrganisationTrial } =
        await import("@/modules/trial/load");
      const { prepareWorkspaceCauseCountermeasureDecision } =
        await import("@/app/(platform)/platform/leanai/assistant/cause-countermeasure-decision-plan");
      vi.mocked(prepareWorkspaceCauseCountermeasureDecision).mockClear();
      vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
        active: true,
        daysLeft: 0,
        expiresAt: "2026-12-18T00:00:00Z",
        leanAiCreditCap: 0,
        nextStep: null,
        planCode: "trial",
        readOnly: true,
        setup: [],
        siteLimit: 1,
        status: "expired",
      });
      expect(await send()).toMatchObject({
        ok: true,
        envelope: { message: expect.stringContaining("read-only") },
      });
      expect(
        prepareWorkspaceCauseCountermeasureDecision,
      ).not.toHaveBeenCalled();
    },
  );
  it.each(sustainClosureProposals)(
    "blocks read-only preparation for $type",
    async (proposal) => {
      const { send } = await attachmentDraftTurn(proposal, false);
      const { loadCurrentOrganisationTrial } =
        await import("@/modules/trial/load");
      const { prepareWorkspaceCaseSustainClosure } =
        await import("@/app/(platform)/platform/leanai/assistant/case-sustain-closure-plan");
      vi.mocked(prepareWorkspaceCaseSustainClosure).mockClear();
      vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
        active: true,
        daysLeft: 0,
        expiresAt: "2026-12-18T00:00:00Z",
        leanAiCreditCap: 0,
        nextStep: null,
        planCode: "trial",
        readOnly: true,
        setup: [],
        siteLimit: 1,
        status: "expired",
      });
      expect(await send()).toMatchObject({
        ok: true,
        envelope: { message: expect.stringContaining("read-only") },
      });
      expect(prepareWorkspaceCaseSustainClosure).not.toHaveBeenCalled();
    },
  );
  it.each(fiveSAuditProposals)(
    "blocks read-only preparation for $type",
    async (proposal) => {
      const { send } = await attachmentDraftTurn(proposal, false);
      const { loadCurrentOrganisationTrial } =
        await import("@/modules/trial/load");
      const { prepareWorkspaceFiveSAudit } =
        await import("@/app/(platform)/platform/leanai/assistant/five-s-audit-plan");
      vi.mocked(prepareWorkspaceFiveSAudit).mockClear();
      vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
        active: true,
        daysLeft: 0,
        expiresAt: "2026-12-18T00:00:00Z",
        leanAiCreditCap: 0,
        nextStep: null,
        planCode: "trial",
        readOnly: true,
        setup: [],
        siteLimit: 1,
        status: "expired",
      });
      expect(await send()).toMatchObject({
        ok: true,
        envelope: { message: expect.stringContaining("read-only") },
      });
      expect(prepareWorkspaceFiveSAudit).not.toHaveBeenCalled();
    },
  );
  it.each([
    [
      blockedProposals[7]!,
      "Add a containment to PS-0007. Scratch that",
      "problem_solving",
    ],
    [
      fiveSAuditProposals[4]!,
      "Complete the Packing audit. Scratch that",
      "five_s",
    ],
    [
      gembaWalkProposals[4]!,
      "Complete the Packing walk. Scratch that",
      "gemba",
    ],
  ] as const)(
    "does not expose a generated card after a verified planner withdrawal: %s",
    async (proposal, message, module) => {
      const { runCoachAiTurn } = await setup(false);
      const { sendLeanAiAssistantMessage } =
        await import("@/app/(platform)/platform/leanai/assistant/assistant-service");
      const { prepareWorkspaceContainment } =
        await import("@/app/(platform)/platform/leanai/assistant/containment-plan");
      const { prepareWorkspaceFiveSAudit } =
        await import("@/app/(platform)/platform/leanai/assistant/five-s-audit-plan");
      const { prepareWorkspaceGembaWalk } =
        await import("@/app/(platform)/platform/leanai/assistant/gemba-walk-plan");
      const prepare =
        module === "problem_solving"
          ? prepareWorkspaceContainment
          : module === "five_s"
            ? prepareWorkspaceFiveSAudit
            : prepareWorkspaceGembaWalk;
      vi.mocked(prepare).mockResolvedValueOnce({
        ok: false,
        message: "OK, I won't make that change.",
      });
      vi.mocked(runCoachAiTurn).mockResolvedValueOnce({
        runId: "run-1",
        assistantMessageId: "assistant-1",
        envelope: {
          message: "Please choose a target.",
          suggested_next_step: null,
          permission_note: null,
          follow_up_prompts: [],
          record_proposal: proposal,
          question_card: {
            questions: [
              {
                id: "case_reference",
                field_key: "case_reference",
                prompt: "Which case?",
                options: [{ label: "PS-0007", value: "PS-0007" }],
                allow_custom: true,
              },
            ],
          },
        },
        model: "test-model",
        logicalModelClass: "economy",
        externalSources: [],
        usedWebSearch: false,
      });
      const result = await sendLeanAiAssistantMessage(
        { pathname: "/platform/leanai", message },
        [],
      );
      expect(result).toMatchObject({
        ok: true,
        envelope: { message: "OK, I won't make that change." },
      });
      expect(result).not.toHaveProperty("recordApproval");
      expect(result).not.toHaveProperty("envelope.question_card");
      expect(prepare).toHaveBeenCalled();
      vi.mocked(prepare).mockClear();
    },
  );

  it.each(
    (
      [
        [
          "Add containment to PS-0007: Quarantine the affected batch",
          "case_reference",
        ],
        ["Activate PS-0007 with A3", "case_activation_method"],
        ["Complete the Packing audit", "five_s_audit_target"],
        ["Complete the Packing walk", "gemba_walk_target"],
      ] as const
    ).flatMap(([request, field]) =>
      [
        request + ". Cancel that please.",
        "My answers: 1) Confirm? → Cancel that please.",
        "Cancel that please.",
      ].map((message) => ({ message, field })),
    ),
  )(
    "suppresses model-only clarification on a polite withdrawal ($field)",
    async ({ message, field }) => {
      const { runCoachAiTurn } = await setup(false);
      const { sendLeanAiAssistantMessage } =
        await import("@/app/(platform)/platform/leanai/assistant/assistant-service");
      vi.mocked(runCoachAiTurn).mockResolvedValueOnce({
        runId: "run-1",
        assistantMessageId: "assistant-1",
        envelope: {
          message: "Please choose a target.",
          suggested_next_step: null,
          permission_note: null,
          follow_up_prompts: [],
          question_card: {
            questions: [
              {
                id: "target",
                field_key: field,
                prompt: "Which target?",
                options: [{ label: "Packing", value: "Packing" }],
                allow_custom: true,
              },
            ],
          },
        },
        model: "test-model",
        logicalModelClass: "economy",
        externalSources: [],
        usedWebSearch: false,
      });
      const result = await sendLeanAiAssistantMessage(
        { pathname: "/platform/leanai", message },
        [],
      );
      expect(result).toMatchObject({
        ok: true,
        envelope: { message: "OK, I won't make that change." },
      });
      expect(result).not.toHaveProperty("recordApproval");
      expect(result).not.toHaveProperty("envelope.question_card");
    },
  );

  it.each([
    ["Submit the forecast for BEN-2026-0001.", "submit_forecast"],
    ["Can we start realisation for BEN-2026-0001?", "start_realisation"],
    ["Mark BEN-2026-0001 as realised;", "mark_realised"],
    ["Submit forecast: BEN-2026-0001", "submit_forecast"],
    ["Submit the forecast", "submit_forecast"],
    ["Start realisation", "start_realisation"],
    ["Mark the benefit as realised", "mark_realised"],
    ...["", "Can we ", "Please "].flatMap((opening) =>
      [
        ["Return BEN-2026-0001 to draft.", "return_to_draft"],
        ["Send BEN-2026-0001 back to draft", "return_to_draft"],
        ["Withdraw BEN-2026-0001?", "withdraw"],
        ["Withdraw the benefit", "withdraw"],
        ["Cancel BEN-2026-0001, thanks", "cancel"],
        ["Cancel the benefit;", "cancel"],
      ].map(([request, op]): [string, string] => [opening + request!, op!]),
    ),
    ...["", "Can we ", "Please "].flatMap((opening) =>
      [
        ["Submit the benefit forecast for BEN-2026-0001.", "submit_forecast"],
        ["Submit benefit forecast BEN-2026-0001?", "submit_forecast"],
        [
          "Submit the benefits forecast for BEN-2026-0001, thanks",
          "submit_forecast",
        ],
        ["Begin realising BEN-2026-0001.", "start_realisation"],
        ["Begin realizing BEN-2026-0001?", "start_realisation"],
        [
          "Start the realisation for BEN-2026-0001, please",
          "start_realisation",
        ],
        ["Mark BEN-2026-0001 as realised -", "mark_realised"],
      ].map(([request, op]): [string, string] => [opening + request!, op!]),
    ),
  ])(
    "routes Benefit lifecycle through server planner: %s",
    async (message, op) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const planner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/benefit-lifecycle-plan")
        ).prepareWorkspaceBenefitLifecycle,
      );
      planner
        .mockReset()
        .mockResolvedValue({ ok: false, message: "Benefit planner reached" });
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message,
      });
      expect(result).toMatchObject({
        ok: true,
        envelope: {
          message: expect.stringContaining("Benefit planner reached"),
        },
      });
      expect(planner).toHaveBeenCalledWith(
        expect.objectContaining({
          proposal: expect.objectContaining({ type: "benefit." + op }),
          userTexts: expect.arrayContaining([message]),
        }),
      );
      expect(
        rpc.mock.calls
          .map(([name]) => name)
          .some((name) =>
            [
              "submit_benefit_forecast",
              "start_benefit_realisation",
              "mark_benefit_realised",
              "approve_benefit_forecast",
              "record_benefit_validation",
            ].includes(name),
          ),
      ).toBe(false);
    },
  );
  it.each([
    [
      "Submit the forecast for BEN-2026-0001",
      "submit_forecast",
      "Actually use BEN-2026-0002",
    ],
    [
      "Start realisation for BEN-2026-0001",
      "start_realisation",
      "Change it to BEN-2026-0002",
    ],
    [
      "Mark BEN-2026-0001 as realised",
      "mark_realised",
      "My answers: 1) Which Benefit? → BEN-2026-0002",
    ],
    ...[
      ["Submit the forecast for BEN-2026-0001", "submit_forecast"],
      ["Start realisation for BEN-2026-0001", "start_realisation"],
      ["Mark BEN-2026-0001 as realised", "mark_realised"],
      ["Return BEN-2026-0001 to draft", "return_to_draft"],
      ["Withdraw BEN-2026-0001", "withdraw"],
      ["Cancel BEN-2026-0001", "cancel"],
    ].flatMap(([request, op]) =>
      [
        "Can you change it to Energy reduction Phase Two?",
        "Could you use Energy reduction Phase Two please",
        "Actually, can you change it to BEN-2026-0002?",
        "Please use Energy reduction Phase Two",
        "Use Energy reduction Phase Two instead",
        "Can we change it to Energy reduction (night)?",
        "My answers: 1) Which Benefit? → Could you use Energy reduction Phase Two please",
      ].map((correction): [string, string, string] => [
        request!,
        op!,
        correction,
      ]),
    ),
  ])(
    "continues a pending Benefit correction %s",
    async (request, op, correction) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const planner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/benefit-lifecycle-plan")
        ).prepareWorkspaceBenefitLifecycle,
      );
      const q = {
        ok: false as const,
        message: "Which Benefit?",
        questionCard: {
          questions: [
            {
              id: "benefit_q",
              field_key: "benefit_reference",
              prompt: "Which Benefit?",
              options: [{ label: "BEN-2026-0001", value: "BEN-2026-0001" }],
              allow_custom: true,
            },
          ],
        },
      };
      planner.mockReset().mockResolvedValueOnce(q);
      expect(
        await sendLeanAiAssistantMessageAction({
          pathname: "/platform/leanai",
          message: request,
        }),
      ).toMatchObject({
        ok: true,
        envelope: {
          question_card: { questions: [{ field_key: "benefit_reference" }] },
        },
      });
      const detail = coachSessionDetail("site-current");
      detail.messages[0]!.content = request;
      detail.messages.push({
        id: "assistant-1",
        role: "assistant",
        content: "Which Benefit?",
        created_at: "2026-10-02T12:00:01.000Z",
      });
      const previous = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, ...args) =>
        name === "get_ai_session_detail"
          ? { data: detail, error: null }
          : previous(name, ...args),
      );
      planner.mockClear().mockResolvedValue({
        ok: false,
        message: "Benefit correction reached",
      });
      expect(
        await sendLeanAiAssistantMessageAction({
          pathname: "/platform/leanai",
          message: correction,
          sessionId: "session-1",
        }),
      ).toMatchObject({
        ok: true,
        envelope: {
          message: expect.stringContaining("Benefit correction reached"),
        },
      });
      expect(planner).toHaveBeenCalledWith(
        expect.objectContaining({
          proposal: expect.objectContaining({ type: "benefit." + op }),
          userTexts: expect.arrayContaining([request, correction]),
        }),
      );
      expect(
        rpc.mock.calls
          .map(([name]) => name)
          .some((name) =>
            [
              "submit_benefit_forecast",
              "start_benefit_realisation",
              "mark_benefit_realised",
              "approve_benefit_forecast",
              "record_benefit_validation",
            ].includes(name),
          ),
      ).toBe(false);
    },
  );
  it.each([
    ...[
      "Submit the forecast for BEN-2026-0001",
      "Return BEN-2026-0001 to draft",
      "Withdraw BEN-2026-0001",
      "Cancel BEN-2026-0001",
      "Hold PROJ-2026-0001",
      "Start PROJ-2026-0001",
    ].flatMap((request) =>
      [
        "Cancel that, thanks",
        "Withdraw the request",
        "Withdraw that",
        "Cancel the request for BEN-2026-0001",
        "My answers: 1) Confirm? → Never mind",
        "My answers: 1) Confirm? → No",
      ].map((followup) => [request, followup] as const),
    ),
  ])(
    "withdraws a pending lifecycle request: %s / %s",
    async (request, followup) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const benefitPlanner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/benefit-lifecycle-plan")
        ).prepareWorkspaceBenefitLifecycle,
      );
      const projectPlanner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-lifecycle-plan")
        ).prepareWorkspaceCiProjectLifecycle,
      );
      const q = {
        ok: false as const,
        message: "Choose the record.",
        questionCard: {
          questions: [
            {
              id: "reference",
              field_key: request.includes("PROJ-")
                ? "project_reference"
                : "benefit_reference",
              prompt: "Choose the record.",
              options: [],
              allow_custom: true,
            },
          ],
        },
      };
      benefitPlanner.mockReset().mockResolvedValueOnce(q);
      projectPlanner.mockReset().mockResolvedValueOnce(q);
      expect(
        await sendLeanAiAssistantMessageAction({
          pathname: "/platform/leanai",
          message: request,
        }),
      ).toMatchObject({
        ok: true,
        envelope: { question_card: expect.anything() },
      });
      const detail = coachSessionDetail("site-current");
      detail.messages[0]!.content = request;
      detail.messages.push({
        id: "assistant-1",
        role: "assistant",
        content: "Choose the record.",
        created_at: "2026-10-02T12:00:01.000Z",
      });
      const previous = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, ...args) =>
        name === "get_ai_session_detail"
          ? { data: detail, error: null }
          : previous(name, ...args),
      );
      benefitPlanner.mockClear();
      projectPlanner.mockClear();
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: followup,
        sessionId: "session-1",
      });
      expect(result).toMatchObject({
        ok: true,
        envelope: { message: "OK, I won't make that change." },
      });
      expect(result).not.toHaveProperty("recordApproval");
      expect(result).not.toHaveProperty("envelope.question_card");
      expect(benefitPlanner).not.toHaveBeenCalled();
      expect(projectPlanner).not.toHaveBeenCalled();
    },
  );
  it.each<[string, string, string]>([
    ...["Submit the forecast for BEN-2026-0001", "Hold PROJ-2026-0001"].flatMap(
      (request) =>
        [
          ["Return BEN-2026-0002 to draft", "return_to_draft"],
          ["Submit the forecast for BEN-2026-0002", "submit_forecast"],
          ["Start realisation for BEN-2026-0002", "start_realisation"],
          ["Mark BEN-2026-0002 as realised", "mark_realised"],
        ].map(
          ([followup, op]) =>
            [request, followup!, op!] as [string, string, string],
        ),
    ),
    ["Submit the forecast for BEN-2026-0001", "Cancel BEN-2026-0002", "cancel"],
    ["Return BEN-2026-0001 to draft", "Withdraw BEN-2026-0002", "withdraw"],
    ["Hold PROJ-2026-0001", "Cancel BEN-2026-0002", "cancel"],
    ["Start PROJ-2026-0001", "Withdraw BEN-2026-0002", "withdraw"],
  ])(
    "states that the new Benefit request replaces the old proposal: %s",
    async (request, followup, op) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const benefitPlanner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/benefit-lifecycle-plan")
        ).prepareWorkspaceBenefitLifecycle,
      );
      const projectPlanner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-lifecycle-plan")
        ).prepareWorkspaceCiProjectLifecycle,
      );
      const q = {
        ok: false as const,
        message: "Choose the record.",
        questionCard: {
          questions: [
            {
              id: "reference",
              field_key: request.includes("PROJ-")
                ? "project_reference"
                : "benefit_reference",
              prompt: "Choose the record.",
              options: [],
              allow_custom: true,
            },
          ],
        },
      };
      benefitPlanner.mockReset().mockResolvedValueOnce(q);
      projectPlanner.mockReset().mockResolvedValueOnce(q);
      expect(
        await sendLeanAiAssistantMessageAction({
          pathname: "/platform/leanai",
          message: request,
        }),
      ).toMatchObject({
        ok: true,
        envelope: { question_card: expect.anything() },
      });
      const detail = coachSessionDetail("site-current");
      detail.messages[0]!.content = request;
      detail.messages.push({
        id: "assistant-1",
        role: "assistant",
        content: "Choose the record.",
        created_at: "2026-10-02T12:00:01.000Z",
      });
      const previous = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, ...args) =>
        name === "get_ai_session_detail"
          ? { data: detail, error: null }
          : previous(name, ...args),
      );
      benefitPlanner.mockReset().mockResolvedValue({
        ok: false,
        message: "Benefit replacement reached",
      });
      projectPlanner.mockClear();
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: followup,
        sessionId: "session-1",
      });
      expect(result).toMatchObject({
        ok: true,
        envelope: {
          message: expect.stringContaining("replaces your previous proposal"),
        },
      });
      expect(benefitPlanner).toHaveBeenCalledWith(
        expect.objectContaining({
          proposal: expect.objectContaining({ type: "benefit." + op }),
          userTexts: expect.arrayContaining([request, followup]),
        }),
      );
      expect(projectPlanner).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty("recordApproval");
    },
  );
  it.each(["Thanks", "Please", "Now", "OK", "Cheers", "Today"])(
    "routes a unique courtesy-named Benefit only without a pending request: %s",
    async (title) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const benefitModule =
        await import("@/app/(platform)/platform/leanai/assistant/benefit-lifecycle-plan");
      const literal = vi
        .spyOn(benefitModule, "benefitLifecycleCourtesyCancellation")
        .mockResolvedValue(true);
      const planner = vi.mocked(benefitModule.prepareWorkspaceBenefitLifecycle);
      planner.mockReset().mockResolvedValue({
        ok: false,
        message: "Literal Benefit cancel reached",
      });
      try {
        const result = await sendLeanAiAssistantMessageAction({
          pathname: "/platform/leanai",
          message: "Cancel " + title,
        });
        expect(result).toMatchObject({
          ok: true,
          envelope: {
            message: expect.stringContaining("Literal Benefit cancel reached"),
          },
        });
        expect(planner).toHaveBeenCalledWith(
          expect.objectContaining({
            allowCourtesyCancellation: true,
            proposal: expect.objectContaining({ type: "benefit.cancel" }),
          }),
        );
      } finally {
        literal.mockRestore();
      }
    },
  );
  it.each([
    "Cancel Thanks",
    "Cancel Please",
    "Cancel Now",
    "Cancel OK",
    "Cancel Cheers",
    "Cancel Today",
    "Cancel",
  ])(
    "courtesy cancellation withdraws with pending Benefit: %s",
    async (followup) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const benefitModule =
        await import("@/app/(platform)/platform/leanai/assistant/benefit-lifecycle-plan");
      const literal = vi
        .spyOn(benefitModule, "benefitLifecycleCourtesyCancellation")
        .mockResolvedValue(true);
      const planner = vi.mocked(benefitModule.prepareWorkspaceBenefitLifecycle);
      const request = "Submit the forecast for BEN-2026-0001";
      const q = {
        ok: false as const,
        message: "Which Benefit?",
        questionCard: {
          questions: [
            {
              id: "reference",
              field_key: "benefit_reference",
              prompt: "Which Benefit?",
              options: [],
              allow_custom: true,
            },
          ],
        },
      };
      planner.mockReset().mockResolvedValueOnce(q);
      try {
        await sendLeanAiAssistantMessageAction({
          pathname: "/platform/leanai",
          message: request,
        });
        const detail = coachSessionDetail("site-current");
        detail.messages[0]!.content = request;
        detail.messages.push({
          id: "assistant-1",
          role: "assistant",
          content: "Which Benefit?",
          created_at: "2026-10-02T12:00:01.000Z",
        });
        const previous = rpc.getMockImplementation()!;
        rpc.mockImplementation(async (name, ...args) =>
          name === "get_ai_session_detail"
            ? { data: detail, error: null }
            : previous(name, ...args),
        );
        planner.mockClear();
        literal.mockClear();
        const result = await sendLeanAiAssistantMessageAction({
          pathname: "/platform/leanai",
          message: followup,
          sessionId: "session-1",
        });
        expect(result).toMatchObject({
          ok: true,
          envelope: { message: "OK, I won't make that change." },
        });
        expect(result).not.toHaveProperty("recordApproval");
        expect(literal).not.toHaveBeenCalled();
        expect(planner).not.toHaveBeenCalled();
      } finally {
        literal.mockRestore();
      }
    },
  );
  it.each([
    ["Set planned start date of Guard retrofit to 2026-01-05", true],
    ["Change planned end date of Guard retrofit to 2026-03-01", true],
    [
      "Could you set the planned start date of PROJ-2026-0001 to 2026-01-05 please?",
      true,
    ],
    ["Set planned start date of the audit to Monday", false],
    ["Set planned end date of training to Monday", false],
    ["Set planned start date of Guard retrofit Phase Two to 2026-01-05", false],
  ] as const)(
    "Step 42 exact planned-date routing: %s",
    async (message, expected) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const access =
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan");
      const planner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-charter-plan")
        ).prepareWorkspaceCiProjectCharter,
      );
      const scope = vi.spyOn(access, "scope").mockResolvedValue({
        site: { id: "site-current" },
        unitIds: ["site-current"],
      } as Awaited<ReturnType<typeof access.scope>>);
      const catalogue = vi
        .spyOn(access, "loadCiProjectCatalogue")
        .mockResolvedValue([
          {
            id: "p1",
            name: "Guard retrofit",
            aliases: ["PROJ-2026-0001"],
            label: "Guard retrofit · PROJ-2026-0001",
            disambiguator: "2026-10-02",
            project: { id: "p1" },
          },
        ] as Awaited<ReturnType<typeof access.loadCiProjectCatalogue>>);
      planner.mockReset().mockResolvedValue({
        ok: false,
        message: "Change methodology or planned dates on the CI Project page.",
      });
      try {
        const result = await sendLeanAiAssistantMessageAction({
          pathname: "/platform/leanai",
          message,
        });
        expect(result.ok).toBe(true);
        if (expected) {
          expect(planner).toHaveBeenCalledWith(
            expect.objectContaining({
              userTexts: expect.arrayContaining([message]),
            }),
          );
          expect(result).toMatchObject({
            envelope: {
              message: expect.stringContaining(
                "Change methodology or planned dates on the CI Project page.",
              ),
            },
          });
        } else expect(planner).not.toHaveBeenCalled();
        expect(result).not.toHaveProperty("recordApproval");
        expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
          "update_ci_project_draft",
        );
      } finally {
        scope.mockRestore();
        catalogue.mockRestore();
      }
    },
  );
  it.each([
    "Set the objective of PROJ-2026-0001 to Cut scrap please.",
    "Can we change the title of PROJ-2026-0001 to Reduce scrap?",
    "Rename PROJ-2026-0001 to Better title",
    "Set PROJ-2026-0001 priority to high",
    "Problem statement of PROJ-2026-0001: Scrap increasing",
  ])("routes charter edit to server planner: %s", async (message) => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    const planner = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-charter-plan")
      ).prepareWorkspaceCiProjectCharter,
    );
    planner
      .mockReset()
      .mockResolvedValue({ ok: false, message: "Charter planner reached" });
    const result = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message,
    });
    expect(result).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("Charter planner reached") },
    });
    expect(planner).toHaveBeenCalledWith(
      expect.objectContaining({
        proposal: expect.objectContaining({ type: "project.edit_charter" }),
        userTexts: expect.arrayContaining([message]),
      }),
    );
    expect(
      rpc.mock.calls.some(([name]) => name === "update_ci_project_draft"),
    ).toBe(false);
  });
  it.each([
    "Record a measurement on PROJ-2026-0001",
    "Record a reading of 4.5 for Scrap on PROJ-2026-0001",
    "Can we record the value 7 for KPI Scrap on PROJ-2026-0001?",
    "Record Scrap on PROJ-2026-0001 as -3",
    "Scrap on PROJ-2026-0001 measured 0",
    "Record a measurement",
  ])(
    "routes measurement requests to the server planner: %s",
    async (message) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const m =
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan");
      const planner = vi.mocked(m.prepareWorkspaceCiProjectMeasurement);
      planner.mockReset().mockResolvedValue({
        ok: false,
        message: "Measurement planner reached",
      });
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message,
      });
      expect(result).toMatchObject({
        ok: true,
        envelope: {
          message: expect.stringContaining("Measurement planner reached"),
        },
      });
      expect(planner).toHaveBeenCalledWith(
        expect.objectContaining({
          proposal: expect.objectContaining({
            type: "project.record_measurement",
          }),
          userTexts: expect.arrayContaining([message]),
        }),
      );
      expect(
        rpc.mock.calls.some(([name]) => name === "record_metric_measurement"),
      ).toBe(false);
    },
  );
  it("signs a scoped measurement approval without calling the write RPC", async () => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    const m =
      await import("@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan");
    const planner = vi.mocked(m.prepareWorkspaceCiProjectMeasurement);
    const plan: import("@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan").CiProjectMeasurementPlan =
      {
        operation: "record_measurement",
        projectId: "11111111-1111-4111-8111-111111111111",
        metricId: "22222222-2222-4222-8222-222222222222",
        unitId: "site-current",
        siteId: "site-current",
        preparedAt: Date.now(),
        snapshotHash: "signed snapshot",
        status: "active",
        value: "4.50",
        measuredAt: null,
        measurementIds: [],
      };
    planner.mockReset().mockResolvedValue({
      ok: true,
      ciProjectMeasurementPlan: plan,
      preview: {
        title: "Record measurement",
        target: "CI Projects",
        changes: [{ label: "Measured value", value: "4.50" }],
        note: "A recorded measurement cannot be edited or removed afterwards.",
      },
    });
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-approval-signing-key");
    try {
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: "Record Scrap on PROJ-2026-0001 as 4.50",
      });
      expect(result).toMatchObject({
        ok: true,
        envelope: { record_proposal: { type: "project.record_measurement" } },
        recordApproval: {
          token: expect.any(String),
          preview: {
            note: "A recorded measurement cannot be edited or removed afterwards.",
          },
        },
      });
      expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
        "record_metric_measurement",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each([
    ["Add a note: checked", "note"],
    ["on 2026-12-20", "replace"],
    ["5.50", "replace"],
    ["Could you change the value to 5?", "replace"],
    ["on 2026-02-30", "invalid"],
    ["7.", "invalid"],
    ["Cancel that", "withdraw"],
    ["Thanks", "unrelated"],
  ])("Step 42 pending measurement follow-up: %s", async (followup, mode) => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    const planner = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan")
      ).prepareWorkspaceCiProjectMeasurement,
    );
    const request = "Record Scrap on PROJ-2026-0001 as 4.50";
    const plan = {
      operation: "record_measurement" as const,
      projectId: "11111111-1111-4111-8111-111111111111",
      metricId: "22222222-2222-4222-8222-222222222222",
      unitId: "site-current",
      siteId: "site-current",
      preparedAt: Date.now(),
      snapshotHash: "signed snapshot",
      status: "active",
      value: "4.50",
      measuredAt: null,
      measurementIds: [],
    };
    const valid = {
      ok: true as const,
      ciProjectMeasurementPlan: plan,
      preview: {
        title: "Record measurement",
        target: "CI Projects",
        changes: [{ label: "Measured value", value: "4.50" }],
        note: "A recorded measurement cannot be edited or removed afterwards.",
      },
    };
    planner.mockReset().mockResolvedValue(valid);
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-approval-signing-key");
    try {
      const first = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: request,
      });
      expect(first).toHaveProperty("recordApproval.token");
      const detail = coachSessionDetail("site-current");
      detail.messages[0]!.content = request;
      detail.messages.push({
        id: "assistant-1",
        role: "assistant",
        content: "Approve the measurement",
        created_at: "2026-10-02T12:00:01.000Z",
      });
      const previous = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, ...args) =>
        name === "get_ai_session_detail"
          ? { data: detail, error: null }
          : previous(name, ...args),
      );
      planner.mockReset().mockResolvedValue(
        mode === "replace"
          ? valid
          : {
              ok: false,
              message:
                mode === "withdraw"
                  ? "OK, I won't make that change."
                  : mode === "note"
                    ? "Notes on measurements are added on the CI Project page. The pending measurement has no note."
                    : "Enter the measured value as a number, such as 7 or 4.5.",
            },
      );
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: followup!,
        sessionId: "session-1",
      });
      expect(result.ok).toBe(true);
      if (mode === "note") {
        expect(result).toMatchObject({
          envelope: {
            message:
              "Notes on measurements are added on the CI Project page. The pending measurement has no note.",
          },
        });
        expect(planner).toHaveBeenCalledWith(
          expect.objectContaining({
            pendingApproval: true,
            userTexts: expect.arrayContaining([request, followup]),
          }),
        );
      } else if (mode === "unrelated") {
        expect(planner).not.toHaveBeenCalled();
      } else {
        expect(planner).toHaveBeenCalledWith(
          expect.objectContaining({
            pendingApproval: true,
            userTexts: expect.arrayContaining([request, followup]),
          }),
        );
      }
      if (mode === "replace") {
        expect(result).toHaveProperty("recordApproval.token");
        expect(result).toMatchObject({
          envelope: {
            message: expect.stringContaining(
              "The new measurement proposal replaces your previous proposal.",
            ),
          },
        });
      } else {
        expect(result).not.toHaveProperty("recordApproval");
      }
      expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
        "record_metric_measurement",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each([
    "Show metrics on PROJ-2026-0001",
    "Add a success measure called Scrap to PROJ-2026-0001",
    "Remove the Scrap measure from PROJ-2026-0001",
    "Rename the metric Scrap on PROJ-2026-0001",
    "Add a containment measure to PS-0007",
    "Set the objective of PROJ-2026-0001 to Cut scrap",
    "Approve PROJ-2026-0001",
    "Create a project",
    "Submit forecast BEN-2026-0001",
    "Record a finding in the 5S audit",
    "Complete the Gemba walk",
  ])("does not steal other requests for measurement: %s", async (message) => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    const planner = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan")
      ).prepareWorkspaceCiProjectMeasurement,
    );
    planner.mockReset();
    await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message,
    });
    expect(planner).not.toHaveBeenCalled();
  });
  function reviewRoutingCatalogue() {
    from.mockImplementation((table: string) => {
      const data =
        table === "training_sessions"
          ? ["Fire safety refresher", "Training session rollout"].map(
              (title, i) => ({
                id: "training-" + i,
                organisation_id: "org-a",
                site_unit_id: "site-current",
                title,
                scheduled_start: null,
              }),
            )
          : table === "ci_projects"
            ? [
                "Guard retrofit",
                "Training session rollout",
                "Session redesign",
                "Fire safety refresher",
              ].map((title, i) => ({
                id: "project-" + i,
                organisation_id: "org-a",
                site_unit_id: "site-current",
                title,
                project_number: "PROJ-2026-000" + (i + 1),
              }))
            : [];
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        order: () => q,
        range: async () => ({ data, error: null }),
      };
      return q;
    });
    const prior = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name, ...args) =>
      name === "get_people_directory"
        ? {
            data: {
              people: [
                {
                  membership_id: "00000000-0000-4000-8000-000000000001",
                  display_name: "Sam Jones",
                  status: "active",
                },
                {
                  membership_id: "00000000-0000-4000-8000-000000000002",
                  display_name: "Ada Smith",
                  status: "active",
                },
              ],
              total_count: 2,
              page_size: 100,
            },
            error: null,
          }
        : prior(name, ...args),
    );
  }
  it.each([
    [
      "Add project action called Book a room to Guard retrofit",
      "project.create_action",
    ],
    [
      "Add project action called Book a training session to Guard retrofit",
      "project.create_action",
    ],
    ["Add savings of 500 to Guard retrofit", "project.create_benefit"],
    ["Add two measures to Guard retrofit", "project.add_metric"],
    [
      "Add case action Provide training to PS-2026-0001",
      "problem_solving.create_action",
    ],
    [
      "Add item lack of training to current condition",
      "problem_solving.create_current_condition_item",
    ],
    ["Add recognition for Sam Jones for training others", "recognition.award"],
    ["Add standalone benefit from training", "benefit.create_standalone"],
    [
      "Add details about missing training",
      "problem_solving.update_problem_solving_problem_statement",
    ],
    ["Add project to improve training", "project.create"],
    [
      "Add a question note for Training session rollout in the self maturity assessment: Check tomorrow",
      "maturity.upsert_maturity_assessment_note",
    ],
    ["Add Ada Smith to Session redesign", "project.assign_team_member"],
  ] as const)(
    "keeps main's model-driven handler and original request: %s",
    async (message, type) => {
      const { sendLeanAiAssistantMessageAction, runCoachAiTurn } =
        await setup(false);
      reviewRoutingCatalogue();
      const prior = await vi.mocked(runCoachAiTurn).getMockImplementation()!(
        {} as never,
      );
      const { emptyProjectMetricProposal } =
        await import("@/platform/ai/workspace-interactive");
      const proposal =
        type === "project.add_metric"
          ? emptyProjectMetricProposal(type)
          : [
              ...blockedProposals,
              ...sustainClosureProposals,
              ...maturityProposals,
              ...ciProjectBenefitProposals,
            ].find((p) => p.type === type);
      expect(proposal).toBeDefined();
      vi.mocked(runCoachAiTurn).mockResolvedValueOnce({
        ...prior,
        envelope: { ...prior.envelope, record_proposal: proposal! },
      });
      const maturityModule =
        await import("@/app/(platform)/platform/leanai/assistant/lean-maturity-plan");
      const maturityAccess =
        type === "maturity.upsert_maturity_assessment_note"
          ? vi
              .spyOn(maturityModule, "checkMaturityAccess")
              .mockResolvedValue(null)
          : null;
      const maturityPlanner = vi.spyOn(
        maturityModule,
        "prepareWorkspaceLeanMaturity",
      );
      const planners = {
        "project.create_action": (
          await import("@/app/(platform)/platform/leanai/assistant/project-action-plan")
        ).prepareWorkspaceProjectAction,
        "project.create_benefit": (
          await import("@/app/(platform)/platform/leanai/assistant/project-benefit-plan")
        ).prepareWorkspaceProjectBenefit,
        "project.add_metric": (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-metric-plan")
        ).prepareWorkspaceCiProjectMetric,
        "problem_solving.create_action": (
          await import("@/app/(platform)/platform/leanai/assistant/problem-solving-action-plan")
        ).prepareWorkspaceProblemSolvingAction,
        "problem_solving.create_current_condition_item": (
          await import("@/app/(platform)/platform/leanai/assistant/current-condition-item-plan")
        ).prepareWorkspaceCurrentConditionItem,
        "recognition.award": (
          await import("@/app/(platform)/platform/leanai/assistant/recognition-award-plan")
        ).prepareWorkspaceRecognitionAward,
        "benefit.create_standalone": (
          await import("@/app/(platform)/platform/leanai/assistant/standalone-benefit-plan")
        ).prepareWorkspaceStandaloneBenefit,
        "problem_solving.update_problem_solving_problem_statement": (
          await import("@/app/(platform)/platform/leanai/assistant/case-sustain-closure-plan")
        ).prepareWorkspaceCaseSustainClosure,
        "project.create": (
          await import("@/app/(platform)/platform/leanai/assistant/record-draft-proposal")
        ).prepareWorkspaceDraftProposal,
        "maturity.upsert_maturity_assessment_note": maturityPlanner,
        "project.assign_team_member": (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan")
        ).prepareWorkspaceCiProjectBenefit,
      };
      const chosen = planners[type] as unknown as ReturnType<typeof vi.fn>;
      for (const planner of Object.values(planners))
        (planner as unknown as ReturnType<typeof vi.fn>)
          .mockReset()
          .mockResolvedValue({
            ok: false,
            message: "Original handler reached",
          });
      const training = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/training-session-participant-plan")
        ).prepareWorkspaceTrainingParticipant,
      );
      training
        .mockReset()
        .mockResolvedValue({ ok: false, message: "Wrong training handler" });
      try {
        const result = await sendLeanAiAssistantMessageAction({
          pathname: "/platform/leanai",
          message,
        });
        expect(result.ok).toBe(true);
        expect(runCoachAiTurn).toHaveBeenCalledWith(
          expect.objectContaining({ userMessage: message }),
        );
        expect(training).not.toHaveBeenCalled();
        expect(chosen).toHaveBeenCalledWith(
          expect.objectContaining({
            proposal: expect.objectContaining({ type }),
            ...(type === "project.create"
              ? {}
              : { userTexts: expect.arrayContaining([message]) }),
          }),
        );
        for (const [other, planner] of Object.entries(planners))
          if (other !== type) expect(planner).not.toHaveBeenCalled();
      } finally {
        maturityPlanner.mockRestore();
        maturityAccess?.mockRestore();
      }
    },
  );
  it.each([
    "Add completion to Guard retrofit",
    "Add a comment to Guard retrofit",
    "Add root cause to Guard retrofit",
    "Add phase Define to Guard retrofit",
    "Add a comment to Fire safety refresher",
    "Add a comment to Training session rollout",
    "Add Sam Jones to Fire safety refresher if ready",
    "Don't add Sam Jones to Fire safety refresher",
  ])(
    "does not invent a team or training operation for model-free request: %s",
    async (message) => {
      const { sendLeanAiAssistantMessageAction, runCoachAiTurn } =
        await setup(false);
      reviewRoutingCatalogue();
      const project = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan")
        ).prepareWorkspaceCiProjectBenefit,
      );
      const training = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/training-session-participant-plan")
        ).prepareWorkspaceTrainingParticipant,
      );
      project
        .mockReset()
        .mockResolvedValue({ ok: false, message: "Wrong team handler" });
      training
        .mockReset()
        .mockResolvedValue({ ok: false, message: "Wrong training handler" });
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message,
      });
      expect(result.ok).toBe(true);
      expect(project).not.toHaveBeenCalled();
      expect(training).not.toHaveBeenCalled();
      if (result.ok)
        expect(
          result.envelope.question_card?.questions.some(
            (q) => q.field_key === "training_participant_module",
          ),
        ).not.toBe(true);
      expect(runCoachAiTurn).toHaveBeenCalledWith(
        expect.objectContaining({ userMessage: message }),
      );
    },
  );
  it.each([
    "Remove the success measure on Training session rollout",
    "Remove a metric from Fire safety refresher",
  ])("preserves deterministic metric removal guidance: %s", async (message) => {
    const { sendLeanAiAssistantMessageAction, runCoachAiTurn } =
      await setup(false);
    reviewRoutingCatalogue();
    const training = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/training-session-participant-plan")
      ).prepareWorkspaceTrainingParticipant,
    );
    training.mockReset();
    const result = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message,
    });
    expect(result).toMatchObject({
      ok: true,
      envelope: {
        message: "Use the CI Project page to edit or remove success measures.",
      },
    });
    expect(training).not.toHaveBeenCalled();
    expect(runCoachAiTurn).not.toHaveBeenCalled();
  });
  it("routes training participant removal for a session-only title", async () => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    reviewRoutingCatalogue();
    const priorFrom = from.getMockImplementation()!;
    from.mockImplementation((table: string) =>
      table === "ci_projects"
        ? {
            select: () => {
              const q = {
                eq: () => q,
                in: () => q,
                order: () => q,
                range: async () => ({ data: [], error: null }),
              };
              return q;
            },
          }
        : priorFrom(table),
    );
    const training = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/training-session-participant-plan")
      ).prepareWorkspaceTrainingParticipant,
    );
    training.mockReset().mockResolvedValue({
      ok: false,
      message: "Removal planner reached.",
    });
    const message = "Remove Sam Jones from Fire safety refresher";
    const result = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message,
    });
    expect(training).toHaveBeenCalledWith(
      expect.objectContaining({
        proposal: expect.objectContaining({
          type: "training.remove_session_participant",
        }),
        userTexts: expect.arrayContaining([message]),
      }),
    );
    expect(result.ok && result.envelope.message).toContain(
      "Removal planner reached.",
    );
  });
  it("does not reuse a collision team request as the history for a later model-driven operation", async () => {
    const { sendLeanAiAssistantMessageAction, runCoachAiTurn } =
      await setup(false);
    reviewRoutingCatalogue();
    const project = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan")
      ).prepareWorkspaceCiProjectBenefit,
    );
    const action = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/project-action-plan")
      ).prepareWorkspaceProjectAction,
    );
    const teamQuestion = {
      ok: false as const,
      message: "Which team role should this person have?",
      questionCard: {
        questions: [
          {
            id: "role",
            field_key: "project_team_role",
            prompt: "Which team role should this person have?",
            options: [],
            allow_custom: true,
          },
        ],
      },
    };
    project.mockReset().mockResolvedValue(teamQuestion);
    action
      .mockReset()
      .mockResolvedValue({ ok: false, message: "Action reached" });
    const original = "Add Sam Jones to Fire safety refresher";
    const selection =
      "My answers: 1) Did you mean the CI Project or the training session? → CI Project";
    const first = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message: original,
    });
    expect(
      first.ok && first.envelope.question_card?.questions[0]?.field_key,
    ).toBe("training_participant_module");
    await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message: selection,
    });
    expect(project).toHaveBeenCalledWith(
      expect.objectContaining({
        userTexts: ['Add Sam Jones to the team of "Fire safety refresher"'],
      }),
    );
    const detail = coachSessionDetail("site-current");
    detail.messages[0]!.content = "Earlier request context";
    detail.messages.push(
      {
        id: "selection",
        role: "user",
        content: selection,
        created_at: "2026-10-02T12:00:00.000Z",
      },
      {
        id: "assistant-1",
        role: "assistant",
        content: "Which team role should this person have?",
        created_at: "2026-10-02T12:00:01.000Z",
      },
    );
    const priorRpc = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name, ...args) =>
      name === "get_ai_session_detail"
        ? { data: detail, error: null }
        : priorRpc(name, ...args),
    );
    project.mockClear();
    const prior = await vi.mocked(runCoachAiTurn).getMockImplementation()!(
      {} as never,
    );
    vi.mocked(runCoachAiTurn).mockResolvedValueOnce({
      ...prior,
      envelope: {
        ...prior.envelope,
        record_proposal: blockedProposals.find(
          (p) => p.type === "project.create_action",
        )!,
      },
    });
    const message =
      "Add project action called Book a training session to Guard retrofit";
    await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message,
      sessionId: "session-1",
    });
    expect(action).toHaveBeenCalledWith(
      expect.objectContaining({
        userTexts: ["Earlier request context", selection, message],
      }),
    );
    expect(project).not.toHaveBeenCalled();
    action.mockReset();
    project.mockReset();
  });
  it.each([
    "Sam Jones",
    "My answers: 1) Who should join the CI Project team? The name wasn't found exactly. → Sam Jones",
    "Cancel that",
  ])("continues a collision team person question using %s", async (answer) => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    reviewRoutingCatalogue();
    const project = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan")
      ).prepareWorkspaceCiProjectBenefit,
    );
    const prompt =
      "Who should join the CI Project team? The name wasn't found exactly.";
    const question = {
      ok: false as const,
      message: prompt,
      questionCard: {
        questions: [
          {
            id: "person",
            field_key: "project_team_person",
            prompt,
            options: [],
            allow_custom: true,
          },
        ],
      },
    };
    project.mockReset().mockResolvedValue(question);
    const request = "Add someone to Fire safety refresher";
    const selection =
      "My answers: 1) Did you mean the CI Project or the training session? → CI Project";
    const first = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message: request,
    });
    expect(first).toMatchObject({
      ok: true,
      envelope: {
        question_card: {
          questions: [{ field_key: "training_participant_module" }],
        },
      },
    });
    const second = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message: selection,
    });
    expect(second).toMatchObject({
      ok: true,
      envelope: {
        question_card: { questions: [{ field_key: "project_team_person" }] },
      },
    });
    const detail = coachSessionDetail("site-current");
    detail.messages[0]!.content = request;
    detail.messages.push(
      {
        id: "selection",
        role: "user",
        content: selection,
        created_at: "2026-10-02T12:00:00.000Z",
      },
      {
        id: "assistant-1",
        role: "assistant",
        content: prompt,
        created_at: "2026-10-02T12:00:01.000Z",
      },
    );
    const priorRpc = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name, ...args) =>
      name === "get_ai_session_detail"
        ? { data: detail, error: null }
        : priorRpc(name, ...args),
    );
    project.mockClear();
    const third = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message: answer,
      sessionId: "session-1",
    });
    if (answer === "Cancel that") {
      expect(project).not.toHaveBeenCalled();
      expect(third).toMatchObject({
        ok: true,
        envelope: { message: "OK, I won't make that change." },
      });
    } else {
      expect(project).toHaveBeenCalledWith(
        expect.objectContaining({
          proposal: expect.objectContaining({
            type: "project.assign_team_member",
          }),
          userTexts: [
            'Add someone to the team of "Fire safety refresher"',
            "My answers: 1) " + prompt + " → Sam Jones",
          ],
        }),
      );
    }
  });
  it.each([
    "Add Sam Jones and Ada Smith to Fire safety refresher",
    "Please add Sam Jones and Ada Smith to Fire safety refresher, thanks",
    "Add Unknown Person to the Fire safety refresher training session",
    "Can you add Unknown Person to the Fire safety refresher training session please",
  ])("routes Step 43 leftover %s to training", async (message) => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    reviewRoutingCatalogue();
    const planner = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/training-session-participant-plan")
      ).prepareWorkspaceTrainingParticipant,
    );
    planner
      .mockReset()
      .mockResolvedValue({ ok: false, message: "Training reached." });
    const result = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message,
    });
    expect(result.ok).toBe(true);
    expect(planner).toHaveBeenCalledWith(
      expect.objectContaining({
        proposal: expect.objectContaining({
          type: "training.add_session_participant",
        }),
        userTexts: expect.arrayContaining([message]),
      }),
    );
  });
  it.each([
    [
      "Add Sam to Fire safety refresher",
      "Training session",
      "training.add_session_participant",
    ],
    [
      "Please add Sam to Fire safety refresher, thanks",
      "Training session",
      "training.add_session_participant",
    ],
    [
      "Remove Sam Jones from Fire safety refresher",
      "Training session",
      "training.remove_session_participant",
    ],
    ["Remove Sam Jones from Fire safety refresher", "CI Project", null],
  ] as const)(
    "routes the collision %s after selecting %s",
    async (message, selection, operation) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      reviewRoutingCatalogue();
      const trainingModule =
        await import("@/app/(platform)/platform/leanai/assistant/training-session-participant-plan");
      const access = vi
        .spyOn(trainingModule, "checkTrainingRemovalAccess")
        .mockResolvedValue({ ok: true });
      const planner = vi.mocked(
        trainingModule.prepareWorkspaceTrainingParticipant,
      );
      planner
        .mockReset()
        .mockResolvedValue({ ok: false, message: "Training reached." });
      const prompt = "Did you mean the CI Project or the training session?";
      const first = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message,
      });
      expect(first).toMatchObject({
        ok: true,
        envelope: {
          question_card: {
            questions: [{ prompt, field_key: "training_participant_module" }],
          },
        },
      });
      expect(planner).not.toHaveBeenCalled();
      expect(access).toHaveBeenCalledTimes(
        message.startsWith("Remove") ? 1 : 0,
      );
      const second = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: "My answers: 1) " + prompt + " → " + selection,
      });
      if (operation) {
        expect(planner).toHaveBeenCalledWith(
          expect.objectContaining({
            proposal: expect.objectContaining({ type: operation }),
            userTexts: [message],
          }),
        );
      } else {
        expect(planner).not.toHaveBeenCalled();
        expect(second).toMatchObject({
          ok: true,
          envelope: { message: "Use the CI Project page to manage its team." },
        });
      }
      access.mockRestore();
    },
  );
  it.each([false, true])(
    "rechecks removal collision access on repeated card: %s",
    async (repeated) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      reviewRoutingCatalogue();
      const trainingModule =
        await import("@/app/(platform)/platform/leanai/assistant/training-session-participant-plan");
      const access = vi.spyOn(trainingModule, "checkTrainingRemovalAccess");
      const planner = vi.mocked(
        trainingModule.prepareWorkspaceTrainingParticipant,
      );
      planner.mockReset();
      const denial = {
        ok: false as const,
        message: "Training permission denied.",
      };
      access.mockResolvedValue(denial);
      const message = "Remove Sam Jones from Fire safety refresher";
      const prompt = "Did you mean the CI Project or the training session?";
      if (repeated) {
        access.mockResolvedValueOnce({ ok: true });
        const first = await sendLeanAiAssistantMessageAction({
          pathname: "/platform/leanai",
          message,
        });
        expect(first).toMatchObject({
          ok: true,
          envelope: { question_card: { questions: [{ prompt }] } },
        });
      }
      const denied = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: repeated ? "My answers: 1) " + prompt + " → Other" : message,
      });
      expect(denied).toMatchObject({
        ok: true,
        envelope: { message: denial.message },
      });
      expect(denied.ok && denied.envelope.question_card).toBeFalsy();
      expect(planner).not.toHaveBeenCalled();
      expect(access).toHaveBeenCalledTimes(repeated ? 2 : 1);
      expect(
        rpc.mock.calls.some(
          ([name]) => name === "remove_training_session_participant",
        ),
      ).toBe(false);
      access.mockRestore();
    },
  );
  it.each(["CI Project", "Training session"] as const)(
    "routes exact training/project collision card to %s",
    async (choice) => {
      const { sendLeanAiAssistantMessageAction, runCoachAiTurn } =
        await setup(false);
      from.mockImplementation((table: string) => {
        const data =
          table === "training_sessions"
            ? [
                {
                  id: "session-a",
                  organisation_id: "org-a",
                  site_unit_id: "site-current",
                  title: "Fire safety refresher",
                  scheduled_start: null,
                },
              ]
            : table === "ci_projects"
              ? [
                  {
                    id: "project-a",
                    organisation_id: "org-a",
                    site_unit_id: "site-current",
                    title: "Fire safety refresher",
                    project_number: "PROJ-2026-0007",
                  },
                ]
              : [];
        const q = {
          select: () => q,
          eq: () => q,
          in: () => q,
          order: () => q,
          range: async () => ({ data, error: null }),
        };
        return q;
      });
      // The route now requires an actual active site person before offering
      // a person-only module collision, matching the production directory.
      const priorRpc = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, ...args) =>
        name === "get_people_directory"
          ? {
              data: {
                people: [
                  {
                    membership_id: "00000000-0000-4000-8000-000000000001",
                    display_name: "Sam Jones",
                    status: "active",
                  },
                ],
                total_count: 1,
                page_size: 100,
              },
              error: null,
            }
          : priorRpc(name, ...args),
      );
      const project = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan")
        ).prepareWorkspaceCiProjectBenefit,
      );
      const training = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/training-session-participant-plan")
        ).prepareWorkspaceTrainingParticipant,
      );
      project
        .mockReset()
        .mockResolvedValue({ ok: false, message: "Project team reached" });
      training
        .mockReset()
        .mockResolvedValue({ ok: false, message: "Training reached" });
      const request = "Add Sam Jones to Fire safety refresher";
      const prompt = "Did you mean the CI Project or the training session?";
      const first = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: request,
      });
      expect(first).toMatchObject({
        ok: true,
        envelope: {
          message: prompt,
          question_card: {
            questions: [
              {
                prompt,
                options: [
                  { label: "CI Project", value: "CI Project" },
                  { label: "Training session", value: "Training session" },
                ],
              },
            ],
          },
        },
      });
      expect(runCoachAiTurn).not.toHaveBeenCalled();
      expect(project).not.toHaveBeenCalled();
      expect(training).not.toHaveBeenCalled();
      const next = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: "My answers: 1) " + prompt + " → " + choice,
      });
      expect(next.ok).toBe(true);
      if (choice === "CI Project") {
        expect(project).toHaveBeenCalledWith(
          expect.objectContaining({
            userTexts: ['Add Sam Jones to the team of "Fire safety refresher"'],
          }),
        );
        expect(training).not.toHaveBeenCalled();
      } else {
        expect(training).toHaveBeenCalledWith(
          expect.objectContaining({ userTexts: [request] }),
        );
        expect(project).not.toHaveBeenCalled();
      }
    },
  );
  it.each([
    "Add Ada Smith to the team of Session redesign as member",
    "Add Ada Smith to Session redesign project team",
  ])(
    "keeps project team handler despite session title: %s",
    async (message) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const project = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan")
        ).prepareWorkspaceCiProjectBenefit,
      );
      const training = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/training-session-participant-plan")
        ).prepareWorkspaceTrainingParticipant,
      );
      project
        .mockReset()
        .mockResolvedValue({ ok: false, message: "Project team reached" });
      training.mockReset();
      await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message,
      });
      expect(project).toHaveBeenCalled();
      expect(training).not.toHaveBeenCalled();
    },
  );
  it.each(
    (
      [
        ["training_participant_session", "Fire safety"],
        ["training_participant_person", "Sam Jones"],
        [
          "training_participant_person",
          "My answers: 1) Who should I add? → Sam Jones",
        ],
        ["training_participant_person", "Cancel that"],
        [
          "training_participant_person",
          "Could you change the person to Alex Owner?",
        ],
      ] as const
    ).flatMap(([field, followup]) =>
      [
        "Add a training participant",
        "Remove someone from the training session",
      ].map((request) => [field!, followup!, request] as const),
    ),
  )(
    "routes pending training participant %s %s %s",
    async (field, followup, request) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const planner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/training-session-participant-plan")
        ).prepareWorkspaceTrainingParticipant,
      );
      planner.mockReset().mockResolvedValue({
        ok: false,
        message: "Need an answer",
        questionCard: {
          questions: [
            {
              id: "q",
              field_key: field,
              prompt: "Please answer",
              options: [],
              allow_custom: true,
            },
          ],
        },
      });
      const first = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: request,
      });
      expect(first).toMatchObject({
        ok: true,
        envelope: { question_card: { questions: [{ field_key: field }] } },
      });
      const detail = coachSessionDetail("site-current");
      detail.messages[0]!.content = request;
      detail.messages.push({
        id: "assistant-1",
        role: "assistant",
        content: "Need an answer",
        created_at: "2026-10-02T12:00:01.000Z",
      });
      const previous = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, ...args) =>
        name === "get_ai_session_detail"
          ? { data: detail, error: null }
          : previous(name, ...args),
      );
      planner.mockReset().mockResolvedValue({
        ok: false,
        message: "Training participant answer reached",
      });
      await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: followup,
        sessionId: "session-1",
      });
      expect(planner).toHaveBeenCalledWith(
        expect.objectContaining({
          userTexts: expect.arrayContaining([request, followup]),
          awaiting: field,
          proposal: expect.objectContaining({
            type: request.startsWith("Remove")
              ? "training.remove_session_participant"
              : "training.add_session_participant",
          }),
        }),
      );
      expect(
        rpc.mock.calls.some(
          ([name]) =>
            name === "add_training_session_participant" ||
            name === "remove_training_session_participant",
        ),
      ).toBe(false);
    },
  );
  it.each([
    ["project_measurement_target", "PROJ-2026-0001"],
    [
      "project_measurement_measure",
      "My answers: 1) Which success measure? → Scrap",
    ],
    ["project_measurement_value", "4.50"],
    ["project_measurement_value", "Cancel that"],
    ["project_measurement_value", "Could you change the value to 5?"],
  ] as const)(
    "keeps guided measurement continuation %s %s",
    async (field, followup) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const planner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan")
        ).prepareWorkspaceCiProjectMeasurement,
      );
      const request = "Record a measurement";
      planner.mockReset().mockResolvedValue({
        ok: false,
        message: "Need an answer",
        questionCard: {
          questions: [
            {
              id: "q",
              field_key: field,
              prompt: "Please answer",
              options: [],
              allow_custom: true,
            },
          ],
        },
      });
      const first = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: request,
      });
      expect(first).toMatchObject({
        ok: true,
        envelope: { question_card: { questions: [{ field_key: field }] } },
      });
      const detail = coachSessionDetail("site-current");
      detail.messages[0]!.content = request;
      detail.messages.push({
        id: "assistant-1",
        role: "assistant",
        content: "Need an answer",
        created_at: "2026-10-02T12:00:01.000Z",
      });
      const previous = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, ...args) =>
        name === "get_ai_session_detail"
          ? { data: detail, error: null }
          : previous(name, ...args),
      );
      planner.mockReset().mockResolvedValue({
        ok: false,
        message: "Measurement answer reached",
      });
      const second = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: followup,
        sessionId: "session-1",
      });
      expect(second.ok).toBe(true);
      expect(planner).toHaveBeenCalledWith(
        expect.objectContaining({
          userTexts: expect.arrayContaining([request, followup]),
          awaiting: field,
        }),
      );
      expect(
        rpc.mock.calls.some(([name]) => name === "record_metric_measurement"),
      ).toBe(false);
    },
  );
  it.each([
    "Add a success measure called Scrap to PROJ-2026-0001",
    "Can we create a KPI called Energy for PROJ-2026-0001?",
    "Add PROJ-2026-0001 a measure named Yield",
    "Add a success measure",
  ])("routes measure requests to the server planner: %s", async (message) => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    const planner = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-metric-plan")
      ).prepareWorkspaceCiProjectMetric,
    );
    planner
      .mockReset()
      .mockResolvedValue({ ok: false, message: "Measure planner reached" });
    const result = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message,
    });
    expect(result).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("Measure planner reached") },
    });
    expect(planner).toHaveBeenCalledWith(
      expect.objectContaining({
        proposal: expect.objectContaining({ type: "project.add_metric" }),
        userTexts: expect.arrayContaining([message]),
      }),
    );
    expect(
      rpc.mock.calls.some(([name]) => name === "create_ci_project_metric"),
    ).toBe(false);
  });
  it.each([
    "Record a measurement on PROJ-2026-0001",
    "Remove the Scrap measure from PROJ-2026-0001",
    "Rename the metric Scrap on PROJ-2026-0001",
    "Show metrics on PROJ-2026-0001",
    "Add a containment measure to PS-0007",
    "Change the objective of PROJ-2026-0001 to Cut scrap",
    "Approve PROJ-2026-0001",
    "Create a project",
    "Submit forecast BEN-2026-0001",
  ])(
    "keeps unrelated requests outside the metric planner: %s",
    async (message) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const planner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-metric-plan")
        ).prepareWorkspaceCiProjectMetric,
      );
      planner.mockReset();
      await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message,
      });
      expect(planner).not.toHaveBeenCalled();
    },
  );
  it.each([
    [
      "project_metric_name",
      "Add a measure to PROJ-2026-0001",
      "Show operators the standard work",
    ],
    [
      "project_metric_name",
      "Add a measure to PROJ-2026-0001",
      "Use standard work",
    ],
    [
      "project_metric_name",
      "Add a measure to PROJ-2026-0001",
      "What operators need",
    ],
    ["project_metric_target", "Add a measure", "PROJ-2026-0001"],
    [
      "project_metric_confirmation",
      "Add a measure to PROJ-2026-0001",
      "Yes, use it as the name",
    ],
    [
      "project_metric_confirmation",
      "Add a measure to PROJ-2026-0001",
      "No, set the unit",
    ],
    ["project_metric_unit", "Add a measure to PROJ-2026-0001", "kg"],
    [
      "project_metric_name",
      "Add a measure to PROJ-2026-0001",
      "My answers: 1) Name? → Scrap",
    ],
    [
      "project_charter_value",
      "Set objective of PROJ-2026-0001",
      "Show operators the standard work",
    ],
    [
      "project_charter_value",
      "Set objective of PROJ-2026-0001",
      "What operators need is less waiting",
    ],
    [
      "project_charter_value",
      "Set objective of PROJ-2026-0001",
      "Use standard work",
    ],
  ] as const)(
    "keeps pending guided answers in the appropriate planner: %s %s %s",
    async (field, request, followup) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const metric = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-metric-plan")
        ).prepareWorkspaceCiProjectMetric,
      );
      const charter = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-charter-plan")
        ).prepareWorkspaceCiProjectCharter,
      );
      const questionCard = {
        questions: [
          {
            id: "q",
            field_key: field,
            prompt: "Please answer",
            options: [],
            allow_custom: true,
          },
        ],
      };
      const ask = {
        ok: false as const,
        message: "Need an answer",
        questionCard,
      };
      metric.mockReset().mockResolvedValue(ask);
      charter.mockReset().mockResolvedValue(ask);
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: request,
      });
      expect(result).toMatchObject({
        ok: true,
        envelope: { question_card: { questions: [{ field_key: field }] } },
      });
      const detail = coachSessionDetail("site-current");
      detail.messages[0]!.content = request;
      detail.messages.push({
        id: "assistant-1",
        role: "assistant",
        content: "Need an answer",
        created_at: "2026-10-02T12:00:01.000Z",
      });
      const previous = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, ...args) =>
        name === "get_ai_session_detail"
          ? { data: detail, error: null }
          : previous(name, ...args),
      );
      metric
        .mockReset()
        .mockResolvedValue({ ok: false, message: "Metric answer reached" });
      charter
        .mockReset()
        .mockResolvedValue({ ok: false, message: "Charter answer reached" });
      const second = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: followup,
        sessionId: "session-1",
      });
      expect(second.ok).toBe(true);
      const chosen = field === "project_charter_value" ? charter : metric;
      expect(chosen).toHaveBeenCalledWith(
        expect.objectContaining({
          userTexts: expect.arrayContaining([request, followup]),
        }),
      );
      expect(
        rpc.mock.calls.some(([name]) =>
          ["create_ci_project_metric", "update_ci_project_draft"].includes(
            name,
          ),
        ),
      ).toBe(false);
    },
  );
  it.each([
    "What is the objective of PROJ-2026-0001?",
    "Submit the charter for PROJ-2026-0001",
    "Approve PROJ-2026-0001",
    "Create a project",
    "Set the priority of Action ACT-2026-0001 to high",
    "Update the title of Benefit BEN-2026-0001 to New",
  ])("keeps other routing outside charter: %s", async (message) => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    const planner = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-charter-plan")
      ).prepareWorkspaceCiProjectCharter,
    );
    planner.mockClear();
    await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message,
    });
    expect(planner).not.toHaveBeenCalled();
  });
  it.each([
    "Withdraw PROJ-2026-0001",
    "Can we withdraw PROJ-2026-0001?",
    "Start realisation for PROJ-2026-0001",
    "Can we start realisation for PROJ-2026-0001?",
    "Begin realising PROJ-2026-0001, please",
    "Start the realisation for PROJ-2026-0001.",
  ])(
    "does not route a Benefit operation to CI Project start: %s",
    async (message) => {
      const { sendLeanAiAssistantMessageAction, runCoachAiTurn } =
        await setup(false);
      const projectPlanner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-lifecycle-plan")
        ).prepareWorkspaceCiProjectLifecycle,
      );
      projectPlanner.mockClear();
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message,
      });
      expect(result).toMatchObject({
        ok: true,
        envelope: { message: expect.stringContaining("requires a Benefit") },
      });
      expect(projectPlanner).not.toHaveBeenCalled();
      expect(runCoachAiTurn).not.toHaveBeenCalled();
      expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
        "start_project",
      );
    },
  );
  it("keeps forecast approval out of chat and withdraws Benefit requests", async () => {
    const { sendLeanAiAssistantMessageAction, runCoachAiTurn } =
      await setup(false);
    for (const [message, expected] of [
      ["Approve the forecast for BEN-2026-0001", "Use the Benefit page"],
      [
        "Submit forecast for BEN-2026-0001. Cancel that, thanks",
        "OK, I won't make that change.",
      ],
    ]) {
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: message!,
      });
      expect(result).toMatchObject({
        ok: true,
        envelope: { message: expect.stringContaining(expected!) },
      });
      expect(result).not.toHaveProperty("recordApproval");
    }
    expect(runCoachAiTurn).not.toHaveBeenCalled();
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
      "approve_benefit_forecast",
    );
  });
  it.each([
    [
      "Hi, could you submit the charter for PROJ-2026-0001 please?",
      "submit_charter",
    ],
    ["Could you approve PROJ-2026-0001?", "approve"],
    ["Start PROJ-2026-0001 today, thanks", "start"],
    ["Return PROJ-2026-0001 to draft, cheers", "return_to_draft"],
    ["Can we put PROJ-2026-0001 on hold?", "hold"],
    ["Resume PROJ-2026-0001.", "resume"],
    ["Complete PROJ-2026-0001: scrap reduced by 20%.", "complete"],
    ["Complete PROJ-2026-0001: scrap reduced. Cancel that", "complete"],
    ["Cancel PROJ-2026-0001 now, thanks", "cancel"],
    ["Hold: PROJ-2026-0001", "hold"],
    ["Put PROJ-2026-0001 on hold for me", "hold"],
    ["Complete the project", "complete"],
    ["Cancel the project", "cancel"],
    ["Put on hold", "hold"],
    ["Return PROJ-2026-0001 to draft.", "return_to_draft"],
    ["Send PROJ-2026-0001 back to draft.", "return_to_draft"],
    ["Move PROJ-2026-0001 back to draft.", "return_to_draft"],
    ["Put PROJ-2026-0001 back to draft.", "return_to_draft"],
    ["Return to draft", "return_to_draft"],
    ["Please return to draft", "return_to_draft"],
    ["Submit the project charter for PROJ-2026-0001", "submit_charter"],
    ["Submit charter PROJ-2026-0001", "submit_charter"],
    ["Submit PROJ-2026-0001 charter", "submit_charter"],
    ["Approve PROJ-2026-0001 charter", "approve"],
    ["Approve: PROJ-2026-0001", "approve"],
    ...[
      "Can we",
      "Could we",
      "Shall we",
      "Let's go ahead and",
      "Go ahead and",
      "Please go ahead and",
      "I'd like to",
      "I want to",
      "I need to",
    ].flatMap((opening) => [
      [opening + " submit the charter for PROJ-2026-0001?", "submit_charter"],
      [opening + " approve PROJ-2026-0001?", "approve"],
      [opening + " start PROJ-2026-0001?", "start"],
      [opening + " return PROJ-2026-0001 to draft?", "return_to_draft"],
    ]),
    ...[".", " .", "...", "…", "!", "?"].flatMap((punctuation) => [
      ["Submit the charter for PROJ-2026-0001" + punctuation, "submit_charter"],
      ["Approve PROJ-2026-0001" + punctuation, "approve"],
      ["Start PROJ-2026-0001" + punctuation, "start"],
      ["Return PROJ-2026-0001 to draft" + punctuation, "return_to_draft"],
    ]),
  ])(
    "routes the lifecycle request through the trusted server planner: %s",
    async (message, op) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const planner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-lifecycle-plan")
        ).prepareWorkspaceCiProjectLifecycle,
      );
      planner
        .mockReset()
        .mockResolvedValue({ ok: false, message: "Lifecycle planner reached" });
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message,
      });
      expect(result).toMatchObject({
        ok: true,
        envelope: {
          message: expect.stringContaining("Lifecycle planner reached"),
        },
      });
      expect(planner).toHaveBeenCalledWith(
        expect.objectContaining({
          proposal: expect.objectContaining({ type: "project." + op }),
          userTexts: expect.arrayContaining([message]),
        }),
      );
      expect(rpc.mock.calls.map(([name]) => name)).not.toEqual(
        expect.arrayContaining(["submit_project"]),
      );
      expect(
        rpc.mock.calls
          .map(([name]) => name)
          .some((name) =>
            [
              "submit_project",
              "approve_project",
              "start_project",
              "return_project_to_draft",
              "hold_project",
              "resume_project",
              "complete_project",
              "cancel_project",
            ].includes(name),
          ),
      ).toBe(false);
    },
  );
  it.each([
    [
      "Submit the charter for PROJ-2026-0001",
      "submit_charter",
      "Change it to PROJ-2026-0002",
    ],
    ["Approve PROJ-2026-0001", "approve", "Change to PROJ-2026-0002"],
    ["Start PROJ-2026-0001", "start", "No, change it to PROJ-2026-0002"],
    [
      "Return PROJ-2026-0001 to draft.",
      "return_to_draft",
      "Actually change it to PROJ-2026-0002",
    ],
  ])(
    "continues pending lifecycle corrections through assistant-service: %s",
    async (request, op, correction) => {
      const { sendLeanAiAssistantMessageAction } = await setup(false);
      const planner = vi.mocked(
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-lifecycle-plan")
        ).prepareWorkspaceCiProjectLifecycle,
      );
      const pendingQuestion = {
        ok: false as const,
        message: "Which CI Project?",
        questionCard: {
          questions: [
            {
              id: "project_q",
              field_key: "project_reference",
              prompt: "Which CI Project?",
              options: [{ label: "PROJ-2026-0001", value: "PROJ-2026-0001" }],
              allow_custom: true,
            },
          ],
        },
      };
      planner.mockReset().mockResolvedValueOnce(pendingQuestion);
      const first = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: request,
      });
      expect(first).toMatchObject({
        ok: true,
        envelope: {
          question_card: { questions: [{ field_key: "project_reference" }] },
        },
      });
      const detail = coachSessionDetail("site-current");
      detail.messages[0]!.content = request;
      detail.messages.push({
        id: "assistant-1",
        role: "assistant",
        content: "Which CI Project?",
        created_at: "2026-10-02T12:00:01.000Z",
      });
      const previous = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, ...args) =>
        name === "get_ai_session_detail"
          ? { data: detail, error: null }
          : previous(name, ...args),
      );
      planner.mockClear().mockResolvedValue({
        ok: false,
        message: "Lifecycle correction reached",
      });
      const result = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: correction,
        sessionId: "session-1",
      });
      expect(result).toMatchObject({
        ok: true,
        envelope: {
          message: expect.stringContaining("Lifecycle correction reached"),
        },
      });
      expect(planner).toHaveBeenCalledWith(
        expect.objectContaining({
          proposal: expect.objectContaining({ type: "project." + op }),
          userTexts: expect.arrayContaining([request, correction]),
        }),
      );
      expect(
        rpc.mock.calls
          .map(([name]) => name)
          .some((name) =>
            [
              "submit_project",
              "approve_project",
              "start_project",
              "return_project_to_draft",
            ].includes(name),
          ),
      ).toBe(false);
    },
  );
  it("routes a typed 8000-character outcome only after a pending completion card", async () => {
    const { sendLeanAiAssistantMessageAction } = await setup(false);
    const planner = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-lifecycle-plan")
      ).prepareWorkspaceCiProjectLifecycle,
    );
    const request = "Complete PROJ-2026-0001";
    const prompt =
      "What outcome summary should I record for PROJ-2026-0001 Guard retrofit?";
    const summary = "x".repeat(8000);
    const pendingOutcome = {
      ok: false as const,
      message: prompt,
      questionCard: {
        questions: [
          {
            id: "outcome",
            field_key: "project_outcome_summary",
            prompt,
            options: [],
            allow_custom: true,
          },
        ],
      },
    };
    planner.mockReset().mockResolvedValueOnce(pendingOutcome);
    expect(
      await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: request,
      }),
    ).toMatchObject({
      ok: true,
      envelope: {
        question_card: {
          questions: [{ field_key: "project_outcome_summary" }],
        },
      },
    });
    const detail = coachSessionDetail("site-current");
    detail.messages[0]!.content = request;
    detail.messages.push({
      id: "assistant-1",
      role: "assistant",
      content: prompt,
      created_at: "2026-10-02T12:00:01.000Z",
    });
    const previous = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name, ...args) =>
      name === "get_ai_session_detail"
        ? { data: detail, error: null }
        : previous(name, ...args),
    );
    planner
      .mockClear()
      .mockResolvedValue({ ok: false, message: "Long outcome reached" });
    expect(
      await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: summary,
        sessionId: "session-1",
      }),
    ).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("Long outcome reached") },
    });
    expect(planner).toHaveBeenCalledWith(
      expect.objectContaining({
        proposal: expect.objectContaining({ type: "project.complete" }),
        userTexts: expect.arrayContaining([request, summary]),
      }),
    );
    planner.mockClear();
    expect(
      await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: summary,
        sessionId: "session-1",
      }),
    ).toMatchObject({ ok: false });
    expect(planner).not.toHaveBeenCalled();
  });
  it.each([
    "Submit the charter for PROJ-2026-0001. Cancel that, thanks",
    "Approve PROJ-2026-0001. Actually, cancel that",
    "Start PROJ-2026-0001. Scratch that",
    "Return PROJ-2026-0001 to draft. Never mind",
  ])("withdraws lifecycle requests before the model: %s", async (message) => {
    const { sendLeanAiAssistantMessageAction, runCoachAiTurn } =
      await setup(false);
    const result = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message,
    });
    expect(result).toMatchObject({
      ok: true,
      envelope: { message: "OK, I won't make that change." },
    });
    expect(result).not.toHaveProperty("recordApproval");
    expect(runCoachAiTurn).not.toHaveBeenCalled();
  });
  it.each(ciProjectBenefitProposals)(
    "prepares $type using verified user text",
    async (proposal) => {
      const { send } = await attachmentDraftTurn(proposal, false);
      const { prepareWorkspaceCiProjectBenefit } =
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan");
      vi.mocked(prepareWorkspaceCiProjectBenefit).mockResolvedValueOnce({
        ok: false,
        message: "Choose a project first.",
      });
      expect(await send()).toMatchObject({
        ok: true,
        envelope: {
          message: expect.stringContaining("Choose a project first."),
        },
      });
      expect(prepareWorkspaceCiProjectBenefit).toHaveBeenCalledWith(
        expect.objectContaining({
          organisationId: "org-a",
          membershipId: "mem-a",
          proposal,
          userTexts: expect.arrayContaining(["Review the attachment"]),
        }),
      );
    },
  );
  it.each([
    [
      "Show status of CI Project Yield improvement",
      "/platform/projects/test",
      "Open CI Project",
    ],
    [
      "Show status of benefit Scrap saving",
      "/platform/benefits/test",
      "Open Benefit",
    ],
  ])(
    "returns read-only status for %s without model proposal or write",
    async (message, href, label) => {
      const { runCoachAiTurn } = await setup(false);
      vi.mocked(runCoachAiTurn).mockClear();
      const { readWorkspaceCiProjectBenefit } =
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-read");
      vi.mocked(readWorkspaceCiProjectBenefit).mockResolvedValueOnce({
        message: "Verified status",
        href,
      });
      const { sendLeanAiAssistantMessage } =
        await import("@/app/(platform)/platform/leanai/assistant/assistant-service");
      const result = await sendLeanAiAssistantMessage(
        { pathname: "/platform/leanai", message },
        [],
      );
      expect(result).toMatchObject({
        ok: true,
        envelope: {
          message: "Verified status",
          suggested_next_step: { route: href, label },
        },
      });
      expect(runCoachAiTurn).not.toHaveBeenCalled();
      expect(readWorkspaceCiProjectBenefit).toHaveBeenCalledWith(
        expect.objectContaining({
          organisationId: "org-a",
          membershipId: "mem-a",
          site: expect.objectContaining({ activeSiteId: "site-current" }),
        }),
        message,
      );
      expect("recordApproval" in result).toBe(false);
    },
  );
  it.each([
    "Add Ada Smith to the team of Guard retrofit as member. Actually, leave it",
    "Complete Define phase of PROJ-2026-0007. Scratch that",
  ])("cancels Step 34 before calling the model: %s", async (message) => {
    const { sendLeanAiAssistantMessageAction, runCoachAiTurn } =
      await setup(false);
    vi.mocked(runCoachAiTurn).mockClear();
    const result = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message,
    });
    expect(result).toMatchObject({
      ok: true,
      envelope: { message: "OK, I won't make that change." },
    });
    expect(result).not.toHaveProperty("recordApproval");
    expect(runCoachAiTurn).not.toHaveBeenCalled();
    if (result.ok) expect(result.envelope.question_card).toBeUndefined();
  });
  it("continues a deterministic Benefit read using the exact card reply", async () => {
    const { sendLeanAiAssistantMessageAction, runCoachAiTurn } =
      await setup(false);
    vi.mocked(runCoachAiTurn).mockClear();
    const { readWorkspaceCiProjectBenefit } =
      await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-read");
    const prompt = "Which Benefit status should I show?";
    const first = "Show benefit Packing Line 1 stoppages reduction";
    const labels = [
      "Packing Line 1 stoppages reduction · Draft · Packing Line 1",
      "Packing Line 1 stoppages reduction · Withdrawn · Packing Line 1",
    ];
    vi.mocked(readWorkspaceCiProjectBenefit).mockResolvedValueOnce({
      message: "Several records match.",
      href: "/platform/benefits",
      questionCard: {
        questions: [
          {
            id: "benefit_status_target",
            field_key: "benefit_status_target",
            prompt,
            options: labels.map((label) => ({ label, value: label })),
            allow_custom: true,
          },
        ],
      },
    });
    const r = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message: first,
    });
    expect(r).toMatchObject({
      ok: true,
      envelope: {
        question_card: {
          questions: [
            { options: labels.map((label) => ({ label, value: label })) },
          ],
        },
      },
    });
    vi.mocked(readWorkspaceCiProjectBenefit).mockResolvedValueOnce({
      message: "Withdrawn benefit",
      href: "/platform/benefits/selected",
    });
    const reply = "My answers: 1) " + prompt + " → " + labels[1];
    const next = await sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message: reply,
    });
    expect(next).toMatchObject({
      ok: true,
      envelope: {
        message: "Withdrawn benefit",
        suggested_next_step: { route: "/platform/benefits/selected" },
      },
    });
    expect(readWorkspaceCiProjectBenefit).toHaveBeenLastCalledWith(
      expect.anything(),
      reply,
      [first],
    );
    expect(runCoachAiTurn).not.toHaveBeenCalled();
  });
  it.each(ciProjectBenefitProposals)(
    "blocks read-only preparation for $type",
    async (proposal) => {
      const { send } = await attachmentDraftTurn(proposal, false);
      const { loadCurrentOrganisationTrial } =
        await import("@/modules/trial/load");
      const { prepareWorkspaceCiProjectBenefit } =
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan");
      vi.mocked(prepareWorkspaceCiProjectBenefit).mockClear();
      vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
        active: true,
        daysLeft: 0,
        expiresAt: "2026-12-18T00:00:00Z",
        leanAiCreditCap: 0,
        nextStep: null,
        planCode: "trial",
        readOnly: true,
        setup: [],
        siteLimit: 1,
        status: "expired",
      });
      expect(await send()).toMatchObject({
        ok: true,
        envelope: { message: expect.stringContaining("read-only") },
      });
      expect(prepareWorkspaceCiProjectBenefit).not.toHaveBeenCalled();
    },
  );
  it.each(gembaWalkProposals)(
    "blocks read-only preparation for $type",
    async (proposal) => {
      const { send } = await attachmentDraftTurn(proposal, false);
      const { loadCurrentOrganisationTrial } =
        await import("@/modules/trial/load");
      const { prepareWorkspaceGembaWalk } =
        await import("@/app/(platform)/platform/leanai/assistant/gemba-walk-plan");
      vi.mocked(prepareWorkspaceGembaWalk).mockClear();
      vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
        active: true,
        daysLeft: 0,
        expiresAt: "2026-12-18T00:00:00Z",
        leanAiCreditCap: 0,
        nextStep: null,
        planCode: "trial",
        readOnly: true,
        setup: [],
        siteLimit: 1,
        status: "expired",
      });
      expect(await send()).toMatchObject({
        ok: true,
        envelope: { message: expect.stringContaining("read-only") },
      });
      expect(prepareWorkspaceGembaWalk).not.toHaveBeenCalled();
    },
  );
  it.each([
    ...hypothesisTestProposals,
    ...causeDecisionProposals,
    ...sustainClosureProposals,
    ...fiveSAuditProposals,
    ...gembaWalkProposals,
    ...maturityProposals,
    ...ciProjectBenefitProposals,
  ])("blocks unavailable LeanAI before preparing $type", async (proposal) => {
    const { send } = await attachmentDraftTurn(proposal, false);
    const { assessCoachAiEligibility } =
      await import("@/modules/leanai-context/coach/eligibility");
    vi.mocked(assessCoachAiEligibility).mockResolvedValueOnce({
      ok: false,
      reason: "subscription_inactive",
      message: "Subscription inactive",
    });
    expect(await send()).toMatchObject({
      ok: false,
      reason: "subscription_inactive",
    });
  });
  it("refuses a recognition text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(blockedProposals[0]!, false);
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceRecognitionAward } =
      await import("@/app/(platform)/platform/leanai/assistant/recognition-award-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceRecognitionAward).not.toHaveBeenCalled();
  });
  it("refuses a implementation text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(blockedProposals[1]!, false);
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceSuggestionImplement } =
      await import("@/app/(platform)/platform/leanai/assistant/suggestion-implement-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceSuggestionImplement).not.toHaveBeenCalled();
  });
  it("refuses a linked Project text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(blockedProposals[2]!, false);
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceSuggestionProject } =
      await import("@/app/(platform)/platform/leanai/assistant/suggestion-project-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceSuggestionProject).not.toHaveBeenCalled();
  });
  it("refuses a linked Action text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(blockedProposals[3]!, false);
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceSuggestionAction } =
      await import("@/app/(platform)/platform/leanai/assistant/suggestion-action-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceSuggestionAction).not.toHaveBeenCalled();
  });
  it("refuses a linked Benefit text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(blockedProposals[4]!, false);
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceProjectBenefit } =
      await import("@/app/(platform)/platform/leanai/assistant/project-benefit-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceProjectBenefit).not.toHaveBeenCalled();
  });
  it("refuses a Project Action text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(blockedProposals[5]!, false);
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceProjectAction } =
      await import("@/app/(platform)/platform/leanai/assistant/project-action-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceProjectAction).not.toHaveBeenCalled();
  });
  it("refuses a standalone Benefit text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(blockedProposals[6]!, false);
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceStandaloneBenefit } =
      await import("@/app/(platform)/platform/leanai/assistant/standalone-benefit-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceStandaloneBenefit).not.toHaveBeenCalled();
  });
  it("refuses a containment text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(blockedProposals[7]!, false);
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceContainment } =
      await import("@/app/(platform)/platform/leanai/assistant/containment-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceContainment).not.toHaveBeenCalled();
  });
  it("refuses a current condition item text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(blockedProposals[8]!, false);
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceCurrentConditionItem } =
      await import("@/app/(platform)/platform/leanai/assistant/current-condition-item-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceCurrentConditionItem).not.toHaveBeenCalled();
  });
  it("refuses a stage move text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(
      blockedProposals.find((p) => p.type === "problem_solving.move_stage")!,
      false,
    );
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceStageMove } =
      await import("@/app/(platform)/platform/leanai/assistant/stage-move-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceStageMove).not.toHaveBeenCalled();
  });
  it("refuses a linked action text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(
      blockedProposals.find((p) => p.type === "problem_solving.create_action")!,
      false,
    );
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceProblemSolvingAction } =
      await import("@/app/(platform)/platform/leanai/assistant/problem-solving-action-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceProblemSolvingAction).not.toHaveBeenCalled();
  });
  it("refuses a countermeasure text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(
      blockedProposals.find(
        (p) => p.type === "problem_solving.create_countermeasure",
      )!,
      false,
    );
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceCountermeasure } =
      await import("@/app/(platform)/platform/leanai/assistant/countermeasure-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceCountermeasure).not.toHaveBeenCalled();
  });
  it("refuses a case activation text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(
      blockedProposals.find((p) => p.type === "problem_solving.activate_case")!,
      false,
    );
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceCaseActivation } =
      await import("@/app/(platform)/platform/leanai/assistant/case-activation-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceCaseActivation).not.toHaveBeenCalled();
  });
  it("refuses a hypothesis text proposal in a read-only trial", async () => {
    const { send } = await attachmentDraftTurn(blockedProposals[9]!, false);
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    const { prepareWorkspaceHypothesis } =
      await import("@/app/(platform)/platform/leanai/assistant/hypothesis-plan");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    expect(await send()).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(prepareWorkspaceHypothesis).not.toHaveBeenCalled();
  });
  it("blocks a Problem Solving attachment proposal during a read-only trial", async () => {
    const { prepareWorkspaceDraftProposal, send } =
      await attachmentDraftTurn(caseProposal);
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    const result = await send();
    expect(result).toMatchObject({
      ok: true,
      envelope: { message: expect.stringContaining("read-only") },
    });
    expect(result).not.toHaveProperty("recordApproval");
    expect(prepareWorkspaceDraftProposal).not.toHaveBeenCalled();
  });

  it.each([
    [false, false, false],
    [false, true, false],
    [true, false, false],
    [true, true, true],
  ])(
    "gates web search (policy %s, requested %s)",
    async (policy, requested, expected) => {
      const mocks = await setup(policy);
      const scope = await mocks.getLeanAiWorkspaceScopeAction();
      expect(scope).toMatchObject({
        organisationId: "org-a",
        siteUnitId: "site-current",
        siteMode: "site",
      });
      const result = await mocks.sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: "How many open actions?",
        webSearchRequested: requested,
        ...(scope ? { expectedWorkspaceScope: scope } : {}),
      });
      expect(result).toMatchObject({ ok: true, modelClass: "economy" });
      expect(mocks.loadLeanAiWorkspaceKnowledge).toHaveBeenCalledWith(
        expect.objectContaining({
          organisationId: "org-a",
          site: expect.objectContaining({ activeSiteId: "site-current" }),
        }),
      );
      expect(mocks.runCoachAiTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          task: "workspace_assistant",
          workspaceDrafts: true,
          webSearchEnabled: expected,
          provenanceHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          context: expect.objectContaining({
            contractVersion: "leanai-workspace-context-v6",
            workspaceKnowledge: expect.objectContaining({
              scope: expect.anything(),
            }),
            workspaceProductKnowledge: expect.objectContaining({
              modules: expect.any(Array),
            }),
          }),
        }),
      );
    },
  );

  it.each([true, false])(
    "uses the canonical setup route only when the destination is allowed: %s",
    async (allowed) => {
      const mocks = await setup(false);
      const next = {
        key: "site_people",
        order: 2,
        scope: "site" as const,
        label: "People assigned to this site",
        status: "missing" as const,
        why: "No people are assigned to this site.",
        route: "/platform/settings/people",
        routeLabel: "Open people settings",
        canApplyInChat: false,
        ...(!allowed ? { canOpenRoute: false as const } : {}),
      };
      vi.mocked(mocks.loadLeanAiWorkspaceKnowledge).mockResolvedValueOnce({
        scope: {
          mode: "site",
          activeSiteName: "Deserts Deluxe LTD",
          accessibleSiteNames: [],
          generatedAt: "",
        },
        modules: {},
        usage: { unavailable: true },
        siteSetupReadiness: {
          mode: "site",
          siteName: "Deserts Deluxe LTD",
          steps: [next],
          nextPrerequisite: next,
          readyCount: 1,
          checkedCount: 2,
        },
      });
      const result = await mocks.sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message:
          "Check the setup order for my current site. What is the next prerequisite I should complete and why?",
        workspaceAnswers: [
          { fieldKey: "unit_type", value: "area", label: "a forged label" },
          { fieldKey: "unit_type", value: "factory", label: "Factory" },
        ],
      });
      expect(result).toMatchObject({
        ok: true,
        envelope: {
          suggested_next_step: allowed
            ? { label: next.routeLabel, route: next.route }
            : null,
        },
      });
      expect(mocks.runCoachAiTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            workspaceAnswers: [
              { fieldKey: "unit_type", value: "area", label: "Area" },
            ],
          }),
        }),
      );
      expect(
        rpc.mock.calls.every(([name]) => name !== "create_organisation_unit"),
      ).toBe(true);
    },
  );

  it("revalidates option IDs against this site and sends only canonical metadata to the model", async () => {
    const mocks = await setup(false);
    vi.mocked(mocks.loadLeanAiWorkspaceKnowledge).mockResolvedValueOnce({
      scope: {
        mode: "site",
        activeSiteName: "Deserts Deluxe LTD",
        accessibleSiteNames: [],
        generatedAt: "",
      },
      modules: {},
      usage: { restricted: "restricted to LeanAI administrators" },
      formOptions: {
        suggestions: {
          canSubmit: true,
          programmes: [{ id: "programme-here", name: "Local ideas" }],
          categories: [],
        },
      },
    });
    const result = await mocks.sendLeanAiAssistantMessageAction({
      pathname: "/platform/leanai",
      message: "My answers: Local ideas",
      workspaceAnswers: [
        {
          fieldKey: "programme_version_id",
          label: "spoofed label",
          value: "programme-here",
        },
        {
          fieldKey: "category_id",
          label: "Foreign category",
          value: "category-elsewhere",
        },
      ],
    });
    expect(result.ok).toBe(true);
    expect(mocks.runCoachAiTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        userMessage: "My answers: Local ideas",
        context: expect.objectContaining({
          workspaceAnswers: [
            {
              fieldKey: "programme_version_id",
              label: "Local ideas",
              value: "programme-here",
            },
          ],
        }),
      }),
    );
    expect(rpc.mock.calls.map(([name]) => name).sort()).toEqual([
      "create_ai_coach_session",
      "current_organisation_id",
      "current_organisation_id",
      "current_organisation_id",
      "get_ai_session_detail",
      "get_current_organisation_billing",
      "has_scoped_permission",
      "has_scoped_permission",
      "member_has_grant_permissions",
      "member_has_permissions",
    ]);
    expect(rpc).toHaveBeenCalledWith("has_scoped_permission", {
      target_organisation_id: "org-a",
      target_permission_key: "projects.manage",
    });
    expect(rpc).toHaveBeenCalledWith("has_scoped_permission", {
      target_organisation_id: "org-a",
      target_permission_key: "hierarchy.read",
      target_unit_id: "site-current",
    });
    expect(mocks.runCoachAiTurn).not.toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          workspaceReplyRoutes: expect.arrayContaining([
            expect.objectContaining({ route: "/platform/settings/structure" }),
          ]),
        }),
      }),
    );
    expect(mocks.runCoachAiTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          workspaceReplyRoutes: expect.arrayContaining([
            {
              label: "Open overdue actions",
              route: "/platform/actions?due=overdue",
            },
          ]),
        }),
      }),
    );
    expect(mocks.runCoachAiTurn).not.toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          workspaceReplyRoutes: expect.arrayContaining([
            expect.objectContaining({
              route: "/platform/projects/methodologies",
            }),
          ]),
        }),
      }),
    );
  });

  it.each([
    ...hypothesisTestProposals,
    ...causeDecisionProposals,
    ...sustainClosureProposals,
    ...fiveSAuditProposals,
    ...gembaWalkProposals,
    ...maturityProposals,
    ...ciProjectBenefitProposals,
  ])("blocks read-only approval for $type", async (proposal) => {
    const mocks = await setup(false);
    const { loadCurrentOrganisationTrial } =
      await import("@/modules/trial/load");
    vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
      active: true,
      daysLeft: 0,
      expiresAt: "2026-12-18T00:00:00Z",
      leanAiCreditCap: 0,
      nextStep: null,
      planCode: "trial",
      readOnly: true,
      setup: [],
      siteLimit: 1,
      status: "expired",
    });
    const input = {
      proposal,
      sessionId: "c74eb5fe-39ed-447d-9645-68dd0964f568",
      turnId: "5e51b962-50ad-44ed-98cb-a6bebf51539a",
      proposalKey: "43feaced-839e-4ca7-982e-b8f6f36e275a",
      approvalToken: "untrusted",
      expectedWorkspaceScope: {
        organisationId: "org-a",
        membershipId: "mem-a",
        siteMode: "site" as const,
        siteUnitId: "site-current",
      },
    };
    expect(await mocks.applyLeanAiProposalAction(input)).toMatchObject({
      ok: false,
      message: "This trial workspace is read-only.",
    });
    expect(rpc).not.toHaveBeenCalled();
    const { assessCoachAiEligibility } =
      await import("@/modules/leanai-context/coach/eligibility");
    vi.mocked(assessCoachAiEligibility).mockResolvedValueOnce({
      ok: false,
      reason: "subscription_inactive",
      message: "Subscription inactive",
    });
    expect(await mocks.applyLeanAiProposalAction(input)).toMatchObject({
      ok: false,
      message: "Subscription inactive",
    });
    expect(rpc).not.toHaveBeenCalled();
  });
  it.each([
    "recognition.award",
    "suggestion.implement",
    "suggestion.create_project",
    "suggestion.create_action",
    "project.create_benefit",
    "project.create_action",
    "benefit.create_standalone",
    "problem_solving.create_containment",
    "problem_solving.create_current_condition_item",
    "problem_solving.create_action",
    "problem_solving.create_countermeasure",
    "problem_solving.move_stage",
    "problem_solving.activate_case",
    "problem_solving.create_hypothesis",
    "suggestion.review",
    "action.update",
    "unit.update",
    "people_invitation.send",
    "ci_methodology_starter.publish",
    "maturity_assessment.start",
    "five_s_audit.start",
    "gemba_walk.start",
  ] as const)(
    "rejects %s approvals during a read-only trial before reading the session",
    async (type) => {
      const mocks = await setup(false);
      const { loadCurrentOrganisationTrial } =
        await import("@/modules/trial/load");
      vi.mocked(loadCurrentOrganisationTrial).mockResolvedValueOnce({
        active: true,
        daysLeft: 0,
        expiresAt: "2026-12-18T00:00:00Z",
        leanAiCreditCap: 0,
        nextStep: null,
        planCode: "trial",
        readOnly: true,
        setup: [],
        siteLimit: 1,
        status: "expired",
      });
      const result = await mocks.applyLeanAiProposalAction({
        proposal: {
          type,
          suggestion: null,
          action:
            type === "action.update"
              ? {
                  updates: [
                    {
                      action: "ACT-000001",
                      status: "completed",
                      due_date: null,
                      clear_due_date: false,
                      priority: null,
                      assignee: null,
                    },
                  ],
                }
              : null,
          unit:
            type === "unit.update"
              ? {
                  updates: [
                    {
                      name: "Packing",
                      unit_type: "department",
                      parent: null,
                      current_parent: null,
                      new_name: null,
                    },
                  ],
                }
              : null,
          setup:
            type === "unit.update" ||
            type === "action.update" ||
            type === "suggestion.review" ||
            type === "recognition.award" ||
            type === "suggestion.implement" ||
            type === "suggestion.create_project" ||
            type === "suggestion.create_action" ||
            type === "project.create_benefit" ||
            type === "project.create_action" ||
            type === "benefit.create_standalone" ||
            type === "problem_solving.create_containment" ||
            type === "problem_solving.move_stage" ||
            type === "problem_solving.create_action" ||
            type === "problem_solving.create_countermeasure" ||
            type === "problem_solving.activate_case" ||
            type === "problem_solving.create_current_condition_item" ||
            type === "problem_solving.create_hypothesis"
              ? null
              : {
                  names: null,
                  name:
                    type === "ci_methodology_starter.publish"
                      ? "dmaic"
                      : type === "maturity_assessment.start"
                        ? "self"
                        : null,
                  review_target_days: null,
                  threshold_percent: null,
                  areas: null,
                  email:
                    type === "people_invitation.send"
                      ? "operator@example.test"
                      : null,
                  display_name: null,
                  access: type === "people_invitation.send" ? "operator" : null,
                  pack: null,
                },
          ...(type === "suggestion.review"
            ? {
                schedule: null,
                problem_solving_case: null,
                project: null,
                suggestion_review: {
                  operation: "claim",
                  target: "IDEA-2026-0012",
                  impact: null,
                  effort: null,
                  reviewer_notes: null,
                  employee_feedback: null,
                  implementation_recommendation: null,
                },
              }
            : {}),
          ...(type === "project.create_benefit"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
                suggestion_implementation: null,
                suggestion_project: null,
                suggestion_action: null,
                project_benefit: {
                  target: "PROJ-2026-0007",
                  benefit_class: "financial",
                  benefit_type: null,
                  title: null,
                  description: null,
                },
              }
            : {}),
          ...(type === "project.create_action"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
                suggestion_implementation: null,
                suggestion_project: null,
                suggestion_action: null,
                project_benefit: null,
                project_action: {
                  target: "PROJ-2026-0007",
                  due_date: null,
                  title: null,
                  description: null,
                },
              }
            : {}),
          ...(type === "benefit.create_standalone"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
                suggestion_implementation: null,
                suggestion_project: null,
                suggestion_action: null,
                project_benefit: null,
                project_action: null,
                standalone_benefit: {
                  unit: null,
                  benefit_class: "financial",
                  benefit_type: null,
                  title: null,
                  description: null,
                },
              }
            : {}),
          ...(type === "problem_solving.create_containment"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
                suggestion_implementation: null,
                suggestion_project: null,
                suggestion_action: null,
                project_benefit: null,
                project_action: null,
                standalone_benefit: null,
                containment: {
                  target: "PS-0007",
                  rationale: null,
                  description: null,
                },
              }
            : {}),
          ...(type === "problem_solving.create_current_condition_item"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
                suggestion_implementation: null,
                suggestion_project: null,
                suggestion_action: null,
                project_benefit: null,
                project_action: null,
                standalone_benefit: null,
                containment: null,
                current_condition_item: {
                  target: "PS-0007",
                  category: null,
                  statement: null,
                },
              }
            : {}),
          ...(type === "problem_solving.move_stage"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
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
                stage_move: { target: "PS-0007", stage: null },
              }
            : {}),
          ...(type === "problem_solving.create_action"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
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
                stage_move: null,
                problem_solving_action: {
                  target: "PS-0007",
                  title: null,
                  description: null,
                  expected_result: null,
                  context_role: null,
                  linked_item: null,
                  priority: null,
                  due_date: null,
                  assignee: null,
                },
              }
            : {}),
          ...(type === "problem_solving.create_countermeasure"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
                suggestion_implementation: null,
                suggestion_project: null,
                suggestion_action: null,
                project_benefit: null,
                project_action: null,
                standalone_benefit: null,
                containment: null,
                current_condition_item: null,
                hypothesis: null,
                countermeasure: {
                  target: "PS-0007",
                  title: null,
                  description: null,
                  rationale: null,
                },
              }
            : {}),
          ...(type === "problem_solving.activate_case"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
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
                case_activation: { target: "PS-0007", method: null },
              }
            : {}),
          ...(type === "problem_solving.create_hypothesis"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
                suggestion_implementation: null,
                suggestion_project: null,
                suggestion_action: null,
                project_benefit: null,
                project_action: null,
                standalone_benefit: null,
                containment: null,
                current_condition_item: null,
                hypothesis: {
                  target: "PS-0007",
                  category: null,
                  rationale: null,
                  statement: null,
                },
              }
            : {}),
          ...(type === "suggestion.create_action"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
                suggestion_implementation: null,
                suggestion_project: null,
                suggestion_action: {
                  target: "IDEA-2026-0007",
                  title: null,
                  description: null,
                  due_date: null,
                },
              }
            : {}),
          ...(type === "suggestion.create_project"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
                suggestion_implementation: null,
                suggestion_project: { target: "IDEA-2026-0007" },
              }
            : {}),
          ...(type === "suggestion.implement"
            ? {
                schedule: null,
                suggestion_review: null,
                recognition: null,
                problem_solving_case: null,
                project: null,
                suggestion_implementation: {
                  target: "IDEA-2026-0007",
                  implementation_summary: null,
                  employee_outcome: "Installed the board.",
                },
              }
            : {}),
          ...(type === "recognition.award"
            ? {
                schedule: null,
                suggestion_review: null,
                problem_solving_case: null,
                project: null,
                recognition: {
                  recipient: "Adriana",
                  recognition_type: null,
                  title: "Thanks",
                  message: "Great support",
                  unit: null,
                },
              }
            : {}),
          why: "Invite a colleague.",
        },
        sessionId: "c74eb5fe-39ed-447d-9645-68dd0964f568",
        turnId: "5e51b962-50ad-44ed-98cb-a6bebf51539a",
        proposalKey: "43feaced-839e-4ca7-982e-b8f6f36e275a",
        approvalToken: "untrusted",
        expectedWorkspaceScope: {
          organisationId: "org-a",
          membershipId: "mem-a",
          siteMode: "site",
          siteUnitId: "site-current",
        },
      });
      expect(result).toMatchObject({
        ok: false,
        message: "This trial workspace is read-only.",
      });
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("rejects stale approval scope before even reading the old session", async () => {
    const mocks = await setup(false);
    const result = await mocks.applyLeanAiProposalAction({
      proposal: {},
      sessionId: "c74eb5fe-39ed-447d-9645-68dd0964f568",
      turnId: "5e51b962-50ad-44ed-98cb-a6bebf51539a",
      proposalKey: "43feaced-839e-4ca7-982e-b8f6f36e275a",
      approvalToken: "untrusted",
      expectedWorkspaceScope: {
        organisationId: "org-a",
        membershipId: "mem-a",
        siteMode: "site",
        siteUnitId: "site-previous",
      },
    });
    expect(result).toMatchObject({ ok: false, scopeChanged: true });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refreshes when a previously selected canonical session no longer matches", async () => {
    const mocks = await setup(true);
    expect(
      await mocks.sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: "How many open actions?",
        sessionId: "old-session",
      }),
    ).toMatchObject({ ok: false, reason: "scope_changed", scopeChanged: true });
    expect(mocks.loadLeanAiWorkspaceKnowledge).not.toHaveBeenCalled();
    expect(mocks.runCoachAiTurn).not.toHaveBeenCalled();
  });

  it("refreshes when the canonical session detail is bound to another site", async () => {
    const mocks = await setup(true, "site-other");
    expect(
      await mocks.sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: "How many open actions?",
      }),
    ).toMatchObject({ ok: false, reason: "scope_changed", scopeChanged: true });
    expect(mocks.runCoachAiTurn).not.toHaveBeenCalled();
  });
  it("never loads workspace facts for a canonical session belonging to another membership", async () => {
    const mocks = await setup(true, "site-current", "different-membership");
    expect(
      await mocks.sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: "How many open actions?",
      }),
    ).toMatchObject({ ok: false, reason: "scope_changed" });
    expect(mocks.loadLeanAiWorkspaceKnowledge).not.toHaveBeenCalled();
    expect(mocks.runCoachAiTurn).not.toHaveBeenCalled();
  });
});
