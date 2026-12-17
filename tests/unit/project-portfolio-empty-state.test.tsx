import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/platform/projects",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/components/ui/portfolio-filter-bar", () => ({
  PortfolioFilterBar: () => null,
}));

vi.mock("@/components/platform/portfolio-show-all-sites-button", () => ({
  PortfolioShowAllSitesButton: ({ testId }: { testId?: string }) => (
    <button type="button" data-testid={testId}>
      Show All sites
    </button>
  ),
}));

import { ProjectPortfolio } from "@/components/projects/project-portfolio";

const metrics = { openActions: 0, meetingTarget: 0 } as unknown as Parameters<
  typeof ProjectPortfolio
>[0]["metrics"];

function renderPortfolio(
  overrides: Partial<Parameters<typeof ProjectPortfolio>[0]> = {},
) {
  return render(
    <ProjectPortfolio
      items={[]}
      totalCount={0}
      metrics={metrics}
      statusFilter={null}
      searchFilter={null}
      canManage={false}
      {...overrides}
    />,
  );
}

afterEach(() => cleanup());

describe("ProjectPortfolio empty states", () => {
  it("shows a first-run empty state with a create link for managers on a new site", () => {
    renderPortfolio({ canManage: true, activeSiteName: "Exeter" });
    const empty = screen.getByTestId("project-portfolio-empty-state");
    expect(empty.textContent).toContain(
      "No improvement projects for Exeter yet",
    );
    expect(empty.textContent).not.toContain("match your filters");
    expect(
      screen.getByRole("link", { name: "New project" }).getAttribute("href"),
    ).toBe("/platform/projects/new");
  });

  it("shows reader wording without a create link", () => {
    renderPortfolio({ canManage: false });
    const empty = screen.getByTestId("project-portfolio-empty-state");
    expect(empty.textContent).toContain("No improvement projects yet");
    expect(empty.textContent).toContain(
      "Improvement projects will appear here once your team starts them.",
    );
    expect(screen.queryByRole("link", { name: "New project" })).toBeNull();
  });

  it("offers Show All sites on the first-run state when allowed", () => {
    renderPortfolio({ canSwitchToAllSites: true, activeSiteName: "Exeter" });
    expect(screen.getByTestId("projects-show-all-sites")).toBeTruthy();
  });

  it("keeps the filter wording when a search or status filter is applied", () => {
    renderPortfolio({ searchFilter: "kaizen", activeSiteName: "Exeter" });
    const empty = screen.getByTestId("project-portfolio-empty-state");
    expect(empty.textContent).toContain(
      "No projects for Exeter match your filters",
    );
    expect(empty.textContent).not.toContain("No improvement projects");
  });

  it("keeps the filter wording when only a status filter is applied", () => {
    renderPortfolio({ statusFilter: "active" });
    const empty = screen.getByTestId("project-portfolio-empty-state");
    expect(empty.textContent).toContain("No projects match your filters");
  });

  it("hides Show All sites when switching is not allowed", () => {
    renderPortfolio({ canManage: true, canSwitchToAllSites: false });
    expect(screen.queryByTestId("projects-show-all-sites")).toBeNull();
    expect(
      screen.getByTestId("project-portfolio-empty-state").textContent,
    ).toContain("No improvement projects yet");
  });
});
