import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  fallbackCoachEnvelope,
  parseCoachEnvelope,
} from "@/platform/ai/coach-envelope";
import {
  AI_DEFAULTS,
  getAiEnvironment,
  isApplicationAiProviderAvailable,
} from "@/platform/ai/config";
import {
  prepareWorkflowModelCall,
  reasoningManifestFields,
} from "@/platform/ai/model-compatibility";
import {
  assertModelClassNotEscalated,
  resolveLogicalModelId,
  selectCoachTaskModelClass,
  type CoachAiTask,
} from "@/platform/ai/model-routing";
import { failAiRunBestEffort } from "@/platform/ai/fail-ai-run-best-effort";
import {
  claimReservedAiRun,
  recordAiRunProviderDispatch,
} from "@/platform/ai/record-ai-run-provider-dispatch";
import { invokeProviderWithBoundedRetry } from "@/platform/ai/provider-turn-retry";
import {
  createAiRunDeadline,
  resolveAiTurnWallClockMs,
  runWithinAiTurnBudget,
} from "@/platform/ai/run-deadline";
import {
  COACH_ENVELOPE_JSON_SCHEMA,
  COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA,
  COACH_EXPLAIN_PROMPT_KEY,
  COACH_EXPLAIN_PROMPT_VERSION,
  buildCoachExplainSystemPrompt,
  hashCoachPrompt,
} from "@/platform/ai/prompts/coach-explain";
import {
  COACH_ASSISTANT_PROMPT_KEY,
  COACH_ASSISTANT_PROMPT_VERSION,
  buildCoachAssistantSystemPrompt,
  hashCoachAssistantPrompt,
} from "@/platform/ai/prompts/coach-assistant";
import {
  WORKSPACE_ASSISTANT_PROMPT_KEY,
  WORKSPACE_ASSISTANT_PROMPT_VERSION,
  buildWorkspaceAssistantSystemPrompt,
} from "@/platform/ai/prompts/workspace-assistant";
import { resolveAIProvider } from "@/platform/ai/registry";
import {
  attachmentSummary,
  type WorkspaceAttachment,
} from "@/modules/leanai-context/workspace/attachments";
import type { CoachEnvelope } from "@/platform/ai/types";
import type { CoachExplainContext } from "@/modules/leanai-context/coach/context-assembly";
import { wrapUntrustedCoachData } from "@/modules/leanai-context/coach/context-assembly";
import { sanitiseExternalWebSources } from "@/modules/leanai-context/assistant/external-sources";
import { createSourceAllowlist } from "@/platform/ai/source-allowlist";
import { executeOperationalRetrievalTool } from "@/platform/ai/tools/operational-retrieval-executors";
import { isOperationalRetrievalTool } from "@/platform/ai/tools/operational-retrieval-schemas";
import {
  coachStructuredPayload,
  workspaceAssistantTools,
} from "@/platform/ai/web-search";

const PROBLEM_SOLVING_TOOL_NAMES = new Set([
  "get_problem_solving_case_overview",
  "get_current_condition",
  "get_containments",
  "get_hypotheses",
  "get_hypothesis_tests",
  "get_cause_analysis",
  "get_countermeasures",
  "get_case_actions",
  "get_effectiveness_checks",
  "get_sustainment",
  "get_problem_solving_sessions",
  "get_lessons_learned",
  "search_related_problem_solving_cases",
]);

export type RunCoachAiTurnInput = {
  supabase: SupabaseClient;
  sessionId: string;
  task: CoachAiTask;
  userMessage: string;
  attachments?: WorkspaceAttachment[];
  idempotencyKey: string;
  conversationHistory: Array<{ role: "user" | "assistant"; content: string }>;
  context: CoachExplainContext;
  provenanceHash: string;
  webSearchEnabled?: boolean;
  workspaceDrafts?: boolean;
};

export type RunCoachAiTurnResult = {
  runId: string;
  assistantMessageId: string;
  envelope: CoachEnvelope;
  model: string;
  logicalModelClass: "economy" | "standard" | "deep";
  externalSources: Array<{ title: string; url: string }>;
  usedWebSearch: boolean;
};

