/**
 * @vitest-environment node
 *
 * Pinned Step 23–43 routing contract, captured through the actual workspace
 * assistant action on pristine main 4707d0a. Planner execution is mocked at
 * the prepare boundaries; the real intent, routing, and card logic runs.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";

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
import type { WorkspaceRecordProposal } from "@/platform/ai/workspace-interactive";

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

describe("Step 44 pinned routing guard", () => {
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

  type Row = {
    message: string;
    source: string;
    model?: string;
    sessionOnly?: boolean;
    expected: string;
    baseline?: string;
    reviewBefore?: string;
  };
  // Read the recorded fixture at runtime: importing the large JSON as a
  // TypeScript literal makes the compiler infer over a thousand row types.
  const rows = JSON.parse(
    readFileSync(
      new URL(
        "./leanai-workspace-routing-guard-baseline.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as Row[];
  beforeAll(async () => {
    await import("@/app/(platform)/platform/leanai/assistant/actions");
  }, 30000);
  it("pins all prior routing outcomes against the exact-main fixture", async () => {
    const maturity =
      await import("@/app/(platform)/platform/leanai/assistant/lean-maturity-plan");
    const maturityPlanner = vi.spyOn(maturity, "prepareWorkspaceLeanMaturity");
    vi.spyOn(maturity, "readWorkspaceLeanMaturity").mockResolvedValue({
      message: "Guard read: maturity",
      href: "/platform/maturity",
    });
    const projectRead = vi.mocked(
      (
        await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-read")
      ).readWorkspaceCiProjectBenefit,
    );
    projectRead.mockImplementation(async () => ({
      message: "Guard read: project-benefit",
      href: "/platform/projects",
    }));
    vi.spyOn(maturity, "checkMaturityAccess").mockResolvedValue(null);
    const planners = [
      [
        "DraftProposal",
        (
          await import("@/app/(platform)/platform/leanai/assistant/record-draft-proposal")
        ).prepareWorkspaceDraftProposal,
      ],
      [
        "RecognitionAward",
        (
          await import("@/app/(platform)/platform/leanai/assistant/recognition-award-plan")
        ).prepareWorkspaceRecognitionAward,
      ],
      [
        "SuggestionImplement",
        (
          await import("@/app/(platform)/platform/leanai/assistant/suggestion-implement-plan")
        ).prepareWorkspaceSuggestionImplement,
      ],
      [
        "SuggestionProject",
        (
          await import("@/app/(platform)/platform/leanai/assistant/suggestion-project-plan")
        ).prepareWorkspaceSuggestionProject,
      ],
      [
        "SuggestionAction",
        (
          await import("@/app/(platform)/platform/leanai/assistant/suggestion-action-plan")
        ).prepareWorkspaceSuggestionAction,
      ],
      [
        "Containment",
        (
          await import("@/app/(platform)/platform/leanai/assistant/containment-plan")
        ).prepareWorkspaceContainment,
      ],
      [
        "CaseActivation",
        (
          await import("@/app/(platform)/platform/leanai/assistant/case-activation-plan")
        ).prepareWorkspaceCaseActivation,
      ],
      [
        "StageMove",
        (
          await import("@/app/(platform)/platform/leanai/assistant/stage-move-plan")
        ).prepareWorkspaceStageMove,
      ],
      [
        "ProblemSolvingAction",
        (
          await import("@/app/(platform)/platform/leanai/assistant/problem-solving-action-plan")
        ).prepareWorkspaceProblemSolvingAction,
      ],
      [
        "Countermeasure",
        (
          await import("@/app/(platform)/platform/leanai/assistant/countermeasure-plan")
        ).prepareWorkspaceCountermeasure,
      ],
      [
        "CurrentConditionItem",
        (
          await import("@/app/(platform)/platform/leanai/assistant/current-condition-item-plan")
        ).prepareWorkspaceCurrentConditionItem,
      ],
      [
        "CiProjectBenefit",
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan")
        ).prepareWorkspaceCiProjectBenefit,
      ],
      [
        "BenefitLifecycle",
        (
          await import("@/app/(platform)/platform/leanai/assistant/benefit-lifecycle-plan")
        ).prepareWorkspaceBenefitLifecycle,
      ],
      [
        "CiProjectMeasurement",
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan")
        ).prepareWorkspaceCiProjectMeasurement,
      ],
      [
        "TrainingParticipant",
        (
          await import("@/app/(platform)/platform/leanai/assistant/training-session-participant-plan")
        ).prepareWorkspaceTrainingParticipant,
      ],
      [
        "CiProjectMetric",
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-metric-plan")
        ).prepareWorkspaceCiProjectMetric,
      ],
      [
        "CiProjectCharter",
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-charter-plan")
        ).prepareWorkspaceCiProjectCharter,
      ],
      [
        "CiProjectLifecycle",
        (
          await import("@/app/(platform)/platform/leanai/assistant/ci-project-lifecycle-plan")
        ).prepareWorkspaceCiProjectLifecycle,
      ],
      [
        "GembaWalk",
        (
          await import("@/app/(platform)/platform/leanai/assistant/gemba-walk-plan")
        ).prepareWorkspaceGembaWalk,
      ],
      [
        "FiveSAudit",
        (
          await import("@/app/(platform)/platform/leanai/assistant/five-s-audit-plan")
        ).prepareWorkspaceFiveSAudit,
      ],
      [
        "CaseSustainClosure",
        (
          await import("@/app/(platform)/platform/leanai/assistant/case-sustain-closure-plan")
        ).prepareWorkspaceCaseSustainClosure,
      ],
      [
        "CauseCountermeasureDecision",
        (
          await import("@/app/(platform)/platform/leanai/assistant/cause-countermeasure-decision-plan")
        ).prepareWorkspaceCauseCountermeasureDecision,
      ],
      [
        "HypothesisTest",
        (
          await import("@/app/(platform)/platform/leanai/assistant/hypothesis-test-plan")
        ).prepareWorkspaceHypothesisTest,
      ],
      [
        "Hypothesis",
        (
          await import("@/app/(platform)/platform/leanai/assistant/hypothesis-plan")
        ).prepareWorkspaceHypothesis,
      ],
      [
        "StandaloneBenefit",
        (
          await import("@/app/(platform)/platform/leanai/assistant/standalone-benefit-plan")
        ).prepareWorkspaceStandaloneBenefit,
      ],
      [
        "ProjectAction",
        (
          await import("@/app/(platform)/platform/leanai/assistant/project-action-plan")
        ).prepareWorkspaceProjectAction,
      ],
      [
        "ProjectBenefit",
        (
          await import("@/app/(platform)/platform/leanai/assistant/project-benefit-plan")
        ).prepareWorkspaceProjectBenefit,
      ],
      ["LeanMaturity", maturityPlanner],
    ] as const;
    const { emptyProjectMetricProposal } =
      await import("@/platform/ai/workspace-interactive");
    const results: Array<Row & { expected: string }> = [];
    for (const row of rows) {
      const { sendLeanAiAssistantMessageAction, runCoachAiTurn } =
        await setup(false);
      reviewRoutingCatalogue();
      const previous = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, ...args) => {
        if (name === "get_ai_session_detail") {
          const detail = coachSessionDetail("site-current");
          detail.messages[0]!.id = "guard-" + results.length;
          return { data: detail, error: null };
        }
        return previous(name, ...args);
      });
      if (row.sessionOnly) {
        const prior = from.getMockImplementation()!;
        from.mockImplementation((table: string) => {
          if (table !== "ci_projects") return prior(table);
          const q = {
            select: () => q,
            eq: () => q,
            in: () => q,
            order: () => q,
            range: async () => ({ data: [], error: null }),
          };
          return q;
        });
      }
      for (const [name, fn] of planners) {
        const mock = fn as unknown as ReturnType<typeof vi.fn>;
        mock.mockReset().mockImplementation(async (input) => ({
          ok: false,
          message:
            name === "TrainingParticipant" && /^remove /i.test(row.message)
              ? "Remove participants on the training session page."
              : "Guard planner: " + (input?.proposal?.type ?? name),
        }));
      }
      if (row.model) {
        const prior = await vi.mocked(runCoachAiTurn).getMockImplementation()!(
          {} as never,
        );
        const proposal =
          row.model === "project.add_metric"
            ? emptyProjectMetricProposal(row.model)
            : blockedProposals.find((p) => p.type === row.model);
        expect(proposal, row.model).toBeDefined();
        vi.mocked(runCoachAiTurn).mockResolvedValueOnce({
          ...prior,
          envelope: { ...prior.envelope, record_proposal: proposal! },
        });
      }
      const r = await sendLeanAiAssistantMessageAction({
        pathname: "/platform/leanai",
        message: row.message,
      });
      const called = planners.flatMap(([name, fn]) =>
        (fn as unknown as ReturnType<typeof vi.fn>).mock.calls.map(
          ([input]) => input?.proposal?.type ?? name,
        ),
      );
      const actual = called.length
        ? "handler:" + called.join(",")
        : r.ok
          ? r.envelope.question_card?.questions.length
            ? "card:" +
              r.envelope.question_card.questions
                .map((q) => q.field_key)
                .join(",")
            : "message:" + r.envelope.message
          : "error:" + r.reason;
      results.push({ ...row, expected: actual });
    }
    const mismatches = results.flatMap((row, index) =>
      row.expected === rows[index]!.expected
        ? []
        : [
            {
              message: row.message,
              source: row.source,
              expected: rows[index]!.expected,
              actual: row.expected,
            },
          ],
    );
    console.info("Step 44 pinned routing rows:", rows.length);
    console.info(
      "Step 44 explicitly changed routing rows:",
      rows
        .filter((row) => row.baseline)
        .map((row) => ({
          message: row.message,
          before: row.baseline,
          after: row.expected,
        })),
    );
    // The additional rows were captured on both pristine main and the
    // reviewed head before the wrapper fix. Keep the prior 404 rows intact.
    const reviewRows = rows.filter(
      (row) => row.source === "Step 44 wrapper review",
    );
    const restoredRows = reviewRows.filter((row) => row.reviewBefore);
    console.info("Step 44 wrapper review rows:", reviewRows.length);
    console.info("Step 44 restored routing rows:", restoredRows.length);
    expect(reviewRows).toHaveLength(750);
    expect(restoredRows).toHaveLength(720);
    expect(results.length).toBe(1154);
    expect(mismatches).toEqual([]);
    maturityPlanner.mockRestore();
  }, 120000);
});
