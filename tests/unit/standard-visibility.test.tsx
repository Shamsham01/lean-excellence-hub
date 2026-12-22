import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  standardVisibleAtSite,
  standardExecutionIds,
} from "@/lib/operational/standard-visibility";
import {
  StandardVisibilityBadge,
  StandardVisibilityField,
} from "@/components/operational/standard-visibility-field";

describe("standard visibility", () => {
  it("shows own Local and all Global, never another site's Local in site mode", () => {
    expect(
      standardVisibleAtSite("site", ["area-a"], ["site-a", "area-a"]),
    ).toBe(true);
    expect(
      standardVisibleAtSite("site", ["area-b"], ["site-a", "area-a"]),
    ).toBe(false);
    expect(standardVisibleAtSite("site", [], ["site-a"])).toBe(false);
    expect(standardVisibleAtSite("site", [], null)).toBe(true);
    expect(standardVisibleAtSite("org", ["area-b"], ["site-a"])).toBe(true);
  });
  it("widens only Global execution, retaining exact Local applicability", () => {
    expect([
      ...standardExecutionIds("org", new Set(["area-b"]), ["site-a", "area-a"]),
    ]).toEqual(["site-a", "area-a"]);
    expect([
      ...standardExecutionIds("site", new Set(["area-b"]), [
        "site-a",
        "area-a",
      ]),
    ]).toEqual(["area-b"]);
  });
  it("shows an unchecked Global checkbox only when permitted", () => {
    const { rerender } = render(<StandardVisibilityField allowed={false} />);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    rerender(<StandardVisibilityField allowed />);
    expect(
      screen.getByRole("checkbox", {
        name: "Share across all sites (Global standard)",
      }),
    ).not.toBeChecked();
    rerender(<StandardVisibilityField allowed global />);
    // A fresh detail form is mounted for an existing Global standard.
    rerender(<StandardVisibilityField key="global" allowed global />);
    expect(screen.getByRole("checkbox")).toBeChecked();
  });
  it("renders Org and Site badges", () => {
    render(
      <>
        <StandardVisibilityBadge scope="org" />
        <StandardVisibilityBadge scope="site" />
      </>,
    );
    expect(screen.getByText("Org")).toBeInTheDocument();
    expect(screen.getByText("Site")).toBeInTheDocument();
  });
});
