import { actionStatusLabel } from "@/lib/actions/status";
import { benefitStatusLabel } from "@/lib/benefits/status";
import { projectStatusLabel } from "@/lib/projects/status";
import { problemSolvingStatusLabel } from "@/lib/problem-solving/status";
import { suggestionStatusLabel } from "@/lib/suggestions/status";
import { assessmentStatusLabel } from "@/modules/maturity/status-badges";

const DOMAIN_LABELERS = [
  assessmentStatusLabel,
  actionStatusLabel,
  problemSolvingStatusLabel,
  suggestionStatusLabel,
  benefitStatusLabel,
] as const;

/** Human label for raw status keys shown on platform analytics donut charts. */
export function platformAnalyticsStatusLabel(statusKey: string): string {
  for (const labeler of DOMAIN_LABELERS) {
    const label = labeler(statusKey);
    if (label !== statusKey) {
      return label;
    }
  }
  return projectStatusLabel(statusKey);
}
