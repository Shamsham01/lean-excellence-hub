import { describe, expect, it } from "vitest";

import {
  evaluateVerifyEligibility,
  interviewOnlySupports,
  isPendingHypothesisTest,
  latestCompletedRefutesWithoutNewerSupport,
  verifyEligibilityChecklist,
} from "@/lib/problem-solving/hypothesis-verification-rules";
import { deriveHypothesisEvidenceState } from "@/lib/problem-solving/hypothesis-evidence-state";
import type { ProblemSolvingHypothesisTest } from "@/lib/problem-solving/types";

function testRow(
  partial: Partial<ProblemSolvingHypothesisTest> &
    Pick<ProblemSolvingHypothesisTest, "id">,
): ProblemSolvingHypothesisTest {
  return {
    hypothesis_id: "h1",
    test_question: "Q",
    expected_result: "E",
    method: "Direct observation",
    conclusion: null,
    actual_result: null,
    completed_by_membership_id: null,
    completed_date: null,
    cancelled_at: null,
    cancelled_by_membership_id: null,
    cancelled_reason: null,
    voided_at: null,
    voided_by_membership_id: null,
    voided_reason: null,
    created_by_membership_id: "m1",
    created_at: "2026-01-01T10:00:00Z",
    ...partial,
  };
}

describe("hypothesis verification rules", () => {
  it("blocks verify when every supporting test used Interview only", () => {
    const tests = [
      testRow({
        id: "t1",
        conclusion: "supports",
        method: "Interview",
        completed_date: "2026-01-02",
      }),
    ];
    expect(interviewOnlySupports(tests)).toBe(true);
    const result = evaluateVerifyEligibility({
      tests,
      evidenceLinkCount: 0,
      status: "supported",
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toBe("Confirm with observation, data or a trial");
    }
  });

  it("allows verify when a non-interview support exists", () => {
    const tests = [
      testRow({
        id: "t1",
        conclusion: "supports",
        method: "Interview",
        completed_date: "2026-01-02",
      }),
      testRow({
        id: "t2",
        conclusion: "supports",
        method: "Measurement / data",
        completed_date: "2026-01-03",
      }),
    ];
    expect(interviewOnlySupports(tests)).toBe(false);
    expect(
      evaluateVerifyEligibility({
        tests,
        evidenceLinkCount: 0,
        status: "supported",
      }).allowed,
    ).toBe(true);
  });

  it("blocks verify when latest completed test refutes without newer support", () => {
    const tests = [
      testRow({
        id: "t1",
        conclusion: "supports",
        completed_date: "2026-01-02",
      }),
      testRow({
        id: "t2",
        conclusion: "refutes",
        completed_date: "2026-01-05",
      }),
    ];
    expect(latestCompletedRefutesWithoutNewerSupport(tests)).toBe(true);
    expect(
      evaluateVerifyEligibility({
        tests,
        evidenceLinkCount: 0,
        status: "testing",
      }).allowed,
    ).toBe(false);
  });

  it("allows verify when a support is newer than the latest refute", () => {
    const tests = [
      testRow({
        id: "t1",
        conclusion: "refutes",
        completed_date: "2026-01-05",
      }),
      testRow({
        id: "t2",
        conclusion: "supports",
        completed_date: "2026-01-06",
      }),
    ];
    expect(latestCompletedRefutesWithoutNewerSupport(tests)).toBe(false);
    expect(
      evaluateVerifyEligibility({
        tests,
        evidenceLinkCount: 0,
        status: "supported",
      }).allowed,
    ).toBe(true);
  });

  it("blocks verify when refute completes later the same day as support", () => {
    const sameDay = "2026-03-10";
    const tests = [
      testRow({
        id: "t1",
        conclusion: "supports",
        completed_date: sameDay,
        created_at: "2026-03-10T09:00:00Z",
      }),
      testRow({
        id: "t2",
        conclusion: "refutes",
        completed_date: sameDay,
        created_at: "2026-03-10T15:00:00Z",
      }),
    ];
    expect(latestCompletedRefutesWithoutNewerSupport(tests)).toBe(true);
  });

  it("allows verify when support completes later the same day as refute", () => {
    const sameDay = "2026-03-10";
    const tests = [
      testRow({
        id: "t1",
        conclusion: "refutes",
        completed_date: sameDay,
        created_at: "2026-03-10T09:00:00Z",
      }),
      testRow({
        id: "t2",
        conclusion: "supports",
        completed_date: sameDay,
        created_at: "2026-03-10T15:00:00Z",
      }),
    ];
    expect(latestCompletedRefutesWithoutNewerSupport(tests)).toBe(false);
    expect(
      evaluateVerifyEligibility({
        tests,
        evidenceLinkCount: 0,
        status: "supported",
      }).allowed,
    ).toBe(true);
  });

  it("allows verify with linked evidence and no supporting test", () => {
    const tests = [
      testRow({
        id: "t1",
        conclusion: "inconclusive",
        completed_date: "2026-01-02",
      }),
    ];
    expect(
      evaluateVerifyEligibility({
        tests,
        evidenceLinkCount: 1,
        status: "testing",
      }).allowed,
    ).toBe(true);
  });
  it("ignores cancelled and voided tests when finding pending or active evidence", () => {
    const cancelled = testRow({
      id: "cancelled",
      cancelled_at: "2026-01-02T10:00:00Z",
    });
    const voidedSupport = testRow({
      id: "voided-support",
      conclusion: "supports",
      completed_date: "2026-01-02",
      voided_at: "2026-01-03T10:00:00Z",
    });
    expect(isPendingHypothesisTest(cancelled)).toBe(false);
    expect(
      evaluateVerifyEligibility({
        tests: [cancelled, voidedSupport],
        evidenceLinkCount: 0,
        status: "supported",
      }).allowed,
    ).toBe(false);

    const voidedRefute = testRow({
      id: "voided-refute",
      conclusion: "refutes",
      completed_date: "2026-01-04",
      voided_at: "2026-01-05T10:00:00Z",
    });
    expect(
      evaluateVerifyEligibility({
        tests: [cancelled, { ...voidedSupport, voided_at: null }, voidedRefute],
        evidenceLinkCount: 0,
        status: "supported",
      }).allowed,
    ).toBe(true);
  });
});

describe("derived hypothesis evidence", () => {
  const support = testRow({
    id: "support",
    completed_date: "2026-01-02",
    conclusion: "supports",
  });
  const refute = testRow({
    id: "refute",
    completed_date: "2026-01-03",
    conclusion: "refutes",
  });
  const inconclusive = testRow({
    id: "inconclusive",
    completed_date: "2026-01-04",
    conclusion: "inconclusive",
  });

  it.each([
    { tests: [], kind: "idea" },
    { tests: [support], kind: "supported" },
    { tests: [refute, support], kind: "conflicts" },
    { tests: [refute], kind: "refuted" },
    { tests: [support, refute, inconclusive], kind: "inconclusive" },
    { tests: [support, testRow({ id: "pending" })], kind: "test-planned" },
    {
      tests: [support, { ...refute, voided_at: "2026-01-04" }],
      kind: "supported",
    },
    {
      tests: [
        { ...support, voided_at: "2026-01-04" },
        testRow({ id: "cancelled", cancelled_at: "2026-01-05" }),
      ],
      kind: "idea",
    },
  ])("derives $kind from active tests", ({ tests, kind }) => {
    expect(deriveHypothesisEvidenceState("supported", tests).kind).toBe(kind);
  });

  it("maps eligibility and permissions to checklist items", () => {
    const checklist = (
      tests: ProblemSolvingHypothesisTest[],
      canVerifyCause = true,
    ) =>
      verifyEligibilityChecklist(
        evaluateVerifyEligibility({
          tests,
          status: "supported",
          evidenceLinkCount: 0,
        }),
        canVerifyCause,
      );
    expect(checklist([{ ...support, method: "Interview" }])).toEqual([
      "Confirm with observation, data or a trial.",
    ]);
    expect(checklist([support, refute])).toEqual([
      "Record newer supporting evidence.",
    ]);
    expect(checklist([])).toEqual([
      "Record a supporting test or link evidence.",
    ]);
    expect(checklist([support], false)).toEqual([
      "Ask someone with permission to verify this cause.",
    ]);
  });
});
