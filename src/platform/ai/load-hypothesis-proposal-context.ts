import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { HypothesisProposalContext } from "@/lib/problem-solving/proposal-near-duplicate";
import type { ProblemSolvingHypothesisTest } from "@/lib/problem-solving/types";

export const HYPOTHESIS_TEST_PROPOSAL_COLUMNS =
  "id, hypothesis_id, test_question, expected_result, method, conclusion, actual_result, completed_by_membership_id, completed_date, cancelled_at, cancelled_by_membership_id, cancelled_reason, voided_at, voided_by_membership_id, voided_reason, created_by_membership_id, created_at";

export async function loadHypothesisProposalContext(
  supabase: SupabaseClient,
  caseId: string,
): Promise<HypothesisProposalContext> {
  const [detail, tests] = await Promise.all([
    supabase.rpc("get_problem_solving_detail", { target_case_id: caseId }),
    supabase
      .from("problem_solving_hypothesis_tests")
      .select(HYPOTHESIS_TEST_PROPOSAL_COLUMNS)
      .eq("problem_solving_case_id", caseId),
  ]);
  if (detail.error) throw detail.error;
  if (tests.error) throw tests.error;
  if (!detail.data) throw new Error("Case hypotheses could not be loaded.");
  const hypotheses = (detail.data.hypotheses ??
    []) as HypothesisProposalContext["hypotheses"];
  return {
    hypotheses: hypotheses.filter(
      (hypothesis) => hypothesis.status !== "discarded",
    ),
    tests: (tests.data ?? []) as ProblemSolvingHypothesisTest[],
  };
}
