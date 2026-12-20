import { describe, expect, it } from "vitest";

import { groundWorkspaceQuestionCard } from "@/modules/leanai-context/workspace/form-grounding";
import type { WorkspaceQuestion } from "@/platform/ai/workspace-interactive";

const question = (key: WorkspaceQuestion["field_key"]): WorkspaceQuestion => ({
  id: key ?? "setup",
  field_key: key,
  prompt: "Choose an answer",
  options: [{ label: "Ungrounded", value: "untrusted-model-id" }],
  allow_custom: true,
});

describe("LeanAI Step 6B setup question grounding", () => {
  it("grounds only the four canonical published methodology starter choices", () => {
    const card = groundWorkspaceQuestionCard(
      { questions: [question("setup_ci_methodology")] },
      undefined,
    ).card;
    expect(card?.questions[0]).toMatchObject({
      allow_custom: false,
      options: [
        {
          value: "dmaic",
          label: "DMAIC: Define, Measure, Analyze, Improve, Control",
        },
        { value: "pdca", label: "PDCA: Plan, Do, Check, Act" },
        {
          value: "kaizen-event",
          label: "Kaizen Event: Prepare, Discover, Implement, Close",
        },
        {
          value: "basic-improvement",
          label: "Basic Improvement: Identify, Implement, Verify",
        },
      ],
    });
  });

  it("uses only server-grounded site access labels and no custom access", () => {
    const result = groundWorkspaceQuestionCard(
      { questions: [question("setup_invite_access")] },
      undefined,
      [],
      [{ value: "operator", label: "Operator access at this site" }],
    );
    expect(result.card?.questions[0]).toMatchObject({
      allow_custom: false,
      options: [{ value: "operator", label: "Operator access at this site" }],
    });
    expect(
      groundWorkspaceQuestionCard(
        { questions: [question("setup_invite_access")] },
        undefined,
      ).card,
    ).toBeUndefined();
  });

  it("grounds pack keys and strips options in free text fields", () => {
    const result = groundWorkspaceQuestionCard(
      {
        questions: [
          question("setup_invite_email"),
          question("setup_invite_name"),
          question("setup_skills_pack"),
        ],
      },
      undefined,
    );
    expect(result.card?.questions).toMatchObject([
      { options: [], allow_custom: true },
      { options: [], allow_custom: true },
      {
        options: [
          {
            label: "General manufacturing",
            value: "leh-general-manufacturing-skills",
          },
          { label: "Food production", value: "leh-food-production-skills" },
        ],
        allow_custom: false,
      },
    ]);
  });
});
