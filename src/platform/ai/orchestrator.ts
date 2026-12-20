import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  buildOpenAiToolsForStage,
  resolveCanonicalStageKey,
} from "@/lib/problem-solving/stage-draft";
import {
  AI_DEFAULTS,
  getAiEnvironment,
  isApplicationAiProviderAvailable,
} from "@/platform/ai/config";
import {
  prepareWorkflowModelCall,
  reasoningManifestFields,
} from "@/platform/ai/model-compatibility";
import { selectProblemSolvingModelId } from "@/platform/ai/model-routing";
import {
  AI_PROVIDER_ERROR_CODES,
  AiProviderError,
  aiRunFailureCategory,
  providerFailureHopFields,
  redactProviderText,
} from "@/platform/ai/providers/errors";
import {
  PROMPT_KEY,
  PROMPT_VERSION,
  buildSystemPrompt,
  hashPrompt,
} from "@/platform/ai/prompts/problem-solving-facilitator";
import {
  reconcileCompletedAiRunTurn,
  readExistingAiRun,
} from "@/platform/ai/ai-run-reconciliation";
import { failAiRunBestEffort } from "@/platform/ai/fail-ai-run-best-effort";
import { ensureAiRunSettledBestEffort } from "@/platform/ai/ensure-ai-run-settled";
import {
  AI_TURN_IN_PROGRESS_MESSAGE,
  AI_TURN_UNCERTAIN_COMPLETION_MESSAGE,
  AI_STALE_RUN_AFTER_MS,
  AI_TURN_PARTIAL_CONTINUATION_MESSAGE,
  createAiRunDeadline,
  resolveAiTurnWallClockMs,
  runWithinAiTurnBudget,
  shouldFinalizePartialContinuation,
} from "@/platform/ai/run-deadline";
import { recordAiRunProviderDispatch } from "@/platform/ai/record-ai-run-provider-dispatch";
import { invokeProviderWithBoundedRetry } from "@/platform/ai/provider-turn-retry";
import {
  recoverStaleAiRunsForProblemSolvingCase,
  recoverStaleAiRunsForSession,
} from "@/platform/ai/stale-ai-run-recovery";
import { resolveAIProvider } from "@/platform/ai/registry";
import {
  addToAllowlist,
  createSourceAllowlist,
  filterAllowedSourceRefs,
  toDbSourceRef,
} from "@/platform/ai/source-allowlist";
import { sanitizeEnvelopeProposals } from "@/platform/ai/proposals/contracts";
import { executeOperationalRetrievalTool } from "@/platform/ai/tools/operational-retrieval-executors";
import { isOperationalRetrievalTool } from "@/platform/ai/tools/operational-retrieval-schemas";
import {
  compactFacilitationHistory,
  compactFacilitationToolResult,
  FACILITATION_MAX_PROVIDER_HOPS,
  FACILITATION_MAX_TOOL_CALLS,
  FACILITATION_WALL_CLOCK_MS,
  facilitationInputMetrics,
  stageDraftToolBudget,
} from "@/platform/ai/problem-solving-facilitation-budget";
import { buildProblemSolvingFacilitatorProviderTools } from "@/platform/ai/problem-solving-facilitator-request";
import {
  loadCaseCauseAnalysis,
  loadCauseAnalysisSnapshot,
} from "@/platform/ai/tools/problem-solving-cause-analysis";
import {
  existingItemsFromCauseAnalysis,
  existingWhyChainsFromCauseAnalysis,
  filterNearDuplicateCauseProposals,
  isHypothesisProposalType,
  limitHypothesisProposals,
  nearDuplicateDropNote,
} from "@/lib/problem-solving/proposal-near-duplicate";
import { loadHypothesisProposalContext } from "@/platform/ai/load-hypothesis-proposal-context";
import {
  loadCompactCauseAnalysisFallback,
  loadProblemSolvingCaseBrief,
} from "@/platform/ai/problem-solving-case-brief";
import { earlyStopEnvelope } from "@/platform/ai/proposal-turn-summary";
import { executeProblemSolvingTool } from "@/platform/ai/tools/problem-solving-executors";
import { ProblemSolvingProposalBuffer } from "@/platform/ai/tools/proposal-tool-buffer";
import {
  PROBLEM_SOLVING_TOOLS,
  PROBLEM_SOLVING_WRITE_TOOLS,
  type ProblemSolvingToolName,
} from "@/platform/ai/tools/problem-solving-schemas";
import { reconcileProblemSolvingAiTurnByIdempotencyKey } from "@/platform/ai/problem-solving-turn-reconcile";
import type {
  AiSessionMode,
  FacilitatorEnvelope,
  TypedSourceRef,
} from "@/platform/ai/types";

