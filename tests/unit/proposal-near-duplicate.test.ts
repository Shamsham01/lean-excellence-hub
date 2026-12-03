import { describe, expect, it } from "vitest";

import {
  annotatePendingCauseProposal,
  existingItemsFromCauseAnalysis,
  existingWhyChainsFromCauseAnalysis,
  filterNearDuplicateCauseProposals,
  limitHypothesisProposals,
  type HypothesisProposalContext,
  isNearDuplicateText,
  nearDuplicateDropNote,
  proposalConflictsWithExisting,
} from "@/lib/problem-solving/proposal-near-duplicate";

const analyses = [
  {
    id: "fishbone-1",
    analysis_type: "fishbone",
    title: "Fishbone analysis",
  },
  {
    id: "why-1",
    analysis_type: "five_whys",
    title: "Changeover dough waste — preliminary why chain",
  },
  {
    id: "why-2",
    analysis_type: "five_whys",
    title: "Changeover dough waste — exploratory chain",
  },
];

const nodes = [
  {
    analysis_id: "fishbone-1",
    label: "Changeover procedure may lack a defined dough recovery step",
    category: "method",
    sort_order: 0,
  },
  {
    analysis_id: "why-1",
    label:
      "Why is usable dough discarded? Possible explanation: dough remaining in equipment cannot be recovered during changeover.",
    sort_order: 0,
  },
  {
    analysis_id: "why-2",
    label:
      "Why is usable dough discarded during changeovers? Determine where and when it is removed.",
    sort_order: 0,
  },
];

describe("isNearDuplicateText", () => {
  it("treats exact and lightly reworded strings as duplicates", () => {
    expect(
      isNearDuplicateText(
        "Dough waste is not routinely weighed and recorded for each individual changeover.",
        "Dough waste is not routinely weighed and recorded for each changeover.",
      ),
    ).toBe(true);
  });

  it("does not flag clearly distinct causes", () => {
    expect(
      isNearDuplicateText(
        "Ambient temperature may influence dough consistency.",
        "Dough waste is not routinely weighed and recorded for each changeover.",
      ),
    ).toBe(false);
  });
});

describe("proposalConflictsWithExisting", () => {
  const existing = existingItemsFromCauseAnalysis(analyses, nodes);

  it("flags a pending 5 Why chain that only rewords an accepted chain", () => {
    const pending = {
      proposal_type: "five_why_chain",
      payload: {
        title: "Changeover dough waste — tentative investigation path",
        steps: [
          {
            label:
              "Why is usable dough discarded during changeovers? Determine where and when it is discarded.",
          },
          {
            label:
              "Why might dough remain at that point? Investigate whether the run-out or product transition leaves excess dough.",
          },
        ],
      },
    };
    expect(proposalConflictsWithExisting(pending, existing)).toBe(true);
  });

  it("flags first-step stems that match an existing why", () => {
    const pending = {
      proposal_type: "five_why_chain",
      payload: {
        title: "Another changeover waste chain",
        steps: [
          {
            label:
              "Why is usable dough discarded during changeovers? Check the point of removal.",
          },
        ],
      },
    };
    expect(proposalConflictsWithExisting(pending, existing)).toBe(true);
  });

  it("allows a genuinely new fishbone cause", () => {
    const pending = {
      proposal_type: "fishbone_cause",
      payload: {
        category: "measurement",
        label: "Scales on Line 2 have not been calibrated this quarter.",
      },
    };
    expect(proposalConflictsWithExisting(pending, existing)).toBe(false);
  });
});

describe("filterNearDuplicateCauseProposals", () => {
  it("drops near-duplicate incoming proposals and keeps others", () => {
    const existing = existingItemsFromCauseAnalysis(analyses, nodes);
    const { kept, dropped } = filterNearDuplicateCauseProposals({
      incoming: [
        {
          proposal_type: "five_why_chain",
          payload: {
            title: "Changeover dough waste — tentative investigation path",
            steps: [
              {
                label:
                  "Why is usable dough discarded during changeovers? Determine where and when it is discarded.",
              },
            ],
          },
          explanation: "Draft path",
        },
        {
          proposal_type: "problem_statement",
          payload: { statement: "Unrelated statement" },
          explanation: "Keep this",
        },
      ],
      existing,
      pending: [],
    });
    expect(dropped).toHaveLength(1);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.proposal_type).toBe("problem_statement");
  });
});

