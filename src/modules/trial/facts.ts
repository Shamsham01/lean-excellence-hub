import { formatLeanAiAllowanceGbp } from "@/modules/billing/leanai-credit-policy";
import type { OrganisationTrial, TrialStep } from "@/modules/trial/schema";

const TRIAL_GUIDANCE =
  "A step marked Done means at least one record exists, not that the step is finished or done well. Say 'you've started X', and answer the user's question before suggesting the next setup step. Don't repeat the checklist in every reply.";

function formatTrialEnd(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const formatted = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/London",
    timeZoneName: "short",
  }).format(date);
  return `${formatted} (Europe/London)`;
}

function stepMark(step: TrialStep) {
  if (step.progress === "started") return "Started";
  if (step.done || step.progress === "done") return "Done";
  return "Not done";
}

/** Facts LeanAI may repeat. Every value comes from the trial record. */
export function trialGuidanceFacts(trial: OrganisationTrial): string[] {
  if (!trial.active) return [];

  const facts = [
    `This organisation is on a 30-day ${trial.planCode} trial.`,
    `Site limit: ${trial.siteLimit}.`,
    `LeanAI credit cap during the trial: ${formatLeanAiAllowanceGbp(trial.leanAiCreditCap)}.`,
    TRIAL_GUIDANCE,
  ];

  if (trial.readOnly) {
    facts.push(
      "The trial has ended. The organisation is read-only until a subscription is paid. Do not suggest creating, inviting, uploading, or running LeanAI.",
    );
  } else {
    facts.push(
      `Days left: ${trial.daysLeft}. Trial ends at ${formatTrialEnd(trial.expiresAt)}.`,
    );
  }

  for (const step of trial.setup) {
    facts.push(`${stepMark(step)}: ${step.label}. Route: ${step.route}.`);
  }

  if (trial.nextStep) {
    facts.push(
      `Next setup step from recorded data: ${trial.nextStep.label}. Route: ${trial.nextStep.route}.`,
    );
  } else {
    facts.push("The first setup steps have a record.");
  }

  return facts;
}
