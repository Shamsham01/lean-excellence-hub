import { describe, expect, it, vi } from "vitest";
import OpenAI from "openai";

vi.mock("server-only", () => ({}));

import {
  AI_PROVIDER_ERROR_CODES,
  AiProviderError,
  PROVIDER_QUOTA_EXHAUSTED_USER_MESSAGE,
  PROVIDER_RATE_LIMIT_USER_MESSAGE,
} from "@/platform/ai/providers/errors";
import {
  mapOpenAiSdkError,
  parseRetryAfterMs,
} from "@/platform/ai/providers/openai-error-map";
import {
  decideProviderRetry,
  invokeProviderWithBoundedRetry,
  shouldRetryProviderOnce,
} from "@/platform/ai/provider-turn-retry";
import { createAiRunDeadline } from "@/platform/ai/run-deadline";

function rateLimit(input: {
  code?: string;
  type?: string;
  retryAfter?: string;
  retryAfterMs?: string;
}) {
  const headers = new Headers({ "x-request-id": "req_retry" });
  if (input.retryAfter !== undefined)
    headers.set("retry-after", input.retryAfter);
  if (input.retryAfterMs !== undefined) {
    headers.set("retry-after-ms", input.retryAfterMs);
  }
  return mapOpenAiSdkError(
    OpenAI.APIError.generate(
      429,
      {
        error: {
          message: "limited",
          ...(input.type ? { type: input.type } : {}),
          ...(input.code ? { code: input.code } : {}),
        },
      },
      undefined,
      headers,
    ),
    { model: "gpt-6.1-terra" },
  );
}

function quota(code: string) {
  return mapOpenAiSdkError(
    OpenAI.APIError.generate(
      429,
      {
        error: {
          message: "quota",
          type: "insufficient_quota",
          code,
        },
      },
      undefined,
      new Headers({ "retry-after": "1" }),
    ),
    { model: "gpt-6.1-terra" },
  );
}

describe("shouldRetryProviderOnce", () => {
  it("retries once for fast 5xx errors when budget remains", () => {
    const deadline = createAiRunDeadline(20_000);
    const error = new AiProviderError(
      AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY,
      "temporary",
      { provider: "openai", model: "gpt-test", httpStatus: 503 },
    );
    expect(shouldRetryProviderOnce(error, deadline)).toBe(true);
    expect(decideProviderRetry(error, deadline)).toEqual({
      retry: true,
      retryAfterMs: 0,
      reason: "provider_unavailable",
    });
  });

  it("does not retry when the turn budget is nearly exhausted", () => {
    const deadline = createAiRunDeadline(4_000);
    const error = new AiProviderError(
      AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY,
      "temporary",
      { provider: "openai", model: "gpt-test", httpStatus: 502 },
    );
    expect(shouldRetryProviderOnce(error, deadline)).toBe(false);
  });

  it("skips a 5xx retry when Retry-After exceeds the remaining budget", () => {
    const deadline = createAiRunDeadline(20_000);
    const error = new AiProviderError(
      AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY,
      "temporary",
      {
        provider: "openai",
        model: "gpt-test",
        httpStatus: 503,
        retryAfterMs: 30_000,
      },
    );
    expect(decideProviderRetry(error, deadline).retry).toBe(false);
  });
});

describe("temporary 429 retry budget", () => {
  it("honours Retry-After when it fits inside the facilitation budget", () => {
    const deadline = createAiRunDeadline(35_000);
    const error = rateLimit({
      type: "rate_limit_error",
      code: "rate_limit_exceeded",
      retryAfter: "2",
    });
    expect(decideProviderRetry(error, deadline)).toEqual({
      retry: true,
      retryAfterMs: 2_000,
      reason: "rate_limited",
    });
  });

  it("honours slow_down and retry-after-ms", () => {
    const deadline = createAiRunDeadline(35_000);
    const error = rateLimit({
      type: "rate_limit_error",
      code: "slow_down",
      retryAfterMs: "1200",
    });
    expect(decideProviderRetry(error, deadline)).toMatchObject({
      retry: true,
      retryAfterMs: 1_200,
      reason: "rate_limited",
    });
  });

  it("skips the retry when Retry-After exceeds the remaining facilitation budget", () => {
    const deadline = createAiRunDeadline(35_000);
    const error = rateLimit({
      type: "rate_limit_error",
      code: "rate_limit_exceeded",
      retryAfter: "60",
    });
    expect(decideProviderRetry(error, deadline).retry).toBe(false);
  });

  it("uses a jittered backoff when Retry-After is absent and the wait fits", () => {
    const deadline = createAiRunDeadline(35_000);
    const error = rateLimit({
      type: "rate_limit_error",
      code: "rate_limit_exceeded",
    });
    expect(
      decideProviderRetry(error, deadline, { random: () => 0 }),
    ).toMatchObject({ retry: true, retryAfterMs: 500, reason: "rate_limited" });
    expect(
      decideProviderRetry(error, deadline, { random: () => 1 }),
    ).toMatchObject({
      retry: true,
      retryAfterMs: 1_500,
      reason: "rate_limited",
    });
  });

  it("skips jitter when the backoff does not fit the remaining budget", () => {
    const deadline = createAiRunDeadline(3_700);
    const error = rateLimit({
      type: "rate_limit_error",
      code: "slow_down",
    });
    expect(
      decideProviderRetry(error, deadline, { random: () => 0 }).retry,
    ).toBe(false);
  });

  it("parses an HTTP-date Retry-After as a delay from now", () => {
    const now = Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");
    const headers = new Headers({
      "retry-after": "Wed, 21 Oct 2015 07:28:02 GMT",
    });
    expect(parseRetryAfterMs(headers, now)).toBe(2_000);
  });

  it("retries an unclassified 429 like a temporary limit", () => {
    const deadline = createAiRunDeadline(35_000);
    const error = rateLimit({ retryAfterMs: "400" });
    expect(error.diagnostics.rateLimitClass).toBe("unclassified");
    expect(decideProviderRetry(error, deadline)).toEqual({
      retry: true,
      retryAfterMs: 400,
      reason: "429_unclassified",
    });
  });
});

