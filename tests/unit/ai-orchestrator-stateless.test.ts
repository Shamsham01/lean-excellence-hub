import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  AI_PROVIDER_ERROR_CODES,
  AiProviderError,
} from "@/platform/ai/providers/errors";
import type {
  AIProvider,
  CreateResponseInput,
  CreateResponseResult,
  FacilitatorEnvelope,
} from "@/platform/ai/types";

vi.mock("server-only", () => ({}));

const { getAiEnvironment } = vi.hoisted(() => ({
  getAiEnvironment: vi.fn((): Record<string, unknown> => ({
    AI_MODEL_DEFAULT: "gpt-test",
    AI_MODEL_REASONING: "low" as const,
  })),
}));

const createResponseCalls: CreateResponseInput[] = [];
let providerShouldTimeout = false;
let providerShouldHang = false;
let providerHangMs = 10_000;
let firstHopToolCalls: Array<{
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}> | null = null;
let secondHopDelayMs = 0;
let secondHopToolCalls: CreateResponseResult["toolCalls"] | null = null;
let finalEnvelopeProposals = true;
let providerFailureQueue: unknown[] = [];

class TrackingOpenAiProvider implements AIProvider {
  readonly name = "openai";

  async healthCheck() {
    return { ok: true, provider: this.name };
  }

  async createResponse(
    input: CreateResponseInput,
  ): Promise<CreateResponseResult> {
    createResponseCalls.push(structuredClone(input));
    const failure = providerFailureQueue.shift();
    if (failure) {
      throw failure;
    }
    if (providerShouldHang) {
      await new Promise((resolve) => setTimeout(resolve, providerHangMs));
    }
    if (providerShouldTimeout) {
      throw new Error(
        "Lean AI took too long to finish this turn. Nothing was saved to your case.",
      );
    }

    if (createResponseCalls.length === 1) {
      return {
        responseId: "resp_tool_turn",
        requestId: "req_tool_turn",
        outputText: "",
        toolCalls: firstHopToolCalls ?? [
          {
            id: "call-1",
            name: "get_problem_solving_case_overview",
            arguments: {},
          },
        ],
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          cachedInputTokens: 0,
          reasoningTokens: 10,
        },
      };
    }

    if (secondHopDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, secondHopDelayMs));
    }

    if (createResponseCalls.length === 2 && secondHopToolCalls) {
      return {
        responseId: "resp_second_tool_turn",
        outputText: "",
        toolCalls: secondHopToolCalls,
        usage: {
          inputTokens: 140,
          outputTokens: 24,
          cachedInputTokens: 0,
          reasoningTokens: 10,
        },
      };
    }

    const structuredOutput: FacilitatorEnvelope = {
      message: "Based on authorised case context, consider a hypothesis test.",
      observations: [],
      questions: [],
      warnings: [],
      source_refs: [],
      proposals: finalEnvelopeProposals
        ? [
            {
              proposal_type: "hypothesis",
              payload: {
                statement: "Thermal expansion shifts seal alignment.",
                category: "technical",
                rationale: "Defects cluster after sustained hot runs.",
                first_test: {
                  test_question: "Does seal alignment shift after heating?",
                  expected_result: "The seal shifts by 2 mm after heating.",
                  method: "Measurement / data",
                },
              },
              explanation: "Testable technical hypothesis.",
            },
          ]
        : [],
    };

    return {
      responseId: "resp_final_turn",
      outputText: structuredOutput.message,
      structuredOutput,
      toolCalls: [],
      usage: {
        inputTokens: 180,
        outputTokens: 90,
        cachedInputTokens: 0,
        reasoningTokens: 20,
      },
    };
  }
}

vi.mock("@/platform/ai/registry", () => ({
  resolveAIProvider: () => new TrackingOpenAiProvider(),
}));

vi.mock("@/platform/ai/stale-ai-run-recovery", () => ({
  recoverStaleAiRunsForSession: vi.fn().mockResolvedValue(0),
  recoverStaleAiRunsForProblemSolvingCase: vi.fn().mockResolvedValue(0),
}));

vi.mock("@/platform/ai/record-ai-run-provider-dispatch", () => ({
  recordAiRunProviderDispatch: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/platform/ai/ai-run-reconciliation", () => ({
  reconcileCompletedAiRunTurn: vi.fn().mockResolvedValue(null),
  readExistingAiRun: vi
    .fn()
    .mockResolvedValue({ status: "timed_out", ageMs: 1_000 }),
}));

const { failAiRunBestEffortMock } = vi.hoisted(() => ({
  failAiRunBestEffortMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/platform/ai/fail-ai-run-best-effort", () => ({
  failAiRunBestEffort: failAiRunBestEffortMock,
}));

vi.mock("@/platform/ai/config", () => ({
  AI_DEFAULTS: {
    model: "gpt-test",
    maxOutputTokens: 6000,
    maxToolCalls: 8,
    stageDraftMaxToolCalls: 6,
    runTimeoutMs: 45_000,
    turnWallClockMs: 45_000,
  },
  getAiEnvironment: () => getAiEnvironment(),
  isApplicationAiProviderAvailable: () => true,
}));

const { executeProblemSolvingToolMock } = vi.hoisted(() => ({
  executeProblemSolvingToolMock: vi.fn().mockResolvedValue({
    status: "succeeded",
    resultMetadata: { case_title: "Hot-running seal defects" },
    sourceRefsAdded: [],
  }),
}));

vi.mock("@/platform/ai/tools/problem-solving-executors", () => ({
  executeProblemSolvingTool: executeProblemSolvingToolMock,
}));

vi.mock("@/platform/ai/load-hypothesis-proposal-context", () => ({
  loadHypothesisProposalContext: vi
    .fn()
    .mockResolvedValue({ hypotheses: [], tests: [] }),
}));

vi.mock(
  import("@/platform/ai/tools/problem-solving-cause-analysis"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    loadCauseAnalysisSnapshot: vi.fn(),
  }),
);

