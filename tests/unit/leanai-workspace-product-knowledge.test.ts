import { describe, expect, it } from "vitest";

import {
  selectWorkspaceProductKnowledge,
  WORKSPACE_PRODUCT_KNOWLEDGE_MAX_CHARS,
} from "@/modules/leanai-context/product-knowledge/workspace-selector";

describe("workspace product knowledge", () => {
  it("uses overviews without field help when no module is matched", () => {
    const { modules } = selectWorkspaceProductKnowledge("What can I do here?");
    expect(modules).toHaveLength(3);
    for (const article of modules) {
      expect(article.title).toBeTruthy();
      expect(article.purpose).toBeTruthy();
      expect(article.facts.length).toBeGreaterThan(0);
      expect(article.fields).toBeUndefined();
    }
  });

  it("selects matching modules and their field help", () => {
    const { modules } = selectWorkspaceProductKnowledge(
      "How do I set action priority?",
    );
    expect(modules.map((module) => module.module)).toEqual(["actions"]);
    expect(modules[0]?.fields).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "Priority" })]),
    );
  });

  it("limits topic count and serialized length", () => {
    const result = selectWorkspaceProductKnowledge(
      "Actions, projects, problem solving, suggestions, 5S, Gemba, maturity, skills, training, people, recognition, benefits and billing",
    );
    expect(result.modules.length).toBeLessThanOrEqual(3);
    expect(result.truncated).toBe(true);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(
      WORKSPACE_PRODUCT_KNOWLEDGE_MAX_CHARS,
    );
  });
});
