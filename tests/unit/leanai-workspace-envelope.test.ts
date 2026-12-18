import { describe, expect, it } from "vitest";
import { parseCoachEnvelope } from "@/platform/ai/coach-envelope";
import {
  COACH_ENVELOPE_JSON_SCHEMA,
  COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA,
} from "@/platform/ai/prompts/coach-explain";
import { parseWorkspaceRecordProposal } from "@/platform/ai/workspace-interactive";

const id = "00000000-0000-4000-8000-000000000001";
const question = {
  id: "q1",
  prompt: "Which programme?\u202e",
  field_key: "programme_version_id",
  options: [{ label: "Bodmin\u200b better", value: id }],
  allow_custom: false,
};
const proposal = {
  type: "suggestion.create",
  action: null,
  suggestion: {
    programme_version_id: id,
    category_id: id,
    title: null,
    problem_or_opportunity: "Chairs block the aisle\u202e",
    proposed_idea: "Move the chairs away from the aisle",
    expected_benefit_summary: null,
  },
  why: "A clear aisle",
};
const action = {
  type: "action.create",
  suggestion: null,
  action: {
    title: "Clear the aisle",
    description: null,
    priority: "urgent",
    due_date: "2028-02-29",
    assignee_membership_id: null,
  },
  why: "A safer space",
};

describe("workspace structured envelope", () => {
  it("exposes nullable, required fields only in the workspace schema", () => {
    for (const key of ["question_card", "record_proposal"] as const) {
      expect(COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.required).toContain(key);
      expect(
        COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties[key].anyOf[0],
      ).toEqual({ type: "null" });
      expect(COACH_ENVELOPE_JSON_SCHEMA.properties).not.toHaveProperty(key);
    }
  });

  it("sanitises questions and drafts and ignores fields outside workspace", () => {
    const raw = {
      message: "Bodmin Bakery",
      question_card: { questions: [question] },
      record_proposal: proposal,
      proposal: {
        title: "Draft",
        target: "Guidance",
        why: "Review",
        rows: [{ label: "Title", value: "Example", before: null }],
      },
    };
    const workspace = parseCoachEnvelope(raw, { workspaceDrafts: true });
    expect(workspace.question_card?.questions[0]).toMatchObject({
      prompt: "Which programme?",
      options: [{ label: "Bodmin better", value: id }],
    });
    expect(workspace.record_proposal?.suggestion?.problem_or_opportunity).toBe(
      "Chairs block the aisle",
    );
    expect(workspace.proposal).toMatchObject({ title: "Draft" });
    expect(parseCoachEnvelope(raw)).not.toHaveProperty("question_card");
    expect(parseCoachEnvelope(raw)).not.toHaveProperty("record_proposal");
  });

  it("drops malformed questions and caps lengths, answer choices and steps", () => {
    const raw = {
      message: "Questions",
      question_card: {
        questions: [
          { ...question, field_key: "wrong" },
          ...Array.from({ length: 5 }, (_, i) => ({
            ...question,
            id: `q${i}`,
            prompt: "p".repeat(170),
            options: [
              null,
              ...Array.from({ length: 9 }, (_, n) => ({
                label: `${n}${"o".repeat(90)}`,
                value: id,
              })),
            ],
          })),
        ],
      },
    };
    const workspace = parseCoachEnvelope(raw, { workspaceDrafts: true });
    expect(workspace.question_card?.questions).toHaveLength(3);
    expect(workspace.question_card?.questions[0]).toMatchObject({
      id: "q0",
      prompt: "p".repeat(160),
    });
    expect(workspace.question_card?.questions[0]?.options).toHaveLength(6);
    expect(
      workspace.question_card?.questions[0]?.options[0]?.label,
    ).toHaveLength(80);
    expect(
      parseCoachEnvelope(
        { message: "X", question_card: { questions: [null] } },
        { workspaceDrafts: true },
      ),
    ).not.toHaveProperty("question_card");
  });

  it("strictly rejects invalid or extraneous write payload fields", () => {
    expect(parseWorkspaceRecordProposal(action)).toEqual(action);
    expect(
      parseWorkspaceRecordProposal({ ...proposal, organisation_id: id }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({ ...proposal, action: action.action }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...proposal,
        suggestion: { ...proposal.suggestion, programme_version_id: "not-id" },
      }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...action,
        action: { ...action.action, priority: "immediately" },
      }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...action,
        action: { ...action.action, due_date: "2026-02-29" },
      }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...action,
        action: { ...action.action, title: "t".repeat(121) },
      }),
    ).toBeUndefined();
  });
});
