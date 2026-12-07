import { describe, expect, it, vi } from "vitest";
import OpenAI from "openai";

import { createEmptyProposalsTransport } from "@/platform/ai/proposals/proposal-transport";
import {
  AI_PROVIDER_ERROR_CODES,
  AiProviderError,
  aiRunFailureCategory,
  PROVIDER_QUOTA_EXHAUSTED_USER_MESSAGE,
  PROVIDER_RATE_LIMIT_USER_MESSAGE,
  providerFailureHopFields,
} from "@/platform/ai/providers/errors";
import {
  mapOpenAiSdkError,
  OPENAI_PROVIDER_QUOTA_CODES,
} from "@/platform/ai/providers/openai-error-map";
import { OpenAIResponsesProvider } from "@/platform/ai/providers/openai-responses-core";
import type { CreateResponseInput } from "@/platform/ai/types";

function headers(requestId: string) {
  return new Headers({ "x-request-id": requestId });
}

function apiError(
  status: number,
  error: Record<string, unknown>,
  requestId = "req_test",
) {
  return OpenAI.APIError.generate(
    status,
    { error },
    undefined,
    headers(requestId),
  );
}

const baseInput: CreateResponseInput = {
  model: "gpt-6-luna",
  systemPrompt: "system",
  messages: [{ role: "user", content: "What should I do on this page?" }],
  tools: [],
  maxOutputTokens: 1500,
  timeoutMs: 1000,
  reasoningEffort: "none",
  expectsStructuredOutput: true,
};

