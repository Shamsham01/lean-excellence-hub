import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { parseAiEnvironment } from "@/platform/ai/config";
import {
  AI_MODEL_CLASS_DEFAULTS,
  assertModelClassNotEscalated,
  problemSolvingModelId,
  resolveLogicalModelId,
  COACH_AI_TASKS,
  selectCoachTaskModelClass,
  selectProblemSolvingModelId,
} from "@/platform/ai/model-routing";

describe("logical model routing", () => {
  it("routes every non-Problem-Solving Coach, assistant and builder task to economy", () => {
    for (const task of COACH_AI_TASKS) {
      expect(selectCoachTaskModelClass(task)).toBe("economy");
    }
  });

  it("maps classes to official OpenAI API identifiers, not ChatGPT product names", () => {
    const env = parseAiEnvironment({});
    expect(resolveLogicalModelId("economy", env)).toBe("gpt-6-luna");
    expect(resolveLogicalModelId("standard", env)).toBe("gpt-6.1-terra");
    expect(resolveLogicalModelId("deep", env)).toBe("gpt-6-luna");
    expect(AI_MODEL_CLASS_DEFAULTS.economy).not.toMatch(
      /gpt-4o-mini|o4-mini|chatgpt|gpt-4\.1/i,
    );
  });

  it("honours server-side class overrides without exposing them as defaults", () => {
    const env = parseAiEnvironment({
      AI_MODEL_ECONOMY: "operator-economy",
      AI_MODEL_STANDARD: "operator-standard",
      AI_MODEL_DEEP: "operator-deep",
    });
    expect(resolveLogicalModelId("economy", env)).toBe("operator-economy");
    expect(resolveLogicalModelId("standard", env)).toBe("operator-standard");
    expect(resolveLogicalModelId("deep", env)).toBe("operator-deep");
    expect(AI_MODEL_CLASS_DEFAULTS.economy).toBe("gpt-6-luna");
  });

  it("routes every Problem Solving mode, including review and challenge, to Terra", () => {
    const env = parseAiEnvironment({});
    for (const mode of ["facilitate", "ask", "review", "challenge"] as const) {
      expect(selectProblemSolvingModelId(mode, env)).toBe("gpt-6.1-terra");
    }
  });

  it("defaults every non-Problem-Solving task to Luna", () => {
    const env = parseAiEnvironment({});
    for (const task of COACH_AI_TASKS) {
      expect(resolveLogicalModelId(selectCoachTaskModelClass(task), env)).toBe(
        "gpt-6-luna",
      );
    }
  });

  it("ignores a stale AI_MODEL_DEFAULT so Problem Solving cannot be pulled back to Sol", () => {
    const env = parseAiEnvironment({ AI_MODEL_DEFAULT: "gpt-6.1-sol" });
    for (const mode of ["facilitate", "ask", "review", "challenge"] as const) {
      expect(selectProblemSolvingModelId(mode, env)).toBe("gpt-6.1-terra");
    }
    expect(problemSolvingModelId(env)).toBe("gpt-6.1-terra");
  });

  it("lets an operator remap Problem Solving only through AI_MODEL_STANDARD", () => {
    const env = parseAiEnvironment({
      AI_MODEL_STANDARD: "operator-problem-solving",
      AI_MODEL_ECONOMY: "gpt-6-luna",
    });
    expect(selectProblemSolvingModelId("facilitate", env)).toBe(
      "operator-problem-solving",
    );
    expect(
      resolveLogicalModelId(
        selectCoachTaskModelClass("setup_conversation"),
        env,
      ),
    ).toBe("gpt-6-luna");
  });

  it("lets an operator remap non-Problem-Solving LeanAI only through AI_MODEL_ECONOMY", () => {
    const env = parseAiEnvironment({
      AI_MODEL_ECONOMY: "operator-economy",
      AI_MODEL_DEEP: "gpt-6.1-sol",
    });
    expect(
      resolveLogicalModelId(
        selectCoachTaskModelClass("framework_builder"),
        env,
      ),
    ).toBe("operator-economy");
  });

  it("refuses silent model-class escalation", () => {
    expect(() => assertModelClassNotEscalated("deep", "economy")).toThrow(
      /not permitted/,
    );
    expect(() =>
      assertModelClassNotEscalated("economy", "economy"),
    ).not.toThrow();
  });
});