export type RunAiTurnInput = {
  supabase: SupabaseClient;
  sessionId: string;
  caseId: string;
  mode: AiSessionMode;
  stageKey?: string | null;
  viewStageKey?: string | null;
  currentStageKey?: string | null;
  userMessage: string;
  idempotencyKey: string;
  conversationHistory: Array<{ role: "user" | "assistant"; content: string }>;
  /** Tighter provider loop for bounded stage-draft actions. */
  turnProfile?: "default" | "stage_draft";
};

export type RunAiTurnResult = {
  runId: string;
  assistantMessageId: string;
  envelope: FacilitatorEnvelope;
};

async function problemSolvingSessionCaseId(
  supabase: SupabaseClient,
  sessionId: string,
): Promise<string> {
  const { data, error } = await supabase
    .from("ai_sessions")
    .select("problem_solving_case_id, context_type")
    .eq("id", sessionId)
    .maybeSingle();
  const caseId = data?.problem_solving_case_id;
  if (
    error ||
    data?.context_type !== "problem_solving" ||
    typeof caseId !== "string" ||
    caseId.length === 0
  ) {
    throw new Error("Lean AI session is not authorised for this case.");
  }
  return caseId;
}

function isProblemSolvingTool(name: string): name is ProblemSolvingToolName {
  return (PROBLEM_SOLVING_TOOLS as readonly string[]).includes(name);
}

function isProblemSolvingWriteTool(name: string): boolean {
  return (PROBLEM_SOLVING_WRITE_TOOLS as readonly string[]).includes(name);
}

function resolveProblemSolvingWorkflow(
  mode: AiSessionMode,
):
  | "problem_solving_challenge"
  | "problem_solving_facilitate"
  | "problem_solving" {
  if (mode === "challenge") {
    return "problem_solving_challenge";
  }
  if (mode === "facilitate" || mode === "ask" || mode === "review") {
    return "problem_solving_facilitate";
  }
  return "problem_solving";
}

