export const AI_PROVIDER_ERROR_CODES = {
  RESPONSE_INCOMPLETE_MAX_OUTPUT: "AI_RESPONSE_INCOMPLETE_MAX_OUTPUT",
  RESPONSE_PARSE_ERROR: "AI_RESPONSE_PARSE_ERROR",
  RESPONSE_NORMALIZATION_ERROR: "AI_RESPONSE_NORMALIZATION_ERROR",
  RESPONSE_CONTRACT_ERROR: "AI_RESPONSE_CONTRACT_ERROR",
  RESPONSE_API_ERROR: "AI_RESPONSE_API_ERROR",
  RESPONSE_MODEL_UNAVAILABLE: "AI_RESPONSE_MODEL_UNAVAILABLE",
  RESPONSE_MODEL_ACCESS_DENIED: "AI_RESPONSE_MODEL_ACCESS_DENIED",
  RESPONSE_UNSUPPORTED_PARAMETER: "AI_RESPONSE_UNSUPPORTED_PARAMETER",
  RESPONSE_RATE_LIMITED: "AI_RESPONSE_RATE_LIMITED",
  RESPONSE_PROVIDER_QUOTA_EXHAUSTED: "AI_RESPONSE_PROVIDER_QUOTA_EXHAUSTED",
  RESPONSE_TIMEOUT: "AI_RESPONSE_TIMEOUT",
  RESPONSE_TEMPORARY: "AI_RESPONSE_TEMPORARY",
} as const;

export type AiProviderErrorCode =
  (typeof AI_PROVIDER_ERROR_CODES)[keyof typeof AI_PROVIDER_ERROR_CODES];

export type AiRateLimitClass = "temporary" | "unclassified";

export type AiProviderDiagnostics = {
  provider: string;
  model: string;
  /** True when the app turn wall clock aborted the provider wait (not an SDK/network drop). */
  abortedByTurnDeadline?: boolean;
  /**
   * True when the provider call hit its own per-call timeout (SDK
   * APIConnectionTimeoutError). A known timeout, not an unknown interruption.
   */
  providerCallTimedOut?: boolean;
  responseId?: string;
  responseStatus?: string;
  incompleteReason?: string;
  outputTokens?: number;
  reasoningTokens?: number;
  configuredMaxOutputTokens?: number;
  errorCode?: string;
  /** OpenAI `error.type` (for example `rate_limit_error` or `insufficient_quota`). */
  providerErrorType?: string;
  httpStatus?: number;
  requestId?: string;
  providerErrorParam?: string;
  providerMessage?: string;
  reasoningEffort?: string;
  /** Parsed Retry-After or retry-after-ms, in milliseconds. */
  retryAfterMs?: number;
  /** Numeric `x-ratelimit-*` response headers only. Non-numeric values are dropped. */
  rateLimitNumbers?: Record<string, number>;
  /**
   * Set for HTTP 429. `unclassified` is retried like a temporary limit but
   * stored and logged as `429_unclassified`.
   */
  rateLimitClass?: AiRateLimitClass;
  /** Category string included in the provider diagnostic log. */
  loggedFailureCategory?: string;
};

export class AiProviderError extends Error {
  readonly code: AiProviderErrorCode;
  readonly diagnostics: AiProviderDiagnostics;

  constructor(
    code: AiProviderErrorCode,
    message: string,
    diagnostics: AiProviderDiagnostics,
  ) {
    super(message);
    this.name = "AiProviderError";
    this.code = code;
    this.diagnostics = diagnostics;
  }
}

export const INCOMPLETE_MAX_OUTPUT_USER_MESSAGE =
  "Lean AI could not complete the structured response within the configured output limit. Please retry with a narrower request or contact an administrator.";

export const STRUCTURED_CONTRACT_USER_MESSAGE =
  "Lean AI received an invalid structured response from the provider. Please retry or contact an administrator.";

export const PROVIDER_RATE_LIMIT_USER_MESSAGE =
  "LeanAI's AI provider is busy right now. Please try again in a few seconds.";

export const PROVIDER_QUOTA_EXHAUSTED_USER_MESSAGE =
  "LeanAI is unavailable because the AI provider account has no remaining credit or has reached its spending limit. An administrator needs to check the OpenAI billing settings. Retrying will not help.";

export function redactProviderText(value: string): string {
  return value
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 240);
}

export function logAiProviderDiagnostics(diagnostics: AiProviderDiagnostics) {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(diagnostics)) {
    if (value === undefined) continue;
    safe[key] = typeof value === "string" ? redactProviderText(value) : value;
  }
  console.warn("[lean-ai:provider]", JSON.stringify(safe));
}

export function aiRunFailureCategory(error: unknown): string {
  if (error instanceof AiProviderError) {
    switch (error.code) {
      case AI_PROVIDER_ERROR_CODES.RESPONSE_TIMEOUT:
        return "timeout";
      case AI_PROVIDER_ERROR_CODES.RESPONSE_MODEL_UNAVAILABLE:
        return "model_unavailable";
      case AI_PROVIDER_ERROR_CODES.RESPONSE_MODEL_ACCESS_DENIED:
        return "model_access_denied";
      case AI_PROVIDER_ERROR_CODES.RESPONSE_UNSUPPORTED_PARAMETER:
        return "unsupported_request";
      case AI_PROVIDER_ERROR_CODES.RESPONSE_RATE_LIMITED:
        return error.diagnostics.rateLimitClass === "unclassified"
          ? "429_unclassified"
          : "rate_limited";
      case AI_PROVIDER_ERROR_CODES.RESPONSE_PROVIDER_QUOTA_EXHAUSTED:
        return "provider_quota_exhausted";
      case AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY:
        return "provider_unavailable";
      default:
        return "provider_error";
    }
  }

  if (error instanceof Error && /timeout|timed out/i.test(error.message)) {
    return "timeout";
  }

  return "provider_error";
}

/** Fields added to a failed facilitation hop. Strings are redacted; bodies are not copied. */
export function providerFailureHopFields(
  error: unknown,
): Record<string, unknown> {
  if (!(error instanceof AiProviderError)) return {};
  const diagnostics = error.diagnostics;
  const fields: Record<string, unknown> = {};
  if (typeof diagnostics.httpStatus === "number") {
    fields.httpStatus = diagnostics.httpStatus;
  }
  if (diagnostics.errorCode) {
    fields.providerErrorCode = redactProviderText(diagnostics.errorCode);
  }
  if (diagnostics.providerErrorType) {
    fields.providerErrorType = redactProviderText(
      diagnostics.providerErrorType,
    );
  }
  if (
    typeof diagnostics.retryAfterMs === "number" &&
    Number.isFinite(diagnostics.retryAfterMs)
  ) {
    fields.retryAfterMs = diagnostics.retryAfterMs;
  }
  if (diagnostics.requestId) {
    fields.requestId = redactProviderText(diagnostics.requestId);
  }
  return fields;
}
