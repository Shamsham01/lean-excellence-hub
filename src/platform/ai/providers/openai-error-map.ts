import OpenAI from "openai";

import { applyReasoningCompatibility } from "@/platform/ai/model-compatibility";
import {
  AI_PROVIDER_ERROR_CODES,
  AiProviderError,
  logAiProviderDiagnostics,
  PROVIDER_QUOTA_EXHAUSTED_USER_MESSAGE,
  PROVIDER_RATE_LIMIT_USER_MESSAGE,
  redactProviderText,
  type AiProviderDiagnostics,
  type AiProviderErrorCode,
  type AiRateLimitClass,
} from "@/platform/ai/providers/errors";
import type { CreateResponseInput } from "@/platform/ai/types";

const RETIRED_MODEL = /^(?:ft-)?gpt-4\.1-nano(?:-|$)/;

const SAFE_ERROR_PARAMS = new Set([
  "model",
  "reasoning.effort",
  "reasoning_effort",
  "text.format",
  "max_output_tokens",
]);

/** Billing, credit, and spend-limit codes. Retrying these does not restore access. */
export const OPENAI_PROVIDER_QUOTA_CODES = [
  "insufficient_quota",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "api_key_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
] as const;

export const OPENAI_TEMPORARY_RATE_LIMIT_CODES = [
  "rate_limit_exceeded",
  "slow_down",
] as const;

const QUOTA_CODES = new Set<string>(OPENAI_PROVIDER_QUOTA_CODES);
const TEMPORARY_RATE_LIMIT_CODES = new Set<string>(
  OPENAI_TEMPORARY_RATE_LIMIT_CODES,
);

export function isRetiredOpenAiModel(model: string): boolean {
  return RETIRED_MODEL.test(model.trim());
}

export function modelUnavailableUserMessage(model: string): string {
  return `LeanAI is configured with ${model}, which the provider has retired or does not offer. Update the server model settings to a supported model such as gpt-6-luna, gpt-6.1-terra, or gpt-6.1-sol, then redeploy. LeanAI did not switch to another model.`;
}

function diagnosticsFor(
  model: string,
  extras: Partial<AiProviderDiagnostics> = {},
): AiProviderDiagnostics {
  return { provider: "openai", model, ...extras };
}

function throwMapped(
  code: AiProviderErrorCode,
  message: string,
  diagnostics: AiProviderDiagnostics,
): never {
  logAiProviderDiagnostics(diagnostics);
  throw new AiProviderError(code, message, diagnostics);
}

export function guardOpenAiResponsesRequest(
  input: CreateResponseInput,
): CreateResponseInput {
  const model = input.model.trim();
  if (isRetiredOpenAiModel(model)) {
    throwMapped(
      AI_PROVIDER_ERROR_CODES.RESPONSE_MODEL_UNAVAILABLE,
      modelUnavailableUserMessage(model),
      diagnosticsFor(model, { errorCode: "model_not_found" }),
    );
  }

  if (!input.reasoningEffort) {
    return { ...input, model };
  }

  const compatible = applyReasoningCompatibility(model, input.reasoningEffort);
  return {
    ...input,
    model,
    reasoningEffort: compatible.effort,
  };
}

function providerErrorBody(error: InstanceType<typeof OpenAI.APIError>): {
  code?: string;
  type?: string;
  param?: string;
  message?: string;
} {
  const body = error.error;
  if (!body || typeof body !== "object") return {};
  const record = body as Record<string, unknown>;
  const result: {
    code?: string;
    type?: string;
    param?: string;
    message?: string;
  } = {};
  if (typeof record.code === "string") result.code = record.code;
  if (typeof record.type === "string") result.type = record.type;
  if (typeof record.param === "string") result.param = record.param;
  if (typeof record.message === "string") result.message = record.message;
  return result;
}

function headerString(
  headers: Headers | undefined,
  name: string,
): string | undefined {
  if (!headers || typeof headers.get !== "function") return undefined;
  const value = headers.get(name);
  return value && value.trim() ? value.trim() : undefined;
}

function nonNegativeMs(value: number): number | undefined {
  if (!Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value);
}