export async function runAiTurn(
  input: RunAiTurnInput,
): Promise<RunAiTurnResult> {
  if (!isApplicationAiProviderAvailable()) {
    throw new Error(
      "Lean AI is not available. Check organisation settings and provider configuration.",
    );
  }

  const env = getAiEnvironment();
  const provider = resolveAIProvider();
  const model = selectProblemSolvingModelId(input.mode, env);
  const workflow = resolveProblemSolvingWorkflow(input.mode);
  const isFacilitation = workflow === "problem_solving_facilitate";
  const prepared = prepareWorkflowModelCall({
    workflow,
    model,
    environment: env,
  });
  const configuredMaxToolCalls = Math.min(
    env.AI_MAX_TOOL_CALLS ?? AI_DEFAULTS.maxToolCalls,
    9,
  );
  const isStageDraft = input.turnProfile === "stage_draft";
  const profileMaxToolCalls = isStageDraft
    ? Math.min(AI_DEFAULTS.stageDraftMaxToolCalls, configuredMaxToolCalls)
    : configuredMaxToolCalls;
  const maxToolCalls =
    isFacilitation && !isStageDraft
      ? Math.min(profileMaxToolCalls, FACILITATION_MAX_TOOL_CALLS)
      : profileMaxToolCalls;
  const draftBudget =
    isFacilitation && isStageDraft ? stageDraftToolBudget(maxToolCalls) : null;
  const draftRetryMessage =
    "Lean AI couldn’t finish drafting this stage. Try Draft this stage again.";
  const configuredPerCallTimeoutMs =
    env.AI_RUN_TIMEOUT_MS ?? AI_DEFAULTS.runTimeoutMs;
  const wallClockMs = resolveAiTurnWallClockMs(
    isFacilitation
      ? Math.min(
          env.AI_TURN_WALL_CLOCK_MS ?? AI_DEFAULTS.turnWallClockMs,
          FACILITATION_WALL_CLOCK_MS,
        )
      : (env.AI_TURN_WALL_CLOCK_MS ?? AI_DEFAULTS.turnWallClockMs),
  );
  const deadline = createAiRunDeadline(wallClockMs);
  const expectsStructuredOutput = provider.name === "openai";

  const facilitationStageKey = resolveCanonicalStageKey(
    input.viewStageKey ?? input.stageKey,
  );
  const currentStageCanonical = input.currentStageKey
    ? resolveCanonicalStageKey(input.currentStageKey)
    : null;
  const systemPrompt = buildSystemPrompt(input.mode, facilitationStageKey, {
    viewStageKey: facilitationStageKey,
    currentStageKey: currentStageCanonical,
  });
  const promptHash = hashPrompt(systemPrompt);
  const sessionCaseId = await problemSolvingSessionCaseId(
    input.supabase,
    input.sessionId,
  );
  if (sessionCaseId !== input.caseId) {
    throw new Error("Lean AI session is not authorised for this case.");
  }

  await recoverStaleAiRunsForProblemSolvingCase(
    input.supabase,
    input.caseId,
    AI_STALE_RUN_AFTER_MS,
  );
  await recoverStaleAiRunsForSession(
    input.supabase,
    input.sessionId,
    AI_STALE_RUN_AFTER_MS,
  );

  const started = await startProblemSolvingRun(input, {
    provider: provider.name,
    model,
    promptHash,
  });
  let runId = started.runId;
  let startError = started.error;
  if (startError && isUniqueRunningRun(startError)) {
    await recoverStaleAiRunsForSession(
      input.supabase,
      input.sessionId,
      AI_STALE_RUN_AFTER_MS,
    );
    const retried = await startProblemSolvingRun(input, {
      provider: provider.name,
      model,
      promptHash,
    });
    runId = retried.runId;
    startError = retried.error;
    if (startError && isUniqueRunningRun(startError)) {
      throw new AiProviderError(
        AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY,
        AI_TURN_IN_PROGRESS_MESSAGE,
        { provider: provider.name, model },
      );
    }
  }

  if (startError || !runId) {
    throw startError ?? new Error("Failed to start AI run");
  }

  const { data: claim, error: claimError } = await input.supabase.rpc(
    "claim_ai_run_execution",
    { target_ai_run_id: runId },
  );
  if (claimError) {
    throw claimError;
  }
  if (claim === "completed") {
    const reconciled = await reconcileCompletedAiRunTurn(input.supabase, runId);
    if (!reconciled) {
      throw new Error(
        "Lean AI finished this request, but the reply could not be reloaded. Send the same message again.",
      );
    }
    return reconciled;
  }
  if (claim === "in_progress") {
    throw new AiProviderError(
      AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY,
      AI_TURN_IN_PROGRESS_MESSAGE,
      { provider: provider.name, model },
    );
  }
  if (claim === "failed" || claim === "timed_out" || claim === "denied") {
    throw new AiProviderError(
      AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY,
      "That Lean AI attempt did not finish. Your message is still here. Send it again to start a fresh request.",
      { provider: provider.name, model },
    );
  }
  if (claim !== "claimed") {
    throw new Error("Lean AI could not start this request.");
  }

  const allowlist = createSourceAllowlist();
  addCaseToAllowlist(allowlist, input.caseId);
  const proposalBuffer = new ProblemSolvingProposalBuffer();
  const contextStartedAt = Date.now();
  // Full case brief (one parallel read wave, time-boxed) so Lean AI reasons
  // from the whole case without spending provider hops on read tools.
  const caseBrief = await loadProblemSolvingCaseBrief(
    input.supabase,
    input.caseId,
    { viewStageKey: facilitationStageKey, compact: isFacilitation },
  );
  for (const ref of caseBrief?.sourceRefs ?? []) {
    addToAllowlist(allowlist, ref);
  }
  const contextBlock =
    caseBrief?.text ??
    (isFacilitation
      ? await loadCompactCauseAnalysisFallback(input.supabase, input.caseId)
      : await loadCauseAnalysisSnapshot(input.supabase, input.caseId));
  const systemPromptWithContext = contextBlock
    ? `${systemPrompt}\n\n${contextBlock}`
    : systemPrompt;

  const messages = [
    ...(isFacilitation
      ? compactFacilitationHistory(input.conversationHistory)
      : input.conversationHistory),
    { role: "user" as const, content: input.userMessage },
  ];

  const contextLoadMs = Date.now() - contextStartedAt;
  const configuredTools = buildProblemSolvingFacilitatorProviderTools({
    mode: input.mode,
    ...(isStageDraft
      ? { stageDraftTools: buildOpenAiToolsForStage(facilitationStageKey) }
      : {}),
  });
  const maxProviderHops = draftBudget
    ? FACILITATION_MAX_PROVIDER_HOPS
    : isFacilitation
      ? Math.min(maxToolCalls + 1, FACILITATION_MAX_PROVIDER_HOPS)
      : Math.min(maxToolCalls + 1, 4);
  const toolCallRecords: Array<Record<string, unknown>> = [];
  const providerHopRecords: Array<Record<string, unknown>> = [];
  let providerUsageUncertain = false;
  let totalToolCalls = 0;
  let stageReadCalls = 0;
  let stageProposalCalls = 0;
  let stageToolsLimited = false;
  const totalUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
  };
  let providerRequestId: string | undefined;
  let envelope: FacilitatorEnvelope | undefined;
  let outputText = "";
  const startedAt = Date.now();
  let turnError: unknown;
  let turnCompleted = false;

  try {
    for (let iteration = 0; iteration < maxProviderHops; iteration += 1) {
      deadline.assertWithinBudget(provider.name, model);
      const hopStartedAt = Date.now();
      const hopTimeoutMs = deadline.providerTimeoutMs(
        configuredPerCallTimeoutMs,
        provider.name,
        model,
        { hopIndex: iteration },
      );
      // Conversational turns are capped at two hops: after tool results the
      // model must answer (tool_choice "none") with the full remaining budget.
      // The first call also gets all remaining time minus the save buffer.
      // Stage drafts keep their bounded multi-hop proposal loop.
      const isFinalHop =
        (!isStageDraft && iteration > 0) ||
        (isFacilitation && iteration === maxProviderHops - 1);
      // No need to resend function schemas when tool execution is disabled.
      const tools =
        isFacilitation && isFinalHop
          ? []
          : draftBudget && (iteration > 0 || draftBudget.reads === 0)
            ? configuredTools.filter(({ name }) =>
                isProblemSolvingWriteTool(String(name)),
              )
            : configuredTools;
      const offeredToolNames = draftBudget
        ? new Set(tools.map(({ name }) => name))
        : null;
      const toolChoice = isFinalHop ? ("none" as const) : undefined;
      const hopRecord: Record<string, unknown> = {
        hop_index: iteration,
        dispatched_at: new Date(hopStartedAt).toISOString(),
        timeout_ms: hopTimeoutMs,
        model,
        reasoning_effort: prepared.reasoningEffort,
        tool_choice: toolChoice ?? "auto",
        ...(isFacilitation
          ? {
              ...facilitationInputMetrics(
                systemPromptWithContext,
                messages,
                tools,
              ),
              context_source: caseBrief
                ? "case_brief"
                : contextBlock
                  ? "cause_fallback"
                  : "none",
              case_brief_chars: caseBrief?.text.length ?? 0,
              turn_profile: isStageDraft ? "stage_draft" : "chat",
              context_load_ms: contextLoadMs,
              tool_call_count: 0,
            }
          : {}),
      };
      providerHopRecords.push(hopRecord);
      let response: Awaited<
        ReturnType<typeof invokeProblemSolvingProviderResponse>
      >;
      const retryLog: Record<string, unknown> = {};
      try {
        response = await invokeProblemSolvingProviderResponse({
          supabase: input.supabase,
          runId,
          deadline,
          provider,
          model,
          configuredPerCallTimeoutMs,
          prepared,
          expectsStructuredOutput,
          systemPrompt: systemPromptWithContext,
          messages,
          hopIndex: iteration,
          tools,
          onRetry: (decision) => {
            retryLog.retry_attempt = 1;
            retryLog.retry_reason = decision.reason;
            retryLog.retry_after_ms = decision.retryAfterMs;
          },
          ...(toolChoice ? { toolChoice } : {}),
        });
      } catch (hopError) {
        hopRecord.status = "failed";
        hopRecord.duration_ms = Date.now() - hopStartedAt;
        hopRecord.error_category = aiRunFailureCategory(hopError);
        Object.assign(hopRecord, retryLog, providerFailureHopFields(hopError));
        if (hopError instanceof AiProviderError) {
          if (hopError.diagnostics.requestId) {
            hopRecord.request_id = redactProviderText(
              hopError.diagnostics.requestId,
            );
          }
          if (hopError.diagnostics.providerCallTimedOut) {
            hopRecord.provider_call_timed_out = true;
          }
          if (hopError.diagnostics.abortedByTurnDeadline) {
            hopRecord.aborted_by_turn_deadline = true;
          }
        }
        if (isFacilitation) logFacilitationHop(runId, hopRecord);
        throw hopError;
      }
      Object.assign(hopRecord, retryLog);
      hopRecord.status = "completed";
      hopRecord.duration_ms = Date.now() - hopStartedAt;
      if (response.requestId) hopRecord.request_id = response.requestId;
      if (response.responseId) hopRecord.response_id = response.responseId;
      hopRecord.tool_call_count = response.toolCalls.length;
      if (isFacilitation) {
        const requestedProposals = response.toolCalls.filter(({ name }) =>
          isProblemSolvingWriteTool(name),
        ).length;
        hopRecord.proposal_tool_calls_requested = requestedProposals;
        if (draftBudget) {
          hopRecord.read_tool_calls_requested = response.toolCalls.filter(
            ({ name }) =>
              isProblemSolvingTool(name) && !isProblemSolvingWriteTool(name),
          ).length;
        }
        logFacilitationHop(runId, hopRecord);
      }

      providerRequestId = response.responseId ?? providerRequestId;
      providerUsageUncertain ||=
        response.usage.inputTokens === 0 && response.usage.outputTokens === 0;
      totalUsage.inputTokens += response.usage.inputTokens;
      totalUsage.outputTokens += response.usage.outputTokens;
      totalUsage.cachedInputTokens += response.usage.cachedInputTokens;
      totalUsage.reasoningTokens += response.usage.reasoningTokens;

      if (isFinalHop && response.toolCalls.length > 0) {
        // tool_choice "none" should prevent this; do not start another hop.
        if (draftBudget) stageToolsLimited = true;
        envelope =
          response.structuredOutput ??
          earlyStopEnvelope(
            proposalBuffer.drain(),
            "Lean AI could not complete this turn. Please retry.",
          );
        break;
      }

      if (response.toolCalls.length === 0) {
        if (expectsStructuredOutput) {
          if (!response.structuredOutput) {
            throw new Error(
              "Lean AI received an invalid structured response from the provider. Please retry or contact an administrator.",
            );
          }
          envelope = response.structuredOutput;
        } else {
          envelope =
            response.structuredOutput ?? fallbackEnvelope(response.outputText);
        }
        break;
      }

      const toolResults: string[] = [];
      for (const toolCall of response.toolCalls) {
        const toolName = toolCall.name;
        if (draftBudget) {
          const isProposal = isProblemSolvingWriteTool(toolName);
          if (
            !offeredToolNames?.has(toolName) ||
            (isProposal
              ? stageProposalCalls >= draftBudget.proposals
              : stageReadCalls >= draftBudget.reads)
          ) {
            // Keep scanning this batch: extra reads must not hide a later write.
            stageToolsLimited = true;
            continue;
          }
          if (isProposal) stageProposalCalls += 1;
          else stageReadCalls += 1;
        } else if (totalToolCalls >= maxToolCalls) {
          break;
        }
        // Chat still counts every requested invocation, including denials.
        if (isFacilitation) totalToolCalls += 1;
        if (
          !isProblemSolvingTool(toolName) &&
          !isOperationalRetrievalTool(toolName)
        ) {
          toolCallRecords.push({
            sequence_number: toolCallRecords.length + 1,
            tool_name: toolName,
            arguments_json: toolCall.arguments,
            arguments_hash: hashJson(toolCall.arguments),
            status: "denied",
            denial_reason: "unknown_tool",
            result_metadata_json: {},
            duration_ms: 0,
          });
          continue;
        }

        deadline.assertWithinBudget(provider.name, model);
        const started = Date.now();
        const result = await runWithinAiTurnBudget(
          deadline,
          provider.name,
          model,
          () => {
            if (isOperationalRetrievalTool(toolName)) {
              return executeOperationalRetrievalTool(
                { supabase: input.supabase, allowlist },
                toolName,
                toolCall.arguments,
              );
            }
            return executeProblemSolvingTool(
              {
                supabase: input.supabase,
                caseId: input.caseId,
                allowlist,
                proposalBuffer,
              },
              toolName,
              toolCall.arguments,
            );
          },
        );
        for (const ref of result.sourceRefsAdded) {
          addRefToAllowlist(allowlist, ref);
        }

        toolCallRecords.push({
          sequence_number: toolCallRecords.length + 1,
          tool_name: toolCall.name,
          arguments_json: toolCall.arguments,
          arguments_hash: hashJson(toolCall.arguments),
          status: result.status,
          denial_reason: result.denialReason,
          result_metadata_json: result.resultMetadata,
          duration_ms: Date.now() - started,
        });

        toolResults.push(
          isFacilitation
            ? `${toolName} (${result.status}): ${compactFacilitationToolResult(
                result.resultMetadata,
                isProblemSolvingWriteTool(toolName) ? null : caseBrief?.text,
              )}`
            : JSON.stringify({
                tool: toolCall.name,
                status: result.status,
                result: result.resultMetadata,
              }),
        );
        if (
          !isFacilitation &&
          (isStageDraft || isProblemSolvingWriteTool(toolName))
        ) {
          totalToolCalls += 1;
        }
      }

      if (draftBudget && iteration === 0) {
        toolResults.push(
          "The read phase has ended. Use the stage proposal tools for useful drafts, or explain why there is no new draft to add.",
        );
      }
      messages.push({
        role: "user",
        content: `Authorised tool results:\n${toolResults.join("\n")}`,
      });

      if (shouldFinalizePartialContinuation(deadline)) {
        envelope = earlyStopEnvelope(
          proposalBuffer.drain(),
          AI_TURN_PARTIAL_CONTINUATION_MESSAGE,
        );
        outputText = envelope.message;
        break;
      }

      const canSummarizeReads =
        isFacilitation &&
        !isStageDraft &&
        toolCallRecords.every(
          ({ tool_name }) => !isProblemSolvingWriteTool(String(tool_name)),
        );
      const draftProposalCapHit =
        draftBudget !== null && stageProposalCalls >= draftBudget.proposals;
      if (
        draftProposalCapHit ||
        (!draftBudget && totalToolCalls >= maxToolCalls && !canSummarizeReads)
      ) {
        // Never replace prepared proposals with a "tool limit" notice.
        envelope = earlyStopEnvelope(
          proposalBuffer.drain(),
          draftBudget
            ? draftRetryMessage
            : "I reached the tool limit for this turn. Please ask a narrower follow-up.",
        );
        outputText = envelope.message;
        break;
      }
    }

    if (!envelope) {
      outputText = "Lean AI could not complete this turn.";
      envelope = fallbackEnvelope(outputText);
    }

    envelope.source_refs = filterAllowedSourceRefs(
      allowlist,
      envelope.source_refs,
    );

    const toolProposals = proposalBuffer.drain().map((item) => ({
      proposal_type: item.proposal_type,
      payload: item.payload,
      explanation: item.explanation,
    }));
    envelope.proposals = sanitizeEnvelopeProposals([
      ...envelope.proposals,
      ...toolProposals,
    ]);

    if (draftBudget && stageToolsLimited && envelope.proposals.length === 0) {
      envelope.message = draftRetryMessage;
    }

    const hasHypothesisDrafts = envelope.proposals.some((proposal) =>
      isHypothesisProposalType(proposal.proposal_type),
    );
    try {
      const [loaded, pendingResult, hypothesisContext] = await Promise.all([
        loadCaseCauseAnalysis(input.supabase, input.caseId).catch(() => null),
        input.supabase
          .from("ai_proposals")
          .select("id, proposal_type, payload_json")
          .eq("problem_solving_case_id", input.caseId)
          .eq("status", "pending"),
        hasHypothesisDrafts
          ? loadHypothesisProposalContext(input.supabase, input.caseId)
          : null,
      ]);
      if (hasHypothesisDrafts && pendingResult.error) throw pendingResult.error;
      const analyses = loaded?.analyses ?? [];
      const nodes = loaded?.analysis_nodes ?? [];
      const pending = (pendingResult.data ?? []).map(
        (row: {
          id: string;
          proposal_type: string;
          payload_json: Record<string, unknown> | null;
        }) => ({
          id: row.id,
          proposal_type: row.proposal_type,
          payload: row.payload_json ?? {},
        }),
      );
      const filtered = filterNearDuplicateCauseProposals({
        incoming: envelope.proposals,
        existing: existingItemsFromCauseAnalysis(analyses, nodes),
        pending,
        existingChains: existingWhyChainsFromCauseAnalysis(analyses, nodes),
        hypothesisContext: hypothesisContext
          ? { ...hypothesisContext, nodes }
          : undefined,
      });

      envelope.proposals = limitHypothesisProposals(filtered.kept).map(
        (proposal) => {
          if (!isHypothesisProposalType(proposal.proposal_type))
            return proposal;
          const linkedHypothesisId =
            proposal.payload.hypothesis_id ??
            proposal.payload.parent_hypothesis_id;
          const hypothesis = hypothesisContext?.hypotheses.find(
            (row) => row.id === linkedHypothesisId,
          );
          const node = nodes.find(
            (row) => row.id === proposal.payload.analysis_node_id,
          );
          const nodeAnalysis = analyses.find(
            (row) => row.id === node?.analysis_id,
          );
          const attachesTo = node
            ? `For the ${nodeAnalysis?.analysis_type === "five_whys" ? "Why" : "fishbone cause"} “${node.label}”.`
            : hypothesis
              ? `For the hypothesis “${hypothesis.statement}”.`
              : "For the case’s Ask Why analysis.";
          const test = (proposal.payload.first_test ??
            proposal.payload) as Record<string, unknown>;
          const gap = `The test asks “${String(test.test_question)}”.`;
          const explanation = [attachesTo, gap, proposal.explanation.trim()]
            .filter(Boolean)
            .join(" ");
          return {
            ...proposal,
            explanation: Array.from(explanation)
              .slice(0, 4000)
              .join("")
              .trimEnd(),
          };
        },
      );

      const droppedHypotheses = filtered.dropped.filter((proposal) =>
        isHypothesisProposalType(proposal.proposal_type),
      ).length;
      const note = nearDuplicateDropNote(
        filtered.dropped.length - droppedHypotheses,
      );
      if (droppedHypotheses && envelope.proposals.length === 0) {
        envelope.message =
          "There are no new hypothesis or test plans to review. The case already has coverage for those ideas, or the referenced hypothesis is no longer open.";
      } else if (droppedHypotheses) {
        envelope.message = `${envelope.message.trim()}\n\n_I left out hypothesis or test drafts already covered on the case._`;
      }
      if (note) envelope.message = `${envelope.message.trim()}\n\n${note}`;
    } catch {
      if (hasHypothesisDrafts) {
        envelope.proposals = envelope.proposals.filter(
          (proposal) => !isHypothesisProposalType(proposal.proposal_type),
        );
        const message =
          "I couldn’t check the existing hypotheses, tests and drafts. Ask again to draft a test plan.";
        envelope.message = envelope.proposals.length
          ? `${envelope.message.trim()}\n\n${message}`
          : message;
      }
    }

    const sourceRefsDb = envelope.source_refs.map((item) =>
      toDbSourceRef(item.ref),
    );
    const proposalsDb = envelope.proposals.map((proposal) => ({
      proposal_type: proposal.proposal_type,
      payload_json: proposal.payload,
      human_explanation: proposal.explanation,
      display_permission_key: displayPermissionFor(proposal.proposal_type),
    }));

    deadline.assertWithinBudget(provider.name, model);

    const manifest = {
      case_id: input.caseId,
      mode: input.mode,
      stage_key: facilitationStageKey,
      allowlist_size: allowlist.size,
      wall_clock_ms: wallClockMs,
      elapsed_ms: Date.now() - startedAt,
      tool_iterations: toolCallRecords.length,
      provider_usage_uncertain:
        providerUsageUncertain ||
        providerHopRecords.some(
          (hop) => hop.retry_reason === "provider_unavailable",
        ),
      provider_hops: providerHopRecords,
      ...reasoningManifestFields(prepared),
    };

    const finishedEnvelope = envelope;
    const finishResult = await runWithinAiTurnBudget(
      deadline,
      provider.name,
      model,
      async () =>
        input.supabase.rpc("finish_ai_run", {
          target_ai_run_id: runId,
          target_assistant_content: finishedEnvelope.message,
          target_structured_payload: finishedEnvelope,
          target_manifest_version: "v1",
          target_manifest_json: manifest,
          target_manifest_hash: hashJson(manifest),
          target_provider_request_id: providerRequestId ?? null,
          target_tool_calls: toolCallRecords,
          target_source_references: sourceRefsDb,
          target_proposals: proposalsDb,
          target_input_tokens: totalUsage.inputTokens,
          target_output_tokens: totalUsage.outputTokens,
          target_cached_input_tokens: totalUsage.cachedInputTokens,
          target_reasoning_tokens: totalUsage.reasoningTokens,
          target_tool_call_count: totalToolCalls,
          target_duration_ms: Date.now() - startedAt,
        }),
    );
    const { data: assistantMessageId, error: finishError } = finishResult;

    if (finishError || !assistantMessageId) {
      throw finishError ?? new Error("Failed to finish AI run");
    }

    turnCompleted = true;
    return {
      runId,
      assistantMessageId,
      envelope,
    };
  } catch (error) {
    turnError = error;
    console.warn(
      "[lean-ai:problem-solving-turn]",
      JSON.stringify({
        ai_run_id: runId,
        ai_session_id: input.sessionId,
        mode: input.mode,
        prompt_version: PROMPT_VERSION,
        model,
        elapsed_ms: Date.now() - startedAt,
        tool_calls: totalToolCalls,
        error_category: aiRunFailureCategory(error),
        provider_hops: providerHopRecords,
      }),
    );
    const completed = await reconcileCompletedAiRunTurn(input.supabase, runId);
    if (completed) {
      return completed;
    }
    await failAiRunBestEffort(input.supabase, runId, error);
    const completedAfterCleanup = await reconcileCompletedAiRunTurn(
      input.supabase,
      runId,
    );
    if (completedAfterCleanup) {
      return completedAfterCleanup;
    }
    const reconciledByKey = await reconcileProblemSolvingAiTurnByIdempotencyKey(
      input.supabase,
      {
        caseId: input.caseId,
        sessionId: input.sessionId,
        idempotencyKey: input.idempotencyKey,
      },
    );
    if (reconciledByKey.state === "completed") {
      return {
        runId: reconciledByKey.runId,
        assistantMessageId: reconciledByKey.assistantMessageId,
        envelope: reconciledByKey.envelope,
      };
    }
    const snapshot = await readExistingAiRun(input.supabase, runId);
    if (
      !snapshot ||
      snapshot.status === "running" ||
      snapshot.status === "unknown"
    ) {
      throw new AiProviderError(
        AI_PROVIDER_ERROR_CODES.RESPONSE_TIMEOUT,
        AI_TURN_UNCERTAIN_COMPLETION_MESSAGE,
        { provider: provider.name, model },
      );
    }
    if (snapshot.status === "failed" || snapshot.status === "timed_out") {
      if (
        error instanceof AiProviderError &&
        error.code === AI_PROVIDER_ERROR_CODES.RESPONSE_TIMEOUT
      ) {
        throw error;
      }
      throw new AiProviderError(
        AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY,
        reconciledByKey.state === "failed"
          ? reconciledByKey.message
          : "That Lean AI attempt did not finish. Your message is still here. Send it again to start a fresh request.",
        { provider: provider.name, model },
      );
    }
    throw error;
  } finally {
    if (!turnCompleted) {
      await ensureAiRunSettledBestEffort(
        input.supabase,
        runId,
        turnError ?? new Error("turn_incomplete"),
      );
    }
  }
}

