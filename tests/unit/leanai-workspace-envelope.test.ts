import { describe, expect, it } from "vitest";
import { groundWorkspaceQuestionCard } from "@/modules/leanai-context/workspace/form-grounding";
import { parseCoachEnvelope } from "@/platform/ai/coach-envelope";
import {
  COACH_ENVELOPE_JSON_SCHEMA,
  COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA,
} from "@/platform/ai/prompts/coach-explain";
import {
  WORKSPACE_FIVE_S_AUDIT_TYPES,
  WORKSPACE_CI_PROJECT_BENEFIT_TYPES,
  WORKSPACE_BENEFIT_LIFECYCLE_TYPES,
  emptyBenefitLifecycleProposal,
  emptyProjectCharterProposal,
  emptyProjectMetricProposal,
  emptyProjectMeasurementProposal,
  emptyTrainingParticipantProposal,
  isWorkspaceTrainingParticipantProposal,
  WORKSPACE_PROJECT_CHARTER_FIELDS,
  WORKSPACE_CI_PROJECT_BENEFIT_QUESTION_FIELDS,
  emptyCiProjectBenefitProposal,
  WORKSPACE_GEMBA_WALK_TYPES,
  WORKSPACE_GEMBA_WALK_QUESTION_FIELDS,
  WORKSPACE_FIVE_S_AUDIT_QUESTION_FIELDS,
  WORKSPACE_CASE_SUSTAIN_CLOSURE_TYPES,
  WORKSPACE_CASE_SUSTAIN_CLOSURE_QUESTION_FIELDS,
  WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_TYPES,
  WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_QUESTION_FIELDS,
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

  it("exposes all three hypothesis test payloads without changing older signed proposals", () => {
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    const testTypes = [
      ["create", "hypothesis_test_create"],
      ["complete", "hypothesis_test_complete"],
      ["cancel", "hypothesis_test_cancel"],
    ] as const;
    for (const [operation, key] of testTypes) {
      expect(schema.properties.type.enum).toContain(
        "problem_solving." + operation + "_hypothesis_test",
      );
      expect(schema.required).toContain(key);
      expect(schema.properties[key].anyOf[0]).toEqual({ type: "null" });
      expect(schema.properties[key].anyOf[1].additionalProperties).toBe(false);
    }
    for (const legacy of [proposal, action, unit]) {
      expect(
        parseWorkspaceRecordProposal({
          ...legacy,
          hypothesis_test_create: null,
          hypothesis_test_complete: null,
          hypothesis_test_cancel: null,
        }),
      ).toEqual(parseWorkspaceRecordProposal(legacy));
      for (const [, key] of testTypes)
        expect(
          parseWorkspaceRecordProposal({ ...legacy, [key]: {} }),
        ).toBeUndefined();
    }
  });

  it("exposes all six decision payloads and keeps earlier canonical token shapes", () => {
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    const keys = [
      "cause_verify",
      "cause_reject",
      "current_condition_verify",
      "countermeasure_select",
      "countermeasure_reject",
      "countermeasure_cause_links",
    ] as const;
    for (const type of WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_TYPES)
      expect(schema.properties.type.enum).toContain(type);
    for (const key of keys) {
      expect(schema.required).toContain(key);
      expect(schema.properties[key].anyOf[0]).toEqual({ type: "null" });
      expect(schema.properties[key].anyOf[1].additionalProperties).toBe(false);
    }
    for (const legacy of [proposal, action, unit]) {
      expect(
        parseWorkspaceRecordProposal({
          ...legacy,
          ...Object.fromEntries(keys.map((k) => [k, null])),
        }),
      ).toEqual(parseWorkspaceRecordProposal(legacy));
      for (const key of keys)
        expect(
          parseWorkspaceRecordProposal({ ...legacy, [key]: {} }),
        ).toBeUndefined();
    }
    for (const field of WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_QUESTION_FIELDS) {
      const long = "x".repeat(140);
      expect(
        parseWorkspaceQuestionCard({
          questions: [
            {
              ...question,
              field_key: field,
              options: [{ label: long, value: long }],
            },
          ],
        })?.questions[0]?.options,
      ).toEqual([{ label: long, value: long }]);
    }
  });

  it("exposes all five case sustain and closure payloads and keeps earlier canonical token shapes", () => {
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    const keys = [
      "problem_statement_update",
      "target_condition_update",
      "sustain_plan_upsert",
      "lessons_learned_create",
      "case_close",
    ] as const;
    for (const type of WORKSPACE_CASE_SUSTAIN_CLOSURE_TYPES)
      expect(schema.properties.type.enum).toContain(type);
    for (const key of keys) {
      expect(schema.required).toContain(key);
      expect(schema.properties[key].anyOf[0]).toEqual({ type: "null" });
      expect(schema.properties[key].anyOf[1].additionalProperties).toBe(false);
    }
    for (const legacy of [proposal, action, unit]) {
      expect(
        parseWorkspaceRecordProposal({
          ...legacy,
          ...Object.fromEntries(keys.map((k) => [k, null])),
        }),
      ).toEqual(parseWorkspaceRecordProposal(legacy));
      for (const key of keys)
        expect(
          parseWorkspaceRecordProposal({ ...legacy, [key]: {} }),
        ).toBeUndefined();
    }
    for (const field of WORKSPACE_CASE_SUSTAIN_CLOSURE_QUESTION_FIELDS) {
      const long = "x".repeat(140);
      expect(
        parseWorkspaceQuestionCard({
          questions: [
            {
              ...question,
              field_key: field,
              options: [{ label: long, value: long }],
            },
          ],
        })?.questions[0]?.options,
      ).toEqual([{ label: long, value: long }]);
    }
  });

  it("exposes all five 5S audit payloads and keeps earlier canonical token shapes", () => {
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    const keys = [
      "five_s_audit_start",
      "five_s_answer_upsert",
      "five_s_finding_create",
      "five_s_action_create",
      "five_s_audit_complete",
    ] as const;
    for (const type of WORKSPACE_FIVE_S_AUDIT_TYPES)
      expect(schema.properties.type.enum).toContain(type);
    for (const key of keys) {
      expect(schema.required).toContain(key);
      expect(schema.properties[key].anyOf[0]).toEqual({ type: "null" });
      expect(schema.properties[key].anyOf[1].additionalProperties).toBe(false);
    }
    const legacyStart = {
      type: "five_s_audit.start",
      suggestion: null,
      action: null,
      unit: null,
      setup: {
        name: "5S starter",
        names: null,
        areas: ["Packing"],
        review_target_days: null,
        threshold_percent: null,
        email: null,
        display_name: null,
        access: null,
        pack: null,
      },
      why: "Start the approved activity",
    };
    expect(parseWorkspaceRecordProposal(legacyStart)?.type).toBe(
      "five_s_audit.start",
    );
    for (const legacy of [proposal, action, unit, legacyStart]) {
      expect(
        parseWorkspaceRecordProposal({
          ...legacy,
          ...Object.fromEntries(keys.map((k) => [k, null])),
        }),
      ).toEqual(parseWorkspaceRecordProposal(legacy));
      for (const key of keys)
        expect(
          parseWorkspaceRecordProposal({ ...legacy, [key]: {} }),
        ).toBeUndefined();
    }
    for (const field of WORKSPACE_FIVE_S_AUDIT_QUESTION_FIELDS) {
      const long = "x".repeat(140);
      expect(
        parseWorkspaceQuestionCard({
          questions: [
            {
              ...question,
              field_key: field,
              options: [{ label: long, value: long }],
            },
          ],
        })?.questions[0]?.options,
      ).toEqual([{ label: long, value: long }]);
    }
  });

  it("exposes all five Gemba walk payloads and keeps earlier canonical token shapes", () => {
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    const keys = [
      "gemba_walk_start",
      "gemba_answer_upsert",
      "gemba_observation_create",
      "gemba_action_create",
      "gemba_walk_complete",
    ] as const;
    for (const name of [
      "maturity_assessment_start",
      "maturity_answer_upsert",
      "maturity_note_upsert",
      "maturity_action_create",
      "maturity_self_complete",
      "maturity_formal_submit",
    ])
      expect(schema.required).toContain(name);
    for (const type of WORKSPACE_GEMBA_WALK_TYPES)
      expect(schema.properties.type.enum).toContain(type);
    for (const key of keys) {
      expect(schema.required).toContain(key);
      expect(schema.properties[key].anyOf[0]).toEqual({ type: "null" });
      expect(schema.properties[key].anyOf[1].additionalProperties).toBe(false);
    }
    const legacyStart = {
      type: "gemba_walk.start",
      suggestion: null,
      action: null,
      unit: null,
      setup: {
        name: "Gemba starter",
        names: null,
        areas: ["Packing"],
        review_target_days: null,
        threshold_percent: null,
        email: null,
        display_name: null,
        access: null,
        pack: null,
      },
      why: "Start the approved activity",
    };
    expect(parseWorkspaceRecordProposal(legacyStart)?.type).toBe(
      "gemba_walk.start",
    );
    for (const legacy of [proposal, action, unit, legacyStart]) {
      expect(
        parseWorkspaceRecordProposal({
          ...legacy,
          ...Object.fromEntries(keys.map((k) => [k, null])),
        }),
      ).toEqual(parseWorkspaceRecordProposal(legacy));
      for (const key of keys)
        expect(
          parseWorkspaceRecordProposal({ ...legacy, [key]: {} }),
        ).toBeUndefined();
    }
    const oldFiveS = {
      ...Object.fromEntries(
        Object.keys(schema.properties)
          .filter((k) => !keys.some((key) => key === k))
          .map((k) => [k, null]),
      ),
      type: "five_s.complete_five_s_audit",
      five_s_audit_complete: { target: "Packing" },
      why: "Complete the approved audit",
    };
    const oldCanonical = parseWorkspaceRecordProposal(oldFiveS);
    expect(oldCanonical?.type).toBe("five_s.complete_five_s_audit");
    expect(
      parseWorkspaceRecordProposal({
        ...oldFiveS,
        ...Object.fromEntries(keys.map((k) => [k, null])),
      }),
    ).toEqual(oldCanonical);
    expect(
      parseWorkspaceRecordProposal({
        ...oldFiveS,
        gemba_walk_complete: { target: "Packing", summary: null },
      }),
    ).toBeUndefined();
    for (const field of WORKSPACE_GEMBA_WALK_QUESTION_FIELDS) {
      const long = "x".repeat(140);
      expect(
        parseWorkspaceQuestionCard({
          questions: [
            {
              ...question,
              field_key: field,
              options: [{ label: long, value: long }],
            },
          ],
        })?.questions[0]?.options,
      ).toEqual([{ label: long, value: long }]);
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

  it("preserves empty setup questions for server-side grounding", () => {
    const card = parseWorkspaceQuestionCard({
      questions: [
        {
          ...question,
          field_key: "setup_areas",
          options: [],
          allow_custom: false,
        },
        {
          ...question,
          id: "q2",
          field_key: "setup_threshold",
          options: [],
          allow_custom: false,
        },
      ],
    });
    const result = groundWorkspaceQuestionCard(card, undefined, ["Packing"]);
    expect(result.card?.questions).toMatchObject([
      {
        field_key: "setup_areas",
        options: [
          { label: "All areas at this site", value: "all_site_areas" },
          { label: "Packing", value: "Packing" },
        ],
        allow_custom: false,
      },
      { field_key: "setup_threshold", options: [], allow_custom: true },
    ]);
  });
});

describe("typed setup proposals", () => {
  const emptySetup = {
    names: null,
    name: null,
    review_target_days: null,
    threshold_percent: null,
    areas: null,
  };
  const envelope = (type: string, setup: Record<string, unknown>) => ({
    type,
    suggestion: null,
    action: null,
    unit: null,
    setup: { ...emptySetup, ...setup },
    why: "Prepare a starter",
  });

  it.each([
    ["suggestion_categories.create", { names: ["Safety", "Quality"] }],
    [
      "suggestion_programme.publish",
      { name: "Improvement ideas", review_target_days: 15 },
    ],
    [
      "five_s_quick_start.publish",
      { areas: "all_site_areas", threshold_percent: 80.25 },
    ],
    ["gemba_quick_start.publish", { areas: ["Packing", "Oven"] }],
    ["gemba_quick_start.publish", {}],
  ] as const)(
    "round-trips %s through the strict workspace envelope parser",
    (type, setup) => {
      const input = envelope(type, setup);
      const schema =
        COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal
          .anyOf[1];
      expect(schema.required).toContain("setup");
      expect(schema.properties.type.enum).toContain(type);
      expect(
        parseCoachEnvelope(
          { message: "Review starter", record_proposal: input },
          { workspaceDrafts: true },
        ).record_proposal,
      ).toEqual(input);
    },
  );

  it.each([
    ["suggestion_categories.create", { names: ["Cost", "ＣＯＳＴ"] }],
    ["suggestion_categories.create", { names: ["<Cost>"] }],
    ["suggestion_categories.create", { names: ["Cost", id] }],
    ["suggestion_categories.create", { names: ["a", "b", "c", "d", "e", "f"] }],
    ["suggestion_categories.create", { names: ["x".repeat(121)] }],
    ["suggestion_categories.create", { names: ["Cost"], name: "Unexpected" }],
    ["suggestion_programme.publish", { name: "Ideas", review_target_days: 0 }],
    [
      "suggestion_programme.publish",
      { name: "Ideas", review_target_days: 366 },
    ],
    [
      "suggestion_programme.publish",
      { name: "Ideas", review_target_days: 1.5 },
    ],
    [
      "suggestion_programme.publish",
      { name: "Ideas", programme_version_id: id },
    ],
    [
      "five_s_quick_start.publish",
      { areas: ["Packing"], threshold_percent: 90.123 },
    ],
    ["five_s_quick_start.publish", { threshold_percent: 101 }],
    ["five_s_quick_start.publish", { areas: [] }],
    [
      "five_s_quick_start.publish",
      { areas: Array.from({ length: 21 }, (_, i) => String(i)) },
    ],
    ["gemba_quick_start.publish", { threshold_percent: 80 }],
  ] as const)("rejects invalid %s fields", (type, setup) => {
    expect(parseWorkspaceRecordProposal(envelope(type, setup))).toBeUndefined();
  });

  it.each([
    [
      "people_invitation.send",
      { email: "  Person@EXAMPLE.TEST ", access: "operator" },
    ],
    ["maturity_quick_start.publish", {}],
    ["skills_quick_start.draft", { pack: "leh-food-production-skills" }],
    [
      "training_quick_start.publish",
      { pack: "leh-manufacturing-training-starter" },
    ],
  ] as const)("parses Step 6B %s", (type, fields) => {
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.properties.type.enum).toContain(type);
    expect(schema.properties.setup.anyOf[1].required).toEqual(
      expect.arrayContaining(["email", "display_name", "access", "pack"]),
    );
    const parsed = parseWorkspaceRecordProposal(envelope(type, fields));
    expect(parsed?.type).toBe(type);
    if (type === "people_invitation.send")
      expect(parsed?.setup).toMatchObject({
        email: "person@example.test",
        access: "operator",
        display_name: null,
      });
  });

  it.each([
    ["people_invitation.send", { email: "a@example", access: "operator" }],
    ["people_invitation.send", { email: "a@example.test", access: "<role>" }],
    [
      "people_invitation.send",
      { email: "a@example.test", access: "operator", role_id: id },
    ],
    [
      "people_invitation.send",
      { email: "a@example.test", access: "operator", display_name: id },
    ],
    ["maturity_quick_start.publish", { pack: "unexpected" }],
    ["skills_quick_start.draft", { pack: "unknown" }],
    ["training_quick_start.publish", { pack: "leh-food-production-skills" }],
    ["suggestion_categories.create", { names: ["Safety"], access: "operator" }],
  ] as const)("rejects invalid Step 6B keys for %s", (type, fields) => {
    expect(
      parseWorkspaceRecordProposal(envelope(type, fields)),
    ).toBeUndefined();
  });

  it.each(["dmaic", "pdca", "kaizen-event", "basic-improvement"])(
    "accepts canonical methodology %s only",
    (key) => {
      const proposal = envelope("ci_methodology_starter.publish", {
        name: key,
      });
      expect(parseWorkspaceRecordProposal(proposal)).toMatchObject({
        type: "ci_methodology_starter.publish",
        setup: { name: key },
      });
      expect(
        parseWorkspaceRecordProposal(
          envelope("ci_methodology_starter.publish", {
            name: key,
            threshold_percent: 80,
          }),
        ),
      ).toBeUndefined();
      expect(
        parseWorkspaceRecordProposal(
          envelope("ci_methodology_starter.publish", {
            name: key,
            pack: "invalid",
          }),
        ),
      ).toBeUndefined();
      expect(
        parseWorkspaceRecordProposal(
          envelope("ci_methodology_starter.publish", {
            name: key.toUpperCase(),
          }),
        ),
      ).toBeUndefined();
      expect(
        COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1]
          .properties.type.enum,
      ).toContain("ci_methodology_starter.publish");
    },
  );

  it("normalises new null keys out of existing signed setup proposals", () => {
    const legacy = envelope("suggestion_categories.create", {
      names: ["Safety"],
    });
    const expanded = {
      ...legacy,
      setup: {
        ...legacy.setup,
        email: null,
        display_name: null,
        access: null,
        pack: null,
      },
    };
    expect(JSON.stringify(parseWorkspaceRecordProposal(expanded))).toBe(
      JSON.stringify(parseWorkspaceRecordProposal(legacy)),
    );
  });

  it("rejects mixed payloads and preserves legacy null or omitted setup fields", () => {
    const input = envelope("suggestion_categories.create", {
      names: ["Safety"],
    });
    expect(
      parseWorkspaceRecordProposal({ ...input, action: action.action }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({ ...input, setup: null }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({ ...action, setup: input.setup }),
    ).toBeUndefined();
    for (const legacy of [proposal, action, unit]) {
      expect(parseWorkspaceRecordProposal({ ...legacy, setup: null })).toEqual(
        parseWorkspaceRecordProposal(legacy),
      );
    }
  });
});

describe("Step 8 draft envelopes", () => {
  const base = {
    suggestion: null,
    action: null,
    unit: null,
    setup: null,
    why: "Improve flow",
  };
  const ps = {
    ...base,
    type: "problem_solving_case.create",
    project: null,
    problem_solving_case: {
      title: "Defective seals",
      organisation_unit_id: id,
      owner_membership_id: null,
      problem_statement: "Seal failure",
      priority: "medium",
      severity: "major",
      method_version_id: null,
    },
  };
  const pr = {
    ...base,
    type: "project.create",
    problem_solving_case: null,
    project: {
      title: "Reduce defects",
      unit_id: null,
      owner_membership_id: id,
      problem_statement: null,
      objective: "Improve quality",
      expected_impact_summary: null,
      priority: "normal",
      methodology_version_id: null,
    },
  };
  it("parses drafts and retains legacy proposal token shapes", () => {
    expect(parseWorkspaceRecordProposal(ps)).toEqual(ps);
    expect(parseWorkspaceRecordProposal(pr)).toEqual(pr);
    expect(
      parseWorkspaceRecordProposal({
        ...proposal,
        problem_solving_case: null,
        project: null,
      }),
    ).toEqual(parseWorkspaceRecordProposal(proposal));
  });
  it("rejects incorrect keys, foreign payloads, enums and non-plain text", () => {
    expect(
      parseWorkspaceRecordProposal({ ...ps, extra: true }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({ ...ps, project: pr.project }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...ps,
        problem_solving_case: {
          ...ps.problem_solving_case,
          priority: "normal",
        },
      }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...ps,
        problem_solving_case: { ...ps.problem_solving_case, title: "<bad>" },
      }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...pr,
        project: { ...pr.project, unit_id: "invented" },
      }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...pr,
        project: { ...pr.project, objective: "x".repeat(501) },
      }),
    ).toBeUndefined();
  });
  it("grounds every new field with live labels and forbids custom IDs", () => {
    const options = {
      problemSolving: {
        canCreate: true as const,
        units: [{ id, name: "Site" }],
        owners: [{ membershipId: id, displayName: "Me" }],
        methods: [{ methodVersionId: id, name: "A3", versionNumber: 1 }],
        priorities: ["medium" as const],
        severities: ["major" as const],
      },
      projects: {
        canCreate: true as const,
        units: [{ id, name: "Site" }],
        owners: [{ membershipId: id, displayName: "Me" }],
        methodologies: [{ methodologyVersionId: id, label: "DMAIC v1" }],
        priorities: ["normal" as const],
      },
    };
    const fields = [
      "problem_solving_unit_id",
      "problem_solving_owner_membership_id",
      "problem_solving_method_version_id",
      "problem_solving_priority",
      "problem_solving_severity",
      "project_unit_id",
      "project_owner_membership_id",
      "project_methodology_version_id",
      "project_priority",
    ] as const;
    for (const field of fields) {
      const question = {
        id: "q",
        prompt: "Choose",
        field_key: field,
        options: [{ label: "Fake", value: "fabricated" }],
        allow_custom: true,
      };
      const grounded = groundWorkspaceQuestionCard(
        { questions: [question] },
        options,
      );
      expect(grounded.card?.questions[0]?.allow_custom).toBe(false);
      expect(grounded.card?.questions[0]?.options).not.toContainEqual({
        label: "Fake",
        value: "fabricated",
      });
      expect(
        groundWorkspaceQuestionCard({ questions: [question] }, {}).card,
      ).toBeUndefined();
    }
  });
});

