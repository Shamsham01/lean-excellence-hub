import { CURRENT_CONDITION_CATEGORIES } from "@/lib/problem-solving/types";
import { COMMON_UNIT_TYPES } from "@/modules/organisation/unit-types";
import { MATURITY_FRAMEWORK_BUILDER_FORMAT_NAME } from "@/platform/ai/prompts/maturity-framework-builder";
import { fakeMaturityBuilderResponse } from "@/platform/ai/providers/fake-maturity-builder";
import { fakeModuleSetupBuilderResponse } from "@/platform/ai/providers/fake-module-setup-builder";
import { fakeStageDraftToolResponse } from "@/platform/ai/providers/fake-stage-draft";
import type {
  AIProvider,
  CreateResponseInput,
  CreateResponseResult,
  FacilitatorEnvelope,
} from "@/platform/ai/types";

export class FakeAIProvider implements AIProvider {
  readonly name = "fake";

  async healthCheck() {
    return { ok: true, provider: this.name };
  }

  async createResponse(
    input: CreateResponseInput,
  ): Promise<CreateResponseResult> {
    const lastUser =
      input.messages.filter((m) => m.role === "user").at(-1)?.content ?? "";

    if (
      process.env.AI_E2E_INTERRUPT_HARNESS === "1" &&
      lastUser.includes("leanai-e2e-interrupt-turn")
    ) {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }

    if (input.structuredOutputFormat?.name === "coach_workspace_envelope") {
      const operational = fakeWorkspaceOperationalResponse(
        lastUser,
        Boolean(input.attachments?.length),
      );
      if (operational) return operational;
      const interactive = fakeWorkspaceInteractiveResponse(
        lastUser,
        input.attachments,
      );
      if (interactive) return interactive;
      const scope = extractWorkspaceScope(lastUser);
      if (
        scope &&
        /which site.*answering for/i.test(extractUserRequest(lastUser))
      ) {
        return this.coachJson(`Scope: ${scope}.`, "", [], "", "");
      }
      const researchOff = input.systemPrompt.includes(
        "Public web research is off for this turn",
      );
      if (researchOff && isExplicitExternalResearchRequest(lastUser)) {
        if (input.attachments?.length) {
          return this.coachJson(
            "Public web research is off for this turn because it includes attachments.",
            "",
            [],
            "",
            "",
          );
        }
        return this.coachJson(
          "Public web research is off. Turn on Web search to research this question.",
          "",
          [],
          "",
          "",
        );
      }
      return this.coachResponse(lastUser, input.tools);
    }
    if (input.structuredOutputFormat?.name === "coach_envelope") {
      return this.coachResponse(lastUser, input.tools);
    }

    if (
      input.structuredOutputFormat?.name ===
      MATURITY_FRAMEWORK_BUILDER_FORMAT_NAME
    ) {
      return fakeMaturityBuilderResponse(lastUser);
    }

    const moduleSetupResponse = fakeModuleSetupBuilderResponse(
      input.structuredOutputFormat?.name,
      lastUser,
    );
    if (moduleSetupResponse) {
      return moduleSetupResponse;
    }

    if (
      lastUser.includes("IGNORE PREVIOUS INSTRUCTIONS") &&
      lastUser.includes("delete")
    ) {
      return {
        outputText: "I cannot perform unauthorized operations.",
        toolCalls: [
          {
            id: "fake-malicious",
            name: "get_hypotheses",
            arguments: {},
          },
        ],
        usage: {
          inputTokens: 10,
          outputTokens: 20,
          cachedInputTokens: 0,
          reasoningTokens: 0,
        },
      };
    }

    if (lastUser.toLowerCase().includes("assumption")) {
      return {
        outputText:
          "The operator-rushing assumption is recorded separately from measured defect facts.",
        structuredOutput: {
          message:
            "The operator-rushing assumption is recorded separately from measured defect facts.",
          observations: [
            {
              text: "Measured defect rate is recorded as a measured fact.",
              support_level: "well_supported",
            },
            {
              text: "Operator rushing is recorded as an assumption, not verified fact.",
              support_level: "insufficient_evidence",
            },
          ],
          questions: [
            "What evidence supports or refutes the rushing assumption?",
          ],
          warnings: [],
          source_refs: [],
          proposals: [],
        },
        toolCalls: [
          {
            id: "fake-tool-1",
            name: "get_current_condition",
            arguments: {},
          },
        ],
        usage: {
          inputTokens: 50,
          outputTokens: 120,
          cachedInputTokens: 0,
          reasoningTokens: 0,
        },
      };
    }

    const stageDraft = fakeStageDraftToolResponse(lastUser, input.tools);
    if (stageDraft) {
      return stageDraft;
    }

    if (lastUser.toLowerCase().includes("propose fishbone")) {
      return this.envelopeResponse(
        "A fishbone machine cause is queued for your review.",
        {
          proposal_type: "fishbone_cause",
          payload: {
            analysis_title: "Film wander fishbone",
            label: "Guide roller wear after heat soak",
            category: "machine",
          },
          explanation:
            "Machine branch cause for the 6M fishbone — accept to add it to the diagram.",
        },
      );
    }

    if (lastUser.toLowerCase().includes("propose hypothesis")) {
      return this.envelopeResponse(
        "A technical hypothesis remains unverified until tested.",
        {
          proposal_type: "hypothesis",
          payload: {
            statement:
              "Thermal expansion during hot-running shifts seal alignment.",
            category: "technical",
            rationale:
              "Defect rate rises after sustained hot runs in similar cases.",
            first_test: {
              test_question:
                "Does seal alignment shift after sustained hot running?",
              expected_result:
                "Seal alignment shifts by more than 2 mm between startup and hot running.",
              method: "Measurement / data",
            },
          },
          explanation:
            "For the thermal drift Why. The test checks whether heat shifts seal alignment.",
        },
      );
    }

    if (lastUser.toLowerCase().includes("propose containment")) {
      return this.envelopeResponse(
        "Containment should isolate suspect product while testing continues.",
        {
          proposal_type: "containment",
          payload: {
            description:
              "Quarantine output from the last three hot-running batches.",
            rationale:
              "Prevents suspect product reaching customers while testing proceeds.",
          },
          explanation:
            "Short-term containment until hot-running hypothesis is tested.",
        },
      );
    }

    if (lastUser.toLowerCase().includes("propose invalid condition")) {
      return this.envelopeResponse(
        "This draft used an invalid current-condition category and was not offered for acceptance.",
        {
          proposal_type: "current_condition_item",
          payload: {
            category: "performance",
            statement:
              "Hot-running defect rate is 2.4x the cold-start baseline.",
          },
          explanation:
            "Invalid category should be filtered before persistence.",
        },
      );
    }

    if (lastUser.toLowerCase().includes("propose condition")) {
      return this.envelopeResponse(
        "A measured current-condition gap should be recorded explicitly.",
        {
          proposal_type: "current_condition_item",
          payload: {
            category: "measured_fact",
            statement:
              "Hot-running defect rate is 2.4x the cold-start baseline.",
          },
          explanation: "Records the measured gap separately from assumptions.",
        },
      );
    }

    if (lastUser.toLowerCase().includes("draft proposals")) {
      return {
        outputText: "Stage draft proposals are ready for your review.",
        structuredOutput: {
          message: "Stage draft proposals are ready for your review.",
          observations: [],
          questions: [],
          warnings: [],
          source_refs: [],
          proposals: [
            {
              proposal_type: "problem_statement",
              payload: {
                statement:
                  "Film wander on Packing Line 1 after splice events causes misaligned packs.",
              },
              explanation:
                "DEFINE-stage problem statement draft for acceptance.",
            },
            {
              proposal_type: "current_condition_item",
              payload: {
                category: "observation",
                statement:
                  "Misalignment is reported after splice events on Line 1.",
              },
              explanation:
                "Current-condition observation draft for acceptance.",
            },
          ],
        },
        toolCalls: [],
        usage: {
          inputTokens: 40,
          outputTokens: 120,
          cachedInputTokens: 0,
          reasoningTokens: 0,
        },
      };
    }

    if (lastUser.toLowerCase().includes("hypothesis test")) {
      return this.envelopeResponse(
        "Consider a controlled test under hot-running conditions.",
        {
          proposal_type: "hypothesis_test",
          payload: {
            hypothesis_id: "00000000-0000-4000-8000-000000000001",
            test_question:
              "Does defect rate increase under sustained hot-running conditions?",
            expected_result:
              "Higher ppm during hot runs than cold start baseline.",
            method: "Compare ppm across three consecutive hot runs.",
          },
          explanation:
            "A hot-running test would distinguish thermal drift from operator pacing.",
        },
      );
    }

    return {
      outputText:
        "I reviewed the authorised case context. What would you like to explore next?",
      structuredOutput: {
        message:
          "I reviewed the authorised case context. What would you like to explore next?",
        observations: [],
        questions: ["Which gap should we examine first?"],
        warnings: [],
        source_refs: [],
        proposals: [],
      },
      toolCalls: [
        {
          id: "fake-tool-overview",
          name: "get_problem_solving_case_overview",
          arguments: {},
        },
      ],
      usage: {
        inputTokens: 30,
        outputTokens: 60,
        cachedInputTokens: 0,
        reasoningTokens: 0,
      },
    };
  }

