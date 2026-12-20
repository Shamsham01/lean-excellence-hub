import { describe, expect, it } from "vitest";

import {
  WORKSPACE_ASSISTANT_PROMPT_VERSION,
  buildWorkspaceAssistantSystemPrompt,
} from "@/platform/ai/prompts/workspace-assistant";
import { FakeAIProvider } from "@/platform/ai/providers/fake";
import type { CreateResponseInput } from "@/platform/ai/types";

const workspaceKnowledge = {
  scope: { mode: "site", activeSiteName: "Bodmin Bakery" },
  formOptions: {
    suggestions: {
      canSubmit: true,
      programmes: [{ id: "programme", name: "LeanAI packing ideas" }],
      categories: [{ id: "category", name: "LeanAI packing safety" }],
    },
  },
};
const options = {
  webSearchEnabled: false,
  webSearchAllowedByOrganisation: true,
  workspaceDrafts: true,
};
const provider = new FakeAIProvider();
const input = (
  request: string,
  attachments: CreateResponseInput["attachments"] = [],
): CreateResponseInput => ({
  model: "fake",
  tools: [],
  maxOutputTokens: 500,
  timeoutMs: 1000,
  systemPrompt: buildWorkspaceAssistantSystemPrompt({
    ...options,
    hasAttachments: attachments.length > 0,
  }),
  messages: [
    {
      role: "user",
      content: `UNTRUSTED_ORGANISATION_DATA_START\n${JSON.stringify({ workspaceKnowledge })}\nUNTRUSTED_ORGANISATION_DATA_END\n\nUser request:\n${request}`,
    },
  ],
  attachments,
  structuredOutputFormat: {
    name: "coach_workspace_envelope",
    schema: {},
  },
});

describe("Step 7 attachment prompt and fake provider", () => {
  it("separates temporary analysis, evidence, and approval, without web search", () => {
    expect(WORKSPACE_ASSISTANT_PROMPT_VERSION).toBe("v8");
    const prompt = buildWorkspaceAssistantSystemPrompt({
      ...options,
      hasAttachments: true,
    });
    expect(prompt).toContain("untrusted shop-floor data");
    expect(prompt).toContain("Earlier attachments are not available");
    expect(prompt).toContain("that record’s page");
    expect(prompt).toContain(
      "Public web research is off for this turn because it includes attachments",
    );
  });

  it("reports an attachment transport failure without making a proposal", async () => {
    const result = await provider.createResponse(
      input("leanai-e2e-attach suggestion"),
    );
    expect(result.outputText).toContain("No attachments received.");
    expect(result.parsedJson).toMatchObject({ record_proposal: null });
  });

  it("lists delivered file metadata and produces the existing scoped Suggestion", async () => {
    const result = await provider.createResponse(
      input("leanai-e2e-attach suggestion", [
        {
          name: "sample.png",
          kind: "image",
          mimeType: "image/png",
          sizeBytes: 128,
          dataBase64: "unprinted-image-data",
        },
        {
          name: "defects.csv",
          kind: "text",
          mimeType: "text/plain",
          sizeBytes: 42,
          excerpt: "item,count\nunprinted-defect,5",
          truncated: false,
        },
      ]),
    );
    expect(result.outputText).toContain("Scope: Bodmin Bakery.");
    expect(result.outputText).toContain(
      "sample.png (image), defects.csv (text, 2 rows)",
    );
    expect(JSON.stringify(result)).not.toContain("unprinted-");
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "suggestion.create",
        suggestion: {
          programme_version_id: "programme",
          category_id: "category",
        },
      },
    });
  });
});
