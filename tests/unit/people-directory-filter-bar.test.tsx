import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PeopleDirectory } from "@/components/people/people-directory";
import { parsePeopleDirectorySearchParams } from "@/lib/people/directory-query";

const push = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push }),
}));
vi.mock("@/app/(platform)/site-context/actions", () => ({
  setActiveSiteContext: vi.fn(async () => ({ ok: true })),
}));

const UNIT_ID = "11111111-2222-4333-8444-555555555555";

afterEach(() => cleanup());

function renderDirectory(
  params: Record<string, string>,
  options: { canIncludeInactive?: boolean; filterAction?: string } = {},
) {
  const filters = parsePeopleDirectorySearchParams(params);
  render(
    <PeopleDirectory
      people={[]}
      totalCount={0}
      page={filters.page}
      pageSize={filters.pageSize}
      filters={filters}
      units={[{ id: UNIT_ID, name: "Packing", code: "PK" }]}
      canManageMemberships
      canIncludeInactive={options.canIncludeInactive ?? true}
      {...(options.filterAction ? { filterAction: options.filterAction } : {})}
    />,
  );
}

function pushedParams() {
  const href = String(push.mock.calls[0]?.[0] ?? "");
  const [, query = ""] = href.split("?");
  return Object.fromEntries(new URLSearchParams(query));
}

describe("PeopleDirectory filter bar", () => {
  beforeEach(() => push.mockReset());

  it("keeps the existing controls, test ids and defaults on the shared bar", () => {
    renderDirectory({});
    const form = screen.getByTestId("people-directory-filters");
    expect(form).toHaveAttribute("role", "search");
    expect(screen.getByTestId("people-directory-search")).toHaveValue("");
    expect(screen.getByTestId("people-directory-unit-filter")).toHaveValue("");
    expect(screen.getByTestId("people-directory-status-filter")).toHaveValue(
      "",
    );
    expect(
      screen.getByRole("option", { name: "Active members" }),
    ).toHaveAttribute("value", "");
    expect(screen.getByRole("option", { name: "PK — Packing" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Inactive" })).toBeTruthy();
    expect(screen.getByTestId("people-directory-page-size")).toHaveValue("25");
    expect(
      screen.getByTestId("people-directory-include-inactive"),
    ).not.toBeChecked();
    expect(screen.getByTestId("people-directory-apply-filters")).toBeTruthy();
    expect(screen.queryByTestId("people-directory-clear-filters")).toBeNull();
  });

  it("hides inactive options without the include-inactive permission", () => {
    renderDirectory({}, { canIncludeInactive: false });
    expect(
      screen.queryByTestId("people-directory-include-inactive"),
    ).toBeNull();
    expect(screen.queryByRole("option", { name: "Inactive" })).toBeNull();
  });

  it("pushes the existing param names, resets the page and round-trips through the parser", () => {
    renderDirectory({ page: "3", pageSize: "50" });
    fireEvent.change(screen.getByTestId("people-directory-search"), {
      target: { value: "Jane" },
    });
    fireEvent.change(screen.getByTestId("people-directory-unit-filter"), {
      target: { value: UNIT_ID },
    });
    fireEvent.change(screen.getByTestId("people-directory-status-filter"), {
      target: { value: "pending" },
    });
    fireEvent.click(screen.getByTestId("people-directory-include-inactive"));
    fireEvent.click(screen.getByTestId("people-directory-apply-filters"));

    expect(push).toHaveBeenCalledWith(
      `/platform/people?q=Jane&unit=${UNIT_ID}&status=pending&pageSize=50&includeInactive=1`,
    );
    expect(parsePeopleDirectorySearchParams(pushedParams())).toEqual({
      q: "Jane",
      unitId: UNIT_ID,
      status: "pending",
      page: 1,
      pageSize: 50,
      includeInactive: true,
    });
  });

  it("keeps the default page size and empty filters out of the URL", () => {
    renderDirectory({ q: "Jane", page: "2" });
    fireEvent.change(screen.getByTestId("people-directory-search"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTestId("people-directory-apply-filters"));
    expect(push).toHaveBeenCalledWith("/platform/people");
  });

  it("applies filters on the settings People tab path when given", () => {
    renderDirectory({}, { filterAction: "/platform/settings/people" });
    fireEvent.change(screen.getByTestId("people-directory-status-filter"), {
      target: { value: "all" },
    });
    fireEvent.click(screen.getByTestId("people-directory-apply-filters"));
    expect(push).toHaveBeenCalledWith("/platform/settings/people?status=all");
  });

  it("restores URL filters and shows one clear link to the unfiltered directory", () => {
    renderDirectory({
      q: "Jane",
      unit: UNIT_ID,
      status: "inactive",
      includeInactive: "1",
    });
    expect(screen.getByTestId("people-directory-search")).toHaveValue("Jane");
    expect(screen.getByTestId("people-directory-unit-filter")).toHaveValue(
      UNIT_ID,
    );
    expect(screen.getByTestId("people-directory-status-filter")).toHaveValue(
      "inactive",
    );
    expect(
      screen.getByTestId("people-directory-include-inactive"),
    ).toBeChecked();
    expect(screen.getAllByText("Clear filters")).toHaveLength(1);
    expect(
      screen.getByTestId("people-directory-clear-filters"),
    ).toHaveAttribute("href", "/platform/people");
  });
});
