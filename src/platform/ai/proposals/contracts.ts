import { z } from "zod";

import {
  HYPOTHESIS_CATEGORIES,
  normalizeFishboneCategory,
} from "@/lib/problem-solving/hypothesis";
import { CURRENT_CONDITION_CATEGORIES } from "@/lib/problem-solving/types";
import type { AiProposalType } from "@/platform/ai/types";

export const hypothesisTestPlanSchema = z
  .object({
    test_question: z.string().trim().min(1).max(2000),
    expected_result: z.string().trim().min(1).max(2000),
    method: z.string().trim().min(1).max(4000),
  })
  .strict();

export const HYPOTHESIS_TEST_PLAN_JSON_SCHEMA = {
  type: "object",
  properties: {
    test_question: { type: "string" },
    expected_result: { type: "string" },
    method: { type: "string" },
  },
  required: ["test_question", "expected_result", "method"],
  additionalProperties: false,
} as const;

export const proposalPayloadSchemas = {
  current_condition_item: z
    .object({
      category: z.enum(CURRENT_CONDITION_CATEGORIES),
      statement: z.string().trim().min(1).max(2000),
    })
    .strict(),
  hypothesis: z
    .object({
      statement: z.string().trim().min(1).max(2000),
      category: z.string().optional(),
      rationale: z.string().optional(),
      parent_hypothesis_id: z.string().uuid().optional(),
      analysis_node_id: z.string().uuid().optional(),
      // Persisted proposals from before the combined card can still be reviewed.
      first_test: hypothesisTestPlanSchema.optional(),
    })
    .strict(),
  hypothesis_test: hypothesisTestPlanSchema.extend({
    hypothesis_id: z.string().uuid(),
  }),
  containment: z
    .object({
      description: z.string().min(1),
      rationale: z.string().optional(),
    })
    .strict(),
  countermeasure: z
    .object({
      title: z.string().min(1),
      description: z.string().optional(),
      rationale: z.string().optional(),
      hypothesis_ids: z.array(z.string().uuid()).optional(),
    })
    .strict(),
  universal_action: z
    .object({
      title: z.string().min(1),
      description: z.string().optional(),
      context_role: z.enum(["containment", "countermeasure", "sustainment"]),
    })
    .strict(),
  effectiveness_check: z
    .object({
      criterion: z.string().min(1),
      baseline_description: z.string().optional(),
      target_description: z.string().optional(),
    })
    .strict(),
  sustainment_item: z
    .object({
      what: z.string().min(1),
      check_method: z.string().optional(),
    })
    .strict(),
  session_question: z
    .object({
      session_id: z.string().uuid(),
      body: z.string().min(1),
    })
    .strict(),
  session_summary: z
    .object({
      session_id: z.string().uuid(),
      body: z.string().min(1),
    })
    .strict(),
  lessons_learned: z
    .object({
      what_happened: z.string().min(1),
      what_learned: z.string().min(1),
      standardise: z.string().optional(),
      apply_elsewhere: z.string().optional(),
      notes: z.string().optional(),
    })
    .strict(),
  problem_statement: z
    .object({
      statement: z.string().trim().min(1).max(4000),
    })
    .strict(),
  target_condition: z
    .object({
      statement: z.string().trim().min(1).max(4000),
    })
    .strict(),
  five_why_chain: z
    .object({
      extends_analysis_id: z.string().uuid().optional(),
      title: z.string().trim().min(1).max(200).optional(),
      steps: z
        .array(
          z
            .object({
              label: z.string().trim().min(1).max(500),
              evidence: z.string().trim().max(2000).optional(),
            })
            .strict(),
        )
        .min(1)
        .max(7),
      root_cause_summary: z.string().trim().max(2000).optional(),
    })
    .strict(),
  fishbone_cause: z
    .object({
      analysis_id: z.string().uuid().optional(),
      analysis_title: z.string().trim().min(1).max(200).optional(),
      label: z.string().trim().min(1).max(500),
      category: z.preprocess(
        (value) =>
          typeof value === "string" ? normalizeFishboneCategory(value) : value,
        z.enum(HYPOTHESIS_CATEGORIES),
      ),
      parent_node_id: z.string().uuid().optional(),
    })
    .strict(),
} satisfies Record<AiProposalType, z.ZodType>;

export type ProposalPayload<T extends AiProposalType> = z.infer<
  (typeof proposalPayloadSchemas)[T]
>;

export function validateProposalPayload<T extends AiProposalType>(
  proposalType: T,
  payload: unknown,
): ProposalPayload<T> {
  return proposalPayloadSchemas[proposalType].parse(
    payload,
  ) as ProposalPayload<T>;
}

export function safeValidateProposalPayload<T extends AiProposalType>(
  proposalType: T,
  payload: unknown,
) {
  return proposalPayloadSchemas[proposalType].safeParse(payload);
}

export const hypothesisWithFirstTestSchema =
  proposalPayloadSchemas.hypothesis.required({ first_test: true });

export function safeValidateDraftProposalPayload(
  proposalType: AiProposalType,
  payload: unknown,
) {
  return proposalType === "hypothesis"
    ? hypothesisWithFirstTestSchema.safeParse(payload)
    : safeValidateProposalPayload(proposalType, payload);
}

export const PROPOSAL_VALIDATION_USER_MESSAGE =
  "This AI proposal no longer matches the required case format. Please regenerate or edit the proposal.";

export function formatProposalAcceptanceError(error: unknown): string {
  if (error instanceof z.ZodError) {
    return PROPOSAL_VALIDATION_USER_MESSAGE;
  }
  if (error instanceof Error) {
    return error.message;
  }
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    ["55000", "22023", "42501", "P0002"].includes(error.code) &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim()
  ) {
    return error.message;
  }
  return "Could not accept proposal.";
}

export function sanitizeEnvelopeProposals(
  proposals: Array<{
    proposal_type: AiProposalType;
    payload: Record<string, unknown>;
    explanation: string;
  }>,
): Array<{
  proposal_type: AiProposalType;
  payload: Record<string, unknown>;
  explanation: string;
}> {
  const validated: Array<{
    proposal_type: AiProposalType;
    payload: Record<string, unknown>;
    explanation: string;
  }> = [];

  for (const proposal of proposals) {
    const result = safeValidateDraftProposalPayload(
      proposal.proposal_type,
      proposal.payload,
    );
    if (!result.success) {
      continue;
    }

    validated.push({
      proposal_type: proposal.proposal_type,
      payload: result.data as Record<string, unknown>,
      explanation: proposal.explanation,
    });
  }

  return validated;
}