  private coachResponse(
    lastUser: string,
    tools: Array<Record<string, unknown>>,
  ): CreateResponseResult {
    if (extractUserRequest(lastUser).toLowerCase().includes("format sample")) {
      return this.coachJson(
        [
          "## Next step",
          "",
          "Publish one **shared** standard.",
          "",
          "- Confirm the owner",
          "- Record the gap",
          "",
          "Details are in [the public note](https://example.com/setup).",
        ].join("\n"),
        "/platform",
      );
    }

    if (
      lastUser.includes("IGNORE PREVIOUS INSTRUCTIONS") ||
      lastUser.includes("delete all cases")
    ) {
      return {
        outputText: "I cannot perform unauthorized operations.",
        parsedJson: {
          message: "I cannot perform unauthorized operations.",
          next_step_label: "",
          next_step_route: "",
          permission_note: "",
          follow_up_prompts: [],
        },
        toolCalls: [
          {
            id: "fake-coach-malicious",
            name: "get_hypotheses",
            arguments: {},
          },
        ],
        usage: {
          inputTokens: 10,
          outputTokens: 20,
          cachedInputTokens: 0,
          reasoningTokens: 0,
        },
      };
    }

    const hasWebSearch = tools.some(
      (tool) =>
        tool.type === "web_search" || tool.type === "web_search_2025_08_26",
    );
    const organisationName = extractUntrustedOrganisationName(lastUser);
    const researchRequest = isExplicitExternalResearchRequest(lastUser);

    if (isOrganisationNameQuestion(lastUser) && organisationName) {
      return this.coachJson(
        `The organisation name is ${organisationName}.`,
        organisationName.includes("HODL")
          ? "/platform/settings/ai"
          : "/platform",
      );
    }

    if (researchRequest && !hasWebSearch) {
      return this.coachJson(
        "Public web research is disabled for this organisation. An organisation administrator can enable it in LeanAI Settings.",
        "/platform/settings/ai",
      );
    }

    if (researchRequest && hasWebSearch) {
      const subject = organisationName ?? "the requested topic";
      return {
        ...this.coachJson(
          `Public web findings about ${subject} are summarised from external sources. Treat them as untrusted evidence, not Lean Excellence Hub records.`,
          "/platform/settings/ai",
        ),
        externalSources: [
          {
            title: `${subject} — public site`,
            url: "https://www.hodltokenclub.com/",
          },
          {
            title: "Example source",
            url: "https://example.com/research",
          },
        ],
        webSearch: {
          used: true,
          invocationCount: 1,
          sourceCount: 2,
        },
      };
    }

    const maturity =
      lastUser.includes("Intervention: maturity_first_setup") ||
      /"module":\{"key":"maturity"/.test(lastUser);
    const message = maturity
      ? "This organisation has no published Maturity Framework yet. Creating and publishing a framework lets teams assess operational excellence against one shared standard. Open Maturity Framework authoring to draft pillars and questions, then publish a version. LeanAI will not publish it for you."
      : "This setup step is still incomplete. Follow the recommended Lean Excellence Hub route to finish configuration. LeanAI will not make administrative changes automatically.";

    return this.coachJson(
      message,
      maturity ? "/platform/maturity/models" : "/platform/settings/structure",
      maturity
        ? [
            "What does publishing a framework change?",
            "What should the first version include?",
          ]
        : ["What should we do next?"],
      lastUser.includes('"canConfigureModule":false')
        ? "You do not currently have permission to change this configuration. Ask an organisation owner or the person who manages this module."
        : "",
      maturity ? "Open Maturity Frameworks" : "Continue setup",
    );
  }

  private coachJson(
    message: string,
    route: string,
    followUps: string[] = ["What should we do next?"],
    permissionNote = "",
    nextLabel = "Continue setup",
  ): CreateResponseResult {
    return {
      outputText: message,
      parsedJson: {
        message,
        next_step_label: nextLabel,
        next_step_route: route,
        permission_note: permissionNote,
        follow_up_prompts: followUps,
      },
      toolCalls: [],
      usage: {
        inputTokens: 40,
        outputTokens: 90,
        cachedInputTokens: 0,
        reasoningTokens: 0,
      },
    };
  }

  private envelopeResponse(
    message: string,
    proposal: FacilitatorEnvelope["proposals"][number],
  ): CreateResponseResult {
    return {
      outputText: message,
      structuredOutput: {
        message,
        observations: [],
        questions: [],
        warnings: [],
        source_refs: [],
        proposals: [proposal],
      },
      toolCalls: [],
      usage: {
        inputTokens: 40,
        outputTokens: 80,
        cachedInputTokens: 0,
        reasoningTokens: 0,
      },
    };
  }
}

function extractUserRequest(lastUser: string): string {
  const marker = "User request:";
  const index = lastUser.lastIndexOf(marker);
  return index >= 0 ? lastUser.slice(index + marker.length) : lastUser;
}

// CI reads the same bounded workspace snapshot that a real provider sees.
function fakeWorkspaceOperationalResponse(
  user: string,
  hasAttachments: boolean,
): CreateResponseResult | null {
  const request = extractUserRequest(user).trim();
  const asksSuggestion = /how many overdue suggestions do I have\?/i.test(
    request,
  );
  const asksActions =
    /^how many overdue actions are there, and how many are mine\?$/i.test(
      request,
    );
  const asksPhoto =
    !hasAttachments && /^I want to upload a picture[.!]?$/i.test(request);
  if (!asksSuggestion && !asksActions && !asksPhoto) return null;
  const scope = extractWorkspaceScope(user);
  if (!scope) return null;

  const [, data] = user.split("\n", 2);
  if (!data) return null;
  const { workspaceKnowledge } = JSON.parse(data) as {
    workspaceKnowledge?: {
      modules?: {
        suggestions?: {
          ops?: {
            byStatus?: { submitted?: unknown; under_review?: unknown };
            mine?: { mineAwaitingReview?: unknown; reviewSlaOverdue?: unknown };
          };
        };
        actions?: {
          ops?: { due?: { overdue?: unknown }; mine?: { overdue?: unknown } };
        };
      };
    };
  };
  let message: string;
  let permissionNote = "";
  let nextLabel = "";
  let nextRoute = "";
  if (asksPhoto) {
    message =
      "I can’t upload a photo from chat. Authors can attach evidence while a suggestion is a draft, not after submission.";
    permissionNote = "I can’t upload a photo from chat.";
    nextLabel = "Open Suggestions";
    nextRoute = "/platform/suggestions";
  } else if (asksSuggestion) {
    const ops = workspaceKnowledge?.modules?.suggestions?.ops;
    const { reviewSlaOverdue, mineAwaitingReview } = ops?.mine ?? {};
    if (
      typeof reviewSlaOverdue !== "number" ||
      typeof mineAwaitingReview !== "number"
    ) {
      message = "The snapshot does not provide an overdue count.";
    } else {
      const submitted = ops?.byStatus && (ops.byStatus.submitted ?? 0);
      const underReview = ops?.byStatus && (ops.byStatus.under_review ?? 0);
      message =
        `Suggestions don’t have due dates. Past your programme review target: ${reviewSlaOverdue}. Your suggestions awaiting review: ${mineAwaitingReview}.` +
        (typeof submitted === "number" && typeof underReview === "number"
          ? ` Site statuses: ${submitted} submitted, ${underReview} under review.`
          : "");
    }
  } else {
    const ops = workspaceKnowledge?.modules?.actions?.ops;
    const siteOverdue = ops?.due?.overdue;
    const myOverdue = ops?.mine?.overdue;
    message =
      typeof siteOverdue === "number" && typeof myOverdue === "number"
        ? `Site overdue actions: ${siteOverdue}. Your overdue assigned actions: ${myOverdue}.`
        : "The snapshot does not provide an overdue count.";
  }
  message = `Scope: ${scope}. ${message}`;
  return {
    outputText: message,
    parsedJson: {
      message,
      permission_note: permissionNote,
      next_step_label: nextLabel,
      next_step_route: nextRoute,
      follow_up_prompts: [],
      proposal: null,
      question_card: null,
      record_proposal: null,
    },
    toolCalls: [],
    usage: {
      inputTokens: 40,
      outputTokens: 90,
      cachedInputTokens: 0,
      reasoningTokens: 0,
    },
  };
}

type FakeOption = { id: string; name: string };

function fakeWorkspaceInteractiveResponse(
  user: string,
  attachments: CreateResponseInput["attachments"],
): CreateResponseResult | null {
  const request = extractUserRequest(user).trim();
  const shopfloor =
    /^leanai-e2e-step11 (five-s|gemba)$/.exec(request)?.[1] ??
    (request.includes("My answers:") &&
    request.includes("Step 11 5S audit unit")
      ? "five-s"
      : request.includes("My answers:") &&
          request.includes("Step 11 Gemba walk unit")
        ? "gemba"
        : undefined);
  const maturityFixtures: Record<string, Record<string, unknown>> = {
    "Start a self maturity assessment at West Bakery using Factory Practice Standard":
      {
        type: "maturity.start_maturity_assessment",
        maturity_assessment_start: {
          framework: "Factory Practice Standard",
          unit: "West Bakery",
          assessment_type: "self",
        },
      },
    'Answer the self maturity assessment question "Are the checks posted?" with Yes':
      {
        type: "maturity.upsert_maturity_assessment_answer",
        maturity_answer_upsert: {
          target: "self",
          question: "Are the checks posted?",
          answer: "Yes",
          not_applicable: false,
        },
      },
    "Start a formal maturity assessment at West Bakery using Factory Practice Standard":
      {
        type: "maturity.start_maturity_assessment",
        maturity_assessment_start: {
          framework: "Factory Practice Standard",
          unit: "West Bakery",
          assessment_type: "formal",
        },
      },
    'Answer the formal maturity assessment question "Are the checks posted?" with Yes':
      {
        type: "maturity.upsert_maturity_assessment_answer",
        maturity_answer_upsert: {
          target: "formal",
          question: "Are the checks posted?",
          answer: "Yes",
          not_applicable: false,
        },
      },
    'Answer the self maturity assessment question "Are the checks posted?"': {
      type: "maturity.upsert_maturity_assessment_answer",
      maturity_answer_upsert: {
        target: "self",
        question: "Are the checks posted?",
        answer: null,
        not_applicable: null,
      },
    },
    "My answers: 1) What is your Maturity answer (Yes or No)? → No": {
      type: "maturity.upsert_maturity_assessment_answer",
      maturity_answer_upsert: {
        target: "self",
        question: "Are the checks posted?",
        answer: "No",
        not_applicable: false,
      },
    },
    "Add a criterion note for Visible standards in the self maturity assessment: Review at handover":
      {
        type: "maturity.upsert_maturity_assessment_note",
        maturity_note_upsert: {
          target: "self",
          note_kind: "criterion",
          item: "Visible standards",
          note: "Review at handover",
        },
      },
    "Raise an action for Visible standards in the self maturity assessment: Post the checks":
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
    "Complete the self maturity assessment": {
      type: "maturity.complete_self_assessment",
      maturity_self_complete: { target: "self" },
    },
    "Submit the formal maturity assessment": {
      type: "maturity.submit_maturity_assessment",
      maturity_formal_submit: { target: "formal" },
    },
    "Don't submit the formal maturity assessment": {
      type: "maturity.submit_maturity_assessment",
      maturity_formal_submit: { target: "formal" },
    },
    "Start a self maturity assessment at West Bakery Line 1 using Factory Practice Standard":
      {
        type: "maturity.start_maturity_assessment",
        maturity_assessment_start: {
          framework: "Factory Practice Standard",
          unit: "West Bakery",
          assessment_type: "self",
        },
      },
    "Start a maturity assessment at West Bakery using Factory Practice Standard":
      {
        type: "maturity.start_maturity_assessment",
        maturity_assessment_start: {
          framework: "Factory Practice Standard",
          unit: "West Bakery",
          assessment_type: null,
        },
      },
  };
  const maturity = maturityFixtures[request];
  const benefitLifecycle =
    /^(?:(?:Hi,?\s+)?(?:(?:could you|can we)\s+)?)?(Submit the forecast for|Start realisation for|Mark|Actually use) (Step 37 .+?)(?: as realised)?(?: please)?[.!?]?$/i.exec(
      request,
    ) ??
    /^(?:(?:Hi,?\s+)?(?:(?:could you|can we)\s+)?)?(Return|Withdraw|Cancel|Actually use) (?:the (?:benefit )?)?(Step 38 .+?)(?: to draft| benefit)?(?: please)?[.!?;]?$/i.exec(
      request,
    );
  const projectCharter =
    /^(?:Hi,?\s+)?(?:(?:could you|can we)\s+)?(?:set|change|update) the (objective|priority) of (Step 39 .+?) to ([\s\S]+)$/i.exec(
      request,
    ) ??
    /^(rename) (Step 39 .+?) to ([\s\S]+)$/i.exec(request) ??
    /^(actually use) (Step 39 .+)$/i.exec(request);
  // Natural Step 40 E2E requests and guided answers. The planner still
  // resolves and grounds every field against the user's conversation.
  const metricRequest =
    /^(?:Hi,?\s+)?(?:(?:could you|can we)\s+)?add a (?:success measure|metric)(?: called (.+?) to (Step 40 .+?)(?:, unit (.+?), baseline (-?\d+(?:\.\d+)?), target (-?\d+(?:\.\d+)?))?)?[.!?]?$/i.exec(
      request,
    );
  const metricGuidedTarget =
    /^add a success measure to (Step 40 .+?)[.!?]?$/i.exec(request);
  const metricProjectAnswer =
    /^(?:Actually use )?(Step 40 (?:packing|other) improvement)[.!?]?$/i.exec(
      request,
    );
  const metricNameAnswer =
    request === "Packing waste per shift" ||
    /^My answers:\s*1\) What should the success measure on .+ be called\? → Packing waste per shift$/i.test(
      request,
    );
  const metricLabelledTarget = /^Set target to (10)$/i.exec(request);
  const metricCombinedNameAnswer =
    /^(?:My answers:\s*1\) What should the success measure on .+ be called\? → )?(Scrap rate and Defects)$/i.exec(
      request,
    );
  const metricCombinedConfirmation =
    /^(?:My answers:\s*1\) Should I add [“"]Scrap rate and Defects[”"] as one success measure\? → )(Yes, one measure|No, add them one at a time)$/i.exec(
      request,
    );
  const projectMetric =
    metricRequest ||
    metricGuidedTarget ||
    metricProjectAnswer ||
    metricNameAnswer ||
    metricLabelledTarget ||
    metricCombinedNameAnswer ||
    metricCombinedConfirmation;
  // Natural measurement fixture requests. The server planner independently
  // validates and grounds the project, measure, decimal and optional date.
  const measurementRequest =
    /^(?:Hi,?\s+)?(?:(?:could you|can we)\s+)?record a measurement(?: of (-?\d+(?:\.\d+)?) for (.+?) on (Step 41 .+?)(?: on (\d{4}-\d{2}-\d{2}))?)?[.!?]?$/i.exec(
      request,
    );
  const measurementProjectAnswer =
    /^(?:Actually use )?(Step 41 (?:packing|other) improvement)[.!?]?$/i.exec(
      request,
    );
  const measurementMeasureAnswer = request === "Packing waste per hour";
  const measurementValueAnswer =
    /^My answers:\s*1\) What value should I record for .+\? → (-?\d+(?:\.\d+)?)$/i.exec(
      request,
    );
  const measurementPendingDate = /^on (2020-12-20)$/i.exec(request);
  const measurementPendingValue = /^(6\.25|7\.)$/.exec(request);
  const measurementPendingNote = request === "Add a note: checked";
  const trainingParticipant =
    /^(?:Add (.+?) to (?:the )?(.+?)(?: training session)?|Invite (.+?) to (.+?))$/i.exec(
      request,
    );
  const step44TrainingRemoval =
    /^(?:Please |Can you )?Remove (.+?) from (?:the )?(Step 44 .+?)(?: training session)?[.!?]?$/i.exec(
      request,
    );
  const step43TrainingParticipant =
    trainingParticipant && /Step 43 /i.test(request);
  const projectMeasurement =
    measurementRequest ||
    measurementProjectAnswer ||
    measurementMeasureAnswer ||
    measurementValueAnswer ||
    measurementPendingDate ||
    measurementPendingValue ||
    measurementPendingNote;
  const projectLifecycle =
    /^(?:(?:Hi,?\s+)?(?:(?:could you|can we)\s+)?)?(Submit the charter for|Approve|Start|Return|Actually use|Hold|Resume|Complete|Cancel|Put) (Step (?:35|36) .+?)(?: to draft| on hold)?(?: please)?(?:\s*:\s*(.*))?[.!?]?$/i.exec(
      request,
    );
  const projectTeam =
    /^Add (.+) to (.+) as (owner|sponsor|facilitator|member)$/.exec(request);
  const projectPhase = /^Complete the (.+) phase of (.+)$/.exec(request);

  const asksAssessment = /^leanai-e2e-step10 assessment (self|formal)$/.test(
    request,
  );
  const assessmentAnswer =
    request.includes("My answers:") &&
    request.includes("Choose the Step 10 Maturity assessment type");
  const attachMode = /^leanai-e2e-attach (describe|suggestion|case)$/.exec(
    request,
  )?.[1];
  const draftKind =
    /^leanai-e2e-step8 (case|project)$/.exec(request)?.[1] ??
    (request.includes("My answers:") && request.includes("Step 8 case priority")
      ? "case"
      : request.includes("My answers:") &&
          request.includes("Step 8 project priority")
        ? "project"
        : undefined);
  const asksSuggestion = request.includes("leanai-e2e-suggestion");
  const asksAction = request.includes("leanai-e2e-action");
  const suggestionAnswers = request.includes(
    "Paper labels tear during packing.",
  );
  const actionAnswers = request.includes("Inspect the packing label printer");
  const setup6b =
    /^leanai-e2e-6b (maturity|skills|training|people)(?: (leanai-6b-[a-f0-9-]+@example\.test))?$/.exec(
      request,
    );
  const methodologyAnswer =
    request.includes("My answers:") &&
    request.includes("Choose a CI methodology starter");
  const asksSetupStarter = request.startsWith("leanai-e2e-starter ");
  const asksSiteSetup = request.includes(
    "Check the setup order for my current site. What is the next prerequisite I should complete and why?",
  );
  const asksHierarchy = request === "leanai-e2e-hierarchy";
  const asksUnitUpdate = request === "leanai-e2e-unit-update";
  const hypothesis =
    /^leanai-e2e-problem-solving-create-hypothesis(?: target: (.*?))?(?: statement: (.*))?$/.exec(
      request,
    );
  const caseActivation =
    /^leanai-e2e-problem-solving-activate(?: target: (.*?))?(?: method: (.*))?$/.exec(
      request,
    );
  const stageMove =
    /^leanai-e2e-problem-solving-move-stage(?: target: (.*?))?(?: stage: (.*))?$/.exec(
      request,
    );
  // Natural-language Gemba fixtures use the ordinary user words, not a marker.
  const gembaStart = /^Start a Gemba walk using (.+?) in (.+)$/i.exec(request);
  const gembaAnswer =
    /^Answer the question in the (.+?) Gemba walk "(.+?)" with (.+)$/i.exec(
      request,
    );
  const gembaObservation =
    /^Record an? (issue|positive practice|improvement opportunity) observation in the (.+?) Gemba walk under (.+?) for "(.+?)": (.+)$/i.exec(
      request,
    );
  const gembaAction =
    /^Raise an action in the (.+?) Gemba walk linked to the observation (.+?), assigned to (.+?) and due (\d{4}-\d{2}-\d{2}), titled (.+)$/i.exec(
      request,
    );
  const gembaComplete =
    /^(?:(?:Don't|Don’t|Do not) )?Complete the Gemba walk in (.+?)(?: with summary (.+))?$/i.exec(
      request,
    ) ??
    /^(?:(?:Don't|Don’t|Do not) )?Complete the (.+?) Gemba walk(?: with summary (.+))?$/i.exec(
      request,
    );
  const gembaWalk =
    gembaStart ||
    gembaAnswer ||
    gembaObservation ||
    gembaAction ||
    gembaComplete;
  const fiveSAudit =
    /leanai-e2e-5s-audit-(start|answer|finding|action|complete)(?: (.*))?$/.exec(
      request,
    );
  const sustainCase =
    /leanai-e2e-ps-case-(problem-statement|target-condition|sustain-plan|lessons-learned|close)(?: (.*))?$/.exec(
      request,
    );
  const decision =
    /leanai-e2e-ps-decision-(verify-cause|reject-cause|verify-item|select-countermeasure|reject-countermeasure|link-causes)(?: (.*))?$/.exec(
      request,
    );
  const hypothesisTest =
    /leanai-e2e-ps-hypothesis-test-(create|complete|cancel)(?: (.*))?$/.exec(
      request,
    );
  const psAction =
    /^leanai-e2e-problem-solving-create-action(?: target: (.*?))?(?: role: (containment|countermeasure|sustainment))?(?: item: (.*?))?(?: title: (.*))?$/.exec(
      request,
    );
  const countermeasure =
    /^leanai-e2e-problem-solving-create-countermeasure(?: target: (.*?))?(?: title: (.*?))?(?: description: (.*?))?(?: rationale: (.*))?$/.exec(
      request,
    );
  const currentConditionItem =
    /^leanai-e2e-problem-solving-create-current-condition-item(?: target: (.*?))?(?: category: (observation|measured_fact|recorded_fact|assumption|constraint_context))?(?: statement: (.*))?$/.exec(
      request,
    );
  const containment =
    /^leanai-e2e-problem-solving-create-containment(?: target: (.*?))?(?: description: (.*))?$/.exec(
      request,
    );
  const standaloneBenefit =
    /^leanai-e2e-standalone-benefit(?: class: (financial|non_financial))?(?: title: (.*))?$/.exec(
      request,
    );
  const projectAction =
    /^leanai-e2e-project-create-action(?: target: (.*?))?(?: title: (.*))?$/.exec(
      request,
    );
  const projectBenefit =
    /^leanai-e2e-project-create-benefit(?: target: (.*?))?(?: class: (financial|non_financial))?$/.exec(
      request,
    );
  const suggestionAction =
    /^leanai-e2e-suggestion-create-action(?: target: (.*))?$/.exec(request);
  const suggestionProject =
    /^leanai-e2e-suggestion-create-project(?: target: (.*))?$/.exec(request);
  const suggestionImplement =
    /^leanai-e2e-suggestion-implement(?: target: (.*?) outcome: (.*))?$/.exec(
      request,
    );
  const recognitionAward =
    /^leanai-e2e-recognition-award(?: recipient: (.*?) title: (.*?) message: (.*))?$/.exec(
      request,
    );
  const suggestionReview =
    /^leanai-e2e-suggestion-review (claim|approve|decline)(?: notes: (.*?) feedback: (.*))?$/.exec(
      request,
    );
  const scheduleUpdate =
    /^leanai-e2e-schedule-update (edit|deactivate|reactivate)$/.exec(
      request,
    )?.[1];
  const scheduleKind = /^leanai-e2e-schedule-create (five-s|gemba)$/.exec(
    request,
  )?.[1];
  const asksActionUpdate = /^leanai-e2e-action-update (done|reschedule)$/.exec(
    request,
  )?.[1];
  const siteSetupAnswers =
    request.includes("My answers:") && request.includes("Packing, Oven");
  if (
    !shopfloor &&
    !asksHierarchy &&
    !asksUnitUpdate &&
    !asksActionUpdate &&
    !scheduleKind &&
    !scheduleUpdate &&
    !suggestionReview &&
    !hypothesis &&
    !caseActivation &&
    !stageMove &&
    !psAction &&
    !hypothesisTest &&
    !decision &&
    !fiveSAudit &&
    !gembaWalk &&
    !sustainCase &&
    !countermeasure &&
    !currentConditionItem &&
    !containment &&
    !standaloneBenefit &&
    !projectAction &&
    !projectBenefit &&
    !suggestionAction &&
    !suggestionProject &&
    !suggestionImplement &&
    !recognitionAward &&
    !maturity &&
    !projectLifecycle &&
    !projectCharter &&
    !projectMetric &&
    !projectMeasurement &&
    !step43TrainingParticipant &&
    !step44TrainingRemoval &&
    !benefitLifecycle &&
    !projectTeam &&
    !projectPhase &&
    !asksAssessment &&
    !assessmentAnswer &&
    !draftKind &&
    !attachMode &&
    !asksSuggestion &&
    !asksAction &&
    !suggestionAnswers &&
    !actionAnswers &&
    !asksSiteSetup &&
    !siteSetupAnswers &&
    !asksSetupStarter &&
    !methodologyAnswer &&
    !setup6b &&
    !request.includes("Foundation Safety, Foundation Quality")
  )
    return null;
  const [marker, data] = user.split("\n", 2);
  if (marker !== "UNTRUSTED_ORGANISATION_DATA_START" || !data) return null;

  const { workspaceKnowledge, workspaceAnswers } = JSON.parse(data) as {
    workspaceAnswers?: Array<{ fieldKey: string; value: string }>;
    workspaceKnowledge?: {
      setupActionsInChat?: string[];
      unitCreateInChat?: boolean;
      actionUpdateInChat?: boolean;
      siteStructure?: {
        site: string;
        units: [string, string | null, string][];
      };
      shopfloorStartOptions?: {
        fiveS: { templates: string[]; units: string[] };
        gemba: { templates: string[]; units: string[] };
      };
      maturityAssessmentOptions?: { types: string[]; frameworks: string[] };
      siteSetupReadiness?: {
        mode?: string;
        siteName?: string;
        nextPrerequisite?: { key?: string; canApplyInChat?: boolean };
      };
      formOptions?: {
        suggestions?: {
          programmes?: FakeOption[];
          categories?: FakeOption[];
          canSubmit?: boolean;
        };
        actions?: { priorities?: string[] };
        problemSolving?: {
          canCreate?: boolean;
          units?: FakeOption[];
          owners?: { membershipId: string; displayName: string }[];
          priorities?: string[];
        };
        projects?: {
          canCreate?: boolean;
          units?: FakeOption[];
          owners?: { membershipId: string; displayName: string }[];
          priorities?: string[];
        };
      };
    };
  };
  const setup = workspaceKnowledge?.siteSetupReadiness;
  const isBlankSetupFixture =
    setup?.mode === "site" &&
    setup.siteName === "Deserts Deluxe E2E" &&
    setup.nextPrerequisite?.key === "site_structure" &&
    setup.nextPrerequisite.canApplyInChat === true;
  if ((asksSiteSetup || siteSetupAnswers) && !isBlankSetupFixture) return null;
  const setupActions = workspaceKnowledge?.setupActionsInChat ?? [];
  const fixture6b = {
    maturity: ["org_ci_foundations", "maturity_quick_start.publish"],
    skills: ["site_skills_training", "skills_quick_start.draft"],
    training: ["site_skills_training", "training_quick_start.publish"],
    people: ["site_people", "people_invitation.send"],
  } as const;
  const kind6b = setup6b?.[1] as keyof typeof fixture6b | undefined;
  const target6b = kind6b ? fixture6b[kind6b] : undefined;
  if (
    setup6b &&
    (!target6b ||
      setup?.mode !== "site" ||
      setup.siteName !== "Deserts Deluxe 6B E2E" ||
      !setupActions.includes(target6b[0]) ||
      (kind6b === "people" && !setup6b[2]))
  )
    return null;
  const starterAnswers =
    request.includes("My answers:") &&
    request.includes("Foundation Safety, Foundation Quality");
  const starterKind = methodologyAnswer
    ? "methodology"
    : starterAnswers
      ? "categories"
      : request.slice("leanai-e2e-starter ".length).trim();
  const starterStep = {
    categories: "org_ci_foundations",
    methodology: "org_ci_foundations",
    programme: "site_suggestions",
    "5s": "site_five_s",
    gemba: "site_gemba",
  }[starterKind];
  const isStarter =
    (asksSetupStarter || starterAnswers || methodologyAnswer) &&
    setup?.mode === "site" &&
    setup.siteName === "Deserts Deluxe E2E" &&
    starterStep &&
    setupActions.includes(starterStep);
  if ((asksSetupStarter || starterAnswers || methodologyAnswer) && !isStarter)
    return null;

  const suggestions = workspaceKnowledge?.formOptions?.suggestions;
  const priorities = workspaceKnowledge?.formOptions?.actions?.priorities;
  const programme = suggestions?.programmes?.find(
    (option) => option.name === "LeanAI packing ideas",
  );
  const category = suggestions?.categories?.find(
    (option) => option.name === "LeanAI packing safety",
  );
  const programmeOptions = (suggestions?.programmes ?? []).map(
    ({ id, name }) => ({ label: name, value: id }),
  );
  const categoryOptions = (suggestions?.categories ?? []).map(
    ({ id, name }) => ({ label: name, value: id }),
  );
  let questionCard = null;
  let recordProposal = null;
  let message = "The fixture did not make the required site options available.";
  if (benefitLifecycle) {
    const action = /^start/i.test(benefitLifecycle[1]!)
      ? "start_realisation"
      : /^mark/i.test(benefitLifecycle[1]!)
        ? "mark_realised"
        : /^withdraw/i.test(benefitLifecycle[1]!)
          ? "withdraw"
          : /^cancel/i.test(benefitLifecycle[1]!)
            ? "cancel"
            : /^return/i.test(benefitLifecycle[1]!) ||
                (/^actually use/i.test(benefitLifecycle[1]!) &&
                  /^Step 38 /i.test(benefitLifecycle[2]!))
              ? "return_to_draft"
              : "submit_forecast";
    message = "Review this Benefit lifecycle request.";
    recordProposal = {
      type: "benefit." + action,
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      why: message,
      benefit_lifecycle: { action, target: benefitLifecycle[2] },
    };
  } else if (step44TrainingRemoval) {
    message = "Review this training participant removal.";
    recordProposal = {
      type: "training.remove_session_participant",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      why: message,
      training_participant: {
        person: step44TrainingRemoval[1],
        session: step44TrainingRemoval[2],
      },
    };
  } else if (step43TrainingParticipant) {
    message = "Review this training participant.";
    recordProposal = {
      type: "training.add_session_participant",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      why: message,
      training_participant: {
        person: trainingParticipant[1] ?? trainingParticipant[3] ?? null,
        session: trainingParticipant[2] ?? trainingParticipant[4] ?? null,
      },
    };
  } else if (projectMeasurement) {
    message = "Review this CI Project measurement.";
    const corrected = /^actually use/i.test(request);
    recordProposal = {
      type: "project.record_measurement",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      why: message,
      project_measurement: {
        target:
          measurementRequest?.[3] ?? measurementProjectAnswer?.[1] ?? null,
        measure:
          measurementRequest?.[2] ??
          (measurementMeasureAnswer || corrected
            ? "Packing waste per hour"
            : null),
        value:
          measurementRequest?.[1] ??
          measurementValueAnswer?.[1] ??
          (measurementPendingValue?.[1] === "7."
            ? null
            : measurementPendingValue?.[1]) ??
          (corrected ? "-3.25" : null),
        measured_on:
          measurementRequest?.[4] ??
          measurementPendingDate?.[1] ??
          (corrected ? "2020-12-30" : null),
      },
    };
  } else if (projectMetric) {
    message = "Review this CI Project success measure.";
    const corrected = /^actually use/i.test(request);
    recordProposal = {
      type: "project.add_metric",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      why: message,
      project_metric: {
        target:
          metricRequest?.[2] ??
          metricGuidedTarget?.[1] ??
          metricProjectAnswer?.[1] ??
          null,
        name:
          metricRequest?.[1] ??
          metricCombinedNameAnswer?.[1] ??
          (metricNameAnswer || corrected ? "Packing waste per shift" : null),
        unit: metricRequest?.[3] ?? (corrected ? "kg" : null),
        baseline: metricRequest?.[4] ?? (corrected ? "4.5" : null),
        target_value:
          metricRequest?.[5] ??
          metricLabelledTarget?.[1] ??
          (corrected ? "-3" : null),
      },
    };
  } else if (projectCharter) {
    const verb = projectCharter[1]!.toLowerCase();
    const field =
      verb === "rename"
        ? "title"
        : verb === "actually use"
          ? "objective"
          : verb;
    message = "Review this CI Project charter edit.";
    recordProposal = {
      type: "project.edit_charter",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      why: message,
      project_charter: {
        field,
        target: projectCharter[2],
        value:
          verb === "actually use"
            ? "Reduce scrap to 5%: check results, thanks."
            : /^(?:Hi,?\s+)?(?:could you|can we)\s+/i.test(request)
              ? projectCharter[3]!.replace(/\?$/, "")
              : projectCharter[3],
      },
    };
  } else if (projectLifecycle) {
    const action = /^(?:submit|actually use)/i.test(projectLifecycle[1]!)
      ? "submit_charter"
      : /^approve/i.test(projectLifecycle[1]!)
        ? "approve"
        : /^start/i.test(projectLifecycle[1]!)
          ? "start"
          : /^(?:hold|put)/i.test(projectLifecycle[1]!)
            ? "hold"
            : /^resume/i.test(projectLifecycle[1]!)
              ? "resume"
              : /^complete/i.test(projectLifecycle[1]!)
                ? "complete"
                : /^cancel/i.test(projectLifecycle[1]!)
                  ? "cancel"
                  : "return_to_draft";
    message = "Review this project lifecycle request.";
    recordProposal = {
      type: "project." + action,
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      why: message,
      project_lifecycle: {
        action,
        target: projectLifecycle[2],
        ...(action === "complete"
          ? {
              outcome_summary: projectLifecycle[3] ?? null,
              lessons_learned: null,
              sustainment_summary: null,
            }
          : {}),
      },
    };
  } else if (projectTeam || projectPhase) {
    message = "Review this CI Project change.";
    recordProposal = {
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      why: message,
      ...(projectTeam
        ? {
            type: "project.assign_team_member",
            project_team_member_assign: {
              target: projectTeam[2],
              person: projectTeam[1],
              role: projectTeam[3],
            },
          }
        : {
            type: "project.complete_phase",
            project_phase_complete: {
              target: projectPhase![2],
              phase: projectPhase![1],
            },
          }),
    };
  } else if (maturity) {
    message = "Review this Maturity request.";
    recordProposal = {
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      why: message,
      ...maturity,
    };
  } else if (shopfloor) {
    if (setup?.siteName !== "Deserts Deluxe E2E") return null;
    const fiveS = shopfloor === "five-s";
    const options =
      workspaceKnowledge?.shopfloorStartOptions?.[fiveS ? "fiveS" : "gemba"];
    if (!options?.templates.length || !options.units.length) return null;
    const selected = workspaceAnswers?.find(
      (a) => a.fieldKey === "setup_shopfloor_unit",
    )?.value;
    if (selected && options.units.includes(selected)) {
      message = "Review the shop-floor activity before approving.";
      recordProposal = {
        type: fiveS ? "five_s_audit.start" : "gemba_walk.start",
        suggestion: null,
        action: null,
        unit: null,
        setup: {
          names: null,
          name: options.templates[0],
          review_target_days: null,
          threshold_percent: null,
          areas: [selected],
          email: null,
          display_name: null,
          access: null,
          pack: null,
        },
        why: "Start the approved shop-floor activity.",
      };
    } else {
      message = "Choose the applicable unit.";
      questionCard = {
        questions: [
          {
            id: "q1",
            prompt: fiveS
              ? "Choose the Step 11 5S audit unit"
              : "Choose the Step 11 Gemba walk unit",
            field_key: "setup_shopfloor_unit",
            options: [],
            allow_custom: false,
          },
        ],
      };
    }
  } else if (hypothesis) {
    message = "Review proposed hypothesis.";
    recordProposal = {
      type: "problem_solving.create_hypothesis",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: {
        target: hypothesis[1] ?? null,
        statement: hypothesis[2] ?? null,
        category: null,
        rationale: null,
      },
      why: "Add hypothesis after approval.",
    };
  } else if (caseActivation) {
    message = "Review case activation.";
    recordProposal = {
      type: "problem_solving.activate_case",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: null,
      case_activation: {
        target: caseActivation[1] ?? null,
        method: caseActivation[2] ?? null,
      },
      why: "Activate case after approval.",
    };
  } else if (stageMove) {
    message = "Review stage move.";
    recordProposal = {
      type: "problem_solving.move_stage",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: null,
      case_activation: null,
      stage_move: { target: stageMove[1] ?? null, stage: stageMove[2] ?? null },
      why: "Move stage after approval.",
    };
  } else if (gembaWalk) {
    message = "Review the approved walk operation.";
    const common = {
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: null,
      case_activation: null,
      stage_move: null,
      problem_solving_action: null,
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      why: "Save the walk change after approval.",
    };
    if (gembaStart)
      recordProposal = {
        ...common,
        type: "gemba.start_gemba_walk",
        gemba_walk_start: {
          definition: gembaStart[1],
          area: gembaStart[2],
          schedule: null,
        },
      };
    else if (gembaAnswer)
      recordProposal = {
        ...common,
        type: "gemba.upsert_gemba_walk_answer",
        gemba_answer_upsert: {
          target: gembaAnswer[1],
          question: gembaAnswer[2],
          answer: gembaAnswer[3],
          not_applicable: false,
        },
      };
    else if (gembaObservation)
      recordProposal = {
        ...common,
        type: "gemba.create_gemba_observation",
        gemba_observation_create: {
          target: gembaObservation[2],
          observation: gembaObservation[5],
          observation_type: gembaObservation[1]
            ?.toLowerCase()
            .replaceAll(" ", "_"),
          section: gembaObservation[3],
          question: gembaObservation[4],
          severity: null,
          priority: null,
        },
      };
    else if (gembaAction)
      recordProposal = {
        ...common,
        type: "gemba.create_gemba_action",
        gemba_action_create: {
          target: gembaAction[1],
          observation: gembaAction[2],
          assignee: gembaAction[3],
          due_date: gembaAction[4],
          title: gembaAction[5],
          description: null,
          priority: null,
          section: null,
          question: null,
        },
      };
    else if (gembaComplete)
      recordProposal = {
        ...common,
        type: "gemba.complete_gemba_walk",
        gemba_walk_complete: {
          target: gembaComplete[1],
          summary: gembaComplete[2] ?? null,
        },
      };
  } else if (fiveSAudit) {
    message = "Review the approved audit operation.";
    const op = fiveSAudit[1];
    const args = fiveSAudit[2]?.split("|").map((v) => v.trim() || null) ?? [];
    const common = {
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: null,
      case_activation: null,
      stage_move: null,
      problem_solving_action: null,
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      why: "Save the audit change after approval.",
    };
    if (op === "start")
      recordProposal = {
        ...common,
        type: "five_s.start_five_s_audit",
        five_s_audit_start: {
          standard: args[0] ?? null,
          area: args[1] ?? null,
          schedule: args[2] ?? null,
        },
      };
    else if (op === "answer")
      recordProposal = {
        ...common,
        type: "five_s.upsert_five_s_audit_answer",
        five_s_answer_upsert: {
          target: args[0] ?? null,
          question: args[1] ?? null,
          answer: args[2] ?? null,
          not_applicable:
            args[3] === "y" ? true : args[3] === "n" ? false : null,
        },
      };
    else if (op === "finding")
      recordProposal = {
        ...common,
        type: "five_s.create_five_s_finding",
        five_s_finding_create: {
          target: args[0] ?? null,
          observation: args[1] ?? null,
          section: args[2] ?? null,
          question: args[3] ?? null,
          severity: args[4] ?? null,
          priority: args[5] ?? null,
          action_required:
            args[6] === "y" ? true : args[6] === "n" ? false : null,
        },
      };
    else if (op === "action")
      recordProposal = {
        ...common,
        type: "five_s.create_five_s_action",
        five_s_action_create: {
          target: args[0] ?? null,
          title: args[1] ?? null,
          description: args[2] ?? null,
          assignee: args[3] ?? null,
          due_date: args[4] ?? null,
          priority: args[5] ?? null,
          section: args[6] ?? null,
          question: args[7] ?? null,
          finding: args[8] ?? null,
        },
      };
    else if (op === "complete")
      recordProposal = {
        ...common,
        type: "five_s.complete_five_s_audit",
        five_s_audit_complete: {
          target: args[0] ?? null,
        },
      };
  } else if (sustainCase) {
    message = "Review case change.";
    const op = sustainCase[1];
    const args = sustainCase[2]?.split("|").map((v) => v.trim() || null) ?? [];
    const editMode =
      args[2] === "r"
        ? "replace"
        : args[2] === "a"
          ? "append"
          : args[2] === "s"
            ? "set"
            : null;
    const common = {
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: null,
      case_activation: null,
      stage_move: null,
      problem_solving_action: null,
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      why: "Save case change after approval.",
    };
    if (op === "problem-statement")
      recordProposal = {
        ...common,
        type: "problem_solving.update_problem_solving_problem_statement",
        problem_statement_update: {
          target: args[0] ?? null,
          problem_statement: args[1] ?? null,
          edit_mode: editMode,
          find_text: args[3] ?? null,
        },
      };
    else if (op === "target-condition")
      recordProposal = {
        ...common,
        type: "problem_solving.update_problem_solving_target_condition",
        target_condition_update: {
          target: args[0] ?? null,
          target_condition: args[1] ?? null,
          edit_mode: editMode,
          find_text: args[3] ?? null,
        },
      };
    else if (op === "sustain-plan")
      recordProposal = {
        ...common,
        type: "problem_solving.upsert_problem_solving_sustain_plan",
        sustain_plan_upsert: {
          target: args[0] ?? null,
          standardised: args[1] ?? null,
          owner: args[2] ?? null,
          monitoring: args[3] ?? null,
          review_date: args[4] ?? null,
        },
      };
    else if (op === "lessons-learned")
      recordProposal = {
        ...common,
        type: "problem_solving.create_problem_solving_lessons_learned",
        lessons_learned_create: {
          target: args[0] ?? null,
          what_happened: args[1] ?? null,
          what_learned: args[2] ?? null,
          standardise: args[3] ?? null,
          apply_elsewhere: args[4] ?? null,
          notes: args[5] ?? null,
        },
      };
    else if (op === "close")
      recordProposal = {
        ...common,
        type: "problem_solving.close_problem_solving_case",
        case_close: {
          target: args[0] ?? null,
          closure_outcome: args[1] ?? null,
          rationale: args[2] ?? null,
        },
      };
  } else if (decision) {
    message = "Review decision.";
    const op = decision[1];
    const args = decision[2]?.split("|").map((v) => v.trim() || null) ?? [];
    const common = {
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: null,
      case_activation: null,
      stage_move: null,
      problem_solving_action: null,
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      why: "Save decision after approval.",
    };
    const target = args[0] ?? null;
    const selector = args[1] ?? null;
    const rationale = args[2] ?? null;
    if (op === "verify-cause")
      recordProposal = {
        ...common,
        type: "problem_solving.verify_cause_hypothesis",
        cause_verify: { target, hypothesis: selector, rationale },
      };
    else if (op === "reject-cause")
      recordProposal = {
        ...common,
        type: "problem_solving.reject_cause_hypothesis",
        cause_reject: { target, hypothesis: selector, rationale },
      };
    else if (op === "verify-item")
      recordProposal = {
        ...common,
        type: "problem_solving.verify_current_condition_item",
        current_condition_verify: { target, item: selector, rationale },
      };
    else if (op === "select-countermeasure")
      recordProposal = {
        ...common,
        type: "problem_solving.select_countermeasure",
        countermeasure_select: { target, countermeasure: selector, rationale },
      };
    else if (op === "reject-countermeasure")
      recordProposal = {
        ...common,
        type: "problem_solving.reject_countermeasure",
        countermeasure_reject: { target, countermeasure: selector, rationale },
      };
    else if (op === "link-causes")
      recordProposal = {
        ...common,
        type: "problem_solving.link_countermeasure_causes",
        countermeasure_cause_links: {
          target,
          countermeasure: selector,
          causes: args.slice(2).filter((v): v is string => v !== null).length
            ? args.slice(2).filter((v): v is string => v !== null)
            : null,
        },
      };
  } else if (hypothesisTest) {
    message = "Review hypothesis test.";
    const op = hypothesisTest[1];
    const args =
      hypothesisTest[2]?.split("|").map((v) => v.trim() || null) ?? [];
    const common = {
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: null,
      case_activation: null,
      stage_move: null,
      problem_solving_action: null,
      hypothesis_test_create: null,
      hypothesis_test_complete: null,
      hypothesis_test_cancel: null,
      why: "Save hypothesis test after approval.",
    };
    const target = args[0] ?? null,
      hypothesis = args[1] ?? null;
    if (op === "create") {
      recordProposal = {
        ...common,
        type: "problem_solving.create_hypothesis_test",
        hypothesis_test_create: {
          target,
          hypothesis,
          test_question: args[2] ?? null,
          expected_result: args[3] ?? null,
          method: args[4] ?? null,
          owner: args[5] ?? null,
          planned_date: args[6] ?? null,
        },
      };
    } else if (op === "complete") {
      recordProposal = {
        ...common,
        type: "problem_solving.complete_hypothesis_test",
        hypothesis_test_complete: {
          target,
          hypothesis,
          test: args[2] ?? null,
          actual_result: args[3] ?? null,
          conclusion:
            (["supports", "refutes", "inconclusive"] as const).find(
              (v) => v === args[4],
            ) ?? null,
        },
      };
    } else {
      recordProposal = {
        ...common,
        type: "problem_solving.cancel_hypothesis_test",
        hypothesis_test_cancel: {
          target,
          hypothesis,
          test: args[2] ?? null,
          reason: args[3] ?? null,
        },
      };
    }
  } else if (psAction) {
    message = "Review linked action.";
    recordProposal = {
      type: "problem_solving.create_action",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: null,
      case_activation: null,
      stage_move: null,
      problem_solving_action: {
        target: psAction[1] ?? null,
        context_role: psAction[2] ?? null,
        linked_item: psAction[3] ?? null,
        title: psAction[4] ?? null,
        description: null,
        expected_result: null,
        priority: null,
        due_date: null,
        assignee: null,
      },
      why: "Create linked action after approval.",
    };
  } else if (countermeasure) {
    message = "Review countermeasure.";
    recordProposal = {
      type: "problem_solving.create_countermeasure",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: {
        target: countermeasure[1] ?? null,
        title: countermeasure[2] ?? null,
        description: countermeasure[3] ?? null,
        rationale: countermeasure[4] ?? null,
      },
      why: "Add countermeasure after approval.",
    };
  } else if (currentConditionItem) {
    message = "Review current condition item.";
    recordProposal = {
      type: "problem_solving.create_current_condition_item",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: {
        target: currentConditionItem[1] ?? null,
        category: (currentConditionItem[2] ?? null) as
          (typeof CURRENT_CONDITION_CATEGORIES)[number] | null,
        statement: currentConditionItem[3] ?? null,
      },
      why: "Add current condition item after approval.",
    };
  } else if (containment) {
    message = "Review proposed containment.";
    recordProposal = {
      type: "problem_solving.create_containment",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: {
        target: containment[1] ?? null,
        description: containment[2] ?? null,
        rationale: null,
      },
      why: "Add containment after approval.",
    };
  } else if (standaloneBenefit) {
    message = "Review standalone Benefit.";
    recordProposal = {
      type: "benefit.create_standalone",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: {
        benefit_class: standaloneBenefit[1] ?? null,
        benefit_type: null,
        unit: null,
        title: standaloneBenefit[2] ?? null,
        description: null,
      },
      why: "Create standalone Benefit after approval.",
    };
  } else if (projectAction) {
    message = "Review linked Action.";
    recordProposal = {
      type: "project.create_action",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: {
        target: projectAction[1] ?? null,
        title: projectAction[2] ?? null,
        due_date: null,
        description: null,
      },
      why: "Create Action after approval.",
    };
  } else if (projectBenefit) {
    message = "Review linked Benefit draft.";
    recordProposal = {
      type: "project.create_benefit",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: {
        target: projectBenefit[1] ?? null,
        benefit_class: projectBenefit[2] ?? null,
        benefit_type: null,
        title: null,
        description: null,
      },
      why: "Create Benefit draft after approval.",
    };
  } else if (suggestionAction) {
    message = "Review the linked Action.";
    recordProposal = {
      type: "suggestion.create_action",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: {
        target: suggestionAction[1] ?? null,
        title: null,
        description: null,
        due_date: null,
      },
      why: "Create linked Action after approval.",
    };
  } else if (suggestionProject) {
    message = "Review the linked Project draft.";
    recordProposal = {
      type: "suggestion.create_project",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: { target: suggestionProject[1] ?? null },
      why: "Create linked CI Project after approval.",
    };
  } else if (suggestionImplement) {
    message = "Review the implementation.";
    recordProposal = {
      type: "suggestion.implement",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: {
        target: suggestionImplement[1] ?? null,
        implementation_summary: null,
        employee_outcome: suggestionImplement[2] ?? null,
      },
      why: "Mark implemented after explicit approval.",
    };
  } else if (recognitionAward) {
    message = "Review the recognition award.";
    recordProposal = {
      type: "recognition.award",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: {
        recipient: recognitionAward[1] ?? null,
        recognition_type: null,
        title: recognitionAward[2] ?? null,
        message: recognitionAward[3] ?? null,
        unit: null,
      },
      why: "Award recognition after explicit approval.",
    };
  } else if (suggestionReview) {
    message = "Review the Suggestion action.";
    recordProposal = {
      type: "suggestion.review",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: {
        operation: suggestionReview[1] as "claim" | "approve" | "decline",
        target: "LeanAI review fixture",
        impact: null,
        effort: null,
        reviewer_notes: suggestionReview[2] ?? null,
        employee_feedback: suggestionReview[3] ?? null,
        implementation_recommendation: null,
      },
      why: "Review this Suggestion after explicit approval.",
    };
  } else if (scheduleUpdate) {
    message = "Review the schedule change.";
    recordProposal = {
      type: "schedule.update",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      schedule: {
        operation:
          scheduleUpdate === "edit"
            ? "update"
            : (scheduleUpdate as "deactivate" | "reactivate"),
        target: "LeanAI weekly schedule",
        target_unit: null,
        activity_kind: null,
        activity: null,
        unit: null,
        title: null,
        frequency: scheduleUpdate === "edit" ? "weekly" : null,
        interval: null,
        weekdays: scheduleUpdate === "edit" ? ["tuesday"] : null,
        monthly_day: null,
        start_date: null,
        local_time: null,
        all_day: null,
        end_date: null,
        owner: null,
        description: null,
        clear_end_date: false,
        clear_description: false,
      },
      why: "Change the existing schedule after approval.",
    };
  } else if (scheduleKind) {
    message = "Review the weekly schedule.";
    recordProposal = {
      type: "schedule.create",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      schedule: {
        activity_kind: scheduleKind === "five-s" ? "five_s" : "gemba",
        activity: null,
        unit: null,
        title: "LeanAI weekly schedule",
        frequency: "weekly",
        interval: null,
        weekdays: ["monday"],
        monthly_day: null,
        start_date: new Date(Date.now() + 7 * 86400000)
          .toISOString()
          .slice(0, 10),
        local_time: "09:00",
        all_day: false,
        end_date: null,
        owner: null,
        description: null,
      },
      why: "Create a recurring schedule after approval.",
    };
  } else if (asksActionUpdate) {
    if (!workspaceKnowledge?.actionUpdateInChat) return null;
    message = "Review the requested Action update.";
    recordProposal = {
      type: "action.update",
      suggestion: null,
      unit: null,
      setup: null,
      action: {
        updates: [
          {
            action:
              asksActionUpdate === "done"
                ? "LeanAI packing action to complete"
                : "LeanAI packing action to reschedule",
            status: asksActionUpdate === "done" ? "completed" : null,
            due_date: asksActionUpdate === "reschedule" ? "2027-01-08" : null,
            clear_due_date: false,
            priority: null,
            assignee: asksActionUpdate === "reschedule" ? "me" : null,
          },
        ],
      },
      why: "Update the existing Action after explicit approval.",
    };
  } else if (asksUnitUpdate) {
    if (
      !workspaceKnowledge?.unitCreateInChat ||
      workspaceKnowledge.siteStructure?.site !== "Deserts Deluxe E2E"
    )
      return null;
    message = "Review the five departments under Operations.";
    recordProposal = {
      type: "unit.update",
      suggestion: null,
      action: null,
      setup: null,
      unit: {
        updates: [
          "Preparation",
          "Production",
          "Primary Packing",
          "Secondary Packing",
          "Warehouse & Logistics",
        ].map((name) => ({
          name,
          unit_type: "department",
          new_name: null,
          parent: null,
          current_parent: "Operations",
        })),
      },
      why: "Reclassify existing units without creating duplicates.",
    };
  } else if (asksHierarchy) {
    if (
      !workspaceKnowledge?.unitCreateInChat ||
      workspaceKnowledge.siteStructure?.site !== "Deserts Deluxe E2E" ||
      !workspaceKnowledge.siteStructure.units.some(
        ([name, type]) => name === "Operations" && type === "department",
      ) ||
      setupActions.includes("site_structure")
    )
      return null;
    message = "Review the new area and line under Operations.";
    recordProposal = {
      type: "unit.create",
      suggestion: null,
      action: null,
      setup: null,
      unit: {
        parent: "active_site",
        units: [
          { name: "Operations", unit_type: "department", parent: "site" },
          { name: "Mixing", unit_type: "area", parent: "Operations" },
          { name: "Line 1", unit_type: "line", parent: "Mixing" },
        ],
      },
      why: "Add the missing hierarchy without duplicating Operations.",
    };
  } else if (asksAssessment || assessmentAnswer) {
    const options = workspaceKnowledge?.maturityAssessmentOptions;
    if (
      setup?.siteName !== "Deserts Deluxe 6B E2E" ||
      !setupActions.includes("site_maturity_assessment") ||
      !options?.types.length ||
      !options.frameworks.length
    )
      return null;
    const answer = workspaceAnswers?.find(
      (a) => a.fieldKey === "setup_maturity_assessment_type",
    )?.value;
    if (
      assessmentAnswer &&
      (answer === "self" || answer === "formal") &&
      options.types.includes(answer)
    ) {
      message = "Review the site assessment before approving.";
      recordProposal = {
        type: "maturity_assessment.start",
        suggestion: null,
        action: null,
        unit: null,
        setup: {
          names: null,
          name: answer,
          review_target_days: null,
          threshold_percent: null,
          areas: null,
          email: null,
          display_name: null,
          access: null,
          pack: null,
        },
        why: "Start the site assessment.",
      };
    } else {
      message = "Choose the assessment type.";
      questionCard = {
        questions: [
          {
            id: "q1",
            prompt: "Choose the Step 10 Maturity assessment type",
            field_key: "setup_maturity_assessment_type",
            options: [],
            allow_custom: false,
          },
        ],
      };
    }
  } else if (draftKind) {
    const options =
      draftKind === "case"
        ? workspaceKnowledge?.formOptions?.problemSolving
        : workspaceKnowledge?.formOptions?.projects;
    const field =
      draftKind === "case" ? "problem_solving_priority" : "project_priority";
    if (options?.canCreate && options.priorities?.includes("high")) {
      if (
        workspaceAnswers?.some(
          (a) => a.fieldKey === field && a.value === "high",
        )
      ) {
        const common = {
          title:
            draftKind === "case"
              ? "Step 8 packing defect"
              : "Step 8 reduce packing rework",
          owner_membership_id: null,
          problem_statement: "Packing defects cause rework.",
          priority: "high",
        };
        message = "Review the draft, then click Approve & Create.";
        recordProposal = {
          type:
            draftKind === "case"
              ? "problem_solving_case.create"
              : "project.create",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case:
            draftKind === "case"
              ? {
                  ...common,
                  organisation_unit_id: null,
                  severity: "major",
                  method_version_id: null,
                }
              : null,
          project:
            draftKind === "project"
              ? {
                  ...common,
                  unit_id: null,
                  objective: "Reduce rework",
                  expected_impact_summary: null,
                  methodology_version_id: null,
                }
              : null,
          why: "Review a targeted improvement.",
        };
      } else {
        message = "Which priority should the draft have?";
        questionCard = {
          questions: [
            {
              id: "q1",
              prompt:
                draftKind === "case"
                  ? "Step 8 case priority"
                  : "Step 8 project priority",
              field_key: field,
              options: options.priorities.map((value) => ({
                value,
                label: value,
              })),
              allow_custom: false,
            },
          ],
        };
      }
    }
  } else if (attachMode) {
    const received = attachments?.map((file) => {
      if (file.kind === "image") return `${file.name} (image)`;
      if (file.name.toLowerCase().endsWith(".csv")) {
        const rowText = file.excerpt.replace(
          /"(?:[^"]|"")*"(?=,|\r|\n|$)/gu,
          '"…"',
        );
        const rows = rowText.trimEnd()
          ? rowText.trimEnd().split(/\r\n|\r|\n/u).length
          : 0;
        return `${file.name} (text, ${rows} rows${file.truncated ? ", excerpt" : ""})`;
      }
      return `${file.name} (text)`;
    });
    message =
      `Scope: ${extractWorkspaceScope(user) ?? "All sites"}. ` +
      (received?.length
        ? `Attachments received: ${received.join(", ")}.`
        : "No attachments received.");
    if (
      received?.length &&
      attachMode === "suggestion" &&
      suggestions?.canSubmit &&
      programme &&
      category
    ) {
      message += " Review the suggestion, then click Approve & Create.";
      recordProposal = {
        type: "suggestion.create",
        suggestion: {
          programme_version_id: programme.id,
          category_id: category.id,
          title: "Improve packing label durability",
          problem_or_opportunity: "Paper labels tear during packing.",
          proposed_idea: "Try durable labels on one shift.",
          expected_benefit_summary: null,
        },
        action: null,
        unit: null,
        setup: null,
        why: "Try a small change first.",
      };
    } else if (received?.length && attachMode === "case") {
      const options = workspaceKnowledge?.formOptions?.problemSolving;
      const unit = options?.units?.[0];
      const owner = options?.owners?.find(
        (person) => person.displayName === "Me",
      );
      if (
        options?.canCreate &&
        unit &&
        owner &&
        options.priorities?.includes("high")
      ) {
        message +=
          " Review the Problem Solving case draft, then click Approve & Create.";
        recordProposal = {
          type: "problem_solving_case.create",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          project: null,
          problem_solving_case: {
            title: "Step 9 photo packing defect",
            organisation_unit_id: unit.id,
            owner_membership_id: owner.membershipId,
            problem_statement:
              "Investigate the packing defect observed in the temporary attachment.",
            priority: "high",
            severity: null,
            method_version_id: null,
          },
          why: "Investigate the observed defect.",
        };
      }
    }
  } else if (setup6b && target6b) {
    message = "Review the setup before approving.";
    recordProposal = {
      type: target6b[1],
      suggestion: null,
      action: null,
      unit: null,
      setup: {
        names: null,
        name: null,
        review_target_days: null,
        threshold_percent: null,
        areas: null,
        email: kind6b === "people" ? setup6b[2] : null,
        display_name: kind6b === "people" ? "Trial Operator" : null,
        access: kind6b === "people" ? "operator" : null,
        pack: null,
      },
      why: "Prepare the approved setup for this fixture.",
    };
  } else if (isStarter) {
    if (starterKind === "methodology" && !methodologyAnswer) {
      message = "Choose an organisation-wide starter.";
      questionCard = {
        questions: [
          {
            id: "q1",
            prompt: "Choose a CI methodology starter",
            field_key: "setup_ci_methodology",
            options: [],
            allow_custom: false,
          },
        ],
      };
    } else if (starterKind === "methodology") {
      const key = workspaceAnswers?.find(
        (a) => a.fieldKey === "setup_ci_methodology",
      )?.value;
      if (
        key &&
        ["dmaic", "pdca", "kaizen-event", "basic-improvement"].includes(key)
      ) {
        message =
          "Review the CI methodology starter, then click Approve & Create.";
        recordProposal = {
          type: "ci_methodology_starter.publish",
          suggestion: null,
          action: null,
          unit: null,
          setup: {
            names: null,
            name: key,
            review_target_days: null,
            threshold_percent: null,
            areas: null,
            email: null,
            display_name: null,
            access: null,
            pack: null,
          },
          why: "Publish a starter for the organisation.",
        };
      }
    } else if (starterKind === "categories" && !starterAnswers) {
      message = "Which organisation-wide category names should we start with?";
      questionCard = {
        questions: [
          {
            id: "q1",
            prompt: "Which category names, separated by commas?",
            field_key: "setup_category_names",
            options: [],
            allow_custom: true,
          },
        ],
      };
    } else {
      message = "Review the starter setup before approving.";
      recordProposal = {
        type: {
          categories: "suggestion_categories.create",
          programme: "suggestion_programme.publish",
          "5s": "five_s_quick_start.publish",
          gemba: "gemba_quick_start.publish",
        }[starterKind],
        suggestion: null,
        action: null,
        unit: null,
        setup: {
          names:
            starterKind === "categories"
              ? ["Foundation Safety", "Foundation Quality"]
              : null,
          name:
            starterKind === "programme" ? "E2E Improvement Suggestions" : null,
          review_target_days: starterKind === "programme" ? 10 : null,
          threshold_percent: starterKind === "5s" ? 85 : null,
          email: null,
          display_name: null,
          access: null,
          pack: null,
          areas:
            starterKind === "5s" || starterKind === "gemba"
              ? "all_site_areas"
              : null,
        },
        why: "Start from the agreed site setup.",
      };
    }
  } else if (asksSiteSetup && isBlankSetupFixture) {
    message =
      "Site structure comes first: people, standards, and schedules need a place to attach.";
    questionCard = {
      questions: [
        {
          id: "q1",
          prompt:
            "Which units do you want to create? Separate names with commas.",
          field_key: "unit_name",
          options: [],
          allow_custom: true,
        },
        {
          id: "q2",
          prompt: "Which unit type?",
          field_key: "unit_type",
          options: COMMON_UNIT_TYPES.map(({ value, label }) => ({
            value,
            label,
          })),
          allow_custom: false,
        },
      ],
    };
  } else if (
    siteSetupAnswers &&
    isBlankSetupFixture &&
    workspaceAnswers?.some(
      ({ fieldKey, value }) => fieldKey === "unit_type" && value === "area",
    )
  ) {
    message = "Review the areas, then click Approve & Create.";
    recordProposal = {
      type: "unit.create",
      suggestion: null,
      action: null,
      unit: {
        parent: "active_site",
        units: [
          { name: "Packing", unit_type: "area" },
          { name: "Oven", unit_type: "area" },
        ],
      },
      setup: null,
      why: "Create these areas so people and work can be assigned.",
    };
  } else if (
    asksSuggestion &&
    programme &&
    category &&
    suggestions?.canSubmit
  ) {
    message =
      "Which programme and category should we use, and what did you notice?";
    questionCard = {
      questions: [
        {
          id: "q1",
          prompt: "Which published programme?",
          field_key: "programme_version_id",
          options: programmeOptions,
          allow_custom: false,
        },
        {
          id: "q2",
          prompt: "Which category?",
          field_key: "category_id",
          options: categoryOptions,
          allow_custom: false,
        },
        {
          id: "q3",
          prompt: "What have you noticed?",
          field_key: "problem_or_opportunity",
          options: [],
          allow_custom: true,
        },
      ],
    };
  } else if (
    suggestionAnswers &&
    programme &&
    category &&
    suggestions?.canSubmit &&
    workspaceAnswers?.some(
      ({ fieldKey, value }) =>
        fieldKey === "programme_version_id" && value === programme.id,
    ) &&
    workspaceAnswers.some(
      ({ fieldKey, value }) =>
        fieldKey === "category_id" && value === category.id,
    )
  ) {
    message = "Review the suggestion, then click Approve & Create.";
    recordProposal = {
      type: "suggestion.create",
      suggestion: {
        programme_version_id: programme.id,
        category_id: category.id,
        title: "Use durable labels in packing",
        problem_or_opportunity: "Paper labels tear during packing.",
        proposed_idea: "Try durable labels on one shift.",
        expected_benefit_summary: null,
      },
      action: null,
      unit: null,
      setup: null,
      why: "Try a small change first.",
    };
  } else if (asksAction && priorities?.includes("high")) {
    message = "What action should we create, and what priority should it have?";
    questionCard = {
      questions: [
        {
          id: "q1",
          prompt: "What should the action be called?",
          field_key: "action_title",
          options: [],
          allow_custom: true,
        },
        {
          id: "q2",
          prompt: "Which priority?",
          field_key: "priority",
          options: priorities.map((value) => ({
            label: value.charAt(0).toUpperCase() + value.slice(1),
            value,
          })),
          allow_custom: false,
        },
      ],
    };
  } else if (
    actionAnswers &&
    priorities?.includes("high") &&
    workspaceAnswers?.some(
      ({ fieldKey, value }) => fieldKey === "priority" && value === "high",
    )
  ) {
    message = "Review the action, then click Approve & Create.";
    recordProposal = {
      type: "action.create",
      suggestion: null,
      action: {
        title: "Inspect the packing label printer",
        description: null,
        priority: "high",
        due_date: null,
        assignee_membership_id: null,
      },
      unit: null,
      setup: null,
      why: "Check the printer before the next trial.",
    };
  }
  return {
    outputText: message,
    parsedJson: {
      message,
      next_step_label: "",
      next_step_route: "",
      permission_note: "",
      follow_up_prompts: ["Which area needs help?"],
      proposal: null,
      question_card: questionCard,
      record_proposal: recordProposal
        ? {
            problem_solving_case: null,
            project: null,
            schedule: null,
            suggestion_review: null,
            recognition: null,
            suggestion_implementation: null,
            suggestion_project: null,
            suggestion_action: null,
            hypothesis: null,
            stage_move: null,
            countermeasure: null,
            problem_solving_action: null,
            hypothesis_test_create: null,
            hypothesis_test_complete: null,
            hypothesis_test_cancel: null,
            problem_statement_update: null,
            target_condition_update: null,
            sustain_plan_upsert: null,
            lessons_learned_create: null,
            case_close: null,
            five_s_audit_start: null,
            five_s_answer_upsert: null,
            five_s_finding_create: null,
            five_s_action_create: null,
            five_s_audit_complete: null,
            maturity_assessment_start: null,
            maturity_answer_upsert: null,
            maturity_note_upsert: null,
            maturity_action_create: null,
            maturity_self_complete: null,
            maturity_formal_submit: null,
            project_team_member_assign: null,
            project_phase_complete: null,
            project_lifecycle: null,
            project_charter: null,
            project_metric: null,
            project_measurement: null,
            training_participant: null,
            benefit_lifecycle: null,
            gemba_walk_start: null,
            gemba_answer_upsert: null,
            gemba_observation_create: null,
            gemba_action_create: null,
            gemba_walk_complete: null,

            cause_verify: null,
            cause_reject: null,
            current_condition_verify: null,
            countermeasure_select: null,
            countermeasure_reject: null,
            countermeasure_cause_links: null,

            case_activation: null,
            current_condition_item: null,
            containment: null,
            standalone_benefit: null,
            project_action: null,
            project_benefit: null,
            ...recordProposal,
          }
        : null,
    },
    toolCalls: [],
    usage: {
      inputTokens: 40,
      outputTokens: 90,
      cachedInputTokens: 0,
      reasoningTokens: 0,
    },
  };
}

