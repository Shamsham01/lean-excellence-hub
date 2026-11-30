import { describe, expect, it } from "vitest";

import {
  annotatePendingCauseProposal,
  existingItemsFromCauseAnalysis,
  existingWhyChainsFromCauseAnalysis,
  filterNearDuplicateCauseProposals,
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