function logFacilitationHop(runId: string, hop: Record<string, unknown>) {
  // Metrics, opaque request IDs, numeric status, and redacted provider
  // code/type. Never message text, tool arguments/results, provider error
  // bodies, or credentials.
  console.info(
    "[lean-ai:problem-solving-facilitation-hop]",
    JSON.stringify({
      ai_run_id: runId,
      ...hop,
    }),
  );
}

async function invokeProblemSolvingProviderResponse(input: {
  supabase: RunAiTurnInput["supabase"];
  runId: string;
  deadline: ReturnType<typeof createAiRunDeadline>;
  provider: ReturnType<typeof resolveAIProvider>;
  model: string;
  configuredPerCallTimeoutMs: number;
  prepared: ReturnType<typeof prepareWorkflowModelCall>;
  expectsStructuredOutput: boolean;
  systemPrompt: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  tools: Array<Record<string, unknown>>;
  hopIndex: number;
  toolChoice?: "none";
  onRetry?: (decision: { retryAfterMs: number; reason: string }) => void;
}) {
  const callProvider = () =>
    input.provider.createResponse({
      model: input.model,
      systemPrompt: input.systemPrompt,
      messages: input.messages,
      tools: input.tools,
      maxOutputTokens: Math.min(input.prepared.maxOutputTokens, 8_192),
      nonCoach: true,
      timeoutMs: input.deadline.providerTimeoutMs(
        input.configuredPerCallTimeoutMs,
        input.provider.name,
        input.model,
        { hopIndex: input.hopIndex },
      ),
      maxRetries: 0,
      reasoningEffort: input.prepared.reasoningEffort,
      ...(input.toolChoice ? { toolChoice: input.toolChoice } : {}),
      ...(input.expectsStructuredOutput
        ? { expectsStructuredOutput: true }
        : {}),
    });

  await runWithinAiTurnBudget(
    input.deadline,
    input.provider.name,
    input.model,
    () => recordAiRunProviderDispatch(input.supabase, input.runId),
  );

  return invokeProviderWithBoundedRetry({
    deadline: input.deadline,
    provider: input.provider.name,
    model: input.model,
    ...(input.onRetry ? { onRetry: input.onRetry } : {}),
    call: () =>
      runWithinAiTurnBudget(
        input.deadline,
        input.provider.name,
        input.model,
        callProvider,
      ),
  });
}

