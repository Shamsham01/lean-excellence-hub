import { describe, expect, it, vi } from "vitest";

import {
  CASE_BRIEF_MAX_CHARS,
  CASE_BRIEF_SECTION_HEADINGS,
  formatProblemSolvingCaseBrief,
  loadProblemSolvingCaseBrief,
} from "@/platform/ai/problem-solving-case-brief";
import {
  buildSystemPrompt,
  PROMPT_VERSION,
  ROOT_CAUSE_EXPERT_INSTRUCTIONS,
} from "@/platform/ai/prompts/problem-solving-facilitator";
import { CAUSE_ANALYSIS_DO_NOT_REPEAT_INSTRUCTION } from "@/platform/ai/tools/problem-solving-cause-analysis";

const CASE_ID = "f85d3ecc-9033-4ae2-9abd-c358e236502b";
const CHAIN_ID = "148c4352-c9d2-4656-92a1-7610160b5144";
const FISHBONE_ID = "bfb0d4cc-a439-4af8-8bad-8b482d97bf1b";
const HYP_ID = "9b0c2f4e-1111-4222-8333-444455556666";
const NODE_ID = "c0a1b2c3-0000-4000-8000-000000000001";

const detail = {
  id: CASE_ID,
  case_number: "PS-0007",
  title: "Dough waste at changeover — Bread Line 2",
  status: "active",
  severity: "medium",
  priority: "high",
  unit_name: "Harbourfield Bakery — Line 2",
  problem_statement:
    "35–50 kg of usable dough is discarded per changeover against an expected <20 kg.",
  background: "Started after the October product mix change.",
  business_impact: "£1.2k per week in material loss.",
  scope_in: "Bread Line 2 changeovers",
  scope_out: "Line 1",
  target_condition: "Less than 20 kg discarded per changeover.",
  detected_at: "2026-11-02T08:00:00Z",
  current_stage: {
    title: "Ask Why",
    semantic_stage_key: "ROOT_CAUSE_ANALYSIS",
  },
  hypotheses: [
    {
      id: HYP_ID,
      statement: "No dough-recovery step in the changeover SOP",
      status: "testing",
      category: "method",
      evidence_links: [{ id: "el-1", attachment_id: "att-1" }],
    },
  ],
  countermeasures: [
    {
      id: "cm-1",
      title: "Add scrape-down step to SOP CO-02",
      status: "proposed",
      cause_links: [{ hypothesis_id: HYP_ID }],
    },
  ],
  actions: [
    {
      id: "act-1",
      title: "Weigh waste for 5 changeovers",
      status: "open",
      due_at: "2026-12-05",
    },
  ],
  effectiveness_checks: [
    {
      id: "eff-1",
      criterion: "Dough discarded per changeover",
      baseline_numeric: 42,
      target_numeric: 20,
      unit: "kg",
    },
  ],
  sustainment_items: [],
  evidence_links: [
    {
      id: "el-1",
      attachment_id: "att-1",
      hypothesis_id: HYP_ID,
      link_rationale: "Waste log",
    },
  ],
  stage_history: [
    { changed_at: "2026-11-30T14:40:00Z", to_stage: { title: "Ask Why" } },
  ],
  status_history: [
    {
      changed_at: "2026-11-30T14:30:00Z",
      from_status: "draft",
      to_status: "active",
    },
  ],
};

