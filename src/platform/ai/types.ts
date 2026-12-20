import type { WorkspaceAttachment } from "@/modules/leanai-context/workspace/attachments";
import type {
  WorkspaceQuestionCard,
  WorkspaceRecordProposal,
} from "@/platform/ai/workspace-interactive";

export type AiMessageRole = "user" | "assistant";

export type AiSessionMode = "ask" | "facilitate" | "review" | "challenge";

export const AI_SESSION_CONTEXT_TYPES = ["problem_solving", "coach"] as const;

export type AiSessionContextType = (typeof AI_SESSION_CONTEXT_TYPES)[number];

export const AI_LOGICAL_MODEL_CLASSES = [
  "economy",
  "standard",
  "deep",
] as const;

export type AiLogicalModelClass = (typeof AI_LOGICAL_MODEL_CLASSES)[number];

export type CoachDraftProposal = {
  title: string;
  target: string;
  rows: Array<{ label: string; value: string; before?: string }>;
  why: string;
};

export type CoachEnvelope = {
  proposal?: CoachDraftProposal;
  question_card?: WorkspaceQuestionCard;
  record_proposal?: WorkspaceRecordProposal;
  message: string;
  suggested_next_step: { label: string; route: string } | null;
  permission_note: string | null;
  follow_up_prompts: string[];
};

export type AiRunStatus =
  "running" | "completed" | "failed" | "timed_out" | "denied";

export type AiProposalType =
  | "current_condition_item"
  | "hypothesis"
  | "hypothesis_test"
  | "containment"
  | "countermeasure"
  | "universal_action"
  | "effectiveness_check"
  | "sustainment_item"
  | "session_question"
  | "session_summary"
  | "lessons_learned"
  | "problem_statement"
  | "target_condition"
  | "five_why_chain"
  | "fishbone_cause";

export const AI_PROPOSAL_TYPES = [
  "current_condition_item",
  "hypothesis",
  "hypothesis_test",
  "containment",
  "countermeasure",
  "universal_action",
  "effectiveness_check",
  "sustainment_item",
  "session_question",
  "session_summary",
  "lessons_learned",
  "problem_statement",
  "target_condition",
  "five_why_chain",
  "fishbone_cause",
] as const satisfies readonly AiProposalType[];

export const FORBIDDEN_PROPOSAL_TYPES = [
  "verify_root_cause",
  "close_case",
  "approve_benefit",
  "validate_saving",
  "assign_rbac",
] as const;

export type SourceRefKey =
  | "problem_solving_case_id"
  | "current_condition_item_id"
  | "containment_id"
  | "hypothesis_id"
  | "hypothesis_test_id"
  | "countermeasure_id"
  | "effectiveness_check_id"
  | "sustainment_item_id"
  | "problem_solving_session_id"
  | "action_id"
  | "lesson_learned_id";

export const SOURCE_REF_KEYS = [
  "problem_solving_case_id",
  "current_condition_item_id",
  "containment_id",
  "hypothesis_id",
  "hypothesis_test_id",
  "countermeasure_id",
  "effectiveness_check_id",
  "sustainment_item_id",
  "problem_solving_session_id",
  "action_id",
  "lesson_learned_id",
] as const satisfies readonly SourceRefKey[];

export type TypedSourceRef = Partial<Record<SourceRefKey, string>>;

export const SUPPORT_LEVELS = [
  "insufficient_evidence",
  "partially_supported",
  "well_supported",
] as const;

export type SupportLevel = (typeof SUPPORT_LEVELS)[number];

export type FacilitatorEnvelope = {
  message: string;
  observations: Array<{ text: string; support_level: SupportLevel }>;
  questions: string[];
  warnings: string[];
  source_refs: Array<{ label: string; ref: TypedSourceRef }>;
  proposals: Array<{
    proposal_type: AiProposalType;
    payload: Record<string, unknown>;
    explanation: string;
  }>;
};

export type ProviderToolCallRequest = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
};

export type ProviderUsage = {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
};

export const AI_REASONING_EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type AiReasoningEffort = (typeof AI_REASONING_EFFORTS)[number];

export type StructuredOutputFormat = {
  name: string;
  schema: Record<string, unknown>;
};

export type CreateResponseInput = {
  model: string;
  systemPrompt: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  attachments?: WorkspaceAttachment[];
  tools: Array<Record<string, unknown>>;
  maxOutputTokens: number;
  /** Non-coach requests have tighter reserved input/output limits and no hosted search. */
  nonCoach?: true;
  timeoutMs: number;
  /**
   * Overrides the SDK default of 2. Problem Solving passes 0 so a timed-out
   * call fails inside the host limit instead of starting another billed attempt.
   */
  maxRetries?: number;
  reasoningEffort?: AiReasoningEffort;
  expectsStructuredOutput?: boolean;
  structuredOutputFormat?: StructuredOutputFormat;
  /**
   * Responses API tool_choice. "none" forces a final text/structured answer
   * (used on the hop after tool results so a turn is capped at two hops).
   */
  toolChoice?: "auto" | "none";
};

export type CreateResponseResult = {
  responseId?: string;
  /** Provider HTTP request id (x-request-id) when the SDK exposes it. */
  requestId?: string;
  outputText: string;
  structuredOutput?: FacilitatorEnvelope;
  parsedJson?: Record<string, unknown>;
  toolCalls: ProviderToolCallRequest[];
  usage: ProviderUsage;
  externalSources?: Array<{ title: string; url: string }>;
  webSearch?: {
    used: boolean;
    invocationCount: number;
    sourceCount: number;
  };
};

export type ProviderHealth = {
  ok: boolean;
  provider: string;
  detail?: string;
};

export interface AIProvider {
  readonly name: string;
  healthCheck(): Promise<ProviderHealth>;
  createResponse(input: CreateResponseInput): Promise<CreateResponseResult>;
}

export type ToolExecutionResult = {
  status: "succeeded" | "denied" | "failed";
  resultMetadata: Record<string, unknown>;
  denialReason?: string;
  sourceRefsAdded: TypedSourceRef[];
};
