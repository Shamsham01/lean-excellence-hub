import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { HomeAttentionStrip } from "@/components/platform/home-attention-strip";
import type { HomeAttentionItem } from "@/modules/platform-shell/home-attention";

const items: HomeAttentionItem[] = [
  {
    id: "overdue-actions",
    label: "Overdue actions",
    count: 2,
    href: "/platform/actions",
    tone: "urgent",
  },
];

describe("HomeAttentionStrip site scope label", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows the active site under the Needs attention heading", () => {
    render(
      <HomeAttentionStrip
        items={items}
        siteScopeLabel="Showing: Skills Site"
      />,
    );

    const heading = screen.getByRole("heading", { name: "Needs attention" });
    const label = screen.getByTestId("home-attention-site-scope");
    expect(label).toHaveTextContent("Showing: Skills Site");
    expect(label).toHaveAttribute("aria-live", "polite");
    expect(label).toHaveClass("text-sm", "text-muted-foreground");
    expect(
      heading.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows All sites for the aggregated view", () => {
    render(
      <HomeAttentionStrip items={items} siteScopeLabel="Showing: All sites" />,
    );

    expect(screen.getByTestId("home-attention-site-scope")).toHaveTextContent(
      "Showing: All sites",
    );
  });

  it("hides the label in legacy mode", () => {
    render(<HomeAttentionStrip items={items} siteScopeLabel={null} />);

    expect(
      screen.queryByTestId("home-attention-site-scope"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Needs attention" }),
    ).toBeVisible();
  });
});
