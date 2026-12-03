import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CasePortfolio } from "@/components/problem-solving/case-portfolio";
import {
  problemSolvingPortfolioFilters,
  problemSolvingPortfolioHref,
  readProblemSolvingPortfolioPage,
} from "@/lib/problem-solving/portfolio-scope";
import { resolveActiveSiteContext } from "@/modules/organisation/site-context";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/app/(platform)/site-context/actions", () => ({
  setActiveSiteContext: vi.fn(),
}));

const sites = [
  { id: "bodmin", name: "Bodmin Bakery", code: "bodmin" },
  { id: "deserts", name: "Deserts Deluxe LTD", code: "deserts" },
];

describe("Problem Solving portfolio scope", () => {
  it("adds the selected or locked site to the common RPC filters", () => {
    const params = { search: "line", severity: "major", status: "draft" };
    expect(
      problemSolvingPortfolioFilters(
        resolveActiveSiteContext(sites, "deserts"),
        params,
      ),
    ).toEqual({
      target_search: "line",
      target_severity: "major",
      target_status: "draft",
      target_site_unit_id: "deserts",
    });
    expect(
      problemSolvingPortfolioFilters(
        resolveActiveSiteContext([sites[0]!], "all"),
        {},
      ),
    ).toEqual({
      target_site_unit_id: "bodmin",
    });
  });

  it("omits site for All sites and legacy", () => {
    expect(
      problemSolvingPortfolioFilters(
        resolveActiveSiteContext(sites, "all"),
        {},
      ),
    ).toEqual({});
    expect(
      problemSolvingPortfolioFilters(
        resolveActiveSiteContext([], "bodmin"),
        {},
      ),
    ).toEqual({});
  });

  it("keeps pagination in bounds and preserves the other filters", () => {
    expect(readProblemSolvingPortfolioPage("-4")).toBe(1);
    expect(readProblemSolvingPortfolioPage("2a")).toBe(1);
    expect(readProblemSolvingPortfolioPage("100001")).toBe(100000);
    expect(
      problemSolvingPortfolioHref(
        {
          search: "packing line",
          status: "draft",
          severity: "major",
          range: "90",
        },
        2,
      ),
    ).toBe(
      "/platform/problem-solving?status=draft&search=packing+line&severity=major&range=90&page=2",
    );
  });

  it("shows the selected site's empty state and a switch action", () => {
    render(
      <CasePortfolio
        items={[]}
        totalCount={0}
        overview={null}
        page={1}
        pageSize={25}
        range={null}
        siteName="Deserts Deluxe LTD"
        showScope
        canSwitchToAllSites
        canCreate={false}
        statusFilter={null}
        searchFilter={null}
        severityFilter={null}
      />,
    );
    expect(screen.getByTestId("problem-solving-site-scope").textContent).toBe(
      "Showing: Deserts Deluxe LTD",
    );
    const empty = within(screen.getByTestId("problem-solving-empty-state"));
    expect(empty.getByText("No cases for Deserts Deluxe LTD yet")).toBeTruthy();
    expect(empty.getByRole("button", { name: "Show All sites" })).toBeTruthy();
  });
});