/** Retry-After (seconds or HTTP-date) and retry-after-ms. Milliseconds win when both exist. */
export function parseRetryAfterMs(
  headers: Headers | undefined,
  nowMs: number = Date.now(),
): number | undefined {
  const millis = headerString(headers, "retry-after-ms");
  if (millis !== undefined) {
    const parsed = nonNegativeMs(Number(millis));
    if (parsed !== undefined) return parsed;
  }
  const retryAfter = headerString(headers, "retry-after");
  if (retryAfter === undefined) return undefined;
  const seconds = Number(retryAfter);
  if (retryAfter !== "" && Number.isFinite(seconds)) {
    return nonNegativeMs(seconds * 1000);
  }
  const dateMs = Date.parse(retryAfter);
  if (!Number.isFinite(dateMs)) return undefined;
  return nonNegativeMs(dateMs - nowMs);
}

/** Keep only finite numeric `x-ratelimit-*` values. Durations like `6m0s` are dropped. */
export function numericRateLimitHeaders(
  headers: Headers | undefined,
): Record<string, number> | undefined {
  if (!headers || typeof headers.forEach !== "function") return undefined;
  const result: Record<string, number> = {};
  headers.forEach((value, key) => {
    if (!key.toLowerCase().startsWith("x-ratelimit-")) return;
    const trimmed = value.trim();
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    result[key.toLowerCase()] = parsed;
  });
  return Object.keys(result).length > 0 ? result : undefined;
}

function classify429(
  type: string | undefined,
  code: string | undefined,
): {
  quota: boolean;
  rateLimitClass: AiRateLimitClass;
} {
  const normalizedType = type?.trim().toLowerCase();
  const normalizedCode = code?.trim().toLowerCase();
  const quota =
    normalizedType === "insufficient_quota" ||
    (normalizedCode !== undefined && QUOTA_CODES.has(normalizedCode));
  if (quota) return { quota: true, rateLimitClass: "temporary" };
  const temporary =
    normalizedType === "rate_limit_error" ||
    (normalizedCode !== undefined &&
      TEMPORARY_RATE_LIMIT_CODES.has(normalizedCode));
  return {
    quota: false,
    rateLimitClass: temporary ? "temporary" : "unclassified",
  };
}

function safeParam(param: string | null | undefined): string | undefined {
  if (!param || !SAFE_ERROR_PARAMS.has(param)) return undefined;
  return param;
}

