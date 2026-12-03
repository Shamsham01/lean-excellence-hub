import {
  isPendingHypothesisTest,
  sortCompletedTestsNewestFirst,
} from "@/lib/problem-solving/hypothesis-verification-rules";
import type { ProblemSolvingHypothesisTest } from "@/lib/problem-solving/types";

export type HypothesisEvidenceState =
  | { kind: "idea" }
  | { kind: "test-planned"; pendingTest: ProblemSolvingHypothesisTest }
  | { kind: "supported" | "inconclusive" }
  | {
      kind: "conflicts" | "refuted";
      refutingTest: ProblemSolvingHypothesisTest;
    }
  | { kind: "verified" | "rejected" | "discarded" | "merged" };

export function deriveHypothesisEvidenceState(
  status: string,
  tests: ProblemSolvingHypothesisTest[],
): HypothesisEvidenceState {
  switch (status) {
    case "verified":
    case "rejected":
    case "discarded":
      return { kind: status };
    case "superseded":
      return { kind: "merged" };
  }

  const pendingTest = tests.find(isPendingHypothesisTest);
  if (pendingTest) return { kind: "test-planned", pendingTest };

  const completed = sortCompletedTestsNewestFirst(tests);
  const latest = completed[0];
  if (!latest) return { kind: "idea" };

  if (latest.conclusion === "refutes") {
    const hasSupport = completed.some((test) => test.conclusion === "supports");
    return { kind: hasSupport ? "conflicts" : "refuted", refutingTest: latest };
  }
  return {
    kind: latest.conclusion === "supports" ? "supported" : "inconclusive",
  };
}
