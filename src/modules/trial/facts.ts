import type { OrganisationTrial } from "@/modules/trial/schema";

/** Facts LeanAI may repeat. Every value comes from the trial record. */
export function trialGuidanceFacts(trial: OrganisationTrial): string[] {
  if (!trial.active) return [];

  const facts = [
    `This organisation is on an internal 30-day ${trial.planCode} trial. No card is required. Site limit: ${trial.siteLimit}.`,
    `LeanAI credit cap during the trial: ${trial.leanAiCreditCap} credits.`,
  ];

  if (trial.readOnly) {
    facts.push(
      "The trial has ended. The organisation is read-only until a subscription is paid. Do not suggest creating, inviting, uploading, or running LeanAI.",
    );
  } else {
    facts.push(
      `Days left: ${trial.daysLeft}. Trial ends at ${trial.expiresAt}.`,
    );
  }

  for (const step of trial.setup) {
    facts.push(
      `${step.done ? "Done" : "Not done"}: ${step.label}. Route: ${step.route}.`,
    );
  }

  if (trial.nextStep) {
    facts.push(
      `Next setup step from recorded data: ${trial.nextStep.label}. Route: ${trial.nextStep.route}.`,
    );
  } else {
    facts.push(
      "Every recorded setup step is already done. Do not invent a missing step.",
    );
  }

  return facts;
}