const briefInput = {
  detail,
  methodName: "5 Why Analysis",
  stages: [
    { title: "Define", semantic_stage_key: "DEFINE", display_order: 1 },
    {
      title: "Ask Why",
      semantic_stage_key: "ROOT_CAUSE_ANALYSIS",
      display_order: 2,
    },
    {
      title: "Countermeasure",
      semantic_stage_key: "COUNTERMEASURES",
      display_order: 3,
    },
    {
      title: "Verify",
      semantic_stage_key: "EFFECTIVENESS_CHECK",
      display_order: 4,
    },
  ],
  viewStageKey: "ROOT_CAUSE_ANALYSIS",
  currentConditionItems: [
    {
      id: "cc-1",
      category: "measurement",
      statement: "Average 42 kg per changeover over 6 changeovers",
    },
  ],
  containments: [
    {
      id: "cont-1",
      description: "Supervisor signs off waste bin",
      status: "active",
    },
  ],
  analyses: [
    {
      id: FISHBONE_ID,
      analysis_type: "fishbone",
      title: "Fishbone analysis",
      created_at: "2026-11-30T14:49:00Z",
    },
    {
      id: CHAIN_ID,
      analysis_type: "five_whys",
      title: "Changeover dough waste",
      created_at: "2026-11-30T14:59:00Z",
    },
  ],
  analysisNodes: [
    {
      id: NODE_ID,
      analysis_id: FISHBONE_ID,
      parent_node_id: null,
      category: "method",
      label: "Changeover procedure may lack a defined dough recovery step",
      sort_order: 0,
      linked_hypothesis_id: HYP_ID,
    },
    {
      id: "w1",
      analysis_id: CHAIN_ID,
      parent_node_id: null,
      category: null,
      label:
        "Why is usable dough discarded? Dough in equipment cannot be recovered.",
      sort_order: 0,
      linked_hypothesis_id: null,
    },
    {
      id: "w2",
      analysis_id: CHAIN_ID,
      parent_node_id: "w1",
      category: null,
      label:
        "Why might it not be recovered? The changeover sequence may not allow it.",
      sort_order: 1,
      linked_hypothesis_id: null,
    },
  ],
  hypothesisTests: [
    {
      id: "test-1",
      hypothesis_id: HYP_ID,
      test_question: "Does SOP CO-02 include a recovery step?",
      completed_date: null,
    },
  ],
  attachments: [{ id: "att-1", filename: "waste-log-nov.xlsx" }],
};

describe("formatProblemSolvingCaseBrief", () => {
  const brief = formatProblemSolvingCaseBrief(briefInput);

  it("includes every context section", () => {
    for (const heading of CASE_BRIEF_SECTION_HEADINGS) {
      expect(brief.text).toContain(heading);
    }
  });

  it("carries the case facts the facilitator needs", () => {
    expect(brief.text).toContain("Dough waste at changeover — Bread Line 2");
    expect(brief.text).toContain("35–50 kg of usable dough is discarded");
    expect(brief.text).toContain("Harbourfield Bakery — Line 2");
    expect(brief.text).toContain("Method: 5 Why Analysis");
    expect(brief.text).toContain("Ask Why (current)");
    expect(brief.text).toContain("Average 42 kg per changeover");
    expect(brief.text).toContain("Supervisor signs off waste bin");
    // Full fishbone with promoted status and node ids.
    expect(brief.text).toContain(
      "Changeover procedure may lack a defined dough recovery step [promoted → H1]",
    );
    expect(brief.text).toContain(`node_id ${NODE_ID}`);
    // Every chain in order with its analysis id.
    expect(brief.text).toContain(`analysis_id ${CHAIN_ID}`);
    expect(
      brief.text.indexOf("Why 1: Why is usable dough discarded"),
    ).toBeLessThan(brief.text.indexOf("Why 2: Why might it not be recovered"));
    // Hypotheses with verification status and tests.
    expect(brief.text).toContain("H1 [testing, method] No dough-recovery step");
    expect(brief.text).toContain("Does SOP CO-02 include a recovery step?");
    expect(brief.text).toContain("addresses H1");
    expect(brief.text).toContain("Weigh waste for 5 changeovers");
    expect(brief.text).toContain("baseline 42kg");
    expect(brief.text).toContain("waste-log-nov.xlsx → hypothesis H1");
    expect(brief.text).toContain("status draft → active");
    expect(brief.text).toContain(CAUSE_ANALYSIS_DO_NOT_REPEAT_INSTRUCTION);
  });

  it("excludes cancelled and voided tests and discarded hypotheses from the brief", () => {
    const excludedHypothesis = {
      id: "discarded-idea",
      statement: "An invalid oven hypothesis",
      status: "discarded",
    };
    const excludedTests = [
      {
        id: "cancelled-test",
        hypothesis_id: HYP_ID,
        test_question: "Is the cancelled thermometer needed?",
        cancelled_at: "2026-12-01T10:00:00Z",
      },
      {
        id: "voided-test",
        hypothesis_id: HYP_ID,
        test_question: "Did the miscalibrated thermometer read high?",
        completed_date: "2026-11-30",
        conclusion: "refutes",
        voided_at: "2026-12-01T10:00:00Z",
      },
    ];
    const withHistory = formatProblemSolvingCaseBrief({
      ...briefInput,
      detail: {
        ...detail,
        hypotheses: [...detail.hypotheses, excludedHypothesis],
        evidence_links: [
          ...detail.evidence_links,
          {
            attachment_id: "att-discarded",
            hypothesis_id: excludedHypothesis.id,
            link_rationale: "Reading for the discarded oven hypothesis",
          },
        ],
      },
      hypothesisTests: [...briefInput.hypothesisTests, ...excludedTests],
    });
    expect(withHistory.text).toContain(
      "Test [planned]: Does SOP CO-02 include a recovery step?",
    );
    expect(withHistory.text).not.toContain(excludedHypothesis.statement);
    expect(withHistory.text).not.toContain(
      "Reading for the discarded oven hypothesis",
    );
    expect(withHistory.sourceRefs).not.toContainEqual({
      hypothesis_id: excludedHypothesis.id,
    });
    for (const test of excludedTests) {
      expect(withHistory.text).not.toContain(test.test_question);
      expect(withHistory.sourceRefs).not.toContainEqual({
        hypothesis_test_id: test.id,
      });
    }
  });

  it("returns source refs for cited records", () => {
    expect(brief.sourceRefs).toEqual(
      expect.arrayContaining([
        { problem_solving_case_id: CASE_ID },
        { hypothesis_id: HYP_ID },
        { hypothesis_test_id: "test-1" },
        { current_condition_item_id: "cc-1" },
        { action_id: "act-1" },
      ]),
    );
  });

  it("stays within the character budget on a very large case", () => {
    const big = formatProblemSolvingCaseBrief({
      ...briefInput,
      analysisNodes: Array.from({ length: 100 }, (_, index) => ({
        id: `n-${index}`,
        analysis_id: FISHBONE_ID,
        parent_node_id: null,
        category: "method",
        label: `Cause ${index} ${"x".repeat(200)}`,
        sort_order: index,
        linked_hypothesis_id: null,
      })),
    });
    expect(big.text.length).toBeLessThanOrEqual(CASE_BRIEF_MAX_CHARS);
    expect(big.text).toContain("## Recent activity");
    expect(big.text).toContain(CAUSE_ANALYSIS_DO_NOT_REPEAT_INSTRUCTION);
  });
});

