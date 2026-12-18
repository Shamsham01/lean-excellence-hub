import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OrganisationDirectoryFilters } from "@/components/platform-admin/organisation-directory-filters";
import {
  parseDirectoryQuery,
  platformDirectoryHref,
} from "@/modules/platform-admin/directory-query";

const push = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push }),
}));

afterEach(() => cleanup());

function renderFilters(params: { page?: string; q?: string; status?: string }) {
  const query = parseDirectoryQuery(params);
  render(
    <OrganisationDirectoryFilters
      search={query.search}
      status={query.status}
    />,
  );
}

function pushedHref() {
  return String(push.mock.calls[0]?.[0] ?? "");
}

describe("OrganisationDirectoryFilters", () => {
  beforeEach(() => push.mockReset());

  it("renders search and status on the shared bar with labels and defaults", () => {
    renderFilters({});
    expect(screen.getByTestId("platform-organisation-filters")).toHaveAttribute(
      "role",
      "search",
    );
    expect(screen.getByLabelText("Search")).toHaveValue("");
    expect(screen.getByLabelText("Status")).toHaveValue("all");
    expect(
      screen.getByRole("option", { name: "Needs attention" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Search" })).toBeTruthy();
    expect(
      screen.queryByTestId("platform-organisation-filters-clear"),
    ).toBeNull();
  });

  it("reflects the URL filters and offers Clear filters", () => {
    renderFilters({ q: "Acme", status: "suspended", page: "2" });
    expect(screen.getByTestId("platform-organisation-search")).toHaveValue(
      "Acme",
    );
    expect(screen.getByTestId("platform-organisation-status")).toHaveValue(
      "suspended",
    );
    expect(
      screen.getByTestId("platform-organisation-filters-clear"),
    ).toHaveAttribute("href", "/org_admin/organisations");
  });

  it("pushes q and status, resets the page and round-trips through the parser", () => {
    renderFilters({ page: "3" });
    fireEvent.change(screen.getByTestId("platform-organisation-search"), {
      target: { value: "Bakery" },
    });
    fireEvent.change(screen.getByTestId("platform-organisation-status"), {
      target: { value: "attention" },
    });
    fireEvent.click(screen.getByTestId("platform-organisation-filters-submit"));

    expect(pushedHref()).toBe(
      "/org_admin/organisations?q=Bakery&status=attention",
    );
    const [, search = ""] = pushedHref().split("?");
    const parsed = parseDirectoryQuery(
      Object.fromEntries(new URLSearchParams(search)),
    );
    expect(parsed).toMatchObject({
      search: "Bakery",
      status: "attention",
      page: 1,
    });
  });

  it("leaves the default status out of the URL", () => {
    renderFilters({ status: "active" });
    fireEvent.change(screen.getByTestId("platform-organisation-status"), {
      target: { value: "all" },
    });
    fireEvent.click(screen.getByTestId("platform-organisation-filters-submit"));
    expect(pushedHref()).toBe("/org_admin/organisations");
  });
});

describe("platformDirectoryHref", () => {
  it("keeps the existing pagination params", () => {
    expect(platformDirectoryHref(null, "all", 1)).toBe(
      "/org_admin/organisations",
    );
    expect(platformDirectoryHref("Acme & Co", "closed", 2)).toBe(
      "/org_admin/organisations?q=Acme+%26+Co&status=closed&page=2",
    );
    expect(platformDirectoryHref(null, "all", 4)).toBe(
      "/org_admin/organisations?page=4",
    );
  });
});