import { reconcileCompletedAiRunTurn } from "@/platform/ai/ai-run-reconciliation";
import { runAiTurn } from "@/platform/ai/orchestrator";
import {
  COMPACT_CAUSE_FALLBACK_MAX_CHARS,
  COMPACT_CAUSE_FALLBACK_TIMEOUT_MS,
} from "@/platform/ai/problem-solving-case-brief";
import {
  CAUSE_ANALYSIS_DO_NOT_REPEAT_INSTRUCTION,
  formatCauseAnalysisSnapshot,
  loadCauseAnalysisSnapshot,
} from "@/platform/ai/tools/problem-solving-cause-analysis";
import { AI_STALE_RUN_AFTER_MS } from "@/platform/ai/run-deadline";
import { recoverStaleAiRunsForSession } from "@/platform/ai/stale-ai-run-recovery";

function sessionLookup(caseId: string) {
  return vi.fn((table?: string) => {
    if (table === "ai_proposals") {
      const result = { data: [], error: null };
      const builder = {
        eq: () => builder,
        order: () => builder,
        limit: async () => result,
        then: Promise.resolve(result).then.bind(Promise.resolve(result)),
      };
      return { select: () => builder };
    }
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              problem_solving_case_id: caseId,
              context_type: "problem_solving",
            },
            error: null,
          }),
        }),
      }),
    };
  });
}