export function mapOpenAiSdkError(
  error: unknown,
  context: {
    model: string;
    reasoningEffort?: string;
    maxOutputTokens?: number;
    suppressDiagnostics?: boolean;
  },
): AiProviderError {
  if (error instanceof AiProviderError) return error;

  const map = context.suppressDiagnostics
    ? (
        code: AiProviderErrorCode,
        message: string,
        diagnostics: AiProviderDiagnostics,
      ) => new AiProviderError(code, message, diagnostics)
    : mapped;
  const model = context.model;
  const base: AiProviderDiagnostics = diagnosticsFor(model, {
    ...(context.reasoningEffort
      ? { reasoningEffort: context.reasoningEffort }
      : {}),
    ...(context.maxOutputTokens !== undefined
      ? { configuredMaxOutputTokens: context.maxOutputTokens }
      : {}),
  });

  if (error instanceof OpenAI.APIConnectionTimeoutError) {
    return map(
      AI_PROVIDER_ERROR_CODES.RESPONSE_TIMEOUT,
      "LeanAI timed out before the provider finished. Please retry with a narrower request.",
      { ...base, providerCallTimedOut: true },
    );
  }

  if (error instanceof OpenAI.APIConnectionError) {
    return map(
      AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY,
      "LeanAI's provider is temporarily unavailable. Please retry.",
      base,
    );
  }

  if (error instanceof OpenAI.APIError) {
    const body = providerErrorBody(error);
    const param = safeParam(error.param ?? body.param);
    const providerMessage = redactProviderText(
      body.message ?? error.message ?? "",
    );
    const providerCode = error.code ?? body.code ?? undefined;
    const providerType = error.type ?? body.type;
    const retryAfterMs = parseRetryAfterMs(error.headers);
    const rateLimitNumbers = numericRateLimitHeaders(error.headers);
    const diagnosed: AiProviderDiagnostics = {
      ...base,
      ...(error.status !== undefined ? { httpStatus: error.status } : {}),
      ...(error.requestID ? { requestId: error.requestID } : {}),
      ...(providerCode ? { errorCode: providerCode } : {}),
      ...(providerType ? { providerErrorType: providerType } : {}),
      ...(param ? { providerErrorParam: param } : {}),
      ...(providerMessage ? { providerMessage } : {}),
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      ...(rateLimitNumbers ? { rateLimitNumbers } : {}),
    };
    const text = `${body.message ?? ""} ${error.message ?? ""}`.toLowerCase();
    const paramText = (error.param ?? body.param ?? "").toLowerCase();

    if (error.status === 404) {
      return map(
        AI_PROVIDER_ERROR_CODES.RESPONSE_MODEL_UNAVAILABLE,
        modelUnavailableUserMessage(model),
        diagnosed,
      );
    }

    if (error.status === 403) {
      return map(
        AI_PROVIDER_ERROR_CODES.RESPONSE_MODEL_ACCESS_DENIED,
        `The OpenAI API project cannot use ${model}. Enable that model for the project, or choose another supported model in the server settings. LeanAI did not switch models.`,
        diagnosed,
      );
    }

    if (error.status === 401) {
      return map(
        AI_PROVIDER_ERROR_CODES.RESPONSE_API_ERROR,
        "LeanAI could not authenticate to the model provider. An administrator needs to check the server credential. No model was substituted.",
        diagnosed,
      );
    }

    if (error.status === 402 || error.status === 429) {
      const classification = classify429(
        providerType ?? undefined,
        providerCode,
      );
      if (error.status === 402 || classification.quota) {
        return map(
          AI_PROVIDER_ERROR_CODES.RESPONSE_PROVIDER_QUOTA_EXHAUSTED,
          PROVIDER_QUOTA_EXHAUSTED_USER_MESSAGE,
          diagnosed,
        );
      }
      const rateLimited: AiProviderDiagnostics = {
        ...diagnosed,
        rateLimitClass: classification.rateLimitClass,
        ...(classification.rateLimitClass === "unclassified"
          ? { loggedFailureCategory: "429_unclassified" }
          : {}),
      };
      return map(
        AI_PROVIDER_ERROR_CODES.RESPONSE_RATE_LIMITED,
        PROVIDER_RATE_LIMIT_USER_MESSAGE,
        rateLimited,
      );
    }

    if (error.status !== undefined && error.status >= 500) {
      return map(
        AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY,
        "LeanAI's provider is temporarily unavailable. Please retry.",
        diagnosed,
      );
    }

    if (error.status === 400) {
      const reasoningRejected =
        paramText.includes("reasoning") || text.includes("reasoning");
      const structuredRejected =
        paramText.includes("text.format") ||
        paramText.includes("response_format") ||
        text.includes("json_schema") ||
        text.includes("structured") ||
        text.includes("response_format");

      if (reasoningRejected) {
        return map(
          AI_PROVIDER_ERROR_CODES.RESPONSE_UNSUPPORTED_PARAMETER,
          `The reasoning effort is not supported by ${model}. GPT-6.1 Sol accepts low or higher, not none. Update AI_MODEL_REASONING or leave it unset. LeanAI did not switch models.`,
          diagnosed,
        );
      }

      if (structuredRejected) {
        return map(
          AI_PROVIDER_ERROR_CODES.RESPONSE_UNSUPPORTED_PARAMETER,
          `The configured model rejected LeanAI's strict structured response. The JSON contract was not relaxed. Confirm that ${model} can use structured outputs on this API project.`,
          diagnosed,
        );
      }

      return map(
        AI_PROVIDER_ERROR_CODES.RESPONSE_UNSUPPORTED_PARAMETER,
        "LeanAI's provider rejected the request configuration. Check the model id and reasoning settings. No model was substituted.",
        diagnosed,
      );
    }

    return map(
      AI_PROVIDER_ERROR_CODES.RESPONSE_API_ERROR,
      "LeanAI encountered a provider error. Please retry or contact an administrator.",
      diagnosed,
    );
  }

  if (error instanceof Error && /timeout|timed out/i.test(error.message)) {
    return map(
      AI_PROVIDER_ERROR_CODES.RESPONSE_TIMEOUT,
      "LeanAI timed out before the provider finished. Please retry with a narrower request.",
      { ...base, providerCallTimedOut: true },
    );
  }

  return map(
    AI_PROVIDER_ERROR_CODES.RESPONSE_API_ERROR,
    "LeanAI encountered a provider error. Please retry or contact an administrator.",
    base,
  );
}

function mapped(
  code: AiProviderErrorCode,
  message: string,
  diagnostics: AiProviderDiagnostics,
): AiProviderError {
  logAiProviderDiagnostics(diagnostics);
  return new AiProviderError(code, message, diagnostics);
}