describe("annotatePendingCauseProposal", () => {
  it("marks a near-duplicate pending proposal stale", () => {
    const existing = existingItemsFromCauseAnalysis(analyses, nodes);
    const annotation = annotatePendingCauseProposal(
      {
        proposal_type: "five_why_chain",
        payload_json: {
          title: "Changeover dough waste — tentative investigation path",
          steps: [
            {
              label:
                "Why is usable dough discarded during changeovers? Determine where and when it is discarded.",
            },
          ],
        },
        created_at: "2026-11-30T15:33:24.557Z",
      },
      { existing, latestMutationAt: "2026-11-30T15:14:57.000Z" },
    );
    expect(annotation).toEqual({
      stale: true,
      staleReason: "near_duplicate",
    });
  });

  it("marks a later-changed analysis as stale when the text is new", () => {
    const annotation = annotatePendingCauseProposal(
      {
        proposal_type: "fishbone_cause",
        payload_json: {
          category: "measurement",
          label: "Scales on Line 2 have not been calibrated this quarter.",
        },
        created_at: "2026-11-30T14:00:00.000Z",
      },
      { existing: [], latestMutationAt: "2026-11-30T15:14:57.000Z" },
    );
    expect(annotation).toEqual({
      stale: true,
      staleReason: "analysis_changed",
    });
  });
});

describe("distinct next whys (#455 first-step concern)", () => {
  const existing = existingItemsFromCauseAnalysis(analyses, nodes);

  it("does not treat a new mechanism that shares the symptom as a duplicate", () => {
    expect(
      isNearDuplicateText(
        "Why is usable dough discarded during changeovers?",
        "Why is usable dough discarded during changeovers because the SOP has no scrape-down and recovery step?",
      ),
    ).toBe(false);
  });

  it("keeps an extension whose new why is distinct", () => {
    const extension = {
      proposal_type: "five_why_chain",
      payload: {
        extends_analysis_id: "why-1",
        steps: [
          {
            label:
              "Why can dough in the equipment not be recovered? The changeover SOP has no scrape-down step and operators are not trained on one.",
          },
        ],
      },
    };
    expect(proposalConflictsWithExisting(extension, existing)).toBe(false);
  });

  it("drops an extension that only rewords existing whys", () => {
    const extension = {
      proposal_type: "five_why_chain",
      payload: {
        extends_analysis_id: "why-1",
        steps: [
          {
            label:
              "Why is usable dough discarded? Possible explanation: dough remaining in equipment cannot be recovered during changeover.",
          },
        ],
      },
    };
    expect(proposalConflictsWithExisting(extension, existing)).toBe(true);
  });

  it("rewrites a draft that restates a chain and continues it into an extension", () => {
    const chains = existingWhyChainsFromCauseAnalysis(analyses, nodes);
    const { kept, dropped, rewritten } = filterNearDuplicateCauseProposals({
      incoming: [
        {
          proposal_type: "five_why_chain",
          payload: {
            title: "Changeover dough waste — continued",
            steps: [
              {
                label:
                  "Why is usable dough discarded during changeovers? Determine where and when it is discarded.",
              },
              {
                label:
                  "Why is dough left in the hopper at run-out? The mixer batch size is not reduced for the last batch before a changeover.",
                evidence: "Hypothesis — verify by: compare batch sheets",
              },
            ],
          },
          explanation: "Continue the chain",
        },
      ],
      existing,
      pending: [],
      existingChains: chains,
    });
    expect(dropped).toHaveLength(0);
    expect(rewritten).toBe(1);
    // Both Harbourfield chains open with the same why; either is a valid parent.
    expect(["why-1", "why-2"]).toContain(
      (kept[0]?.payload as Record<string, unknown>).extends_analysis_id,
    );
    expect(kept[0]?.payload.steps).toEqual([
      {
        label:
          "Why is dough left in the hopper at run-out? The mixer batch size is not reduced for the last batch before a changeover.",
        evidence: "Hypothesis — verify by: compare batch sheets",
      },
    ]);
    expect((kept[0]?.payload as Record<string, unknown>).title).toBeUndefined();
  });

  it("explains held-back drafts instead of staying silent", () => {
    expect(nearDuplicateDropNote(0)).toBeNull();
    expect(nearDuplicateDropNote(1)).toMatch(/held back one draft/);
    expect(nearDuplicateDropNote(2)).toMatch(/held back 2 drafts/);
  });
});

