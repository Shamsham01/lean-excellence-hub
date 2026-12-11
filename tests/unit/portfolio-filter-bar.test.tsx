import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BenefitPortfolio } from "@/components/benefits/benefit-portfolio";
import { CasePortfolio } from "@/components/problem-solving/case-portfolio";
import { ProjectPortfolio } from "@/components/projects/project-portfolio";
import {
  PortfolioFilterBar,
  type FilterBarField,
} from "@/components/ui/portfolio-filter-bar";

const push = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push }),
}));
vi.mock("@/app/(platform)/site-context/actions", () => ({
  setActiveSiteContext: vi.fn(),
}));

const fields: FilterBarField[] = [
  {
    type: "search",
    name: "search",
    placeholder: "Number or title",
    testId: "bar-search",
  },
  {
    type: "select",
    name: "status",
    label: "Status",
    emptyLabel: "All statuses",
    testId: "bar-status",
    options: [
      { value: "draft", label: "Draft" },
      { value: "active", label: "Active" },
    ],
  },
  {
    type: "checkbox",
    name: "include_inactive",
    label: "Include inactive",
    testId: "bar-inactive",
  },
];

afterEach(() => cleanup());

function submit() {
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
}

describe("PortfolioFilterBar", () => {
  beforeEach(() => push.mockReset());

  it("renders labelled controls with current values and test ids", () => {
    render(
      <PortfolioFilterBar
        action="/platform/things"
        fields={fields}
        values={{ search: "pump", status: "active", include_inactive: true }}
      />,
    );
    expect(screen.getByRole("search")).toBeTruthy();
    expect(screen.getByLabelText("Search")).toHaveValue("pump");
    expect(screen.getByLabelText("Status")).toHaveValue("active");
    expect(screen.getByLabelText("Include inactive")).toBeChecked();
    expect(screen.getByTestId("bar-search")).toHaveAttribute(
      "placeholder",
      "Number or title",
    );
    expect(screen.getByRole("option", { name: "All statuses" })).toBeTruthy();
  });

  it("pushes URL state in queryOrder, omitting empty values and keeping preserved params", () => {
    render(
      <PortfolioFilterBar
        action="/platform/things"
        fields={fields}
        values={{}}
        preserve={{ range: "90" }}
        queryOrder={["status", "search"]}
      />,
    );
    fireEvent.change(screen.getByTestId("bar-search"), {
      target: { value: "packing line" },
    });
    fireEvent.change(screen.getByTestId("bar-status"), {
      target: { value: "draft" },
    });
    fireEvent.click(screen.getByTestId("bar-inactive"));
    submit();
    expect(push).toHaveBeenCalledWith(
      "/platform/things?status=draft&search=packing+line&include_inactive=1&range=90",
    );
  });

  it("pushes the bare pathname when nothing is selected", () => {
    render(
      <PortfolioFilterBar
        action="/platform/things"
        fields={fields}
        values={{}}
      />,
    );
    submit();
    expect(push).toHaveBeenCalledWith("/platform/things");
  });

  it("shows clear-all only when a filter is active and keeps preserved params", () => {
    const { rerender } = render(
      <PortfolioFilterBar
        action="/platform/things"
        fields={fields}
        values={{ search: null, status: null }}
        preserve={{ range: "30" }}
        testId="bar"
      />,
    );
    expect(screen.queryByRole("link", { name: "Clear filters" })).toBeNull();
    rerender(
      <PortfolioFilterBar
        action="/platform/things"
        fields={fields}
        values={{ search: null, status: "draft" }}
        preserve={{ range: "30" }}
        testId="bar"
      />,
    );
    const clear = screen.getByRole("link", { name: "Clear filters" });
    expect(clear).toHaveAttribute("href", "/platform/things?range=30");
    expect(screen.getByTestId("bar-clear")).toBe(clear);
    // Re-keyed form follows the new URL values.
    expect(screen.getByTestId("bar-status")).toHaveValue("draft");
  });
});

describe("portfolio pages on the shared filter bar", () => {
  beforeEach(() => push.mockReset());

  it("Projects keeps status/search params", () => {
    render(
      <ProjectPortfolio
        items={[]}
        totalCount={0}
        metrics={{
          active: 0,
          onHold: 0,
          overdue: 0,
          completedYtd: 0,
          meetingTarget: 0,
          openActions: 0,
        }}
        statusFilter={null}
        searchFilter={null}
        canManage={false}
      />,
    );
    const status = screen.getByLabelText("Status");
    const firstStatus = within(status)
      .getAllByRole("option")[1]!
      .getAttribute("value");
    fireEvent.change(screen.getByLabelText("Search"), {
      target: { value: "line" },
    });
    fireEvent.change(status, { target: { value: firstStatus } });
    submit();
    expect(push).toHaveBeenCalledWith(
      `/platform/projects?status=${firstStatus}&search=line`,
    );
  });

  it("Problem Solving keeps test ids, severity and range", () => {
    render(
      <CasePortfolio
        items={[]}
        totalCount={0}
        overview={null}
        page={1}
        pageSize={25}
        range="90"
        siteName={null}
        showScope={false}
        canSwitchToAllSites={false}
        canCreate={false}
        statusFilter={null}
        searchFilter="old"
        severityFilter={null}
      />,
    );
    expect(screen.getByTestId("problem-solving-portfolio-search")).toHaveValue(
      "old",
    );
    expect(screen.getByTestId("problem-solving-portfolio-status")).toBeTruthy();
    fireEvent.change(screen.getByTestId("problem-solving-portfolio-severity"), {
      target: { value: "major" },
    });
    submit();
    expect(push).toHaveBeenCalledWith(
      "/platform/problem-solving?search=old&severity=major&range=90",
    );
    expect(screen.getByRole("link", { name: "Clear filters" })).toHaveAttribute(
      "href",
      "/platform/problem-solving?range=90",
    );
  });

  it("Benefits keeps test ids and benefit_class", () => {
    render(
      <BenefitPortfolio
        items={[]}
        totalCount={0}
        overview={null}
        statusFilter="approved"
        searchFilter={null}
        benefitClassFilter={null}
        canCreate={false}
        range="30"
      />,
    );
    expect(screen.getByTestId("benefit-portfolio-search")).toBeTruthy();
    expect(screen.getByTestId("benefit-portfolio-status")).toHaveValue(
      "approved",
    );
    fireEvent.change(screen.getByLabelText("Class"), {
      target: { value: "non_financial" },
    });
    submit();
    expect(push).toHaveBeenCalledWith(
      "/platform/benefits?status=approved&benefit_class=non_financial&range=30",
    );
  });
});
