import { describe, expect, it, vi } from "vitest";

import { applyProposalEdits } from "@/lib/problem-solving/proposal-edit";

vi.mock("server-only", () => ({}));

vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn().mockResolvedValue(true),
}));

const { acceptAiProposal, EXTEND_CHAIN_MISSING_MESSAGE } =
  await import("@/platform/ai/proposals/acceptance");

const CASE_ID = "f85d3ecc-9033-4ae2-9abd-c358e236502b";
const CHAIN_ID = "148c4352-c9d2-4656-92a1-7610160b5144";
const FISHBONE_ID = "bfb0d4cc-a439-4af8-8bad-8b482d97bf1b";
const WHY_1 = "af2a9375-0a07-4d25-ba19-1864e555cc11";
const WHY_2 = "49d22e6a-93bb-4ad0-92e2-940658508ebd";

type Tables = Record<string, unknown[]>;

/** Minimal chainable Supabase mock: every query resolves to its table rows. */
function createSupabase(proposal: Record<string, unknown>, tables: Tables) {
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  let nodeCounter = 0;
  const from = vi.fn((table: string) => {
    const result = { data: tables[table] ?? [], error: null };
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "order", "limit"]) {
      builder[method] = vi.fn(() => builder);
    }
    builder.maybeSingle = vi.fn(async () => ({ data: proposal, error: null }));
    builder.then = (resolve: (value: unknown) => unknown) => resolve(result);
    return builder;
  });
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    rpcCalls.push({ name, args });
    if (name === "add_analysis_node") {
      nodeCounter += 1;
      return {
        data: `00000000-0000-4000-8000-00000000000${nodeCounter}`,
        error: null,
      };
    }
    if (name === "create_analysis") {
      return { data: "11111111-1111-4111-8111-111111111111", error: null };
    }
    return { data: null, error: null };
  });
  return { supabase: { from, rpc } as never, rpcCalls };
}

const existingAnalyses = [
  {
    id: FISHBONE_ID,
    analysis_type: "fishbone",
    title: "Fishbone analysis",
    created_at: "2026-11-30T14:49:01.493Z",
  },
  {
    id: CHAIN_ID,
    analysis_type: "five_whys",
    title: "Changeover dough waste — preliminary why chain",
    created_at: "2026-11-30T14:59:05.000Z",
  },
];

const existingNodes = [
  {
    id: "c0a1b2c3-0000-4000-8000-000000000001",
    analysis_id: FISHBONE_ID,
    parent_node_id: null,
    category: "method",
    label: "Changeover procedure may lack a defined dough recovery step",
    sort_order: 0,
    linked_hypothesis_id: null,
  },
  {
    id: WHY_1,
    analysis_id: CHAIN_ID,
    parent_node_id: null,
    category: null,
    label: "Why is usable dough discarded during changeover?",
    sort_order: 0,
    linked_hypothesis_id: null,
  },
  {
    id: WHY_2,
    analysis_id: CHAIN_ID,
    parent_node_id: WHY_1,
    category: null,
    label: "Dough left in the hopper cannot be recovered.",
    sort_order: 1,
    linked_hypothesis_id: null,
  },
];

function proposalRow(type: string, payload: Record<string, unknown>) {
  return {
    id: "prop-1",
    status: "pending",
    proposal_type: type,
    problem_solving_case_id: CASE_ID,
    ai_session_id: "sess-1",
    ai_run_id: "run-1",
    payload_json: payload,
  };
}

