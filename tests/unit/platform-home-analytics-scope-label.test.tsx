import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/platform",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import { PlatformHomeAnalytics } from "@/components/platform/platform-home-analytics";
import type { HomeAnalyticsBundle } from "@/modules/platform-analytics/home";

const empty: HomeAnalyticsBundle = {
  stats: [],
  combinedTrend: [],
  combinedTrendGranularity: "daily",
  combinedTrendSource: null,
  workloadDonut: [],
  ageingRows: [],
  hasData: false,
};

describe("PlatformHomeAnalytics site scope label", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows the active site in the operational analytics header", () => {
    render(
      <PlatformHomeAnalytics
        data={empty}
        siteScopeLabel="Showing: Skills Site"
      />,
    );

    const label = screen.getByTestId("home-site-scope");
    expect(label).toHaveTextContent("Showing: Skills Site");
    expect(label).toHaveAttribute("aria-live", "polite");
    expect(label).toHaveClass("text-sm", "text-muted-foreground");
    expect(
      screen.getByRole("heading", { name: "Operational analytics" }),
    ).toBeVisible();
  });

  it("hides the label in legacy mode", () => {
    render(<PlatformHomeAnalytics data={empty} siteScopeLabel={null} />);

    expect(screen.queryByTestId("home-site-scope")).not.toBeInTheDocument();
  });
});
