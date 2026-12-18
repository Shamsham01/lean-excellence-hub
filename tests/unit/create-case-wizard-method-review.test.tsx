import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/(platform)/platform/projects/linking-actions", () => ({
  linkProblemSolvingCaseToCiProject: vi.fn(),
}));

vi.mock("@/app/(platform)/platform/problem-solving/actions", () => ({
  addProblemSolvingSourceLink: vi.fn(),
  createProblemSolvingCaseDraft: vi.fn(),
  updateProblemSolvingCaseDraft: vi.fn(),
}));

vi.mock("@/lib/navigation/navigate", () => ({
  navigateTo: vi.fn(),
}));

import { CreateCaseWizard } from "@/components/problem-solving/create-case-wizard";
import type { ProblemSolvingMethod } from "@/lib/problem-solving/types";

const methods: ProblemSolvingMethod[] = [
  {
    id: "method-5w",
    name: "5 Why Analysis",
    code: "five-why",
    description: null,
    is_builtin: true,
    status: "active",
    created_at: "2026-01-01T00:00:00.000Z",
    current_version: {
      id: "version-5w",
      version_number: 1,
      status: "published",
      stages: [],
    },
  },
  {
    id: "method-a3",
    name: "A3 / 8-Step Structured Problem Solving",
    code: "a3-structured",
    description: null,
    is_builtin: true,
    status: "active",
    created_at: "2026-01-01T00:00:00.000Z",
    current_version: {
      id: "version-a3",
      version_number: 1,
      status: "published",
      stages: [],
    },
  },
];

function renderWizard() {
  return render(
    <CreateCaseWizard
      units={[{ id: "unit-1", name: "Harbourfield" }]}
      members={[
        {
          id: "member-1",
          label: "Przem",
          name: "Przem",
          placementUnitId: "unit-1",
        },
      ]}
      methods={methods}
      projects={[]}
    />,
  );
}

function goToStep(label: string) {
  fireEvent.change(screen.getByTestId("create-case-title"), {
    target: { value: "Dough waste" },
  });
  while (screen.queryByRole("heading", { name: label }) == null) {
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
  }
}

describe("CreateCaseWizard method review", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows the chosen method and a one-line explainer on Review", () => {
    renderWizard();
    goToStep("Method");
    fireEvent.change(screen.getByTestId("create-case-method-version"), {
      target: { value: "version-a3" },
    });
    expect(
      screen.getByTestId("create-case-method-explainer"),
    ).toHaveTextContent(/A3 \/ 8-step/i);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "Review" })).toBeInTheDocument();
    expect(screen.getByTestId("create-case-review-method")).toHaveTextContent(
      "A3 / 8-Step Structured Problem Solving (v1)",
    );
    expect(
      screen.getByTestId("create-case-review-method-explainer"),
    ).toHaveTextContent(/A3 \/ 8-step/i);
  });

  it("does not silently pick a method when the user defers until activation", () => {
    renderWizard();
    goToStep("Review");
    expect(screen.getByTestId("create-case-review-method")).toHaveTextContent(
      "Select later on activation",
    );
    expect(screen.getByTestId("create-case-review-method")).toHaveTextContent(
      /choose one explicitly before activation/i,
    );
  });
});