describe("loadProblemSolvingCaseBrief", () => {
  it("returns null instead of throwing when the detail read fails", async () => {
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "is", "order", "limit"]) {
      builder[method] = vi.fn(() => builder);
    }
    builder.then = (resolve: (value: unknown) => unknown) =>
      resolve({ data: [], error: null });
    const supabase = {
      rpc: vi.fn(async () => ({ data: null, error: { message: "denied" } })),
      from: vi.fn(() => builder),
    } as never;
    await expect(
      loadProblemSolvingCaseBrief(supabase, CASE_ID),
    ).resolves.toBeNull();
  });

  it("gives up after the timeout so the turn keeps its provider budget", async () => {
    const supabase = {
      rpc: vi.fn(() => new Promise(() => {})),
      from: vi.fn(() => {
        const builder: Record<string, unknown> = {};
        for (const method of ["select", "eq", "in", "is", "order", "limit"]) {
          builder[method] = vi.fn(() => builder);
        }
        builder.then = () => new Promise(() => {});
        return builder;
      }),
    } as never;
    const started = Date.now();
    await expect(
      loadProblemSolvingCaseBrief(supabase, CASE_ID, { timeoutMs: 50 }),
    ).resolves.toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("Problem Solving facilitator prompt", () => {
  const prompt = buildSystemPrompt("facilitate", "ROOT_CAUSE_ANALYSIS");

  it("is the expert facilitator version", () => {
    expect(PROMPT_VERSION).toBe("v11");
    expect(prompt).toContain(
      "seasoned continuous-improvement and lean problem-solving expert",
    );
    expect(prompt).toContain("CASE BRIEF");
    expect(prompt).toContain("Never re-propose a cancelled test.");
    expect(prompt).toContain("Treat a voided result as if it never happened.");
    expect(prompt).toContain(ROOT_CAUSE_EXPERT_INSTRUCTIONS);
  });

  it("tells Lean AI to propose hypotheses and never refuse", () => {
    expect(prompt).toContain("ALWAYS propose the best next why");
    expect(prompt).toContain(
      "Never refuse or stop because earlier links are unverified",
    );
    expect(prompt).toContain("Label every proposed why as a hypothesis");
    expect(prompt).toContain("concrete verification check");
    expect(prompt).toContain("extends_analysis_id");
    expect(prompt).toMatch(/occurrence, detection/);
    expect(prompt).not.toMatch(/queue no cause-analysis proposal/i);
    expect(CAUSE_ANALYSIS_DO_NOT_REPEAT_INSTRUCTION).not.toMatch(
      /If nothing new is warranted/i,
    );
  });
});
