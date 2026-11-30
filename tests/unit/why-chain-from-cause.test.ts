import { describe, expect, it } from "vitest";

import { existingWhyChainIdForFishboneCause } from "@/lib/problem-solving/why-chain-from-cause";

describe("existingWhyChainIdForFishboneCause", () => {
  const analyses = [
    { id: "fishbone-1", analysis_type: "fishbone" },
    { id: "why-1", analysis_type: "five_whys" },
  ];
  const nodes = [
    {
      analysis_id: "why-1",
      display_metadata: { fishbone_node_id: "bone-1" },
    },
    {
      analysis_id: "fishbone-1",
      display_metadata: {},
    },
  ];

  it("returns the existing 5 Why analysis for a linked cause", () => {
    expect(existingWhyChainIdForFishboneCause("bone-1", analyses, nodes)).toBe(
      "why-1",
    );
  });

  it("returns null when no chain is linked to the cause", () => {
    expect(
      existingWhyChainIdForFishboneCause("bone-missing", analyses, nodes),
    ).toBeNull();
  });
});
