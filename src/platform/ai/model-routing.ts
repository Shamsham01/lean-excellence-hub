import type { AiEnvironment } from "@/platform/ai/config";
import type { AiLogicalModelClass, AiSessionMode } from "@/platform/ai/types";
import { AI_LOGICAL_MODEL_CLASSES } from "@/platform/ai/types";

/**
 * Official OpenAI Responses API identifiers (not ChatGPT product names).
 * Checked against OpenAI model docs on 2026-10-26 and 2026-12-08:
 * - gpt-6-luna — $0.10 / $0.50 per 1M tokens; every non-Problem-Solving LeanAI use
 * - gpt-6.1-terra — $1 / $5 per 1M tokens; all Problem Solving (PPS) modes
 * - gpt-6.1-sol — $2 / $10 per 1M tokens; no longer a default
 *
 * Cost-saving routing while we build (founder decision, 8 Dec 2026):
 * - Problem Solving (facilitate, ask, review, challenge, stage drafts) uses the
 *   `standard` tier, gpt-6.1-terra, overridable with AI_MODEL_STANDARD.
 * - Every other LeanAI task (coach explain, workspace assistant, 5S/Gemba and
 *   skills setup builders, maturity framework builder, complex reasoning) uses
 *   the `economy` tier, gpt-6-luna, overridable with AI_MODEL_ECONOMY.
 *
 * The tiers are deliberately split this way so a deployment that still sets
 * AI_MODEL_DEFAULT (previously the Problem Solving model, gpt-6.1-sol) cannot
 * pull Problem Solving back onto Sol, and a deployment that still sets
 * AI_MODEL_DEEP cannot pull a non-Problem-Solving task onto Sol.
 *
 * `gpt-4.1-nano` was retired on 2026-10-23 and must not be a default.
 */
export const AI_MODEL_CLASS_DEFAULTS: Record<AiLogicalModelClass, string> = {
  economy: "gpt-6-luna",
  standard: "gpt-6.1-terra",
  deep: "gpt-6-luna",
};

export const AI_MODEL_CLASS_PURPOSES: Record<AiLogicalModelClass, string> = {
  economy:
    "All non-Problem-Solving LeanAI: explanations, workspace assistant, setup and framework builders",
  standard: "All Problem Solving modes",
  deep: "Unused by default; non-Problem-Solving complex reasoning uses economy",
};

export const COACH_AI_TASKS = [
  "explain",
  "explain_follow_up",
  "setup_conversation",
  "workspace_assistant",
  "framework_builder",
  "setup_builder",
  "complex_reasoning",
] as const;

export type CoachAiTask = (typeof COACH_AI_TASKS)[number];

export function isAiLogicalModelClass(
  value: string,
): value is AiLogicalModelClass {
  return (AI_LOGICAL_MODEL_CLASSES as readonly string[]).includes(value);
}

export function resolveLogicalModelId(
  modelClass: AiLogicalModelClass,
  environment: AiEnvironment,
): string {
  switch (modelClass) {
    case "economy":
      return (
        environment.AI_MODEL_ECONOMY?.trim() || AI_MODEL_CLASS_DEFAULTS.economy
      );
    case "standard":
      return (
        environment.AI_MODEL_STANDARD?.trim() ||
        AI_MODEL_CLASS_DEFAULTS.standard
      );
    case "deep":
      return environment.AI_MODEL_DEEP?.trim() || AI_MODEL_CLASS_DEFAULTS.deep;
    default: {
      const exhaustive: never = modelClass;
      return exhaustive;
    }
  }
}

/** Every non-Problem-Solving Coach, assistant and builder task uses economy (Luna). */
export function selectCoachTaskModelClass(
  task: CoachAiTask,
): AiLogicalModelClass {
  switch (task) {
    case "explain":
    case "explain_follow_up":
    case "setup_conversation":
    case "workspace_assistant":
    case "framework_builder":
    case "setup_builder":
    case "complex_reasoning":
      return "economy";
    default: {
      const exhaustive: never = task;
      return exhaustive;
    }
  }
}

export function assertModelClassNotEscalated(
  requested: AiLogicalModelClass,
  allowed: AiLogicalModelClass,
): void {
  const rank: Record<AiLogicalModelClass, number> = {
    economy: 0,
    standard: 1,
    deep: 2,
  };
  if (rank[requested] > rank[allowed]) {
    throw new Error(
      `Logical model class '${requested}' is not permitted for this task (max '${allowed}').`,
    );
  }
}

/** Problem Solving uses the standard tier (Terra) and never AI_MODEL_DEFAULT. */
export function problemSolvingModelId(environment: AiEnvironment): string {
  return resolveLogicalModelId("standard", environment);
}

/** Every Problem Solving mode (facilitate, ask, review, challenge) uses Terra. */
export function selectProblemSolvingModelId(
  mode: AiSessionMode,
  environment: AiEnvironment,
): string {
  switch (mode) {
    case "facilitate":
    case "ask":
    case "review":
    case "challenge":
      return problemSolvingModelId(environment);
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}
