import { cleanup, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PlatformSidebarFooter } from "@/components/platform/platform-sidebar-footer";

vi.mock("next/navigation", () => ({
  usePathname: () => "/platform",
}));

afterEach(cleanup);

describe("PlatformSidebarFooter avatar", () => {
  it("shows initials placeholder when no profile photo is uploaded", () => {
    render(
      <PlatformSidebarFooter
        member={{
          displayName: "Priya Rahman",
          avatarUrl: null,
          roleLabel: "Admin",
        }}
        showSettings
      />,
    );

    const avatar = screen.getByTestId("platform-sidebar-avatar");
    expect(avatar).toHaveTextContent("PR");
  });

  it("collapses the footer to the avatar and labelled icon controls", () => {
    render(
      <TooltipProvider>
        <PlatformSidebarFooter
          member={{
            displayName: "Priya Rahman",
            avatarUrl: null,
            roleLabel: "Admin",
          }}
          showSettings
          collapsed
        />
      </TooltipProvider>,
    );

    expect(screen.getByTestId("platform-sidebar-avatar")).toHaveTextContent(
      "PR",
    );
    expect(
      screen.queryByTestId("platform-sidebar-display-name"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("platform-sidebar-profile-link")).toHaveAttribute(
      "aria-label",
      "Priya Rahman",
    );
    expect(screen.getByTestId("platform-nav-settings")).toHaveAttribute(
      "aria-label",
      "Settings",
    );
    expect(
      screen.getByRole("button", { name: "Sign out" }),
    ).toBeInTheDocument();
  });
});
