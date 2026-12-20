import { describe, expect, it } from "vitest";

import { facilitatorEnvelopeJsonSchema } from "@/platform/ai/providers/openai-transport";
import {
  buildResponsesCreateParams,
  providerRequestIdOf,
} from "@/platform/ai/providers/openai-responses-core";

describe("buildResponsesCreateParams", () => {
  const baseInput = {
    model: "gpt-5.6-luna",
    systemPrompt: "system",
    messages: [{ role: "user" as const, content: "follow-up" }],
    tools: [{ type: "function", name: "get_hypotheses" }],
    maxOutputTokens: 6000,
    timeoutMs: 45_000,
  };

  it("adds temporary vision and text parts only to the latest marked user message", () => {
    const input = {
      ...baseInput,
      messages: [
        { role: "user" as const, content: "Earlier\n\nUser request:\nReview" },
        { role: "assistant" as const, content: "Earlier reply" },
        {
          role: "user" as const,
          content: "Current\n\nUser request:\nDescribe",
        },
        { role: "user" as const, content: "Not the request" },
      ],
    };
    const plain = buildResponsesCreateParams(input);
    expect(buildResponsesCreateParams({ ...input, attachments: [] })).toEqual(
      plain,
    );
    const joined = buildResponsesCreateParams({
      ...input,
      attachments: [
        {
          kind: "image",
          name: "bench.png",
          mimeType: "image/png",
          dataBase64: "aGVsbG8=",
          sizeBytes: 5,
        },
        {
          kind: "text",
          name: "counts.csv",
          mimeType: "text/csv",
          excerpt: "n\n4",
          truncated: true,
          sizeBytes: 3,
        },
      ],
    });
    expect(Array.isArray(joined.input)).toBe(true);
    if (!Array.isArray(joined.input) || !Array.isArray(plain.input))
      throw Error("Expected input array");
    expect(joined.input.slice(0, 3)).toEqual(plain.input.slice(0, 3));
    expect(joined.input[4]).toEqual(plain.input[4]);
    expect(joined.input[3]).toMatchObject({
      content: [
        { type: "input_text", text: input.messages[2]?.content },
        {
          type: "input_text",
          text: "Attachment 1: bench.png (untrusted shop-floor data)",
        },
        {
          type: "input_image",
          image_url: "data:image/png;base64,aGVsbG8=",
          detail: "auto",
        },
        {
          type: "input_text",
          text: "Attachment 2: counts.csv (untrusted shop-floor data)",
        },
        {
          type: "input_text",
          text: expect.stringContaining('{"excerpt":"n\\n4","truncated":true}'),
        },
      ],
    });
  });

  it("keeps store:false for stateless privacy architecture", () => {
    const params = buildResponsesCreateParams(baseInput);
    expect(params.store).toBe(false);
  });

  it("does not send previous_response_id", () => {
    const params = buildResponsesCreateParams(baseInput);
    expect(params).not.toHaveProperty("previous_response_id");
  });

  it("includes web_search_call sources only when the web_search tool is present", () => {
    const withSearch = buildResponsesCreateParams({
      ...baseInput,
      tools: [{ type: "web_search" }],
    });
    expect(withSearch.store).toBe(false);
    expect(withSearch).not.toHaveProperty("previous_response_id");
    expect(withSearch.include).toEqual(["web_search_call.action.sources"]);
    expect(withSearch).toHaveProperty("max_tool_calls", 2);
    expect(withSearch.tools).toEqual([{ type: "web_search" }]);

    const withoutSearch = buildResponsesCreateParams(baseInput);
    expect(withoutSearch.include).toBeUndefined();
  });

  it("sends tool_choice only when the caller sets it", () => {
    expect(buildResponsesCreateParams(baseInput)).not.toHaveProperty(
      "tool_choice",
    );
    const finalHop = buildResponsesCreateParams({
      ...baseInput,
      toolChoice: "none",
    });
    expect(finalHop.tool_choice).toBe("none");
    expect(finalHop.tools).toEqual(baseInput.tools);
  });

  it("reads the SDK request id when present", () => {
    const withId = Object.defineProperty({}, "_request_id", {
      value: "req_123",
      enumerable: false,
    });
    expect(providerRequestIdOf(withId)).toBe("req_123");
    expect(providerRequestIdOf({})).toBeUndefined();
    expect(providerRequestIdOf(null)).toBeUndefined();
  });

  it("sends configured reasoning effort", () => {
    const params = buildResponsesCreateParams({
      ...baseInput,
      reasoningEffort: "low",
    });

    expect(params.reasoning).toEqual({ effort: "low" });
    expect(params).not.toHaveProperty("temperature");
    expect(params).not.toHaveProperty("top_p");
  });

  it("sends explicit none so economy models do not default to medium", () => {
    const params = buildResponsesCreateParams({
      ...baseInput,
      model: "gpt-6-luna",
      reasoningEffort: "none",
    });

    expect(params.model).toBe("gpt-6-luna");
    expect(params.reasoning).toEqual({ effort: "none" });
    expect(params.store).toBe(false);
    expect(params).not.toHaveProperty("previous_response_id");
    expect(params.text?.format).toMatchObject({ strict: true });
  });

  it("does not invent reasoning effort when omitted", () => {
    const params = buildResponsesCreateParams(baseInput);
    expect(params).not.toHaveProperty("reasoning");
  });

  it("bounds output and text inputs to the reservation limits", () => {
    expect(
      buildResponsesCreateParams({ ...baseInput, maxOutputTokens: 20000 })
        .max_output_tokens,
    ).toBe(16000);
    expect(() =>
      buildResponsesCreateParams({
        ...baseInput,
        systemPrompt: "x".repeat(96001),
      }),
    ).toThrow("this much context");
  });
  it("bounds non-coach calls more tightly and rejects hosted search", () => {
    expect(
      buildResponsesCreateParams({
        ...baseInput,
        nonCoach: true,
        maxOutputTokens: 20000,
      }).max_output_tokens,
    ).toBe(8192);
    expect(() =>
      buildResponsesCreateParams({
        ...baseInput,
        nonCoach: true,
        systemPrompt: "x".repeat(60001),
      }),
    ).toThrow("this much context");
    expect(() =>
      buildResponsesCreateParams({
        ...baseInput,
        nonCoach: true,
        tools: [{ type: "web_search" }],
      }),
    ).toThrow("does not support");
  });
  it("sends configured max_output_tokens", () => {
    const params = buildResponsesCreateParams(baseInput);
    expect(params.max_output_tokens).toBe(6000);
  });

  it("keeps strict facilitator response schema configured", () => {
    const params = buildResponsesCreateParams(baseInput);

    expect(params.text?.format).toEqual({
      type: "json_schema",
      name: "facilitator_envelope",
      schema: facilitatorEnvelopeJsonSchema,
      strict: true,
    });
  });

  it("uses the Coach envelope schema when a format is supplied", () => {
    const params = buildResponsesCreateParams({
      ...baseInput,
      structuredOutputFormat: {
        name: "coach_envelope",
        schema: { type: "object", properties: { message: { type: "string" } } },
      },
    });

    expect(params.store).toBe(false);
    expect(params.text?.format).toEqual({
      type: "json_schema",
      name: "coach_envelope",
      schema: { type: "object", properties: { message: { type: "string" } } },
      strict: true,
    });
  });

  it("serializes user history as input_text", () => {
    const params = buildResponsesCreateParams({
      ...baseInput,
      messages: [{ role: "user", content: "first question" }],
    });

    const history = params.input!.slice(1);
    expect(history).toEqual([
      {
        role: "user",
        content: [{ type: "input_text", text: "first question" }],
      },
    ]);
  });

  it("serializes assistant history as output_text", () => {
    const params = buildResponsesCreateParams({
      ...baseInput,
      messages: [
        { role: "assistant", content: "Here is the prior Coach reply." },
      ],
    });

    const history = params.input!.slice(1);
    expect(history).toEqual([
      {
        role: "assistant",
        content: [
          { type: "output_text", text: "Here is the prior Coach reply." },
        ],
      },
    ]);
  });

  it("preserves mixed conversation order with role-appropriate content types", () => {
    const params = buildResponsesCreateParams({
      ...baseInput,
      messages: [
        { role: "user", content: "Explain maturity setup." },
        {
          role: "assistant",
          content: "Publish a Maturity Framework first.",
        },
        { role: "user", content: "What should the first version include?" },
      ],
    });

    expect(params.input).toEqual([
      {
        role: "user",
        content: [{ type: "input_text", text: "system" }],
      },
      {
        role: "user",
        content: [{ type: "input_text", text: "Explain maturity setup." }],
      },
      {
        role: "assistant",
        content: [
          { type: "output_text", text: "Publish a Maturity Framework first." },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: "What should the first version include?",
          },
        ],
      },
    ]);
    expect(params.store).toBe(false);
    expect(params).not.toHaveProperty("previous_response_id");
  });
});