describe("Step 44 training participant removal envelope", () => {
  it.each([
    "training.add_session_participant",
    "training.remove_session_participant",
  ] as const)("parses %s with the original strict payload", (type) => {
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.properties.type.enum).toContain(type);
    const empty = emptyTrainingParticipantProposal(type)!;
    expect(empty.type).toBe(type);
    expect(isWorkspaceTrainingParticipantProposal(empty)).toBe(true);
    const parsed = parseWorkspaceRecordProposal({
      ...empty,
      training_participant: {
        session: "Fire safety refresher",
        person: "Sam Jones",
      },
    });
    expect(parsed).toMatchObject({
      type,
      training_participant: {
        session: "Fire safety refresher",
        person: "Sam Jones",
      },
    });
    for (const payload of [
      { session: "Fire safety" },
      { session: id, person: "Sam Jones" },
      { session: "Fire safety", person: "<b>Sam</b>" },
      { session: "Fire safety", person: "Sam Jones", extra: "x" },
    ])
      expect(
        parseWorkspaceRecordProposal({
          ...empty,
          training_participant: payload,
        }),
      ).toBeUndefined();
  });
});
describe("CI Project team and phase envelope", () => {
  it("exposes strict fields and keeps old proposal shapes", () => {
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    const keys = [
      "project_team_member_assign",
      "project_phase_complete",
      "project_lifecycle",
      "benefit_lifecycle",
      "project_charter",
      "project_metric",
      "project_measurement",
      "training_participant",
    ] as const;
    for (const type of WORKSPACE_CI_PROJECT_BENEFIT_TYPES) {
      expect(schema.properties.type.enum).toContain(type);
      expect(emptyCiProjectBenefitProposal(type)?.type).toBe(type);
    }
    for (const type of WORKSPACE_BENEFIT_LIFECYCLE_TYPES) {
      expect(schema.properties.type.enum).toContain(type);
      expect(emptyBenefitLifecycleProposal(type)?.type).toBe(type);
    }
    for (const key of keys) {
      expect(schema.required).toContain(key);
      expect(schema.properties[key].anyOf[0]).toEqual({ type: "null" });
      expect(schema.properties[key].anyOf[1].additionalProperties).toBe(false);
      expect(
        parseWorkspaceRecordProposal({ ...proposal, [key]: null }),
      ).toEqual(parseWorkspaceRecordProposal(proposal));
      expect(
        parseWorkspaceRecordProposal({ ...proposal, [key]: {} }),
      ).toBeUndefined();
    }
    for (const field of WORKSPACE_CI_PROJECT_BENEFIT_QUESTION_FIELDS) {
      const long = "x".repeat(160);
      expect(
        parseWorkspaceQuestionCard({
          questions: [
            {
              ...question,
              field_key: field,
              options: [{ label: long, value: long }],
            },
          ],
        })?.questions[0]?.options,
      ).toEqual([{ label: long, value: long }]);
    }
  });
  it("accepts a single metric payload and keeps decimal and user text intact", () => {
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.properties.type.enum).toContain("project.add_metric");
    expect(schema.properties.project_metric.anyOf[1].required).toEqual([
      "target",
      "name",
      "unit",
      "baseline",
      "target_value",
    ]);
    const base = emptyProjectMetricProposal("project.add_metric");
    expect(base?.type).toBe("project.add_metric");
    const metric = {
      target: "PROJ-2026-0007",
      name: "Check yield; ready? thanks",
      unit: "parts  per shift",
      baseline: "-4.50",
      target_value: "12",
    };
    const parse = (overrides: Record<string, unknown>, extras = {}) =>
      parseWorkspaceRecordProposal({
        ...base,
        project_metric: { ...metric, ...overrides },
        ...extras,
      });
    expect(parse({})).toMatchObject({
      type: "project.add_metric",
      project_metric: metric,
    });
    expect(
      parse({ unit: null, baseline: null, target_value: null }),
    ).toMatchObject({
      project_metric: { unit: null, baseline: null, target_value: null },
    });
    // Decimal strings are kept verbatim for the planner to validate. A number
    // instead of user-provided text does not satisfy the structured schema.
    expect(parse({ baseline: "1,000" })).toMatchObject({
      project_metric: { baseline: "1,000" },
    });
    expect(parse({ baseline: 1000 })).toBeUndefined();
    expect(parse({ target: id })).toBeUndefined();
    expect(parse({ target: "Guard retrofit", extra: "field" })).toBeUndefined();
    expect(parse({ unit: "x".repeat(36001) })).toBeUndefined();
    expect(
      parse(
        {},
        {
          project_charter: {
            field: "objective",
            target: metric.target,
            value: "New",
          },
        },
      ),
    ).toBeUndefined();
    const old = emptyProjectCharterProposal("project.edit_charter");
    expect(old).toBeDefined();
    const legacy: Record<string, unknown> = { ...old };
    delete legacy.project_metric;
    expect(parseWorkspaceRecordProposal(legacy)).toEqual(legacy);
  });

  it("accepts exactly one measurement proposal and preserves explicit decimal text", () => {
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.properties.type.enum).toContain("project.record_measurement");
    expect(schema.properties.project_measurement.anyOf[1].required).toEqual([
      "target",
      "measure",
      "value",
      "measured_on",
    ]);
    const base = emptyProjectMeasurementProposal("project.record_measurement");
    expect(base?.type).toBe("project.record_measurement");
    const payload = {
      target: "PROJ-2026-0007",
      measure: "Yield per shift",
      value: "-4.50",
      measured_on: "30/12/2026",
    };
    const parse = (overrides: Record<string, unknown>, extras = {}) =>
      parseWorkspaceRecordProposal({
        ...base,
        project_measurement: { ...payload, ...overrides },
        ...extras,
      });
    expect(parse({})).toMatchObject({
      type: "project.record_measurement",
      project_measurement: payload,
    });
    expect(parse({ value: null, measured_on: null })).toMatchObject({
      project_measurement: { value: null, measured_on: null },
    });
    expect(parse({ value: 4.5 })).toBeUndefined();
    expect(parse({ value: "1,000" })).toMatchObject({
      project_measurement: { value: "1,000" },
    });
    expect(parse({ target: id })).toBeUndefined();
    expect(parse({ measure: id })).toBeUndefined();
    expect(parse({ note: "No notes" })).toBeUndefined();
    expect(
      parse(
        {},
        {
          project_metric: {
            target: payload.target,
            name: "Yield",
            unit: null,
            baseline: null,
            target_value: null,
          },
        },
      ),
    ).toBeUndefined();
    const legacy: Record<string, unknown> = {
      ...emptyProjectMetricProposal("project.add_metric"),
    };
    delete legacy.project_measurement;
    expect(parseWorkspaceRecordProposal(legacy)).toEqual(legacy);
  });

  it("keeps all eleven server-supplied charter field options", () => {
    const options = WORKSPACE_PROJECT_CHARTER_FIELDS.map((field) => ({
      label: field.replaceAll("_", " "),
      value: field,
    }));
    expect(
      parseWorkspaceQuestionCard({
        questions: [
          {
            id: "charter",
            prompt: "Which charter field should I change?",
            field_key: "project_charter_field",
            options,
            allow_custom: true,
          },
        ],
      })?.questions[0]?.options,
    ).toEqual(options);
  });
  it.each(WORKSPACE_PROJECT_CHARTER_FIELDS)(
    "accepts only one charter field and preserves exact value: %s",
    (field) => {
      const base = emptyProjectCharterProposal("project.edit_charter");
      const schema =
        COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal
          .anyOf[1];
      expect(schema.properties.type.enum).toContain("project.edit_charter");
      expect(
        schema.properties.project_charter.anyOf[1].properties.field.anyOf[1]
          .enum,
      ).toContain(field);
      const value =
        field === "priority" ? "high" : "Keep  this: to - Thanks?\nSecond line";
      const parse = (payload: Record<string, unknown>, extras = {}) =>
        parseWorkspaceRecordProposal({
          ...base,
          project_charter: {
            field,
            target: "PROJ-2026-0007",
            value,
            ...payload,
          },
          ...extras,
        });
      expect(parse({})).toMatchObject({
        type: "project.edit_charter",
        project_charter: { field, target: "PROJ-2026-0007", value },
      });
      expect(parse({ field: "methodology" })).toBeUndefined();
      expect(parse({ target: id })).toBeUndefined();
      expect(parse({ extra_field: "objective" })).toBeUndefined();
      expect(parse({ value: "x".repeat(8001) })).toBeUndefined();
      expect(
        parse(
          {},
          { benefit_lifecycle: { action: "cancel", target: "BEN-2026-0007" } },
        ),
      ).toBeUndefined();
    },
  );
  it.each(["return_to_draft", "withdraw", "cancel"] as const)(
    "parses only the matching Benefit lifecycle action and safe target: %s",
    (action) => {
      const type = "benefit." + action;
      const proposal = emptyBenefitLifecycleProposal(type);
      const schema =
        COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal
          .anyOf[1];
      expect(
        schema.properties.benefit_lifecycle.anyOf[1].properties.action.anyOf[1]
          .enum,
      ).toContain(action);
      const parse = (payload: Record<string, unknown>, extra = {}) =>
        parseWorkspaceRecordProposal({
          ...proposal,
          benefit_lifecycle: { action, target: "BEN-2026-0007", ...payload },
          ...extra,
        });
      expect(parse({})).toMatchObject({
        type,
        benefit_lifecycle: { action, target: "BEN-2026-0007" },
      });
      expect(parse({ action: "submit_forecast" })).toBeUndefined();
      expect(parse({ target: id })).toBeUndefined();
      expect(parse({ reason: "duplicate" })).toBeUndefined();
      expect(
        parse(
          {},
          { project_lifecycle: { action: "cancel", target: "PROJ-2026-0007" } },
        ),
      ).toBeUndefined();
    },
  );
  it("rejects arbitrary roles, unknown fields, mixed writes and UUID identities", () => {
    const team = emptyCiProjectBenefitProposal("project.assign_team_member");
    const phase = emptyCiProjectBenefitProposal("project.complete_phase");
    const assign = (d: Record<string, unknown>) =>
      parseWorkspaceRecordProposal({
        ...team,
        project_team_member_assign: {
          target: "CI-42",
          person: "Jane Smith",
          role: "member",
          ...d,
        },
      });
    expect(assign({})).toMatchObject({
      type: "project.assign_team_member",
      project_team_member_assign: {
        target: "CI-42",
        person: "Jane Smith",
        role: "member",
      },
    });
    expect(assign({ role: "administrator" })).toBeUndefined();
    expect(assign({ extra: "owner" })).toBeUndefined();
    expect(assign({ person: id })).toBeUndefined();
    expect(assign({ target: "" })).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...team,
        project_phase_complete: { target: "CI-42", phase: "Define" },
      }),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        ...phase,
        project_phase_complete: { target: "CI-42", phase: "Define" },
      }),
    ).toMatchObject({ type: "project.complete_phase" });
  });
});
