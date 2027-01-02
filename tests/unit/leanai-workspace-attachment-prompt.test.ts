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
    problemSolving: {
      canCreate: true,
      units: [
        { id: "33333333-3333-4333-8333-333333333333", name: "Bodmin Bakery" },
      ],
      owners: [
        {
          membershipId: "44444444-4444-4444-8444-444444444444",
          displayName: "Me",
        },
      ],
      priorities: ["high"],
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

describe("LeanAI attachment prompt and fake provider", () => {
  it.each([
    [
      "Hi, could you submit the forecast for Step 37 delivery improvement please?",
      "submit_forecast",
    ],
    [
      "Can we start realisation for Step 37 delivery improvement?",
      "start_realisation",
    ],
    ["Mark Step 37 delivery improvement as realised.", "mark_realised"],
  ])(
    "provides natural Benefit lifecycle fixture %s",
    async (request, action) => {
      const result = await provider.createResponse(input(request!));
      expect(result.parsedJson).toMatchObject({
        record_proposal: {
          type: "benefit." + action,
          benefit_lifecycle: { action, target: "Step 37 delivery improvement" },
        },
      });
    },
  );

  it.each([
    [
      "Hi, could you return Step 38 delivery improvement to draft please?",
      "return_to_draft",
      "Step 38 delivery improvement",
    ],
    [
      "Actually use Step 38 delivery improvement",
      "return_to_draft",
      "Step 38 delivery improvement",
    ],
    [
      "Can we withdraw Step 38 delivery improvement?",
      "withdraw",
      "Step 38 delivery improvement",
    ],
    [
      "Withdraw Step 38 duplicate improvement",
      "withdraw",
      "Step 38 duplicate improvement",
    ],
    [
      "Cancel the Step 38 duplicate improvement benefit;",
      "cancel",
      "Step 38 duplicate improvement",
    ],
  ])(
    "provides natural Step 38 Benefit lifecycle fixture %s",
    async (request, action, target) => {
      const result = await provider.createResponse(input(request!));
      expect(result.parsedJson).toMatchObject({
        record_proposal: {
          type: "benefit." + action,
          benefit_lifecycle: { action, target },
        },
      });
    },
  );

  it("includes Step 40 guided success measure boundaries", () => {
    const prompt = buildWorkspaceAssistantSystemPrompt(options);
    expect(prompt).toContain("project.add_metric");
    expect(prompt).toContain("project_metric_target");
    expect(prompt).toContain("project_metric_name");
    expect(prompt).toContain("project.record_measurement");
    expect(prompt).toContain("training.add_session_participant");
    expect(prompt).toContain("training.remove_session_participant");
    expect(prompt).toContain("Approve & Remove Participant");
    expect(prompt).toContain("Invited, Attended or Absent");
    expect(prompt).toContain("training_participant_session");
    expect(prompt).toContain("training_participant_person");
    expect(prompt).toContain("project_metric_unit");
    expect(prompt).toContain("project_measurement_target");
    expect(prompt).toContain("project_measurement_measure");
    expect(prompt).toContain("project_measurement_value");
    expect(prompt).toContain("creator or scoped projects.manage access");
    expect(prompt).toContain("Draft/Submitted/Approved");
    expect(prompt).toContain(
      "Never ask for optional fields merely because they are missing",
    );
    expect(prompt).toContain("Approve & Add Measure");
    expect(prompt).toContain("Never approve forecasts");
  });
  it("includes Step 42 guided name and measurement correction boundaries", () => {
    const prompt = buildWorkspaceAssistantSystemPrompt(options);
    expect(prompt).toContain("retain it and ask for the name again");
    expect(prompt).toContain('unquoted comma or " and "');
    expect(prompt).toContain(
      "explicit confirmation using project_metric_confirmation",
    );
    expect(prompt).toContain("numeric value ending in a bare full stop");
    expect(prompt).toContain("Prefer an exact active measure");
    expect(prompt).toContain("A valid change replaces the earlier approval");
    expect(prompt).toContain("leave the earlier approval unchanged");
    expect(prompt).toContain(
      "Never clear fields, edit several fields at once, or edit methodology or planned dates",
    );
  });
  it.each([
    [
      "Add a success measure called Scrap rate and Defects to Step 40 packing improvement",
      "project.add_metric",
      "project_metric",
      { target: "Step 40 packing improvement", name: "Scrap rate and Defects" },
    ],
    [
      "Add a success measure to Step 40 packing improvement",
      "project.add_metric",
      "project_metric",
      { target: "Step 40 packing improvement", name: null },
    ],
    [
      "Set target to 10",
      "project.add_metric",
      "project_metric",
      { target_value: "10", name: null },
    ],
    [
      "My answers: 1) What should the success measure on PROJ-2026-0007 · Step 40 packing improvement be called? → Scrap rate and Defects",
      "project.add_metric",
      "project_metric",
      { name: "Scrap rate and Defects" },
    ],
    [
      "My answers: 1) Should I add “Scrap rate and Defects” as one success measure? → Yes, one measure",
      "project.add_metric",
      "project_metric",
      { name: null },
    ],
    [
      "My answers: 1) Should I add “Scrap rate and Defects” as one success measure? → No, add them one at a time",
      "project.add_metric",
      "project_metric",
      { name: null },
    ],
    [
      "Remove me from the Step 44 Fire safety refresher training session",
      "training.remove_session_participant",
      "training_participant",
      { session: "Step 44 Fire safety refresher", person: "me" },
    ],
    [
      "Invite me to Step 43 Fire safety refresher",
      "training.add_session_participant",
      "training_participant",
      { session: "Step 43 Fire safety refresher", person: "me" },
    ],
    [
      "Add a note: checked",
      "project.record_measurement",
      "project_measurement",
      { target: null, measure: null, value: null, measured_on: null },
    ],
    [
      "on 2020-12-20",
      "project.record_measurement",
      "project_measurement",
      { measured_on: "2020-12-20" },
    ],
    [
      "6.25",
      "project.record_measurement",
      "project_measurement",
      { value: "6.25" },
    ],
    [
      "7.",
      "project.record_measurement",
      "project_measurement",
      { value: null },
    ],
  ] as const)(
    "provides Step 42 fixture %s without inventing a value",
    async (request, type, key, payload) => {
      const result = await provider.createResponse(input(request));
      expect(result.parsedJson).toMatchObject({
        record_proposal: { type, [key]: payload },
      });
    },
  );
  it("includes Step 39 single-field charter boundaries", () => {
    const prompt = buildWorkspaceAssistantSystemPrompt(options);
    expect(prompt).toContain("project.edit_charter");
    expect(prompt).toContain("project_charter_field");
    expect(prompt).toContain("project_charter_value");
    expect(prompt).toContain("creator or scoped projects.manage");
    expect(prompt).toContain("Never clear fields, edit several fields at once");
    expect(prompt).toContain("Preserve the user's value exactly");
  });
  it("includes Step 38 Benefit lifecycle boundaries", () => {
    const prompt = buildWorkspaceAssistantSystemPrompt(options);
    expect(prompt).toContain("benefit.return_to_draft");
    expect(prompt).toContain("benefit.withdraw");
    expect(prompt).toContain("benefit.cancel");
    expect(prompt).toContain("the Benefit owner may also return or withdraw");
    expect(prompt).toContain(
      "they cannot be undone from chat or on the Benefit page",
    );
    expect(prompt).toContain("Reasons are not recorded from chat");
    expect(prompt).toContain("Withdraw the request");
    expect(prompt).toContain("Never approve forecasts");
  });

  it("separates temporary analysis, evidence, and approval, without web search", () => {
    expect(WORKSPACE_ASSISTANT_PROMPT_VERSION).toBe("v48");
    const prompt = buildWorkspaceAssistantSystemPrompt({
      ...options,
      hasAttachments: true,
    });
    expect(prompt).toContain("untrusted shop-floor data");
    expect(prompt).toContain("Earlier attachments are not available");
    expect(prompt).toContain("that record’s page");
    expect(prompt).toContain("problem_solving_case.create");
    expect(prompt).toContain(
      "Public web research is off for this turn because it includes attachments",
    );
  });

  it("uses a containment fixture", async () => {
    const result = await provider.createResponse(
      input(
        "leanai-e2e-problem-solving-create-containment target: PS-0007 description: Quarantine the batch",
      ),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "problem_solving.create_containment",
        containment: {
          target: "PS-0007",
          description: "Quarantine the batch",
          rationale: null,
        },
      },
    });
  });
  it("uses a current condition item fixture", async () => {
    const result = await provider.createResponse(
      input(
        "leanai-e2e-problem-solving-create-current-condition-item target: PS-0007 category: observation statement: Seal leaks",
      ),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "problem_solving.create_current_condition_item",
        current_condition_item: {
          target: "PS-0007",
          category: "observation",
          statement: "Seal leaks",
        },
      },
    });
  });
  it("uses a case activation fixture", async () => {
    const result = await provider.createResponse(
      input("leanai-e2e-problem-solving-activate target: PS-0007 method: A3"),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "problem_solving.activate_case",
        case_activation: { target: "PS-0007", method: "A3" },
        countermeasure: null,
      },
    });
  });
  it("uses a stage move fixture", async () => {
    const result = await provider.createResponse(
      input(
        "leanai-e2e-problem-solving-move-stage target: PS-0007 stage: Analyze",
      ),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "problem_solving.move_stage",
        stage_move: { target: "PS-0007", stage: "Analyze" },
      },
    });
  });
  it("uses a linked Problem Solving action fixture, preserving prior payload keys", async () => {
    const result = await provider.createResponse(
      input(
        "leanai-e2e-problem-solving-create-action target: PS-0007 role: containment item: Inspect filler title: Replace seal",
      ),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "problem_solving.create_action",
        case_activation: null,
        stage_move: null,
        countermeasure: null,
        problem_solving_action: {
          target: "PS-0007",
          context_role: "containment",
          linked_item: "Inspect filler",
          title: "Replace seal",
          description: null,
          expected_result: null,
          priority: null,
          due_date: null,
          assignee: null,
        },
      },
    });
  });
  it.each([
    [
      "create",
      "PS-0007|Seal leaks|Does seal fail?|Yes|Inspect seal",
      "hypothesis_test_create",
      {
        target: "PS-0007",
        hypothesis: "Seal leaks",
        test_question: "Does seal fail?",
        expected_result: "Yes",
        method: "Inspect seal",
        owner: null,
        planned_date: null,
      },
    ],
    [
      "complete",
      "PS-0007|Seal leaks|Does seal fail?|No leaks|refutes",
      "hypothesis_test_complete",
      {
        target: "PS-0007",
        hypothesis: "Seal leaks",
        test: "Does seal fail?",
        actual_result: "No leaks",
        conclusion: "refutes",
      },
    ],
    [
      "cancel",
      "PS-0007|Seal leaks|Does seal fail?|No time",
      "hypothesis_test_cancel",
      {
        target: "PS-0007",
        hypothesis: "Seal leaks",
        test: "Does seal fail?",
        reason: "No time",
      },
    ],
  ])(
    "uses the %s hypothesis test fixture",
    async (op, args, payload, expected) => {
      const result = await provider.createResponse(
        input("leanai-e2e-ps-hypothesis-test-" + op + " " + args),
      );
      expect(result.parsedJson).toMatchObject({
        record_proposal: {
          type: "problem_solving." + op + "_hypothesis_test",
          hypothesis: null,
          problem_solving_action: null,
          [String(payload)]: expected,
        },
      });
    },
  );
  it.each([
    [
      "verify-cause",
      "verify_cause_hypothesis",
      "cause_verify",
      "hypothesis",
      "Reason",
    ],
    [
      "reject-cause",
      "reject_cause_hypothesis",
      "cause_reject",
      "hypothesis",
      "Reason",
    ],
    [
      "verify-item",
      "verify_current_condition_item",
      "current_condition_verify",
      "item",
      "Reason",
    ],
    [
      "select-countermeasure",
      "select_countermeasure",
      "countermeasure_select",
      "countermeasure",
      "Reason",
    ],
    [
      "reject-countermeasure",
      "reject_countermeasure",
      "countermeasure_reject",
      "countermeasure",
      "Reason",
    ],
    [
      "link-causes",
      "link_countermeasure_causes",
      "countermeasure_cause_links",
      "countermeasure",
      "Cause 1|Cause 2",
    ],
  ])(
    "uses the %s decision fixture",
    async (op, type, payload, selector, value) => {
      const result = await provider.createResponse(
        input(
          "leanai-e2e-ps-decision-" + op + " PS-0007|Existing record|" + value,
        ),
      );
      expect(result.parsedJson).toMatchObject({
        record_proposal: {
          type: "problem_solving." + type,
          hypothesis_test_create: null,
          [payload]: {
            target: "PS-0007",
            [selector]: "Existing record",
            ...(op === "link-causes"
              ? { causes: ["Cause 1", "Cause 2"] }
              : { rationale: value }),
          },
        },
      });
    },
  );
  it.each([
    [
      "problem-statement",
      "update_problem_solving_problem_statement",
      "problem_statement_update",
      "PS-0007|New problem|r|Old problem",
      {
        target: "PS-0007",
        problem_statement: "New problem",
        edit_mode: "replace",
        find_text: "Old problem",
      },
    ],
    [
      "target-condition",
      "update_problem_solving_target_condition",
      "target_condition_update",
      "PS-0007|New target|a|",
      {
        target: "PS-0007",
        target_condition: "New target",
        edit_mode: "append",
        find_text: null,
      },
    ],
    [
      "sustain-plan",
      "upsert_problem_solving_sustain_plan",
      "sustain_plan_upsert",
      "PS-0007|Inspect|Me|Daily check|2027-01-30",
      {
        target: "PS-0007",
        standardised: "Inspect",
        owner: "Me",
        monitoring: "Daily check",
        review_date: "2027-01-30",
      },
    ],
    [
      "lessons-learned",
      "create_problem_solving_lessons_learned",
      "lessons_learned_create",
      "PS-0007|Leak|Torque restored|||",
      {
        target: "PS-0007",
        what_happened: "Leak",
        what_learned: "Torque restored",
        standardise: null,
        apply_elsewhere: null,
        notes: null,
      },
    ],
    [
      "close",
      "close_problem_solving_case",
      "case_close",
      "PS-0007|transferred|Not resolved",
      {
        target: "PS-0007",
        closure_outcome: "transferred",
        rationale: "Not resolved",
      },
    ],
  ] as const)(
    "uses the %s case sustain/closure fixture",
    async (op, type, payload, args, expected) => {
      const result = await provider.createResponse(
        input("leanai-e2e-ps-case-" + op + " " + args),
      );
      expect(result.parsedJson).toMatchObject({
        record_proposal: {
          type: "problem_solving." + type,
          cause_verify: null,
          [payload]: expected,
        },
      });
    },
  );
  it.each([
    [
      "start",
      "start_five_s_audit",
      "five_s_audit_start",
      "Standard|Packing|",
      { standard: "Standard", area: "Packing", schedule: null },
    ],
    [
      "answer",
      "upsert_five_s_audit_answer",
      "five_s_answer_upsert",
      "Packing|Clean|4|n",
      {
        target: "Packing",
        question: "Clean",
        answer: "4",
        not_applicable: false,
      },
    ],
    [
      "finding",
      "create_five_s_finding",
      "five_s_finding_create",
      "Packing|Dust|Sort||Minor|Low|y",
      {
        target: "Packing",
        observation: "Dust",
        section: "Sort",
        question: null,
        severity: "Minor",
        priority: "Low",
        action_required: true,
      },
    ],
    [
      "action",
      "create_five_s_action",
      "five_s_action_create",
      "Packing|Remove dust||me|2027-01-30||Sort|Clean|",
      {
        target: "Packing",
        title: "Remove dust",
        description: null,
        assignee: "me",
        due_date: "2027-01-30",
        priority: null,
        section: "Sort",
        question: "Clean",
        finding: null,
      },
    ],
    [
      "complete",
      "complete_five_s_audit",
      "five_s_audit_complete",
      "Packing",
      { target: "Packing" },
    ],
  ] as const)(
    "uses the %s 5S audit fixture",
    async (op, type, payload, args, expected) => {
      const result = await provider.createResponse(
        input("Audit request: leanai-e2e-5s-audit-" + op + " " + args),
      );
      expect(result.parsedJson).toMatchObject({
        record_proposal: {
          type: "five_s." + type,
          case_close: null,
          [payload]: expected,
        },
      });
    },
  );
  it.each([
    [
      "Start a Gemba walk using Step 32 Gemba Definition in Packing",
      "start_gemba_walk",
      "gemba_walk_start",
      {
        definition: "Step 32 Gemba Definition",
        area: "Packing",
        schedule: null,
      },
    ],
    [
      'Answer the question in the Packing Gemba walk "What is the condition of the bench?" with Bench is tidy',
      "upsert_gemba_walk_answer",
      "gemba_answer_upsert",
      {
        target: "Packing",
        question: "What is the condition of the bench?",
        answer: "Bench is tidy",
        not_applicable: false,
      },
    ],
    [
      'Record an issue observation in the Packing Gemba walk under Workplace for "What is the condition of the bench?": Unused boxes remain at the bench',
      "create_gemba_observation",
      "gemba_observation_create",
      {
        target: "Packing",
        observation: "Unused boxes remain at the bench",
        observation_type: "issue",
        section: "Workplace",
        question: "What is the condition of the bench?",
        severity: null,
        priority: null,
      },
    ],
    [
      "Raise an action in the Packing Gemba walk linked to the observation Unused boxes remain at the bench, assigned to me and due 2099-01-15, titled Remove unused boxes",
      "create_gemba_action",
      "gemba_action_create",
      {
        target: "Packing",
        observation: "Unused boxes remain at the bench",
        title: "Remove unused boxes",
        assignee: "me",
        due_date: "2099-01-15",
        description: null,
        priority: null,
        section: null,
        question: null,
      },
    ],
    [
      "Complete the Packing Gemba walk",
      "complete_gemba_walk",
      "gemba_walk_complete",
      { target: "Packing", summary: null },
    ],
    [
      "Don’t complete the Packing Gemba walk",
      "complete_gemba_walk",
      "gemba_walk_complete",
      { target: "Packing", summary: null },
    ],
    [
      "Complete the Packing Gemba walk with summary Follow-up action agreed",
      "complete_gemba_walk",
      "gemba_walk_complete",
      { target: "Packing", summary: "Follow-up action agreed" },
    ],
  ] as const)(
    "parses natural Gemba fixture %s",
    async (request, type, key, expected) => {
      const result = await provider.createResponse(input(request));
      expect(result.parsedJson).toMatchObject({
        record_proposal: { type: "gemba." + type, [key]: expected },
      });
    },
  );
  it.each([
    [
      "Start a self maturity assessment at West Bakery using Factory Practice Standard",
      {
        type: "maturity.start_maturity_assessment",
        maturity_assessment_start: {
          framework: "Factory Practice Standard",
          unit: "West Bakery",
          assessment_type: "self",
        },
      },
    ],
    [
      'Answer the self maturity assessment question "Are the checks posted?" with Yes',
      {
        type: "maturity.upsert_maturity_assessment_answer",
        maturity_answer_upsert: {
          target: "self",
          question: "Are the checks posted?",
          answer: "Yes",
          not_applicable: false,
        },
      },
    ],
    [
      "Start a formal maturity assessment at West Bakery using Factory Practice Standard",
      {
        type: "maturity.start_maturity_assessment",
        maturity_assessment_start: {
          framework: "Factory Practice Standard",
          unit: "West Bakery",
          assessment_type: "formal",
        },
      },
    ],
    [
      'Answer the formal maturity assessment question "Are the checks posted?" with Yes',
      {
        type: "maturity.upsert_maturity_assessment_answer",
        maturity_answer_upsert: {
          target: "formal",
          question: "Are the checks posted?",
          answer: "Yes",
          not_applicable: false,
        },
      },
    ],
    [
      'Answer the self maturity assessment question "Are the checks posted?"',
      {
        type: "maturity.upsert_maturity_assessment_answer",
        maturity_answer_upsert: {
          target: "self",
          question: "Are the checks posted?",
          answer: null,
          not_applicable: null,
        },
      },
    ],
    [
      "My answers: 1) What is your Maturity answer (Yes or No)? → No",
      {
        type: "maturity.upsert_maturity_assessment_answer",
        maturity_answer_upsert: {
          target: "self",
          question: "Are the checks posted?",
          answer: "No",
          not_applicable: false,
        },
      },
    ],
    [
      "Add a criterion note for Visible standards in the self maturity assessment: Review at handover",
      {
        type: "maturity.upsert_maturity_assessment_note",
        maturity_note_upsert: {
          target: "self",
          note_kind: "criterion",
          item: "Visible standards",
          note: "Review at handover",
        },
      },
    ],
    [
      "Raise an action for Visible standards in the self maturity assessment: Post the checks",
      {
        type: "maturity.create_maturity_action",
        maturity_action_create: {
          target: "self",
          title: "Post the checks",
          description: null,
          priority: null,
          due_date: null,
          pillar: null,
          criterion: "Visible standards",
          question: null,
        },
      },
    ],
    [
      "Complete the self maturity assessment",
      {
        type: "maturity.complete_self_assessment",
        maturity_self_complete: { target: "self" },
      },
    ],
    [
      "Submit the formal maturity assessment",
      {
        type: "maturity.submit_maturity_assessment",
        maturity_formal_submit: { target: "formal" },
      },
    ],
    [
      "Don't submit the formal maturity assessment",
      {
        type: "maturity.submit_maturity_assessment",
        maturity_formal_submit: { target: "formal" },
      },
    ],
    [
      "Start a self maturity assessment at West Bakery Line 1 using Factory Practice Standard",
      {
        type: "maturity.start_maturity_assessment",
        maturity_assessment_start: {
          framework: "Factory Practice Standard",
          unit: "West Bakery",
          assessment_type: "self",
        },
      },
    ],
    [
      "Start a maturity assessment at West Bakery using Factory Practice Standard",
      {
        type: "maturity.start_maturity_assessment",
        maturity_assessment_start: {
          framework: "Factory Practice Standard",
          unit: "West Bakery",
          assessment_type: null,
        },
      },
    ],
  ] as const)(
    "parses natural Maturity request %s",
    async (request, expected) => {
      expect(
        (await provider.createResponse(input(request))).parsedJson,
      ).toMatchObject({ record_proposal: expected });
    },
  );
  it.each([
    [
      "Add Jane Smith to CI-42 as member",
      {
        type: "project.assign_team_member",
        project_team_member_assign: {
          target: "CI-42",
          person: "Jane Smith",
          role: "member",
        },
      },
    ],
    [
      "Complete the Define phase of CI-42",
      {
        type: "project.complete_phase",
        project_phase_complete: { target: "CI-42", phase: "Define" },
      },
    ],
  ] as const)(
    "uses a natural CI Project fixture %s",
    async (request, expected) => {
      expect(
        (await provider.createResponse(input(request))).parsedJson,
      ).toMatchObject({ record_proposal: expected });
    },
  );
  it("uses a countermeasure fixture", async () => {
    const result = await provider.createResponse(
      input(
        "leanai-e2e-problem-solving-create-countermeasure target: PS-0007 title: Replace seal description: Install spare rationale: Prevent leaks",
      ),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "problem_solving.create_countermeasure",
        countermeasure: {
          target: "PS-0007",
          title: "Replace seal",
          description: "Install spare",
          rationale: "Prevent leaks",
        },
      },
    });
  });
  it("uses a hypothesis fixture", async () => {
    const result = await provider.createResponse(
      input(
        "leanai-e2e-problem-solving-create-hypothesis target: PS-0007 statement: Seal leaks",
      ),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "problem_solving.create_hypothesis",
        current_condition_item: null,
        hypothesis: {
          target: "PS-0007",
          category: null,
          rationale: null,
          statement: "Seal leaks",
        },
      },
    });
  });
  it("uses a standalone Benefit fixture", async () => {
    const result = await provider.createResponse(
      input(
        "leanai-e2e-standalone-benefit class: financial title: Reduce scrap",
      ),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "benefit.create_standalone",
        standalone_benefit: {
          title: "Reduce scrap",
          description: null,
          benefit_class: "financial",
          benefit_type: null,
          unit: null,
        },
      },
    });
  });
  it("uses a Project Action fixture", async () => {
    const result = await provider.createResponse(
      input(
        "leanai-e2e-project-create-action target: PROJ-2026-0007 title: Fit guard",
      ),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "project.create_action",
        project_action: {
          target: "PROJ-2026-0007",
          title: "Fit guard",
          description: null,
          due_date: null,
        },
      },
    });
  });
  it("uses a linked Benefit fixture", async () => {
    const result = await provider.createResponse(
      input(
        "leanai-e2e-project-create-benefit target: PROJ-2026-0007 class: financial",
      ),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "project.create_benefit",
        project_benefit: {
          target: "PROJ-2026-0007",
          benefit_class: "financial",
          benefit_type: null,
          title: null,
          description: null,
        },
      },
    });
  });
  it("uses a linked Action fixture with a Suggestion reference", async () => {
    const result = await provider.createResponse(
      input("leanai-e2e-suggestion-create-action target: IDEA-2026-0007"),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "suggestion.create_action",
        suggestion_action: {
          target: "IDEA-2026-0007",
          title: null,
          description: null,
          due_date: null,
        },
      },
    });
  });
  it("uses a linked Project fixture with a Suggestion reference", async () => {
    const result = await provider.createResponse(
      input("leanai-e2e-suggestion-create-project target: IDEA-2026-0007"),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "suggestion.create_project",
        suggestion_project: { target: "IDEA-2026-0007" },
      },
    });
  });
  it("uses a Suggestion implementation fixture with a user-provided outcome", async () => {
    const result = await provider.createResponse(
      input(
        "leanai-e2e-suggestion-implement target: IDEA-2026-0007 outcome: Installed the board.",
      ),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "suggestion.implement",
        suggestion_implementation: {
          target: "IDEA-2026-0007",
          implementation_summary: null,
          employee_outcome: "Installed the board.",
        },
      },
    });
  });
  it("uses the recognition fake fixture with user-provided text", async () => {
    const result = await provider.createResponse(
      input(
        "leanai-e2e-recognition-award recipient: Adriana title: Thank you message: Great support",
      ),
    );
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "recognition.award",
        recognition: {
          recipient: "Adriana",
          title: "Thank you",
          message: "Great support",
        },
      },
    });
  });
  it.each(["claim", "approve", "decline"])(
    "uses Suggestion review fake fixture for %s",
    async (operation) => {
      const result = await provider.createResponse(
        input("leanai-e2e-suggestion-review " + operation),
      );
      expect(result.parsedJson).toMatchObject({
        record_proposal: {
          type: "suggestion.review",
          suggestion_review: { operation, target: "LeanAI review fixture" },
        },
      });
    },
  );
  it.each(["five-s", "gemba"])(
    "uses the schedule fake fixture for %s",
    async (kind) => {
      const result = await provider.createResponse(
        input("leanai-e2e-schedule-create " + kind),
      );
      expect(result.parsedJson).toMatchObject({
        record_proposal: {
          type: "schedule.create",
          schedule: {
            activity_kind: kind === "five-s" ? "five_s" : "gemba",
            frequency: "weekly",
            weekdays: ["monday"],
          },
        },
      });
    },
  );

  it.each(["edit", "deactivate", "reactivate"])(
    "uses the schedule update fake fixture for %s",
    async (mode) => {
      const result = await provider.createResponse(
        input("leanai-e2e-schedule-update " + mode),
      );
      expect(result.parsedJson).toMatchObject({
        record_proposal: {
          type: "schedule.update",
          schedule: {
            operation: mode === "edit" ? "update" : mode,
            target: "LeanAI weekly schedule",
          },
        },
      });
    },
  );
  it("reports an attachment transport failure without making a proposal", async () => {
    const result = await provider.createResponse(
      input("leanai-e2e-attach suggestion"),
    );
    expect(result.outputText).toContain("No attachments received.");
    expect(result.parsedJson).toMatchObject({ record_proposal: null });
  });

  it("produces a grounded Problem Solving attachment draft without persisting file data", async () => {
    const result = await provider.createResponse(
      input("leanai-e2e-attach case", [
        {
          name: "sample.png",
          kind: "image",
          mimeType: "image/png",
          sizeBytes: 128,
          dataBase64: "unprinted-image-data",
        },
      ]),
    );
    expect(result.outputText).toContain("sample.png (image)");
    expect(JSON.stringify(result)).not.toContain("unprinted-image-data");
    expect(result.parsedJson).toMatchObject({
      record_proposal: {
        type: "problem_solving_case.create",
        problem_solving_case: {
          organisation_unit_id: "33333333-3333-4333-8333-333333333333",
          owner_membership_id: "44444444-4444-4444-8444-444444444444",
          priority: "high",
        },
      },
    });
    expect(
      await provider.createResponse(input("leanai-e2e-attach case")),
    ).toMatchObject({
      parsedJson: { record_proposal: null },
    });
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
