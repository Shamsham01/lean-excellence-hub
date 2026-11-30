import { afterEach, describe, expect, it } from "vitest";

import {
  defaultFishboneCategoryOpen,
  fishboneColumnCount,
  fishboneOpenStorageKey,
  isFishboneCategoryOpen,
  readFishboneOpenOverrides,
  writeFishboneOpenOverrides,
} from "@/lib/problem-solving/fishbone-open-state";

function counts(entries: Record<string, number>) {
  return new Map(Object.entries(entries));
}

describe("fishbone open state", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("uses stacked, two-column, and three-column canvas breakpoints", () => {
    expect(fishboneColumnCount(null)).toBe(1);
    expect(fishboneColumnCount(671)).toBe(1);
    expect(fishboneColumnCount(672)).toBe(2);
    expect(fishboneColumnCount(1023)).toBe(2);
    expect(fishboneColumnCount(1024)).toBe(3);
  });

  it("opens only the first category with causes when stacked", () => {
    const causeCountByCategory = counts({ machine: 2, method: 1 });
    expect(
      defaultFishboneCategoryOpen({
        category: "machine",
        canvasWidth: 610,
        causeCountByCategory,
      }),
    ).toBe(true);
    expect(
      defaultFishboneCategoryOpen({
        category: "method",
        canvasWidth: 610,
        causeCountByCategory,
      }),
    ).toBe(false);
    expect(
      defaultFishboneCategoryOpen({
        category: "man",
        canvasWidth: 610,
        causeCountByCategory,
      }),
    ).toBe(false);
  });

  it("opens populated categories in the multi-column tiers", () => {
    const causeCountByCategory = counts({ machine: 2, method: 0 });
    expect(
      defaultFishboneCategoryOpen({
        category: "machine",
        canvasWidth: 800,
        causeCountByCategory,
      }),
    ).toBe(true);
    expect(
      defaultFishboneCategoryOpen({
        category: "method",
        canvasWidth: 800,
        causeCountByCategory,
      }),
    ).toBe(false);
  });

  it("lets stored toggles override the width default", () => {
    const causeCountByCategory = counts({ machine: 2 });
    expect(
      isFishboneCategoryOpen({
        category: "machine",
        canvasWidth: 610,
        causeCountByCategory,
        overrides: { machine: false },
      }),
    ).toBe(false);
    expect(
      isFishboneCategoryOpen({
        category: "method",
        canvasWidth: 800,
        causeCountByCategory,
        overrides: { method: true },
      }),
    ).toBe(true);
  });

  it("reads and writes only boolean overrides for a case", () => {
    writeFishboneOpenOverrides("case-1", { machine: true, method: false });
    expect(window.localStorage.getItem(fishboneOpenStorageKey("case-1"))).toBe(
      JSON.stringify({ machine: true, method: false }),
    );
    expect(readFishboneOpenOverrides("case-1")).toEqual({
      machine: true,
      method: false,
    });
    expect(readFishboneOpenOverrides("case-2")).toEqual({});
  });
});