describe("hypothesis proposals", () => {
  const idea = {
    id: "why-3",
    statement: "Changeover procedure may lack a defined dough recovery step",
    status: "supported",
    evidence_links: [],
  };
  const existingTest: HypothesisProposalContext["tests"][number] = {
    id: "test-1",
    hypothesis_id: idea.id,
    test_question:
      "Does the changeover procedure have a defined dough recovery step?",
    expected_result: "The procedure has no explicit dough recovery step.",
    method: "Review / observation",
    completed_by_membership_id: "member-2",
    completed_date: "2026-12-02",
    actual_result: "The procedure omits the recovery step.",
    conclusion: "supports",
    cancelled_at: null,
    cancelled_by_membership_id: null,
    cancelled_reason: null,
    voided_at: null,
    voided_by_membership_id: null,
    voided_reason: null,
    created_by_membership_id: "member-1",
    created_at: "2026-12-02T08:00:00Z",
  };
  const newHypothesis = (statement: string) => ({
    proposal_type: "hypothesis",
    payload: {
      statement,
      first_test: {
        test_question: "Compare the two lines",
        expected_result: "Their settings differ",
        method: "Measurement / data",
      },
    },
  });
  const test = (test_question: string) => ({
    proposal_type: "hypothesis_test",
    payload: { hypothesis_id: idea.id, test_question },
  });
  function filter(
    incoming: Array<ReturnType<typeof newHypothesis> | ReturnType<typeof test>>,
    tests: HypothesisProposalContext["tests"],
    pending: Parameters<
      typeof filterNearDuplicateCauseProposals
    >[0]["pending"] = [],
  ) {
    return filterNearDuplicateCauseProposals({
      incoming,
      existing: [],
      pending,
      hypothesisContext: { hypotheses: [idea], tests },
    });
  }

  it("keeps no repeats after revisiting existing Bread Line 2 evidence", () => {
    const result = filter(
      [
        newHypothesis(
          "The changeover procedure lacks a defined dough recovery step.",
        ),
        test(
          "Is there a defined dough recovery step in the changeover procedure?",
        ),
      ],
      [existingTest],
    );
    expect(result.kept).toEqual([]);
    expect(result.covered.map((item) => item.coveredBy.id)).toEqual([
      "why-3",
      "test-1",
    ]);
  });

  it("lets a voided question be planned again and keeps a live result as coverage", () => {
    const replan = test(existingTest.test_question);
    expect(filter([replan], [existingTest]).covered[0]?.coveredBy.id).toBe(
      existingTest.id,
    );
    expect(
      filter([replan], [{ ...existingTest, voided_at: "2026-12-02T10:00:00Z" }])
        .kept,
    ).toEqual([replan]);
  });

  it("ignores discarded hypotheses when comparing a new idea linked to a Why", () => {
    const proposal = newHypothesis(idea.statement);
    const incoming = {
      ...proposal,
      payload: { ...proposal.payload, analysis_node_id: "node-1" },
    };
    expect(
      filterNearDuplicateCauseProposals({
        incoming: [incoming],
        existing: [],
        pending: [],
        hypothesisContext: {
          hypotheses: [{ ...idea, status: "discarded" }],
          nodes: [{ id: "node-1", linked_hypothesis_id: idea.id }],
          tests: [],
        },
      }).kept,
    ).toEqual([incoming]);
  });

  it("offers a genuinely new test when only interview support exists", () => {
    expect(
      filter(
        [test("Weigh the leftover dough after the second changeover")],
        [{ ...existingTest, method: "Interview" }],
      ).kept,
    ).toHaveLength(1);
  });

  it("drops tests for eligible hypotheses, hypotheses with pending tests, and pending drafts", () => {
    const next = test("Weigh leftover dough after the second changeover");
    expect(filter([next], [existingTest]).covered[0]?.coveredBy.id).toBe(
      "why-3",
    );
    expect(
      filter(
        [next],
        [
          {
            ...existingTest,
            completed_date: null,
            actual_result: null,
            conclusion: null,
          },
        ],
      ).covered[0]?.coveredBy.id,
    ).toBe("test-1");
    expect(
      filter([next], [], [{ ...next, id: "draft-1" }]).covered[0]?.coveredBy.id,
    ).toBe("draft-1");
    expect(
      filter([next], [{ ...existingTest, voided_at: "2026-12-02T10:00:00Z" }])
        .kept,
    ).toHaveLength(1);
  });

  it("caps hypothesis cards at three while counting each combined idea once", () => {
    const inputs = [
      newHypothesis("Check heating"),
      newHypothesis("Check calibration"),
      newHypothesis("Check the hopper"),
      newHypothesis("Check staff coverage"),
      test("Compare setup"),
    ];
    expect(limitHypothesisProposals(inputs)).toEqual(inputs.slice(0, 3));
  });
});