function completedEnvelope() {
  return {
    id: "resp_ok",
    status: "completed",
    output_text: JSON.stringify({
      message: "A concise facilitator reply.",
      observations: [],
      questions: [],
      warnings: [],
      source_refs: [],
      proposals: createEmptyProposalsTransport(),
    }),
    output: [],
    usage: {
      input_tokens: 10,
      output_tokens: 20,
      input_tokens_details: { cached_tokens: 4 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
}

describe("mapOpenAiSdkError", () => {
  it("classifies a retired-model 404 without substituting another model", () => {
    const error = mapOpenAiSdkError(
      apiError(404, {
        message: "The model `gpt-4.1-nano` has been deprecated.",
        type: "invalid_request_error",
        code: "model_not_found",
      }),
      { model: "gpt-4.1-nano", reasoningEffort: "none" },
    );

    expect(error).toBeInstanceOf(AiProviderError);
    expect(error.code).toBe(AI_PROVIDER_ERROR_CODES.RESPONSE_MODEL_UNAVAILABLE);
    expect(error.diagnostics.model).toBe("gpt-4.1-nano");
    expect(error.diagnostics.requestId).toBe("req_test");
    expect(error.diagnostics.httpStatus).toBe(404);
    expect(error.message).toContain("gpt-4.1-nano");
    expect(error.message).toContain("did not switch");
    expect(error.message).not.toMatch(/sk-/);
    expect(aiRunFailureCategory(error)).toBe("model_unavailable");
  });

  it("classifies model access denial, reasoning 400s, rate limits and timeouts", () => {
    const denied = mapOpenAiSdkError(
      apiError(
        403,
        {
          message: "Project does not have access to model gpt-6.1-sol",
          code: "model_not_found",
        },
        "req_denied",
      ),
      { model: "gpt-6.1-sol" },
    );
    expect(denied.code).toBe(
      AI_PROVIDER_ERROR_CODES.RESPONSE_MODEL_ACCESS_DENIED,
    );
    expect(aiRunFailureCategory(denied)).toBe("model_access_denied");

    const reasoning = mapOpenAiSdkError(
      apiError(400, {
        message: "Unsupported value: 'none' is not supported with gpt-6.1-sol.",
        param: "reasoning.effort",
        code: "invalid_value",
      }),
      { model: "gpt-6.1-sol", reasoningEffort: "none" },
    );
    expect(reasoning.code).toBe(
      AI_PROVIDER_ERROR_CODES.RESPONSE_UNSUPPORTED_PARAMETER,
    );
    expect(reasoning.diagnostics.providerErrorParam).toBe("reasoning.effort");
    expect(reasoning.message).not.toMatch(/sk-/);

    const structured = mapOpenAiSdkError(
      apiError(400, {
        message: "Invalid schema for response_format json_schema.",
        param: "text.format",
        code: "invalid_json_schema",
      }),
      { model: "gpt-6.1-terra" },
    );
    expect(structured.message).toMatch(/strict structured response/);

    const limited = mapOpenAiSdkError(
      apiError(429, {
        message: "Rate limit reached",
        type: "rate_limit_error",
        code: "rate_limit_exceeded",
      }),
      { model: "gpt-6-luna" },
    );
    expect(limited.code).toBe(AI_PROVIDER_ERROR_CODES.RESPONSE_RATE_LIMITED);
    expect(limited.message).toBe(PROVIDER_RATE_LIMIT_USER_MESSAGE);
    expect(aiRunFailureCategory(limited)).toBe("rate_limited");
    expect(limited.diagnostics.providerErrorType).toBe("rate_limit_error");

    const timeout = mapOpenAiSdkError(
      new OpenAI.APIConnectionTimeoutError({ message: "Request timed out." }),
      { model: "gpt-6-luna" },
    );
    expect(timeout.code).toBe(AI_PROVIDER_ERROR_CODES.RESPONSE_TIMEOUT);
    expect(aiRunFailureCategory(timeout)).toBe("timeout");
    expect(timeout.diagnostics.providerCallTimedOut).toBe(true);

    const temporary = mapOpenAiSdkError(
      apiError(503, {
        message: "The server had an error.",
        code: "server_error",
      }),
      { model: "gpt-6.1-terra" },
    );
    expect(temporary.code).toBe(AI_PROVIDER_ERROR_CODES.RESPONSE_TEMPORARY);
    expect(aiRunFailureCategory(temporary)).toBe("provider_unavailable");
  });

  it("keeps 401, 403, 404 and 400 mappings", () => {
    const unauthorized = mapOpenAiSdkError(
      apiError(401, { message: "Incorrect API key", code: "invalid_api_key" }),
      { model: "gpt-6.1-terra" },
    );
    expect(unauthorized.code).toBe(AI_PROVIDER_ERROR_CODES.RESPONSE_API_ERROR);
    expect(unauthorized.message).toBe(
      "LeanAI could not authenticate to the model provider. An administrator needs to check the server credential. No model was substituted.",
    );
    expect(aiRunFailureCategory(unauthorized)).toBe("provider_error");

    const missing = mapOpenAiSdkError(
      apiError(404, { message: "model missing", code: "model_not_found" }),
      { model: "gpt-6.1-terra" },
    );
    expect(missing.code).toBe(
      AI_PROVIDER_ERROR_CODES.RESPONSE_MODEL_UNAVAILABLE,
    );

    const badRequest = mapOpenAiSdkError(
      apiError(400, { message: "Unknown parameter max_tokens.", code: null }),
      { model: "gpt-6.1-terra" },
    );
    expect(badRequest.code).toBe(
      AI_PROVIDER_ERROR_CODES.RESPONSE_UNSUPPORTED_PARAMETER,
    );
    expect(badRequest.message).toMatch(/No model was substituted/);
  });

  it.each(OPENAI_PROVIDER_QUOTA_CODES)(
    "classifies 429 %s as provider quota with no retry message",
    (code) => {
      const error = mapOpenAiSdkError(
        apiError(429, {
          message: "Billing hard limit has been reached.",
          type:
            code === "insufficient_quota"
              ? "insufficient_quota"
              : "invalid_request_error",
          code,
        }),
        { model: "gpt-6.1-terra" },
      );
      expect(error.code).toBe(
        AI_PROVIDER_ERROR_CODES.RESPONSE_PROVIDER_QUOTA_EXHAUSTED,
      );
      expect(error.message).toBe(PROVIDER_QUOTA_EXHAUSTED_USER_MESSAGE);
      expect(aiRunFailureCategory(error)).toBe("provider_quota_exhausted");
      expect(error.diagnostics.errorCode).toBe(code);
    },
  );

  it("classifies insufficient_quota type and HTTP 402 as billing", () => {
    const typed = mapOpenAiSdkError(
      apiError(429, {
        message: "You exceeded your current quota.",
        type: "insufficient_quota",
      }),
      { model: "gpt-6.1-terra" },
    );
    expect(typed.code).toBe(
      AI_PROVIDER_ERROR_CODES.RESPONSE_PROVIDER_QUOTA_EXHAUSTED,
    );
    expect(aiRunFailureCategory(typed)).toBe("provider_quota_exhausted");

    const payment = mapOpenAiSdkError(
      apiError(402, {
        message: "Payment required.",
        type: "insufficient_quota",
      }),
      { model: "gpt-6.1-terra" },
    );
    expect(payment.code).toBe(
      AI_PROVIDER_ERROR_CODES.RESPONSE_PROVIDER_QUOTA_EXHAUSTED,
    );
    expect(payment.message).toBe(PROVIDER_QUOTA_EXHAUSTED_USER_MESSAGE);
  });

  it.each(["rate_limit_exceeded", "slow_down"] as const)(
    "classifies 429 %s as a temporary rate limit",
    (code) => {
      const error = mapOpenAiSdkError(
        OpenAI.APIError.generate(
          429,
          { error: { message: "Slow down.", type: "rate_limit_error", code } },
          undefined,
          new Headers({
            "x-request-id": "req_rate",
            "retry-after": "2",
            "x-ratelimit-remaining-requests": "0",
            "x-ratelimit-reset-requests": "6m0s",
          }),
        ),
        { model: "gpt-6.1-terra" },
      );
      expect(error.code).toBe(AI_PROVIDER_ERROR_CODES.RESPONSE_RATE_LIMITED);
      expect(error.message).toBe(PROVIDER_RATE_LIMIT_USER_MESSAGE);
      expect(aiRunFailureCategory(error)).toBe("rate_limited");
      expect(error.diagnostics.rateLimitClass).toBe("temporary");
      expect(error.diagnostics.retryAfterMs).toBe(2_000);
      expect(error.diagnostics.requestId).toBe("req_rate");
      expect(error.diagnostics.rateLimitNumbers).toEqual({
        "x-ratelimit-remaining-requests": 0,
      });
    },
  );

  it("prefers retry-after-ms and logs an unknown 429 as 429_unclassified", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const error = mapOpenAiSdkError(
        OpenAI.APIError.generate(
          429,
          { error: { message: "Too many requests." } },
          undefined,
          new Headers({
            "x-request-id": "req_unknown",
            "retry-after": "8",
            "retry-after-ms": "750",
          }),
        ),
        { model: "gpt-6.1-terra" },
      );
      expect(error.code).toBe(AI_PROVIDER_ERROR_CODES.RESPONSE_RATE_LIMITED);
      expect(error.diagnostics.rateLimitClass).toBe("unclassified");
      expect(error.diagnostics.retryAfterMs).toBe(750);
      expect(error.diagnostics.loggedFailureCategory).toBe("429_unclassified");
      expect(aiRunFailureCategory(error)).toBe("429_unclassified");
      expect(error.message).toBe(PROVIDER_RATE_LIMIT_USER_MESSAGE);
      const logged = warn.mock.calls
        .filter((call) => call[0] === "[lean-ai:provider]")
        .map((call) => String(call[1]))
        .join("\n");
      expect(logged).toContain("429_unclassified");
      expect(logged).not.toMatch(/sk-/);
    } finally {
      warn.mockRestore();
    }
  });

  it("redacts credential-shaped text from diagnostics and hop fields", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const error = mapOpenAiSdkError(
        apiError(500, {
          message:
            "upstream failed for sk-testsecretvalue123456 Bearer sk-live-abcdefghij",
          code: "server_error",
        }),
        { model: "gpt-6-luna" },
      );

      expect(error.diagnostics.providerMessage).not.toContain("sk-test");
      expect(error.diagnostics.providerMessage).not.toMatch(/Bearer\s+sk-/i);
      expect(JSON.stringify(error.diagnostics)).not.toMatch(
        /sk-[A-Za-z0-9_-]{8,}/,
      );
      const logged = warn.mock.calls
        .map((call) => String(call[1] ?? ""))
        .join("\n");
      expect(logged).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
      expect(logged).not.toContain("sk-live");
      expect(logged).toContain("Bearer [redacted]");

      const leaked = new AiProviderError(
        AI_PROVIDER_ERROR_CODES.RESPONSE_RATE_LIMITED,
        PROVIDER_RATE_LIMIT_USER_MESSAGE,
        {
          provider: "openai",
          model: "gpt-6.1-terra",
          httpStatus: 429,
          errorCode: "sk-testsecretvalue123456",
          providerErrorType: "Bearer secret-token-value",
          requestId: "req_ok",
          retryAfterMs: 500,
        },
      );
      const hop = providerFailureHopFields(leaked);
      expect(hop.httpStatus).toBe(429);
      expect(hop.retryAfterMs).toBe(500);
      expect(hop.requestId).toBe("req_ok");
      const hopJson = JSON.stringify(hop);
      expect(hopJson).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
      expect(hopJson).not.toContain("secret-token-value");
      expect(hopJson).toContain("Bearer [redacted]");
      expect(hop).not.toHaveProperty("providerMessage");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("OpenAIResponsesProvider request guard", () => {
  it("does not call the API for a retired model and does not substitute one", async () => {
    const create = vi.fn();
    const provider = new OpenAIResponsesProvider("test-key", {
      responses: { create },
    } as unknown as OpenAI);

    await expect(
      provider.createResponse({ ...baseInput, model: "gpt-4.1-nano" }),
    ).rejects.toMatchObject({
      code: AI_PROVIDER_ERROR_CODES.RESPONSE_MODEL_UNAVAILABLE,
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("rewrites unsupported none on gpt-6.1-sol before a single request", async () => {
    const create = vi.fn().mockResolvedValue(completedEnvelope());
    const provider = new OpenAIResponsesProvider("test-key", {
      responses: { create },
    } as unknown as OpenAI);

    const result = await provider.createResponse({
      ...baseInput,
      model: "gpt-6.1-sol",
      reasoningEffort: "none",
      tools: [{ type: "function", name: "get_hypotheses" }],
    });

    expect(create).toHaveBeenCalledTimes(1);
    const params = create.mock.calls[0]?.[0] as {
      model: string;
      store: boolean;
      reasoning: { effort: string };
      previous_response_id?: string;
      temperature?: number;
    };
    expect(params.model).toBe("gpt-6.1-sol");
    expect(params.reasoning).toEqual({ effort: "low" });
    expect(params.store).toBe(false);
    expect(params.previous_response_id).toBeUndefined();
    expect(params.temperature).toBeUndefined();
    expect(result.usage.cachedInputTokens).toBe(4);
    expect(result.structuredOutput?.message).toMatch(/facilitator/);
  });

  it("reports a provider 404 once and keeps the requested model", async () => {
    const create = vi.fn().mockRejectedValue(
      apiError(
        404,
        {
          message: "The model `gpt-4.1-nano` has been deprecated.",
          code: "model_not_found",
        },
        "req_live_404",
      ),
    );
    const provider = new OpenAIResponsesProvider("test-key", {
      responses: { create },
    } as unknown as OpenAI);

    await expect(
      provider.createResponse({ ...baseInput, model: "custom-retired" }),
    ).rejects.toMatchObject({
      code: AI_PROVIDER_ERROR_CODES.RESPONSE_MODEL_UNAVAILABLE,
      diagnostics: { model: "custom-retired", requestId: "req_live_404" },
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0].model).toBe("custom-retired");
  });
});