describe("runAiTurn stateless tool continuation", () => {
  beforeEach(() => {
    createResponseCalls.length = 0;
    providerShouldTimeout = false;
    providerShouldHang = false;
    providerHangMs = 10_000;
    firstHopToolCalls = null;
    vi.mocked(loadCauseAnalysisSnapshot).mockReset().mockResolvedValue(null);
    secondHopDelayMs = 0;
    secondHopToolCalls = null;
    finalEnvelopeProposals = true;
    providerFailureQueue = [];
    vi.mocked(recoverStaleAiRunsForSession).mockClear();
    executeProblemSolvingToolMock.mockReset();
    failAiRunBestEffortMock.mockClear();
    executeProblemSolvingToolMock.mockResolvedValue({
      status: "succeeded",
      resultMetadata: { case_title: "Hot-running seal defects" },
      sourceRefsAdded: [],
    });
    getAiEnvironment.mockReturnValue({
      AI_MODEL_DEFAULT: "gpt-test",
      AI_MODEL_REASONING: "low",
    });
  });

  describe("cause context when the brief is unavailable", () => {
    const snapshot = formatCauseAnalysisSnapshot(
      [
        {
          id: "why-analysis-1",
          title: "Seal alignment",
          analysis_type: "five_whys",
          created_at: "",
        },
      ],
      Array.from({ length: 25 }, (_, index) => ({
        id: `why-node-${index}`,
        analysis_id: "why-analysis-1",
        label:
          `Observation ${index}: ` +
          "Seal deflection was recorded after heating. ".repeat(5),
        parent_node_id: index ? `why-node-${index - 1}` : null,
        category: null,
        sort_order: index,
        linked_hypothesis_id: null,
      })),
    )!;

    function run(mode: "facilitate" | "challenge" = "facilitate") {
      const rpc = vi.fn(async (name: string) => ({
        // No case brief: get_problem_solving_detail returns no row.
        data:
          name === "start_ai_run"
            ? "run-cause-fallback"
            : name === "claim_ai_run_execution"
              ? "claimed"
              : name === "finish_ai_run"
                ? "assistant-cause-fallback"
                : null,
        error: null,
      }));
      return runAiTurn({
        supabase: { from: sessionLookup("case-1"), rpc } as never,
        caseId: "case-1",
        sessionId: "session-1",
        stageKey: "ROOT_CAUSE_ANALYSIS",
        mode,
        userMessage: "Help me continue the 5 Why analysis.",
        idempotencyKey: "idem-cause-fallback",
        conversationHistory: [],
      });
    }

    it("includes the compact snapshot in the first chat hop and caps the entire fallback", async () => {
      vi.mocked(loadCauseAnalysisSnapshot).mockResolvedValue(snapshot);
      await run();
      const prompt = createResponseCalls[0]?.systemPrompt ?? "";
      const start = prompt.indexOf("Authorised cause analysis already saved");
      expect(start).toBeGreaterThanOrEqual(0);
      const fallback = prompt.slice(start);
      expect(snapshot.length).toBeGreaterThan(COMPACT_CAUSE_FALLBACK_MAX_CHARS);
      expect(fallback.length).toBeLessThanOrEqual(
        COMPACT_CAUSE_FALLBACK_MAX_CHARS,
      );
      expect(fallback).toContain("analysis_id why-analysis-1");
      expect(fallback).toContain("Why 1: Observation 0");
      expect(fallback).not.toContain("Observation 24");
      expect(fallback).toContain("omitted for length");
      expect(fallback).toContain(CAUSE_ANALYSIS_DO_NOT_REPEAT_INSTRUCTION);
      expect(loadCauseAnalysisSnapshot).toHaveBeenCalledOnce();
    });

    it.each(["throws", "rejects", "times out"] as const)(
      "still calls the provider with read tools when the fallback %s",
      async (failure) => {
        vi.useFakeTimers();
        try {
          const load = vi.mocked(loadCauseAnalysisSnapshot);
          if (failure === "times out") {
            load.mockReturnValue(new Promise(() => {}));
          } else if (failure === "throws") {
            load.mockImplementation(() => {
              throw new Error("Fallback unavailable");
            });
          } else {
            load.mockRejectedValue(new Error("Fallback unavailable"));
          }
          const turn = run();
          await vi.advanceTimersByTimeAsync(
            COMPACT_CAUSE_FALLBACK_TIMEOUT_MS - 1,
          );
          if (failure === "times out")
            expect(createResponseCalls).toHaveLength(0);
          await vi.advanceTimersByTimeAsync(1);
          const result = await turn;
          const providerCall = createResponseCalls[0];
          expect(load).toHaveBeenCalledOnce();
          expect(providerCall?.systemPrompt).not.toContain(
            "Authorised cause analysis already saved",
          );
          expect(providerCall?.tools).toContainEqual(
            expect.objectContaining({ name: "get_cause_analysis" }),
          );
          expect(providerCall?.timeoutMs).toBeGreaterThanOrEqual(31_750);
          expect(result.assistantMessageId).toBe("assistant-cause-fallback");
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it("leaves the full cause snapshot unchanged for Challenge", async () => {
      vi.mocked(loadCauseAnalysisSnapshot).mockResolvedValue(snapshot);
      await run("challenge");
      expect(createResponseCalls[0]?.systemPrompt).toContain(snapshot);
      expect(createResponseCalls[0]?.systemPrompt).toContain("Observation 24");
    });
  });

  it("replays authorised tool results without previous_response_id chaining", async () => {
    const supabase = {
      from: sessionLookup("case-1"),
      rpc: vi.fn().mockImplementation((name: string) => {
        if (name === "claim_ai_run_execution") {
          return Promise.resolve({ data: "claimed", error: null });
        }
        if (name === "start_ai_run") {
          return Promise.resolve({ data: "run-1", error: null });
        }
        if (name === "finish_ai_run") {
          return Promise.resolve({ data: "assistant-1", error: null });
        }
        return Promise.resolve({ data: null, error: null });
      }),
    };

    const result = await runAiTurn({
      supabase: supabase as never,
      sessionId: "session-1",
      caseId: "case-1",
      mode: "facilitate",
      stageKey: "ANALYSE",
      userMessage:
        "Please propose hypothesis for the hot-running defect pattern.",
      idempotencyKey: "idem-1",
      conversationHistory: [],
    });

    expect(createResponseCalls).toHaveLength(2);
    expect(createResponseCalls[0]?.maxRetries).toBe(0);
    expect(createResponseCalls[1]?.maxRetries).toBe(0);
    expect(recoverStaleAiRunsForSession).toHaveBeenCalledWith(
      expect.anything(),
      "session-1",
      AI_STALE_RUN_AFTER_MS,
    );
    expect(createResponseCalls[0]?.model).toBe("gpt-6.1-terra");
    expect(createResponseCalls[0]?.reasoningEffort).toBe("low");
    expect(createResponseCalls[0]?.timeoutMs).toBeGreaterThanOrEqual(31_000);
    expect(createResponseCalls[1]?.timeoutMs).toBeLessThanOrEqual(32_500);
    // Post-tool hop is the final answer hop: full remaining budget, no tools.
    expect(createResponseCalls[1]?.timeoutMs).toBeGreaterThanOrEqual(31_000);
    expect(createResponseCalls[0]?.toolChoice).toBeUndefined();
    expect(createResponseCalls[1]?.toolChoice).toBe("none");
    expect(createResponseCalls[1]?.tools).toEqual([]);
    const toolNames = (createResponseCalls[0]?.tools ?? []).map(
      (tool) => (tool as { name?: string }).name,
    );
    expect(toolNames).not.toContain("search_operational_knowledge");
    expect(toolNames).not.toContain("get_operational_record_context");
    expect(createResponseCalls[1]?.reasoningEffort).toBe("low");
    expect(createResponseCalls[0]).not.toHaveProperty("previousResponseId");
    expect(createResponseCalls[1]).not.toHaveProperty("previousResponseId");

    const secondTurnMessages = createResponseCalls[1]?.messages ?? [];
    expect(secondTurnMessages.at(-1)?.content).toContain(
      "Authorised tool results:",
    );
    expect(secondTurnMessages.at(-1)?.content).toContain(
      "get_problem_solving_case_overview",
    );
    expect(secondTurnMessages.at(-1)?.content).toContain(
      "Hot-running seal defects",
    );

    expect(result.envelope.proposals).toHaveLength(1);
    expect(result.envelope.proposals[0]?.proposal_type).toBe("hypothesis");
    expect(result.envelope.message).toBe(
      "Based on authorised case context, consider a hypothesis test.",
    );
  });

  it("uses high reasoning for challenge mode without changing the Problem Solving model", async () => {
    getAiEnvironment.mockReturnValue({
      AI_MODEL_DEFAULT: "gpt-test",
      AI_MODEL_REASONING: undefined as never,
    });
    const finishPayloads: Array<{
      target_manifest_json: Record<string, unknown>;
    }> = [];
    const supabase = {
      from: sessionLookup("case-1"),
      rpc: vi.fn().mockImplementation((name: string, args: unknown) => {
        if (name === "claim_ai_run_execution") {
          return Promise.resolve({ data: "claimed", error: null });
        }
        if (name === "start_ai_run") {
          return Promise.resolve({ data: "run-challenge", error: null });
        }
        if (name === "finish_ai_run") {
          finishPayloads.push(
            args as { target_manifest_json: Record<string, unknown> },
          );
          return Promise.resolve({ data: "assistant-challenge", error: null });
        }
        return Promise.resolve({ data: null, error: null });
      }),
    };

    await runAiTurn({
      supabase: supabase as never,
      sessionId: "session-challenge",
      caseId: "case-1",
      mode: "challenge",
      userMessage: "Challenge the operator-rushing assumption.",
      idempotencyKey: "idem-challenge",
      conversationHistory: [],
    });

    expect(createResponseCalls[0]?.model).toBe("gpt-6.1-terra");
    expect(createResponseCalls[0]?.reasoningEffort).toBe("high");
    expect(createResponseCalls[0]?.maxOutputTokens).toBe(14_000);
    const toolNames = (createResponseCalls[0]?.tools ?? []).map(
      (tool) => (tool as { name?: string }).name,
    );
    expect(toolNames).not.toContain("close_case");
    expect(toolNames).not.toContain("verify_root_cause");
    expect(finishPayloads[0]?.target_manifest_json.reasoning_effort).toBe(
      "high",
    );
    expect(
      finishPayloads[0]?.target_manifest_json.reasoning_effort_source,
    ).toBe("task_default");
  });

  it("fails when an authorised tool exceeds the remaining wall-clock budget", async () => {
    getAiEnvironment.mockReturnValue({
      AI_MODEL_DEFAULT: "gpt-test",
      AI_MODEL_REASONING: "low",
      AI_TURN_WALL_CLOCK_MS: 4_000,
      AI_RUN_TIMEOUT_MS: 45_000,
    });
    executeProblemSolvingToolMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(
            () =>
              resolve({
                status: "succeeded",
                resultMetadata: {},
                sourceRefsAdded: [],
              }),
            5_000,
          );
        }),
    );
    const supabase = {
      from: sessionLookup("case-1"),
      rpc: vi.fn().mockImplementation((name: string) => {
        if (name === "claim_ai_run_execution") {
          return Promise.resolve({ data: "claimed", error: null });
        }
        if (name === "start_ai_run") {
          return Promise.resolve({ data: "run-slow-tool", error: null });
        }
        return Promise.resolve({ data: null, error: null });
      }),
    };

    await expect(
      runAiTurn({
        supabase: supabase as never,
        sessionId: "session-slow-tool",
        caseId: "case-1",
        mode: "facilitate",
        userMessage: "Help with 5 Whys for the seal defect.",
        idempotencyKey: "idem-slow-tool",
        conversationHistory: [],
      }),
    ).rejects.toThrow(/took too long/i);

    expect(failAiRunBestEffortMock).toHaveBeenCalledTimes(1);
    expect(createResponseCalls).toHaveLength(1);
  });

  it("fails the run when the wall-clock budget is exhausted before a provider call", async () => {
    getAiEnvironment.mockReturnValue({
      AI_MODEL_DEFAULT: "gpt-test",
      AI_MODEL_REASONING: "low",
      AI_TURN_WALL_CLOCK_MS: 3_000,
      AI_RUN_TIMEOUT_MS: 45_000,
    });
    const supabase = {
      from: sessionLookup("case-1"),
      rpc: vi.fn().mockImplementation((name: string) => {
        if (name === "claim_ai_run_execution") {
          return Promise.resolve({ data: "claimed", error: null });
        }
        if (name === "start_ai_run") {
          return Promise.resolve({ data: "run-timeout", error: null });
        }
        return Promise.resolve({ data: null, error: null });
      }),
    };

    vi.useFakeTimers();
    const turn = runAiTurn({
      supabase: supabase as never,
      sessionId: "session-timeout",
      caseId: "case-1",
      mode: "review",
      userMessage: "Help me build a 5 Whys chain for the seal defect.",
      idempotencyKey: "idem-timeout",
      conversationHistory: [],
    });
    vi.advanceTimersByTime(3_500);
    await expect(turn).rejects.toThrow(/took too long/i);
    vi.useRealTimers();

    expect(failAiRunBestEffortMock).toHaveBeenCalledTimes(1);
    expect(createResponseCalls).toHaveLength(0);
  });

  it("does not start a second provider call when the run is already claimed", async () => {
    let claimed = false;
    const supabase = {
      from: sessionLookup("case-1"),
      rpc: vi.fn(async (name: string) => {
        if (name === "start_ai_run") {
          return { data: "run-shared", error: null };
        }
        if (name === "claim_ai_run_execution") {
          if (claimed) {
            return { data: "in_progress", error: null };
          }
          claimed = true;
          return { data: "claimed", error: null };
        }
        if (name === "finish_ai_run") {
          return { data: "assistant-shared", error: null };
        }
        return { data: null, error: null };
      }),
    };
    const input = {
      supabase: supabase as never,
      sessionId: "session-1",
      caseId: "case-1",
      mode: "facilitate" as const,
      userMessage: "Help me with a 5 Whys analysis for the seal defect.",
      idempotencyKey: "idem-shared",
      conversationHistory: [],
    };
    const [first, second] = await Promise.allSettled([
      runAiTurn(input),
      runAiTurn({ ...input, mode: "review" }),
    ]);
    expect(createResponseCalls.length).toBeGreaterThan(0);
    expect(createResponseCalls.length).toBeLessThanOrEqual(2);
    const rejected = [first, second].filter(
      (result) => result.status === "rejected",
    );
    expect(rejected).toHaveLength(1);
    expect(
      rejected[0]?.status === "rejected" ? rejected[0].reason : null,
    ).toBeInstanceOf(Error);
  });

  it("returns a completed turn when finalisation lands after the client timeout", async () => {
    providerShouldTimeout = true;
    vi.mocked(reconcileCompletedAiRunTurn)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        runId: "run-late",
        assistantMessageId: "assistant-late",
        envelope: {
          message: "5 Whys draft recovered after finalisation.",
          observations: [],
          questions: [],
          warnings: [],
          source_refs: [],
          proposals: [],
        },
      });
    const supabase = {
      from: sessionLookup("case-1"),
      rpc: vi.fn(async (name: string) => {
        if (name === "start_ai_run") {
          return { data: "run-late", error: null };
        }
        if (name === "claim_ai_run_execution") {
          return { data: "claimed", error: null };
        }
        return { data: null, error: null };
      }),
    };

    const result = await runAiTurn({
      supabase: supabase as never,
      sessionId: "session-late",
      caseId: "case-1",
      mode: "review",
      userMessage: "Continue the 5 Whys review.",
      idempotencyKey: "idem-late",
      conversationHistory: [],
    });

    expect(result.envelope.message).toMatch(/recovered after finalisation/);
    expect(failAiRunBestEffortMock).toHaveBeenCalled();
    expect(createResponseCalls).toHaveLength(1);
  });

  it("refuses a turn when the session is bound to a different case", async () => {
    const rpc = vi.fn();
    const supabase = {
      from: sessionLookup("case-authorised"),
      rpc,
    };

    await expect(
      runAiTurn({
        supabase: supabase as never,
        sessionId: "session-1",
        caseId: "case-other",
        mode: "facilitate",
        userMessage: "Read the other case.",
        idempotencyKey: "idem-mismatch",
        conversationHistory: [],
      }),
    ).rejects.toThrow(/not authorised for this case/);
    expect(rpc).not.toHaveBeenCalled();
    expect(createResponseCalls).toHaveLength(0);
  });

  it("settles a provider call that outlives the turn budget without a second attempt", async () => {
    providerShouldHang = true;
    getAiEnvironment.mockReturnValue({
      AI_MODEL_DEFAULT: "gpt-test",
      AI_MODEL_REASONING: "low",
      AI_TURN_WALL_CLOCK_MS: 4_000,
      AI_RUN_TIMEOUT_MS: 45_000,
    });
    const supabase = {
      from: sessionLookup("case-1"),
      rpc: vi.fn(async (name: string) => {
        if (name === "start_ai_run") {
          return { data: "run-hang", error: null };
        }
        if (name === "claim_ai_run_execution") {
          return { data: "claimed", error: null };
        }
        return { data: null, error: null };
      }),
    };

    await expect(
      runAiTurn({
        supabase: supabase as never,
        sessionId: "session-hang",
        caseId: "case-1",
        mode: "facilitate",
        userMessage: "Facilitate a 5 Whys for the hot-running seal defect.",
        idempotencyKey: "idem-hang",
        conversationHistory: [],
      }),
    ).rejects.toThrow(/took too long/i);

    expect(createResponseCalls).toHaveLength(1);
    expect(createResponseCalls[0]?.maxRetries).toBe(0);
    expect(failAiRunBestEffortMock).toHaveBeenCalledTimes(1);
  });

  it("does not call the provider when the session already has a running turn", async () => {
    const supabase = {
      from: sessionLookup("case-1"),
      rpc: vi.fn(async (name: string) => {
        if (name === "start_ai_run") {
          return {
            data: null,
            error: { code: "23505", message: "duplicate key" },
          };
        }
        return { data: null, error: null };
      }),
    };

    await expect(
      runAiTurn({
        supabase: supabase as never,
        sessionId: "session-busy",
        caseId: "case-1",
        mode: "facilitate",
        userMessage: "Facilitate a 5 Whys for the seal defect.",
        idempotencyKey: "idem-busy",
        conversationHistory: [],
      }),
    ).rejects.toThrow(/still finishing/i);
    expect(createResponseCalls).toHaveLength(0);
    expect(recoverStaleAiRunsForSession).toHaveBeenCalledTimes(2);
  });

  it("continues one claimed turn after a stale running row releases the session", async () => {
    let starts = 0;
    const supabase = {
      from: sessionLookup("case-1"),
      rpc: vi.fn(async (name: string) => {
        if (name === "start_ai_run") {
          starts += 1;
          if (starts === 1) {
            return {
              data: null,
              error: { code: "23505", message: "duplicate key" },
            };
          }
          return { data: "run-after-stale", error: null };
        }
        if (name === "claim_ai_run_execution") {
          return { data: "claimed", error: null };
        }
        if (name === "finish_ai_run") {
          return { data: "assistant-after-stale", error: null };
        }
        return { data: null, error: null };
      }),
    };

    const result = await runAiTurn({
      supabase: supabase as never,
      sessionId: "session-after-stale",
      caseId: "case-1",
      mode: "facilitate",
      userMessage: "Facilitate a 5 Whys for the seal defect.",
      idempotencyKey: "idem-after-stale",
      conversationHistory: [],
    });

    expect(result.runId).toBe("run-after-stale");
    expect(createResponseCalls.length).toBeGreaterThan(0);
    expect(createResponseCalls.every((call) => call.maxRetries === 0)).toBe(
      true,
    );
  });

  it("fails the run once when finalisation fails and does not start another provider call", async () => {
    const finishError = { code: "P0001", message: "finish failed" };
    const supabase = {
      from: vi.fn((table: string) => {
        if (table === "ai_runs") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "run-finish-failed",
                    status: "failed",
                    ai_session_id: "session-finish-failed",
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        return sessionLookup("case-1")();
      }),
      rpc: vi.fn(async (name: string) => {
        if (name === "start_ai_run") {
          return { data: "run-finish-failed", error: null };
        }
        if (name === "claim_ai_run_execution") {
          return { data: "claimed", error: null };
        }
        if (name === "finish_ai_run") {
          return { data: null, error: finishError };
        }
        return { data: null, error: null };
      }),
    };

    await expect(
      runAiTurn({
        supabase: supabase as never,
        sessionId: "session-finish-failed",
        caseId: "case-1",
        mode: "review",
        userMessage: "Review the 5 Whys chain.",
        idempotencyKey: "idem-finish-failed",
        conversationHistory: [],
      }),
    ).rejects.toMatchObject({
      name: "AiProviderError",
      message: expect.stringMatching(/Retry|did not finish/i),
    });
    expect(createResponseCalls).toHaveLength(2);
    expect(failAiRunBestEffortMock).toHaveBeenCalledTimes(1);
  });

  describe("stage draft reserves proposal calls", () => {
    const reads = [
      "get_problem_solving_case_overview",
      "get_current_condition",
      "get_cause_analysis",
      "get_hypotheses",
    ].map((name, index) => ({ id: `read-${index}`, name, arguments: {} }));
    const proposal = {
      id: "proposal-1",
      name: "propose_hypothesis",
      arguments: {},
    };

    function stageTurn({ brief = true } = {}) {
      const sessionFrom = sessionLookup("case-1");
      const query = {
        eq: () => query,
        order: () => query,
        limit: async () => ({ data: [], error: null }),
      };
      return runAiTurn({
        supabase: {
          from: (table: string) =>
            ["ai_sessions", "ai_proposals", "ai_runs"].includes(table)
              ? sessionFrom(table)
              : { select: () => query },
          rpc: vi.fn(async (name: string) => ({
            data:
              name === "start_ai_run"
                ? "run-stage-draft"
                : name === "claim_ai_run_execution"
                  ? "claimed"
                  : name === "finish_ai_run"
                    ? "assistant-stage-draft"
                    : name === "get_problem_solving_detail" && brief
                      ? { id: "case-1", title: "Seal alignment" }
                      : null,
            error: null,
          })),
        } as never,
        sessionId: "session-1",
        caseId: "case-1",
        mode: "facilitate",
        stageKey: "ROOT_CAUSE_ANALYSIS",
        userMessage: "Draft this stage",
        idempotencyKey: "idem-stage-draft",
        conversationHistory: [],
        turnProfile: "stage_draft",
      });
    }

    it.each(["same hop", "next hop"] as const)(
      "runs a proposal after surplus reads in the %s",
      async (where) => {
        finalEnvelopeProposals = false;
        firstHopToolCalls = where === "same hop" ? [...reads, proposal] : reads;
        if (where === "next hop") secondHopToolCalls = [...reads, proposal];
        executeProblemSolvingToolMock.mockImplementation(
          async (context, name) => {
            if (name === proposal.name) {
              (
                context as {
                  proposalBuffer: { queue: (...args: unknown[]) => unknown };
                }
              ).proposalBuffer.queue(
                "hypothesis",
                {
                  statement: "Seal seats shift as the housing heats up.",
                  category: "technical",
                  first_test: {
                    test_question: "Does the seal seat shift after heating?",
                    expected_result: "The seat shifts by 2 mm after heating.",
                    method: "Measurement / data",
                  },
                },
                "Measure seal-seat movement after heating.",
              );
            }
            return {
              status: "succeeded",
              resultMetadata: {},
              sourceRefsAdded: [],
            };
          },
        );
        const log = vi.spyOn(console, "info").mockImplementation(() => {});
        try {
          const result = await stageTurn();
          expect(
            executeProblemSolvingToolMock.mock.calls.map(([, name]) => name),
          ).toEqual([reads[0]?.name, reads[1]?.name, proposal.name]);
          expect(result.envelope.proposals).toHaveLength(1);
          expect(createResponseCalls[0]?.systemPrompt).toContain(
            "CASE BRIEF — authorised case data",
          );
          expect(
            createResponseCalls[1]?.tools.map(({ name }) => name),
          ).toContain(proposal.name);
          expect(
            createResponseCalls[1]?.tools.every(({ name }) =>
              String(name).startsWith("propose_"),
            ),
          ).toBe(true);
          expect(createResponseCalls).toHaveLength(
            where === "next hop" ? 3 : 2,
          );
          expect(createResponseCalls[2]?.tools ?? []).toEqual([]);
          const payload = JSON.parse(String(log.mock.calls[0]?.[1]));
          expect(payload).toMatchObject({
            context_source: "case_brief",
            turn_profile: "stage_draft",
            read_tool_calls_requested: 4,
          });
          expect(log.mock.calls[0]?.[1]).not.toContain("Seal alignment");
        } finally {
          log.mockRestore();
        }
      },
    );

    it("bounds proposal attempts and gives actionable copy if none were accepted", async () => {
      firstHopToolCalls = [
        ...reads,
        ...Array.from({ length: 6 }, (_, index) => ({
          ...proposal,
          id: `proposal-${index}`,
        })),
      ];
      finalEnvelopeProposals = false;
      executeProblemSolvingToolMock.mockResolvedValue({
        status: "denied",
        resultMetadata: {},
        sourceRefsAdded: [],
      });
      const result = await stageTurn({ brief: false });
      expect(executeProblemSolvingToolMock).toHaveBeenCalledTimes(6);
      expect(
        executeProblemSolvingToolMock.mock.calls.filter(
          ([, name]) => name === proposal.name,
        ),
      ).toHaveLength(4);
      expect(createResponseCalls).toHaveLength(1);
      expect(result.envelope.proposals).toHaveLength(0);
      expect(result.envelope.message).toMatch(
        /couldn’t finish drafting.*try draft this stage again/i,
      );
    });

    it("reserves the only slot for a proposal when configured for one call", async () => {
      getAiEnvironment.mockReturnValue({ AI_MAX_TOOL_CALLS: 1 });
      firstHopToolCalls = [...reads, proposal];
      await stageTurn();
      expect(
        executeProblemSolvingToolMock.mock.calls.map(([, name]) => name),
      ).toEqual([proposal.name]);
      expect(
        createResponseCalls[0]?.tools.every(({ name }) =>
          String(name).startsWith("propose_"),
        ),
      ).toBe(true);
    });
  });
  it("bounds a hung facilitation call and records metrics without case text", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      providerShouldHang = true;
      const supabase = {
        from: sessionLookup("case-1"),
        rpc: vi.fn(async (name: string) => ({
          data:
            name === "start_ai_run"
              ? "run-hung"
              : name === "claim_ai_run_execution"
                ? "claimed"
                : null,
          error: null,
        })),
      };
      // Hold the synthetic provider beyond the stopgap's deadline.
      providerHangMs = 40_000;
      const outcome = runAiTurn({
        supabase: supabase as never,
        caseId: "case-1",
        sessionId: "session-1",
        idempotencyKey: "key-1",
        mode: "facilitate",
        userMessage: "private-case-marker",
        conversationHistory: [],
      });
      const expected = expect(outcome).rejects.toThrow(/took too long.*retry/i);
      await vi.advanceTimersByTimeAsync(35_000);
      await expected;
      expect(createResponseCalls).toHaveLength(1);
      expect(createResponseCalls[0]?.timeoutMs).toBe(32_500);
      expect(failAiRunBestEffortMock).toHaveBeenCalledTimes(1);
      const [name, payload] = log.mock.calls[0] ?? [];
      expect(name).toBe("[lean-ai:problem-solving-facilitation-hop]");
      expect(payload).not.toContain("private-case-marker");
      expect(JSON.parse(String(payload))).toMatchObject({
        duration_ms: 32_500,
        status: "failed",
        tool_call_count: 0,
        input_chars: expect.any(Number),
      });
      await vi.advanceTimersByTimeAsync(5_000);
    } finally {
      log.mockRestore();
      vi.useRealTimers();
    }
  });

  it("counts reads against the facilitation tool cap", async () => {
    firstHopToolCalls = Array.from({ length: 5 }, (_, index) => ({
      id: `read-${index}`,
      name: "get_current_condition",
      arguments: {},
    }));
    const rpc = vi.fn(async (...[name]: [string, unknown]) => ({
      data:
        name === "start_ai_run"
          ? "run-reads"
          : name === "claim_ai_run_execution"
            ? "claimed"
            : name === "finish_ai_run"
              ? "assistant-reads"
              : null,
      error: null,
    }));
    await runAiTurn({
      supabase: { from: sessionLookup("case-1"), rpc } as never,
      caseId: "case-1",
      sessionId: "session-1",
      mode: "facilitate",
      userMessage: "Facilitate a Why analysis",
      idempotencyKey: "key-reads",
      conversationHistory: [],
    });

    expect(executeProblemSolvingToolMock).toHaveBeenCalledTimes(3);
    expect(createResponseCalls.length).toBeLessThanOrEqual(2);
    expect(
      rpc.mock.calls.find(([name]) => name === "finish_ai_run")?.[1],
    ).toMatchObject({ target_tool_call_count: 3 });
  });

  it("lets a 20s final-answer hop finish after a tool hop (30 Nov incident)", async () => {
    vi.useFakeTimers();
    try {
      secondHopDelayMs = 20_000;
      const finishPayloads: Array<Record<string, unknown>> = [];
      const supabase = {
        from: sessionLookup("case-1"),
        rpc: vi.fn().mockImplementation((name: string, args: unknown) => {
          if (name === "claim_ai_run_execution") {
            return Promise.resolve({ data: "claimed", error: null });
          }
          if (name === "start_ai_run") {
            return Promise.resolve({ data: "run-slow-final", error: null });
          }
          if (name === "finish_ai_run") {
            finishPayloads.push(args as Record<string, unknown>);
            return Promise.resolve({ data: "assistant-slow", error: null });
          }
          return Promise.resolve({ data: null, error: null });
        }),
      };

      const turn = runAiTurn({
        supabase: supabase as never,
        sessionId: "session-slow",
        caseId: "case-1",
        mode: "facilitate",
        stageKey: "ROOT_CAUSE_ANALYSIS",
        userMessage: "Can you facilitate 5 Why analysis please?",
        idempotencyKey: "idem-slow",
        conversationHistory: [],
      });
      await vi.advanceTimersByTimeAsync(21_000);
      const result = await turn;

      expect(createResponseCalls).toHaveLength(2);
      expect(createResponseCalls[1]?.timeoutMs).toBeGreaterThan(20_000);
      expect(failAiRunBestEffortMock).not.toHaveBeenCalled();
      expect(result.envelope.proposals).toHaveLength(1);
      const manifest = finishPayloads[0]?.target_manifest_json as {
        provider_hops: Array<Record<string, unknown>>;
      };
      expect(manifest.provider_hops).toHaveLength(2);
      expect(manifest.provider_hops[0]).toMatchObject({
        hop_index: 0,
        status: "completed",
        tool_choice: "auto",
        request_id: "req_tool_turn",
        response_id: "resp_tool_turn",
        input_chars: expect.any(Number),
        input_tokens_estimate: expect.any(Number),
        context_load_ms: expect.any(Number),
        tool_call_count: 1,
        duration_ms: expect.any(Number),
      });
      expect(manifest.provider_hops[1]).toMatchObject({
        hop_index: 1,
        status: "completed",
        tool_choice: "none",
      });
      expect(typeof manifest.provider_hops[1]?.dispatched_at).toBe("string");
    } finally {
      vi.useRealTimers();
    }
  });

  it("summarises prepared proposals instead of the tool-limit notice", async () => {
    getAiEnvironment.mockReturnValue({
      AI_MODEL_DEFAULT: "gpt-test",
      AI_MODEL_REASONING: "low",
      AI_MAX_TOOL_CALLS: 1,
    });
    firstHopToolCalls = [
      {
        id: "call-propose",
        name: "propose_hypothesis",
        arguments: {},
      },
    ];
    executeProblemSolvingToolMock.mockImplementation(
      async (context: {
        proposalBuffer: {
          queue: (type: string, payload: unknown, why: string) => unknown;
        };
      }) => {
        context.proposalBuffer.queue(
          "hypothesis",
          {
            statement: "Seal seats shift as the housing heats up.",
            category: "technical",
            rationale: "Leaks cluster after long hot runs.",
            first_test: {
              test_question: "Does the seal seat shift after heating?",
              expected_result: "The seat shifts by 2 mm after heating.",
              method: "Measurement / data",
            },
          },
          "Next why: heat cycling moves the seal seat.",
        );
        return { status: "succeeded", resultMetadata: {}, sourceRefsAdded: [] };
      },
    );
    const supabase = {
      from: sessionLookup("case-1"),
      rpc: vi.fn().mockImplementation((name: string) => {
        if (name === "claim_ai_run_execution") {
          return Promise.resolve({ data: "claimed", error: null });
        }
        if (name === "start_ai_run") {
          return Promise.resolve({ data: "run-limit", error: null });
        }
        if (name === "finish_ai_run") {
          return Promise.resolve({ data: "assistant-limit", error: null });
        }
        return Promise.resolve({ data: null, error: null });
      }),
    };

    const result = await runAiTurn({
      supabase: supabase as never,
      sessionId: "session-limit",
      caseId: "case-1",
      mode: "facilitate",
      stageKey: "ROOT_CAUSE_ANALYSIS",
      userMessage: "Propose the next why.",
      idempotencyKey: "idem-limit",
      conversationHistory: [],
    });

    expect(createResponseCalls).toHaveLength(1);
    expect(result.envelope.message).not.toContain("tool limit");
    expect(result.envelope.message).toContain("1 proposal for your review");
    expect(result.envelope.message).toContain("heat cycling");
    expect(result.envelope.proposals).toHaveLength(1);
    expect(result.envelope.proposals[0]?.proposal_type).toBe("hypothesis");
  });

  describe("facilitation provider retry", () => {
    function providerError(input: {
      code: (typeof AI_PROVIDER_ERROR_CODES)[keyof typeof AI_PROVIDER_ERROR_CODES];
      message: string;
      httpStatus: number;
      errorCode?: string;
      providerErrorType?: string;
      requestId?: string;
      retryAfterMs?: number;
      rateLimitClass?: "temporary" | "unclassified";
    }) {
      return new AiProviderError(input.code, input.message, {
        provider: "openai",
        model: "gpt-test",
        httpStatus: input.httpStatus,
        ...(input.errorCode ? { errorCode: input.errorCode } : {}),
        ...(input.providerErrorType
          ? { providerErrorType: input.providerErrorType }
          : {}),
        ...(input.requestId ? { requestId: input.requestId } : {}),
        ...(input.retryAfterMs !== undefined
          ? { retryAfterMs: input.retryAfterMs }
          : {}),
        ...(input.rateLimitClass
          ? { rateLimitClass: input.rateLimitClass }
          : {}),
      });
    }

    function supabaseFor(runId: string) {
      return {
        from: sessionLookup("case-1"),
        rpc: vi.fn(async (name: string) => {
          if (name === "start_ai_run") return { data: runId, error: null };
          if (name === "claim_ai_run_execution") {
            return { data: "claimed", error: null };
          }
          if (name === "finish_ai_run") {
            return { data: "assistant-retry", error: null };
          }
          return { data: null, error: null };
        }),
      };
    }

    function runFacilitation(idempotencyKey: string, runId: string) {
      return runAiTurn({
        supabase: supabaseFor(runId) as never,
        sessionId: "session-retry",
        caseId: "case-1",
        mode: "facilitate",
        userMessage: "Draft the next countermeasure.",
        idempotencyKey,
        conversationHistory: [],
      });
    }

    function hopLogs(info: {
      mock: { calls: ReadonlyArray<ReadonlyArray<unknown>> };
    }) {
      return info.mock.calls
        .filter(
          (call) => call[0] === "[lean-ai:problem-solving-facilitation-hop]",
        )
        .map((call) => JSON.parse(String(call[1])) as Record<string, unknown>);
    }

    it("retries one temporary 429 during facilitation and records the hop", async () => {
      providerFailureQueue = [
        providerError({
          code: AI_PROVIDER_ERROR_CODES.RESPONSE_RATE_LIMITED,
          message: "busy",
          httpStatus: 429,
          errorCode: "rate_limit_exceeded",
          providerErrorType: "rate_limit_error",
          requestId: "req_limited",
          retryAfterMs: 0,
          rateLimitClass: "temporary",
        }),
      ];
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      try {
        const result = await runFacilitation("idem-rate", "run-rate");
        expect(result.assistantMessageId).toBe("assistant-retry");
        expect(createResponseCalls).toHaveLength(2);
        expect(createResponseCalls.every((call) => call.maxRetries === 0)).toBe(
          true,
        );
        expect(hopLogs(info).at(-1)).toMatchObject({
          status: "completed",
          retry_attempt: 1,
          retry_reason: "rate_limited",
          retry_after_ms: 0,
        });
      } finally {
        info.mockRestore();
      }
    });

    it("retries one 5xx during facilitation", async () => {
      providerFailureQueue = [
        providerError({
          code: AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY,
          message: "unavailable",
          httpStatus: 503,
        }),
      ];
      await runFacilitation("idem-5xx", "run-5xx");
      expect(createResponseCalls).toHaveLength(2);
      expect(createResponseCalls.every((call) => call.maxRetries === 0)).toBe(
        true,
      );
    });

    it("does not retry a provider quota 429 and logs provider diagnostics", async () => {
      providerFailureQueue = [
        providerError({
          code: AI_PROVIDER_ERROR_CODES.RESPONSE_PROVIDER_QUOTA_EXHAUSTED,
          message: "quota",
          httpStatus: 429,
          errorCode: "credit_balance_exhausted",
          providerErrorType: "insufficient_quota",
          requestId: "req_quota",
          retryAfterMs: 0,
        }),
      ];
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      try {
        await expect(
          runFacilitation("idem-quota", "run-quota"),
        ).rejects.toThrow();
        expect(createResponseCalls).toHaveLength(1);
        expect(hopLogs(info).at(-1)).toMatchObject({
          status: "failed",
          error_category: "provider_quota_exhausted",
          httpStatus: 429,
          providerErrorCode: "credit_balance_exhausted",
          providerErrorType: "insufficient_quota",
          requestId: "req_quota",
          retryAfterMs: 0,
        });
        expect(hopLogs(info).at(-1)?.retry_attempt).toBeUndefined();
      } finally {
        info.mockRestore();
      }
    });

    it("logs an unclassified 429 and retries it once", async () => {
      const unclassified = providerError({
        code: AI_PROVIDER_ERROR_CODES.RESPONSE_RATE_LIMITED,
        message: "busy",
        httpStatus: 429,
        requestId: "req_unknown",
        retryAfterMs: 0,
        rateLimitClass: "unclassified",
      });
      providerFailureQueue = [unclassified, unclassified];
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      try {
        await expect(
          runFacilitation("idem-unclassified", "run-unclassified"),
        ).rejects.toThrow();
        expect(createResponseCalls).toHaveLength(2);
        expect(hopLogs(info).at(-1)).toMatchObject({
          status: "failed",
          error_category: "429_unclassified",
          httpStatus: 429,
          requestId: "req_unknown",
          retry_attempt: 1,
          retry_reason: "429_unclassified",
          retry_after_ms: 0,
        });
      } finally {
        info.mockRestore();
      }
    });

    it("does not retry when Retry-After exceeds the facilitation budget", async () => {
      providerFailureQueue = [
        providerError({
          code: AI_PROVIDER_ERROR_CODES.RESPONSE_RATE_LIMITED,
          message: "busy",
          httpStatus: 429,
          errorCode: "rate_limit_exceeded",
          retryAfterMs: 60_000,
          rateLimitClass: "temporary",
        }),
      ];
      await expect(runFacilitation("idem-wait", "run-wait")).rejects.toThrow();
      expect(createResponseCalls).toHaveLength(1);
    });
  });
});
