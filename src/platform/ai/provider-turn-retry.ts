import "server-only";

import {
  AI_PROVIDER_ERROR_CODES,
  AiProviderError,
} from "@/platform/ai/providers/errors";
import type { AiRunDeadline } from "@/platform/ai/run-deadline";
import {
  AI_TURN_FINALIZE_BUFFER_MS,
  AI_TURN_MIN_PROVIDER_TIMEOUT_MS,
} from "@/platform/ai/run-deadline";

/** Minimum remaining budget before a single fast 5xx retry is attempted. */
export const AI_PROVIDER_RETRY_MIN_REMAINING_MS = 8_000;

/** Jittered wait when a temporary 429 does not include Retry-After. */
export const AI_PROVIDER_RETRY_BACKOFF_MIN_MS = 500;
export const AI_PROVIDER_RETRY_BACKOFF_MAX_MS = 1_500;

export type ProviderRetryReason =
  "rate_limited" | "429_unclassified" | "provider_unavailable";

export type ProviderRetryDecision =
  | { retry: false }
  | {
      retry: true;
      retryAfterMs: number;
      reason: ProviderRetryReason;
    };

export function providerRetryBackoffMs(
  random: () => number = Math.random,
): number {
  const span =
    AI_PROVIDER_RETRY_BACKOFF_MAX_MS - AI_PROVIDER_RETRY_BACKOFF_MIN_MS;
  return Math.round(AI_PROVIDER_RETRY_BACKOFF_MIN_MS + random() * span);
}

function retryBudgetMs(deadline: AiRunDeadline): number {
  return (
    deadline.remainingMs() -
    AI_TURN_FINALIZE_BUFFER_MS -
    AI_TURN_MIN_PROVIDER_TIMEOUT_MS
  );
}

function waitFits(waitMs: number, budgetMs: number): boolean {
  return waitMs >= 0 && budgetMs >= waitMs;
}

/**
 * One retry for a temporary 429 or a fast 5xx, only when the wait fits in the
 * remaining turn budget (including the 35s facilitation wall clock). Quota,
 * billing, and 4xx client errors are never retried.
 */
export function decideProviderRetry(
  error: unknown,
  deadline: AiRunDeadline,
  options?: { random?: () => number },
): ProviderRetryDecision {
  if (!(error instanceof AiProviderError)) {
    return { retry: false };
  }

  const budgetMs = retryBudgetMs(deadline);

  if (error.code === AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY) {
    const httpStatus = error.diagnostics.httpStatus;
    if (httpStatus === undefined || httpStatus < 500 || httpStatus >= 600) {
      return { retry: false };
    }
    if (budgetMs < AI_PROVIDER_RETRY_MIN_REMAINING_MS) {
      return { retry: false };
    }
    const headerWait = error.diagnostics.retryAfterMs;
    const waitMs =
      headerWait !== undefined && Number.isFinite(headerWait)
        ? Math.max(0, Math.round(headerWait))
        : 0;
    if (!waitFits(waitMs, budgetMs)) return { retry: false };
    return {
      retry: true,
      retryAfterMs: waitMs,
      reason: "provider_unavailable",
    };
  }

  if (error.code === AI_PROVIDER_ERROR_CODES.RESPONSE_RATE_LIMITED) {
    const headerWait = error.diagnostics.retryAfterMs;
    const waitMs =
      headerWait !== undefined && Number.isFinite(headerWait)
        ? Math.max(0, Math.round(headerWait))
        : providerRetryBackoffMs(options?.random);
    if (!waitFits(waitMs, budgetMs)) return { retry: false };
    return {
      retry: true,
      retryAfterMs: waitMs,
      reason:
        error.diagnostics.rateLimitClass === "unclassified"
          ? "429_unclassified"
          : "rate_limited",
    };
  }

  return { retry: false };
}

export function shouldRetryProviderOnce(
  error: unknown,
  deadline: AiRunDeadline,
  options?: { random?: () => number },
): boolean {
  return decideProviderRetry(error, deadline, options).retry;
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Calls the provider once, then at most once more for a temporary 429 or 5xx.
 * SDK retries stay off (`maxRetries: 0` on the call the caller passes).
 */
export async function invokeProviderWithBoundedRetry<T>(input: {
  deadline: AiRunDeadline;
  provider: string;
  model: string;
  call: () => Promise<T>;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onRetry?: (decision: {
    retryAfterMs: number;
    reason: ProviderRetryReason;
  }) => void;
}): Promise<T> {
  try {
    return await input.call();
  } catch (error) {
    const decision = decideProviderRetry(error, input.deadline, {
      ...(input.random ? { random: input.random } : {}),
    });
    if (!decision.retry) throw error;
    input.onRetry?.({
      retryAfterMs: decision.retryAfterMs,
      reason: decision.reason,
    });
    console.info(
      "[lean-ai:provider-retry]",
      JSON.stringify({
        provider: input.provider,
        model: input.model,
        retry_attempt: 1,
        retry_reason: decision.reason,
        retry_after_ms: decision.retryAfterMs,
      }),
    );
    input.deadline.assertWithinBudget(input.provider, input.model);
    await (input.sleep ?? sleepMs)(decision.retryAfterMs);
    input.deadline.assertWithinBudget(input.provider, input.model);
    return input.call();
  }
}
