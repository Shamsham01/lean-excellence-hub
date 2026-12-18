import { describe, expect, it } from "vitest";
import { groundWorkspaceQuestionCard } from "@/modules/leanai-context/workspace/form-grounding";
import { parseCoachEnvelope } from "@/platform/ai/coach-envelope";
import {
  COACH_ENVELOPE_JSON_SCHEMA,
  COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA,
} from "@/platform/ai/prompts/coach-explain";
import {
  parseWorkspaceQuestionCard,
  parseWorkspaceRecordProposal,
} from "@/platform/ai/workspace-interactive";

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
  unit: null,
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
  unit: null,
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

const unit = {
  type: "unit.create",
  suggestion: null,
  action: null,
  unit: {
    parent: "active_site",
    units: [
      { name: " Packing ", unit_type: "area" },
      { name: "Oven\u202e", unit_type: "department" },
    ],
  },
  why: "Give work a location",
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
  it("exposes and parses typed unit creation only in the workspace", () => {
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("unit");
    expect(schema.properties.type.enum).toContain("unit.create");
    const raw = { message: "Review the areas", record_proposal: unit };
    expect(
      parseCoachEnvelope(raw, { workspaceDrafts: true }).record_proposal,
    ).toMatchObject({
      type: "unit.create",
      unit: {
        parent: "active_site",
        units: [
          { name: "Packing", unit_type: "area" },
          { name: "Oven", unit_type: "department" },
        ],
      },
    });
    expect(parseCoachEnvelope(raw)).not.toHaveProperty("record_proposal");
  });

  it("rejects overlarge batches, duplicate names, invented types and location authority", () => {
    const trial = (units: unknown) =>
      parseWorkspaceRecordProposal({ ...unit, unit: { ...unit.unit, units } });
    expect(trial([])).toBeUndefined();
    expect(
      trial(
        Array.from({ length: 5 }, (_, i) => ({
          name: `A${i}`,
          unit_type: "area",
        })),
      ),
    ).toBeDefined();
    expect(
      trial(
        Array.from({ length: 6 }, (_, i) => ({
          name: `A${i}`,
          unit_type: "area",
        })),
      ),
    ).toBeUndefined();
    expect(
      trial([...unit.unit.units, { name: "packing", unit_type: "team" }]),
    ).toBeUndefined();
    for (const unit_type of [
      "site",
      "plant",
      "facility",
      "factory",
      "location",
      "warehouse",
    ]) {
      expect(trial([{ name: "Oven", unit_type }])).toBeUndefined();
    }
    expect(
      trial([{ name: "o".repeat(81), unit_type: "area" }]),
    ).toBeUndefined();
    expect(trial([{ name: id, unit_type: "area" }])).toBeUndefined();
    expect(
      trial([{ name: "Oven", unit_type: "area", code: "oven" }]),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...unit,
        unit: { ...unit.unit, parent: id },
      }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({ ...unit, action: action.action }),
    ).toBeUndefined();
  });

  it("grounds unit questions without model-provided options or labels", () => {
    const card = parseWorkspaceQuestionCard({
      questions: [
        { ...question, field_key: "unit_name", allow_custom: true },
        { ...question, id: "q2", field_key: "unit_type", options: [] },
      ],
    });
    const result = groundWorkspaceQuestionCard(card, undefined);
    expect(result.card?.questions[0]).toMatchObject({
      field_key: "unit_name",
      options: [],
      allow_custom: true,
    });
    expect(result.card?.questions[1]).toMatchObject({
      field_key: "unit_type",
      allow_custom: false,
      options: [
        { label: "Department", value: "department" },
        { label: "Area", value: "area" },
        { label: "Team", value: "team" },
        { label: "Line", value: "line" },
        { label: "Function", value: "function" },
      ],
    });
  });
});
