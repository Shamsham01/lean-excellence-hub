import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { formatProblemSolvingCaseBrief } from "@/platform/ai/problem-solving-case-brief";
import {
  compactFacilitationHistory,
  compactFacilitationToolResult,
} from "@/platform/ai/problem-solving-facilitation-budget";
import { buildProblemSolvingFacilitatorProviderTools } from "@/platform/ai/problem-solving-facilitator-request";
import { buildSystemPrompt } from "@/platform/ai/prompts/problem-solving-facilitator";
import { buildResponsesCreateParams } from "@/platform/ai/providers/openai-responses-core";
import { CAUSE_ANALYSIS_DO_NOT_REPEAT_INSTRUCTION } from "@/platform/ai/tools/problem-solving-cause-analysis";

describe("ATL-35 facilitation input budget", () => {
  it("measures a populated 5 Why case without dropping the method or evidence", () => {
    const stage = "ROOT_CAUSE_ANALYSIS";
    const statement =
      "Bread Line 2 waste rose during the second shift after changeover.";
    const item =
      "Team recorded offsets, waste weight, dough temperature and the elapsed time since changeover. ";
    const input = {
      detail: {
        title: "Bread Line 2 waste",
        problem_statement: statement,
        background: item.repeat(9),
        business_impact: item.repeat(8),
        scope_in: item.repeat(7),
        target_condition: item.repeat(7),
        evidence_links: [
          { attachment_id: "logs", link_rationale: "Changeover records" },
        ],
        hypotheses: Array.from({ length: 10 }, (_, index) => ({
          id: `hypothesis-${index}`,
          status: "proposed",
          statement: `Hypothesis ${index}: ` + item.repeat(2),
        })),
      },
      analyses: [
        {
          id: "line-2-chain",
          analysis_type: "five_whys",
          title: "Second-shift waste",
          created_at: "",
        },
      ],
      analysisNodes: Array.from({ length: 4 }, (_, index) => ({
        id: `why-${index}`,
        analysis_id: "line-2-chain",
        parent_node_id: index ? `why-${index - 1}` : null,
        category: null,
        label: `Why step ${index + 1}: ` + item,
        sort_order: index,
        linked_hypothesis_id: null,
      })),
      currentConditionItems: Array.from({ length: 20 }, (_, index) => ({
        id: `fact-${index}`,
        statement: `Shift observation ${index}: ` + item.repeat(2),
      })),
      attachments: [{ id: "logs", filename: "changeover.csv" }],
      viewStageKey: stage,
    };
    const history = Array.from({ length: 14 }, (_, index) => ({
      role: index % 2 ? ("assistant" as const) : ("user" as const),
      content: `Turn ${index}: ${item.repeat(20)}`,
    }));
    const method = buildSystemPrompt("facilitate", stage);
    const tools = buildProblemSolvingFacilitatorProviderTools({
      mode: "facilitate",
    });
    const requestBytes = (brief: string, messages: typeof history) =>
      Buffer.byteLength(
        JSON.stringify(
          buildResponsesCreateParams({
            model: "gpt-6.1-terra",
            systemPrompt: `${method}\n\n${brief}`,
            messages: [
              ...messages,
              {
                role: "user",
                content:
                  "Can you facilitate 5 why analysis using data available.",
              },
            ],
            tools,
            maxOutputTokens: 3_000,
            timeoutMs: 42_500,
            reasoningEffort: "low",
            expectsStructuredOutput: true,
          }),
        ),
      );
    const baseline = formatProblemSolvingCaseBrief(input).text;
    const compact = formatProblemSolvingCaseBrief(input, true).text;
    const recent = compactFacilitationHistory(history);
    const before = requestBytes(baseline, history);
    const after = requestBytes(compact, recent);
    console.info("Synthetic ATL-35 request bytes", { before, after });
    expect(after).toBeLessThan(before * 0.7);
    expect(recent).toHaveLength(6);
    expect(recent[0]?.content).toMatch(/^Turn 8:/);
    expect(recent.at(-1)?.content).toHaveLength(800);
    expect(compact).toContain(statement);
    expect(compact).toContain("analysis_id line-2-chain");
    expect(compact).toContain("Why 4:");
    expect(compact).toContain("changeover.csv");
    expect(compact).toContain(CAUSE_ANALYSIS_DO_NOT_REPEAT_INSTRUCTION);
  });

  it("does not echo covered facts but retains new evidence and linking IDs", () => {
    const statement = "Recorded waste was 22 kilograms in the second shift.";
    const output = compactFacilitationToolResult(
      {
        id: "fact-002",
        statement,
        observation: "Scale calibration expired during the first shift.",
        raw: "x".repeat(2_000),
      },
      `## Current condition\n- ${statement}`,
    );
    expect(output).not.toContain(statement);
    expect(output).toContain("already in the case brief");
    expect(output).toContain("fact-002");
    expect(output).toContain("calibration expired");
    expect(output.length).toBeLessThanOrEqual(1_200);
  });
});
