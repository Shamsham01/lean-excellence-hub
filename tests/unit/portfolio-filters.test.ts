import { describe, expect, it } from "vitest";

import {
  buildFilterQuery,
  clearFilterHref,
  filterHref,
  parseFilterParams,
} from "@/lib/filters/portfolio-filters";

describe("portfolio filter URL helpers", () => {
  it("parses string, allowed-list and boolean params", () => {
    const schema = {
      search: { type: "string" },
      status: { type: "string", allowed: ["draft", "active"] },
      include_inactive: { type: "boolean" },
    } as const;
    expect(
      parseFilterParams(
        new URLSearchParams(
          "search=line&status=bogus&include_inactive=1&other=x",
        ),
        schema,
      ),
    ).toEqual({ search: "line", status: null, include_inactive: true });
    expect(
      parseFilterParams(
        { search: ["first", "second"], status: "active", include_inactive: "" },
        schema,
      ),
    ).toEqual({ search: "first", status: "active", include_inactive: false });
    expect(parseFilterParams({ search: "" }, schema)).toEqual({
      search: null,
      status: null,
      include_inactive: false,
    });
  });

  it("builds a query in insertion order and omits empty values", () => {
    expect(
      buildFilterQuery({
        status: "draft",
        search: "packing line",
        severity: "",
        benefit_class: null,
        owner: undefined,
        include_inactive: true,
        archived: false,
        range: "90",
      }),
    ).toBe("status=draft&search=packing+line&include_inactive=1&range=90");
    expect(buildFilterQuery({ status: "", search: null })).toBe("");
  });

  it("builds hrefs without a dangling question mark", () => {
    expect(filterHref("/platform/projects", { status: "", search: "" })).toBe(
      "/platform/projects",
    );
    expect(
      filterHref("/platform/projects", { status: "active", search: "x" }),
    ).toBe("/platform/projects?status=active&search=x");
  });

  it("clears filters but can keep non-filter context", () => {
    expect(clearFilterHref("/platform/benefits")).toBe("/platform/benefits");
    expect(clearFilterHref("/platform/benefits", { range: "30" })).toBe(
      "/platform/benefits?range=30",
    );
    expect(clearFilterHref("/platform/benefits", { range: undefined })).toBe(
      "/platform/benefits",
    );
  });
});
