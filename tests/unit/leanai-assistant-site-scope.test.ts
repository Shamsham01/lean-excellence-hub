/**
 * @vitest-environment node
 *
 * Proves the LeanAI workspace assistant resolves its conversation against the
 * server-owned active site, so a thread held on one site can never be loaded
 * or continued from another site.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const loadActiveSiteContext = vi.fn();

vi.mock("server-only", () => ({}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({ rpc })),
}));

vi.mock("@/modules/organisation/site-context-server", () => ({
  loadActiveSiteContext: () => loadActiveSiteContext(),
}));

vi.mock("@/modules/leanai-context/assistant/load", () => ({
  loadLeanAiAssistantView: vi.fn(),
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

function siteContext(mode: "site" | "all", activeSiteId: string | null) {
  return {
    units: [],
    context: { mode, activeSiteId, locked: false, sites: [] },
  };
}

function coachSessionDetail(siteUnitId: string | null) {
  return {
    session: {
      id: "session-1",
      context_type: "coach",
      problem_solving_case_id: null,
      module_key: "platform",
      intervention_key: "workspace_assistant",
      site_unit_id: siteUnitId,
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
    ).toMatchObject({ ok: false, reason: "permission_denied" });
    expect(rpc).not.toHaveBeenCalled();
    expect(runCoachAiTurn).not.toHaveBeenCalled();
  });
});