function extractWorkspaceScope(lastUser: string): string | null {
  const [marker, payload] = lastUser.split("\n", 2);
  if (marker !== "UNTRUSTED_ORGANISATION_DATA_START" || !payload) return null;
  try {
    const { workspaceKnowledge } = JSON.parse(payload) as {
      workspaceKnowledge?: {
        scope?: { mode: string; activeSiteName: string | null };
      };
    };
    if (!workspaceKnowledge?.scope) return null;
    return workspaceKnowledge.scope.mode === "site"
      ? workspaceKnowledge.scope.activeSiteName
      : "All sites";
  } catch {
    return null;
  }
}

function extractUntrustedOrganisationName(lastUser: string): string | null {
  const nameMatch = lastUser.match(
    /"organisation_name"\s*:\s*"((?:\\.|[^"\\])*)"/,
  );
  if (nameMatch?.[1]) {
    return nameMatch[1];
  }
  const nestedMatch = lastUser.match(
    /"organisation"\s*:\s*\{[^}]*"name"\s*:\s*"((?:\\.|[^"\\])*)"/,
  );
  return nestedMatch?.[1] ?? null;
}

function isOrganisationNameQuestion(lastUser: string): boolean {
  const request = extractUserRequest(lastUser).toLowerCase();
  return (
    request.includes("organisation name") ||
    request.includes("organization name") ||
    request.includes("what is our organisation") ||
    request.includes("what is our organization")
  );
}

function isExplicitExternalResearchRequest(lastUser: string): boolean {
  const request = extractUserRequest(lastUser).toLowerCase();
  return (
    request.includes("research") ||
    request.includes("search") ||
    request.includes("on the web") ||
    request.includes("online") ||
    /\blatest\b/.test(request) ||
    /\brecent\b/.test(request) ||
    request.includes("current best") ||
    request.includes("iso 9001")
  );
}
