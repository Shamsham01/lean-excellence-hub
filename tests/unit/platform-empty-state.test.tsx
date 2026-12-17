import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EmptyState } from "@/components/platform/empty-state";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

afterEach(() => {
  cleanup();
});

describe("EmptyState", () => {
  it("renders a custom action slot such as a create-dialog trigger", () => {
    render(
      <EmptyState
        testId="skills-catalog-empty"
        title="No skills yet"
        description="Add the first operational skill."
        action={<button type="button">Add skill</button>}
        actionLabel="Ignored link"
        actionHref="/ignored"
      />,
    );

    const region = screen.getByTestId("skills-catalog-empty");
    expect(region).toHaveTextContent("No skills yet");
    expect(
      screen.getByRole("button", { name: "Add skill" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Ignored link" })).toBeNull();
  });

  it("renders no call to action when the viewer cannot manage the catalogue", () => {
    render(
      <EmptyState
        testId="skills-scales-empty"
        title="No proficiency scale yet"
        description="Start here."
        action={undefined}
      />,
    );

    const region = screen.getByTestId("skills-scales-empty");
    expect(region.querySelector("button, a")).toBeNull();
  });

  it("still renders the link call to action when no custom action is given", () => {
    render(
      <EmptyState
        title="Publish your first skills"
        description="Open skills setup."
        actionLabel="Open skills setup"
        actionHref="/platform/skills/setup"
      />,
    );

    expect(
      screen.getByRole("link", { name: "Open skills setup" }),
    ).toHaveAttribute("href", "/platform/skills/setup");
  });
});