describe("quota and client errors are not retried", () => {
  it.each([
    "insufficient_quota",
    "credit_balance_exhausted",
    "organization_spend_limit_exceeded",
    "project_spend_limit_exceeded",
    "api_key_spend_limit_exceeded",
    "organization_usage_limit_exceeded",
  ] as const)("does not retry 429 %s", (code) => {
    const deadline = createAiRunDeadline(35_000);
    const error = quota(code);
    expect(error.message).toBe(PROVIDER_QUOTA_EXHAUSTED_USER_MESSAGE);
    expect(decideProviderRetry(error, deadline).retry).toBe(false);
  });

  it("does not retry 400, 401, 403 or 404", () => {
    const deadline = createAiRunDeadline(35_000);
    const cases = [
      mapOpenAiSdkError(
        OpenAI.APIError.generate(
          400,
          { error: { message: "bad", code: "invalid_request" } },
          undefined,
          new Headers(),
        ),
        { model: "gpt-6.1-terra" },
      ),
      mapOpenAiSdkError(
        OpenAI.APIError.generate(
          401,
          { error: { message: "nope" } },
          undefined,
          new Headers(),
        ),
        { model: "gpt-6.1-terra" },
      ),
      mapOpenAiSdkError(
        OpenAI.APIError.generate(
          403,
          { error: { message: "denied" } },
          undefined,
          new Headers(),
        ),
        { model: "gpt-6.1-terra" },
      ),
      mapOpenAiSdkError(
        OpenAI.APIError.generate(
          404,
          { error: { message: "missing", code: "model_not_found" } },
          undefined,
          new Headers(),
        ),
        { model: "gpt-6.1-terra" },
      ),
    ];
    for (const error of cases) {
      expect(decideProviderRetry(error, deadline).retry).toBe(false);
    }
  });
});

describe("invokeProviderWithBoundedRetry", () => {
  it("retries a temporary 429 once inside the 35s facilitation budget", async () => {
    const deadline = createAiRunDeadline(35_000);
    const sleep = vi.fn(async () => {});
    const calls: string[] = [];
    const result = await invokeProviderWithBoundedRetry({
      deadline,
      provider: "openai",
      model: "gpt-6.1-terra",
      sleep,
      call: async () => {
        calls.push("call");
        if (calls.length === 1) {
          throw rateLimit({
            type: "rate_limit_error",
            code: "rate_limit_exceeded",
            retryAfterMs: "250",
          });
        }
        return "ok";
      },
    });
    expect(result).toBe("ok");
    expect(calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(250);
  });

  it("retries a 5xx once and does not take a third attempt", async () => {
    const deadline = createAiRunDeadline(35_000);
    const sleep = vi.fn(async () => {});
    let attempts = 0;
    await expect(
      invokeProviderWithBoundedRetry({
        deadline,
        provider: "openai",
        model: "gpt-6.1-terra",
        sleep,
        call: async () => {
          attempts += 1;
          throw new AiProviderError(
            AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY,
            "unavailable",
            { provider: "openai", model: "gpt-6.1-terra", httpStatus: 503 },
          );
        },
      }),
    ).rejects.toMatchObject({
      code: AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY,
    });
    expect(attempts).toBe(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(0);
  });

  it("does not retry provider quota", async () => {
    const deadline = createAiRunDeadline(35_000);
    const sleep = vi.fn(async () => {});
    let attempts = 0;
    await expect(
      invokeProviderWithBoundedRetry({
        deadline,
        provider: "openai",
        model: "gpt-6.1-terra",
        sleep,
        call: async () => {
          attempts += 1;
          throw quota("credit_balance_exhausted");
        },
      }),
    ).rejects.toMatchObject({
      message: PROVIDER_QUOTA_EXHAUSTED_USER_MESSAGE,
    });
    expect(attempts).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe("user-facing rate limit copy", () => {
  it("uses the busy-provider message for a temporary limit", () => {
    const error = rateLimit({
      type: "rate_limit_error",
      code: "rate_limit_exceeded",
    });
    expect(error.message).toBe(PROVIDER_RATE_LIMIT_USER_MESSAGE);
  });
});