describe("Edit then Accept persists the edited text", () => {
  it("saves the edited fishbone cause label and category, not the draft", async () => {
    const draft = {
      label: "Changeover timing may leave dough",
      category: "method",
    };
    const edited = applyProposalEdits("fishbone_cause", draft, {
      label: "Mixer run-out quantity is not adjusted for the next product",
      category: "machine",
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;

    const { supabase, rpcCalls } = createSupabase(
      proposalRow("fishbone_cause", draft),
      {
        problem_solving_analyses: existingAnalyses,
        problem_solving_analysis_nodes: existingNodes,
      },
    );
    await acceptAiProposal(supabase, "prop-1", edited.payload);

    const add = rpcCalls.find((call) => call.name === "add_analysis_node");
    expect(add?.args.target_label).toBe(
      "Mixer run-out quantity is not adjusted for the next product",
    );
    expect(add?.args.target_category).toBe("machine");
    expect(
      rpcCalls.some((call) => call.name === "record_ai_proposal_accepted"),
    ).toBe(true);
  });

  it("saves edited 5 Why steps and evidence on a new chain", async () => {
    const draft = {
      title: "Hopper residue",
      steps: [
        { label: "Why does dough stay in the hopper?" },
        { label: "Why is there no scrape-down?", evidence: "draft" },
      ],
    };
    const edited = applyProposalEdits("five_why_chain", draft, {
      title: "Hopper residue at changeover",
      "steps.0.label": "Why does dough remain in the hopper after run-out?",
      "steps.1.label": "Why is the hopper not scraped down before changeover?",
      "steps.1.evidence": "Hypothesis — verify by: watch the next changeover",
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;

    const { supabase, rpcCalls } = createSupabase(
      proposalRow("five_why_chain", draft),
      { problem_solving_analyses: [], problem_solving_analysis_nodes: [] },
    );
    await acceptAiProposal(supabase, "prop-1", edited.payload);

    const create = rpcCalls.find((call) => call.name === "create_analysis");
    expect(create?.args.target_title).toBe("Hopper residue at changeover");
    const adds = rpcCalls.filter((call) => call.name === "add_analysis_node");
    expect(adds.map((call) => call.args.target_label)).toEqual([
      "Why does dough remain in the hopper after run-out?",
      "Why is the hopper not scraped down before changeover?",
    ]);
    expect(adds[1]?.args.target_display_metadata).toEqual({
      evidence: "Hypothesis — verify by: watch the next changeover",
    });
  });

  it("rejects an edit that empties a required field", () => {
    const result = applyProposalEdits(
      "fishbone_cause",
      { label: "Something", category: "method" },
      { label: "   " },
    );
    expect(result).toEqual({ ok: false, error: "Cause can't be empty." });
  });
});

describe("Accepting a 5 Why extension", () => {
  it("appends the new whys after the chain's last step", async () => {
    const payload = {
      extends_analysis_id: CHAIN_ID,
      steps: [
        {
          label:
            "Why can't hopper dough be recovered? The changeover SOP has no scrape-down and recovery step.",
          evidence:
            "Hypothesis — verify by: review SOP CO-02 and watch a changeover",
        },
      ],
    };
    const { supabase, rpcCalls } = createSupabase(
      proposalRow("five_why_chain", payload),
      {
        problem_solving_analyses: existingAnalyses,
        problem_solving_analysis_nodes: existingNodes,
      },
    );
    const result = await acceptAiProposal(supabase, "prop-1", payload);

    expect(rpcCalls.some((call) => call.name === "create_analysis")).toBe(
      false,
    );
    const add = rpcCalls.find((call) => call.name === "add_analysis_node");
    expect(add?.args.target_analysis_id).toBe(CHAIN_ID);
    expect(add?.args.target_parent_node_id).toBe(WHY_2);
    expect(add?.args.target_sort_order).toBe(2);
    expect(result.resultId).toBe(CHAIN_ID);
  });

  it("refuses when the chain is no longer on the case", async () => {
    const payload = {
      extends_analysis_id: "22222222-2222-4222-8222-222222222222",
      steps: [{ label: "A genuinely new why about the mixer schedule" }],
    };
    const { supabase } = createSupabase(
      proposalRow("five_why_chain", payload),
      {
        problem_solving_analyses: existingAnalyses,
        problem_solving_analysis_nodes: existingNodes,
      },
    );
    await expect(acceptAiProposal(supabase, "prop-1", payload)).rejects.toThrow(
      EXTEND_CHAIN_MISSING_MESSAGE,
    );
  });
});