function isUniqueRunningRun(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

async function startProblemSolvingRun(
  input: RunAiTurnInput,
  identity: { provider: string; model: string; promptHash: string },
): Promise<{ runId: string | null; error: unknown }> {
  const { data, error } = await input.supabase.rpc("start_ai_run", {
    target_ai_session_id: input.sessionId,
    target_user_message: input.userMessage,
    target_idempotency_key: input.idempotencyKey,
    target_provider: identity.provider,
    target_model: identity.model,
    target_prompt_key: PROMPT_KEY,
    target_prompt_version: PROMPT_VERSION,
    target_prompt_hash: identity.promptHash,
  });
  return { runId: typeof data === "string" ? data : null, error };
}

function fallbackEnvelope(message: string): FacilitatorEnvelope {
  return {
    message,
    observations: [],
    questions: [],
    warnings: [],
    source_refs: [],
    proposals: [],
  };
}

function hashJson(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function addCaseToAllowlist(allowlist: Set<string>, caseId: string) {
  allowlist.add(`problem_solving_case_id:${caseId}`);
}

function addRefToAllowlist(allowlist: Set<string>, ref: TypedSourceRef) {
  for (const [key, value] of Object.entries(ref)) {
    if (value) allowlist.add(`${key}:${value}`);
  }
}

function displayPermissionFor(proposalType: string): string {
  switch (proposalType) {
    case "current_condition_item":
    case "session_question":
    case "session_summary":
    case "fishbone_cause":
    case "hypothesis":
    case "hypothesis_test":
    case "five_why_chain":
      return "problem_solving.contribute";
    default:
      return "problem_solving.manage";
  }
}
