import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MethodologyCatalogPanel } from "@/components/projects/methodology-catalog-panel";

vi.mock("@/components/ui/app-link", () => ({
  AppLink: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
});

describe("MethodologyCatalogPanel", () => {
  it("shows an empty state and the create form when a manager has no methodologies", () => {
    render(
      <MethodologyCatalogPanel
        methodologies={[]}
        canManage
        createForm={<div data-testid="methodology-create-form">form</div>}
      />,
    );

    expect(screen.getByTestId("methodologies-empty-state")).toHaveTextContent(
      "No methodologies yet",
    );
    expect(screen.getByTestId("methodologies-empty-state")).toHaveTextContent(
      "Project charters cannot be submitted until a published methodology exists.",
    );
    expect(screen.getByTestId("methodology-create-form")).toBeInTheDocument();
    expect(
      screen.queryByTestId("methodologies-empty-readonly"),
    ).not.toBeInTheDocument();
  });

  it("hides the create form and explains the permission gap for read-only members", () => {
    render(
      <MethodologyCatalogPanel
        methodologies={[]}
        canManage={false}
        createForm={<div data-testid="methodology-create-form">form</div>}
      />,
    );

    expect(screen.getByTestId("methodologies-empty-state")).toBeInTheDocument();
    expect(
      screen.getByTestId("methodologies-empty-readonly"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("methodology-create-form"),
    ).not.toBeInTheDocument();
  });

  it("surfaces a load error instead of an empty catalog", () => {
    render(
      <MethodologyCatalogPanel
        methodologies={[]}
        canManage
        loadError="Methodologies could not be loaded."
        createForm={<div data-testid="methodology-create-form">form</div>}
      />,
    );

    expect(screen.getByTestId("methodologies-load-error")).toHaveTextContent(
      "Methodologies could not be loaded.",
    );
    expect(
      screen.queryByTestId("methodologies-empty-state"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("methodology-create-form"),
    ).not.toBeInTheDocument();
  });

  it("lists an unpublished methodology and still offers the create form to managers", () => {
    render(
      <MethodologyCatalogPanel
        methodologies={[
          {
            id: "m1",
            name: "DMAIC",
            code: "dmaic",
            description: null,
            status: "active",
            publishedVersionNumber: null,
            publishedAt: null,
          },
        ]}
        canManage
        createForm={<div data-testid="methodology-create-form">form</div>}
      />,
    );

    expect(screen.getByTestId("methodology-link-m1")).toHaveTextContent(
      "DMAIC",
    );
    expect(screen.getByText("No published version yet")).toBeInTheDocument();
    expect(screen.getByTestId("methodology-create-form")).toBeInTheDocument();
    expect(
      screen.queryByTestId("methodologies-empty-state"),
    ).not.toBeInTheDocument();
  });
});
