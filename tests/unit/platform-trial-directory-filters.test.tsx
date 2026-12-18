import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TrialDirectoryFilters } from "@/components/platform-admin/trial-directory-filters";
import {
  parseTrialStatus,
  trialDirectoryHref,
} from "@/modules/platform-admin/trial-query";

const push = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push }),
}));

afterEach(() => cleanup());

function renderFilters(status?: string) {
  render(<TrialDirectoryFilters status={parseTrialStatus(status)} />);
}

function pushedHref() {
  return String(push.mock.calls[0]?.[0] ?? "");
}

describe("TrialDirectoryFilters", () => {
  beforeEach(() => push.mockReset());

  it("renders the status filter on the shared bar with its default", () => {
    renderFilters();
    expect(screen.getByTestId("platform-trial-filters")).toHaveAttribute(
      "role",
      "search",
    );
    expect(screen.getByLabelText("Status")).toHaveValue("all");
    expect(screen.getByRole("option", { name: "Converted" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Filter" })).toBeTruthy();
    expect(screen.queryByTestId("platform-trial-filters-clear")).toBeNull();
  });

  it("reflects the URL status and offers Clear filters", () => {
    renderFilters("expired");
    expect(screen.getByTestId("platform-trial-status")).toHaveValue("expired");
    expect(screen.getByTestId("platform-trial-filters-clear")).toHaveAttribute(
      "href",
      "/org_admin/trials",
    );
  });

  it("pushes the status, resets the page and round-trips through the parser", () => {
    renderFilters();
    fireEvent.change(screen.getByTestId("platform-trial-status"), {
      target: { value: "requested" },
    });
    fireEvent.click(screen.getByTestId("platform-trial-filters-submit"));

    expect(pushedHref()).toBe("/org_admin/trials?status=requested");
    const [, search = ""] = pushedHref().split("?");
    expect(
      parseTrialStatus(new URLSearchParams(search).get("status") ?? undefined),
    ).toBe("requested");
  });

  it("leaves the default status out of the URL", () => {
    renderFilters("rejected");
    fireEvent.change(screen.getByTestId("platform-trial-status"), {
      target: { value: "all" },
    });
    fireEvent.click(screen.getByTestId("platform-trial-filters-submit"));
    expect(pushedHref()).toBe("/org_admin/trials");
  });
});

describe("trial directory query helpers", () => {
  it("falls back to all for unknown statuses", () => {
    expect(parseTrialStatus(undefined)).toBe("all");
    expect(parseTrialStatus("bogus")).toBe("all");
    expect(parseTrialStatus("provisioned")).toBe("provisioned");
  });

  it("keeps the existing pagination params", () => {
    expect(trialDirectoryHref("all", 1)).toBe("/org_admin/trials");
    expect(trialDirectoryHref("expired", 2)).toBe(
      "/org_admin/trials?status=expired&page=2",
    );
    expect(trialDirectoryHref("all", 3)).toBe("/org_admin/trials?page=3");
  });
});