export async function runCoachAiTurn(
  input: RunCoachAiTurnInput,
): Promise<RunCoachAiTurnResult> {
  if (!isApplicationAiProviderAvailable()) {
    throw new Error("LeanAI is not available.");
  }

  const allowedClass = selectCoachTaskModelClass(input.task);
  const isWorkspace = input.task === "workspace_assistant";
  const attachments =
    isWorkspace && input.attachments?.length ? input.attachments : undefined;
  const isAssistantTurn = isWorkspace || input.task === "setup_conversation";
  const classCeiling = isAssistantTurn ? "standard" : "economy";
  assertModelClassNotEscalated(allowedClass, classCeiling);
  if (
    input.task !== "explain" &&
    input.task !== "explain_follow_up" &&
    !isAssistantTurn
  ) {
    throw new Error("This Coach task is not enabled in this milestone.");
  }

  const env = getAiEnvironment();
  const provider = resolveAIProvider();
  const logicalModelClass = allowedClass;
  const model = resolveLogicalModelId(logicalModelClass, env);
  const prepared = prepareWorkflowModelCall({
    workflow: input.task,
    model,
    environment: env,
  });
  const configuredPerCallTimeoutMs =
    env.AI_RUN_TIMEOUT_MS ?? AI_DEFAULTS.runTimeoutMs;
  const wallClockMs = resolveAiTurnWallClockMs(
    env.AI_TURN_WALL_CLOCK_MS ?? AI_DEFAULTS.turnWallClockMs,
  );
  const deadline = createAiRunDeadline(wallClockMs);
  const webSearchEnabled =
    isAssistantTurn &&
    !attachments &&
    input.webSearchEnabled === true &&
    input.context.capabilities.webSearchEnabled === true;
  const tools =
    isAssistantTurn && !attachments
      ? workspaceAssistantTools(webSearchEnabled)
      : [];
  const workspaceDrafts = isAssistantTurn && input.workspaceDrafts === true;
  const schema = workspaceDrafts
    ? COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA
    : COACH_ENVELOPE_JSON_SCHEMA;
  const systemPrompt = isWorkspace
    ? buildWorkspaceAssistantSystemPrompt({
        webSearchEnabled,
        ...(attachments ? { hasAttachments: true } : {}),
        webSearchAllowedByOrganisation:
          input.context.capabilities.webSearchEnabled,
        workspaceDrafts,
      })
    : isAssistantTurn
      ? buildCoachAssistantSystemPrompt({ webSearchEnabled, workspaceDrafts })
      : buildCoachExplainSystemPrompt();
  const promptHash = isAssistantTurn
    ? hashCoachAssistantPrompt(systemPrompt)
    : hashCoachPrompt(systemPrompt);
  const untrusted = wrapUntrustedCoachData(input.context);
  const userMessage = `${untrusted}\n\nUser request:\n${input.userMessage}`;

  const { data: runId, error: startError } = await input.supabase.rpc(
    "start_ai_run",
    {
      target_ai_session_id: input.sessionId,
      // Live aggregates are prompt inputs, not transcript content. Store the
      // user request only; provenance still fingerprints the complete context.
      target_user_message: attachments
        ? `${input.userMessage}\n\n${attachmentSummary(attachments)}`
        : isWorkspace
          ? input.userMessage
          : userMessage,
      target_idempotency_key: input.idempotencyKey,
      target_provider: provider.name,
      target_model: model,
      target_prompt_key: isWorkspace
        ? WORKSPACE_ASSISTANT_PROMPT_KEY
        : isAssistantTurn
          ? COACH_ASSISTANT_PROMPT_KEY
          : COACH_EXPLAIN_PROMPT_KEY,
      target_prompt_version: isWorkspace
        ? WORKSPACE_ASSISTANT_PROMPT_VERSION
        : isAssistantTurn
          ? COACH_ASSISTANT_PROMPT_VERSION
          : COACH_EXPLAIN_PROMPT_VERSION,
      target_prompt_hash: promptHash,
    },
  );

  if (startError || !runId) {
    throw startError ?? new Error("Failed to start LeanAI run");
  }

  await claimReservedAiRun(input.supabase, runId);

  const startedAt = Date.now();
  const toolCallRecords: Array<Record<string, unknown>> = [];
  const providerHopRecords: Array<Record<string, unknown>> = [];
  let envelope: CoachEnvelope | undefined;
  let providerRequestId: string | undefined;
  const totalUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
  };

  const allowlist = createSourceAllowlist();
  const conversationMessages: Array<{
    role: "user" | "assistant";
    content: string;
  }> = [...input.conversationHistory, { role: "user", content: userMessage }];

  const hopRetry: {
    current: { retryAfterMs: number; reason: string } | null;
  } = { current: null };
  const callCoachModel = (
    hopIndex: number,
    messages: Array<{ role: "user" | "assistant"; content: string }>,
  ) =>
    invokeProviderWithBoundedRetry({
      deadline,
      provider: provider.name,
      model,
      onRetry: (decision) => {
        hopRetry.current = decision;
      },
      call: () => {
        const timeoutMs = deadline.providerTimeoutMs(
          configuredPerCallTimeoutMs,
          provider.name,
          model,
          { hopIndex },
        );
        return runWithinAiTurnBudget(deadline, provider.name, model, () =>
          provider.createResponse({
            model,
            systemPrompt,
            messages,
            ...(attachments ? { attachments } : {}),
            tools,
            maxOutputTokens: prepared.maxOutputTokens,
            timeoutMs,
            maxRetries: 0,
            reasoningEffort: prepared.reasoningEffort,
            expectsStructuredOutput: true,
            structuredOutputFormat: {
              name: workspaceDrafts
                ? "coach_workspace_envelope"
                : "coach_envelope",
              schema: schema as unknown as Record<string, unknown>,
            },
          }),
        );
      },
    });
  const recordedHopRetry = () => hopRetry.current;

  try {
    const firstHopStartedAt = Date.now();
    const firstHopTimeoutMs = deadline.providerTimeoutMs(
      configuredPerCallTimeoutMs,
      provider.name,
      model,
      { hopIndex: 0 },
    );
    hopRetry.current = null;
    await recordAiRunProviderDispatch(input.supabase, runId);
    let response = await callCoachModel(0, conversationMessages);
    const allResponses = [response];
    const firstHopRetry = recordedHopRetry();
    providerHopRecords.push({
      hop_index: 0,
      duration_ms: Date.now() - firstHopStartedAt,
      timeout_ms: firstHopTimeoutMs,
      model,
      reasoning_effort: prepared.reasoningEffort,
      ...(firstHopRetry
        ? {
            retry_attempt: 1,
            retry_reason: firstHopRetry.reason,
            retry_after_ms: firstHopRetry.retryAfterMs,
          }
        : {}),
    });

    providerRequestId = response.responseId;
    totalUsage.inputTokens += response.usage.inputTokens;
    totalUsage.outputTokens += response.usage.outputTokens;
    totalUsage.cachedInputTokens += response.usage.cachedInputTokens;
    totalUsage.reasoningTokens += response.usage.reasoningTokens;

    if (!attachments && response.toolCalls.length > 0) {
      const operationalCalls = response.toolCalls.filter((toolCall) =>
        isOperationalRetrievalTool(toolCall.name),
      );
      const deniedCalls = response.toolCalls.filter(
        (toolCall) => !isOperationalRetrievalTool(toolCall.name),
      );

      for (const toolCall of deniedCalls) {
        toolCallRecords.push({
          sequence_number: toolCallRecords.length + 1,
          tool_name: toolCall.name,
          arguments_json: toolCall.arguments,
          arguments_hash: hashJson(toolCall.arguments),
          status: "denied",
          denial_reason: PROBLEM_SOLVING_TOOL_NAMES.has(toolCall.name)
            ? "coach_cannot_use_problem_solving_tools"
            : "unknown_tool",
          result_metadata_json: {},
          duration_ms: 0,
        });
      }

      if (operationalCalls.length > 0) {
        const toolResults: string[] = [];
        for (const toolCall of operationalCalls) {
          const started = Date.now();
          const result = await executeOperationalRetrievalTool(
            { supabase: input.supabase, allowlist },
            toolCall.name as
              "search_operational_knowledge" | "get_operational_record_context",
            toolCall.arguments,
          );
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
            JSON.stringify({
              tool: toolCall.name,
              status: result.status,
              ...(isWorkspace
                ? {
                    siteVerification: "unverified",
                    contentTrust: "untrusted_record",
                  }
                : {}),
              result: result.resultMetadata,
            }),
          );
        }
        conversationMessages.push({
          role: "user",
          content: `Authorised operational retrieval results:\n${toolResults.join("\n")}`,
        });
        const secondHopStartedAt = Date.now();
        const secondHopTimeoutMs = deadline.providerTimeoutMs(
          configuredPerCallTimeoutMs,
          provider.name,
          model,
          { hopIndex: 1 },
        );
        hopRetry.current = null;
        response = await callCoachModel(1, conversationMessages);
        allResponses.push(response);
        const secondHopRetry = recordedHopRetry();
        providerHopRecords.push({
          hop_index: 1,
          duration_ms: Date.now() - secondHopStartedAt,
          timeout_ms: secondHopTimeoutMs,
          model,
          reasoning_effort: prepared.reasoningEffort,
          ...(secondHopRetry
            ? {
                retry_attempt: 1,
                retry_reason: secondHopRetry.reason,
                retry_after_ms: secondHopRetry.retryAfterMs,
              }
            : {}),
        });
        providerRequestId = response.responseId ?? providerRequestId;
        totalUsage.inputTokens += response.usage.inputTokens;
        totalUsage.outputTokens += response.usage.outputTokens;
        totalUsage.cachedInputTokens += response.usage.cachedInputTokens;
        totalUsage.reasoningTokens += response.usage.reasoningTokens;
      } else if (deniedCalls.length > 0) {
        envelope = fallbackCoachEnvelope(
          isWorkspace
            ? "I can answer questions about permitted workspace data, but I cannot run that tool or make changes."
            : "I can explain this setup step, but I cannot run organisation tools or make changes.",
        );
      }
    }

    if (!envelope) {
      try {
        envelope = parseCoachEnvelope(
          response.parsedJson ??
            response.structuredOutput ?? {
              message: response.outputText,
            },
          { workspaceDrafts },
        );
      } catch {
        envelope = fallbackCoachEnvelope(response.outputText);
      }
    }

    const webResponses = isWorkspace ? allResponses : [response];
    const webSearchUsed =
      webSearchEnabled &&
      webResponses.some((hop) => hop.webSearch?.used === true);
    const externalSources = webSearchEnabled
      ? isWorkspace
        ? sanitiseExternalWebSources(
            webResponses.flatMap((hop) => hop.externalSources ?? []),
          )
        : (response.externalSources ?? [])
      : [];
    const webInvocationCount = webSearchEnabled
      ? allResponses.reduce(
          (sum, hop) => sum + (hop.webSearch?.invocationCount ?? 0),
          0,
        )
      : 0;
    if (webInvocationCount > 0) {
      toolCallRecords.push({
        sequence_number: toolCallRecords.length + 1,
        tool_name: "web_search",
        arguments_json: {},
        arguments_hash: hashJson({}),
        status: "succeeded",
        result_metadata_json: {
          used: true,
          invocation_count: webInvocationCount,
          source_count: externalSources.length,
        },
        duration_ms: 0,
      });
    }

    const structuredPayload = coachStructuredPayload({
      envelope: envelope as unknown as Record<string, unknown>,
      externalSources,
    });

    const manifest = {
      context_type: "coach",
      logical_model_class: logicalModelClass,
      ...reasoningManifestFields(prepared),
      context_contract_version: input.context.contractVersion,
      product_knowledge_version: input.context.productKnowledgeVersion,
      intervention_key: input.context.intervention.key,
      module_key: input.context.module.key,
      context_hash: input.provenanceHash,
      denied_tool_count: toolCallRecords.filter(
        (record) => record.status === "denied",
      ).length,
      web_search_enabled: webSearchEnabled,
      web_search_used: webSearchUsed,
      web_search_invocation_count: webInvocationCount,
      external_source_count: externalSources.length,
      wall_clock_ms: wallClockMs,
      provider_hops: providerHopRecords,
      provider_usage_uncertain:
        allResponses.some(
          (hop) => hop.usage.inputTokens === 0 && hop.usage.outputTokens === 0,
        ) ||
        providerHopRecords.some(
          (hop) => hop.retry_reason === "provider_unavailable",
        ),
    };

    const { data: assistantMessageId, error: finishError } =
      await input.supabase.rpc("finish_ai_run", {
        target_ai_run_id: runId,
        // A reply could quote arbitrary file fragments. The live envelope is
        // returned below but is not durable or replayed into future turns.
        target_assistant_content: attachments
          ? "Attachments were reviewed for that turn. The analysis is not saved."
          : envelope.message,
        target_structured_payload: attachments ? null : structuredPayload,
        target_manifest_version: input.context.contractVersion,
        target_manifest_json: manifest,
        target_manifest_hash: hashJson(manifest),
        target_provider_request_id: attachments
          ? null
          : (providerRequestId ?? null),
        target_tool_calls: toolCallRecords,
        target_source_references: [],
        target_proposals: [],
        target_input_tokens: totalUsage.inputTokens,
        target_output_tokens: totalUsage.outputTokens,
        target_cached_input_tokens: totalUsage.cachedInputTokens,
        target_reasoning_tokens: totalUsage.reasoningTokens,
        target_tool_call_count: toolCallRecords.length,
        target_duration_ms: Date.now() - startedAt,
      });

    if (finishError || !assistantMessageId) {
      throw finishError ?? new Error("Failed to finish LeanAI run");
    }

    return {
      runId,
      assistantMessageId,
      envelope,
      model,
      logicalModelClass,
      externalSources,
      usedWebSearch: webSearchUsed,
    };
  } catch (error) {
    // Attachment-related errors may quote decoded content, not just data URLs.
    // Do not keep the original error as a cause or surface it to the route.
    const safeError = attachments
      ? new Error("LeanAI could not analyse the attachments. Please try again.")
      : error;
    await failAiRunBestEffort(input.supabase, runId, safeError);
    throw safeError;
  }
}

function hashJson(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
