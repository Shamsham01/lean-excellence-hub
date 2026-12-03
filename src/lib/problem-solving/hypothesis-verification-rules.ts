import type { ProblemSolvingHypothesisTest } from "@/lib/problem-solving/types";

export const HYPOTHESIS_VERIFICATION_METHODS = [
  "Direct observation",
  "Measurement / data",
  "Reproduce / trial (on-off)",
  "Comparison (good vs bad)",
  "Record / document review",
  "Interview",
] as const;

export type HypothesisVerificationMethod =
  (typeof HYPOTHESIS_VERIFICATION_METHODS)[number];

export const HYPOTHESIS_INTERVIEW_METHOD: HypothesisVerificationMethod =
  "Interview";

export function isPendingHypothesisTest(
  test: ProblemSolvingHypothesisTest,
): boolean {
  return test.completed_date == null && test.cancelled_at == null;
}

function completedTests(
  tests: ProblemSolvingHypothesisTest[],
): ProblemSolvingHypothesisTest[] {
  return tests.filter(
    (test) =>
      test.completed_date != null &&
      test.conclusion != null &&
      test.cancelled_at == null &&
      test.voided_at == null,
  );
}

/** Newest-first ordering: completed_date (date-only) then created_at tie-break. */
export function compareCompletedTestsNewestFirst(
  a: ProblemSolvingHypothesisTest,
  b: ProblemSolvingHypothesisTest,
): number {
  const dateA = a.completed_date ?? "";
  const dateB = b.completed_date ?? "";
  if (dateA !== dateB) {
    return dateB.localeCompare(dateA);
  }
  return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
}

export function isCompletedTestNewerThan(
  candidate: ProblemSolvingHypothesisTest,
  reference: ProblemSolvingHypothesisTest,
): boolean {
  return compareCompletedTestsNewestFirst(reference, candidate) > 0;
}

export function sortCompletedTestsNewestFirst(
  tests: ProblemSolvingHypothesisTest[],
): ProblemSolvingHypothesisTest[] {
  return [...completedTests(tests)].sort(compareCompletedTestsNewestFirst);
}

export function hasSupportingCompletedTest(
  tests: ProblemSolvingHypothesisTest[],
): boolean {
  return completedTests(tests).some((test) => test.conclusion === "supports");
}

export function interviewOnlySupports(
  tests: ProblemSolvingHypothesisTest[],
): boolean {
  const supporting = completedTests(tests).filter(
    (test) => test.conclusion === "supports",
  );
  if (supporting.length === 0) {
    return false;
  }
  return supporting.every(
    (test) => (test.method ?? "").trim() === HYPOTHESIS_INTERVIEW_METHOD,
  );
}

export function latestCompletedRefutesWithoutNewerSupport(
  tests: ProblemSolvingHypothesisTest[],
): boolean {
  const newest = sortCompletedTestsNewestFirst(tests)[0];
  if (!newest || newest.conclusion !== "refutes") {
    return false;
  }
  return !completedTests(tests).some(
    (test) =>
      test.conclusion === "supports" && isCompletedTestNewerThan(test, newest),
  );
}

const VERIFY_CHECKLIST_ITEMS = {
  status: "Plan a test to start testing.",
  interview: "Confirm with observation, data or a trial.",
  refutes: "Record newer supporting evidence.",
  evidence: "Record a supporting test or link evidence.",
} as const;

export type VerifyEligibility =
  | { allowed: true }
  | {
      allowed: false;
      blocker: keyof typeof VERIFY_CHECKLIST_ITEMS;
      reason: string;
    };

export function verifyEligibilityChecklist(
  eligibility: VerifyEligibility,
  canVerifyCause: boolean,
  differentReviewerRequired = false,
): string[] {
  const missing: string[] = eligibility.allowed
    ? []
    : [VERIFY_CHECKLIST_ITEMS[eligibility.blocker]];
  if (!canVerifyCause) {
    missing.push("Ask someone with permission to verify this cause.");
  }
  if (differentReviewerRequired) {
    missing.push(DIFFERENT_CAUSE_REVIEWER_MESSAGE);
  }
  return missing;
}

export function evaluateVerifyEligibility(input: {
  tests: ProblemSolvingHypothesisTest[];
  evidenceLinkCount: number;
  status: string;
}): VerifyEligibility {
  if (!["testing", "supported"].includes(input.status)) {
    return {
      allowed: false,
      blocker: "status",
      reason: "Hypothesis is not ready to verify.",
    };
  }

  if (interviewOnlySupports(input.tests)) {
    return {
      allowed: false,
      blocker: "interview",
      reason: "Confirm with observation, data or a trial",
    };
  }

  if (latestCompletedRefutesWithoutNewerSupport(input.tests)) {
    return {
      allowed: false,
      blocker: "refutes",
      reason:
        "The latest completed test refutes this hypothesis. Record a newer supporting test before verifying.",
    };
  }

  const hasSupports = hasSupportingCompletedTest(input.tests);
  const hasEvidence = input.evidenceLinkCount > 0;

  if (!hasSupports && !hasEvidence) {
    return {
      allowed: false,
      blocker: "evidence",
      reason:
        "Complete a test that supports this cause, or link evidence on the hypothesis, before verifying.",
    };
  }

  return { allowed: true };
}

export const DIFFERENT_CAUSE_REVIEWER_MESSAGE =
  "A different reviewer must verify this cause.";

export function requiresDifferentCauseReviewer({
  tests,
  severity,
  currentMembershipId,
}: {
  tests: ProblemSolvingHypothesisTest[];
  severity: string | null;
  currentMembershipId: string | null;
}): boolean {
  if (
    !currentMembershipId ||
    (severity !== "major" && severity !== "critical")
  ) {
    return false;
  }

  return tests.some(
    (test) =>
      test.cancelled_at == null &&
      ((test.conclusion === "supports" &&
        test.completed_date != null &&
        test.voided_at == null &&
        test.completed_by_membership_id === currentMembershipId) ||
        (test.conclusion === "refutes" &&
          test.voided_at != null &&
          test.voided_by_membership_id === currentMembershipId)),
  );
}

export function hypothesisTestMethodLabel(method: string | null): string {
  if (!method?.trim()) return "Method not recorded";
  return method.trim();
}
