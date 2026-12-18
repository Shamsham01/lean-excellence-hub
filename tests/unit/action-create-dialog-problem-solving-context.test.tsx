import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createPlannerAction,
  createProblemSolvingPlannerAction,
  loadActionCreateContext,
} from "@/app/(platform)/platform/actions/actions";
import { linkActionToCiProject } from "@/app/(platform)/platform/projects/linking-actions";
import {
  ActionCreateDialog,
  type ProblemSolvingActionLinkContext,
} from "@/components/actions/action-create-form";

vi.mock("@/app/(platform)/platform/actions/actions", () => ({
  createPlannerAction: vi.fn(),
  createProblemSolvingPlannerAction: vi.fn(),
  loadActionCreateContext: vi.fn(),
  initiateActionEvidenceUpload: vi.fn(),
  confirmActionEvidenceUpload: vi.fn(),
}));

vi.mock("@/app/(platform)/platform/projects/linking-actions", () => ({
  linkActionToCiProject: vi.fn(),
}));

vi.mock("@/lib/attachments/upload-evidence-client", () => ({
  uploadEvidenceFileClient: vi.fn(),
}));

const createProblemSolvingPlannerActionMock = vi.mocked(
  createProblemSolvingPlannerAction,
);
const loadActionCreateContextMock = vi.mocked(loadActionCreateContext);

type CreateContext = Awaited<ReturnType<typeof loadActionCreateContext>>;

function createContext(
  people: Array<{ membership_id: string; display_name: string }>,
): CreateContext {
  return {
    labels: [],
    assignablePeople: people.map((person) => ({
      ...person,
      avatar_url: null,
    })),
    canManageLabels: false,
    canAssign: true,
    currentMembershipId: null,
    projectPicker: { requiresSiteSelection: false, projects: [] },
  };
}

const containmentContext: ProblemSolvingActionLinkContext = {
  caseId: "case-1",
  contextRole: "containment",
  containmentId: "cont-1",
  defaultTitle: "Containment follow-up",
};

function mockViewport(mobile: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: mobile && query.includes("max-width: 639px"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function Harness({
  linkContext = containmentContext,
  onCreated,
}: {
  linkContext?: ProblemSolvingActionLinkContext;
  onCreated?: React.ComponentProps<typeof ActionCreateDialog>["onCreated"];
}) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <span data-testid="harness-open">{open ? "open" : "closed"}</span>
      <ActionCreateDialog
        open={open}
        onOpenChange={setOpen}
        {...(onCreated ? { onCreated } : {})}
        problemSolvingLinkContext={linkContext}
      />
    </>
  );
}

beforeEach(() => {
  mockViewport(false);
  loadActionCreateContextMock.mockResolvedValue(
    createContext([{ membership_id: "member-1", display_name: "Sam" }]),
  );
  createProblemSolvingPlannerActionMock.mockResolvedValue({
    ok: true,
    id: "action-1",
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ActionCreateDialog from Problem Solving", () => {
  it("renders the shared dialog with the containment wording and prefilled title", async () => {
    render(<Harness />);
    const shell = await screen.findByTestId("actions-create-dialog");
    expect(shell).toHaveAttribute("role", "dialog");
    expect(
      screen.getByRole("dialog", { name: "Create action" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Assign an owner and due date for this containment."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Title")).toHaveValue("Containment follow-up");
    expect(screen.getByTestId("actions-create-submit")).toHaveTextContent(
      "Create action",
    );
    // Expected result only belongs to countermeasure actions.
    expect(screen.queryByLabelText("Expected result")).toBeNull();
  });

  it("uses the bottom sheet on phone-width viewports", async () => {
    mockViewport(true);
    render(<Harness />);
    const shell = await screen.findByTestId("actions-create-dialog");
    await waitFor(() => expect(shell.className).toMatch(/max-h-\[min\(90dvh/));
  });

  it("closes without a prompt when only defaults are present", async () => {
    render(<Harness />);
    await waitFor(() =>
      expect(screen.getByTestId("action-create-assignee")).toHaveValue(
        "member-1",
      ),
    );
    fireEvent.keyDown(screen.getByTestId("action-create-assignee"), {
      key: "Escape",
    });
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(screen.queryByTestId("actions-create-discard-dialog")).toBeNull();
  });

  it("asks before discarding a dirty draft", async () => {
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Quarantine pallets" },
    });
    fireEvent.keyDown(screen.getByLabelText("Description"), {
      key: "Escape",
    });
    expect(
      await screen.findByTestId("actions-create-discard-dialog"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("harness-open")).toHaveTextContent("open");

    fireEvent.click(screen.getByTestId("actions-create-discard-confirm"));
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(createProblemSolvingPlannerActionMock).not.toHaveBeenCalled();
  });

  it("asks before discarding when only the assignee changed", async () => {
    loadActionCreateContextMock.mockResolvedValue(
      createContext([
        { membership_id: "member-1", display_name: "Sam" },
        { membership_id: "member-2", display_name: "Alex" },
      ]),
    );
    render(
      <Harness
        linkContext={{
          ...containmentContext,
          defaultAssigneeMembershipId: "member-1",
        }}
      />,
    );
    await screen.findByRole("option", { name: "Alex" });
    expect(screen.getByTestId("action-create-assignee")).toHaveValue(
      "member-1",
    );
    fireEvent.change(screen.getByTestId("action-create-assignee"), {
      target: { value: "member-2" },
    });
    fireEvent.keyDown(screen.getByTestId("action-create-assignee"), {
      key: "Escape",
    });
    expect(
      await screen.findByTestId("actions-create-discard-dialog"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("harness-open")).toHaveTextContent("open");
  });

  it("asks before discarding when the prefilled title is cleared", async () => {
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "" },
    });
    fireEvent.keyDown(screen.getByLabelText("Title"), { key: "Escape" });
    expect(
      await screen.findByTestId("actions-create-discard-dialog"),
    ).toBeInTheDocument();
  });

  it("requires a due date before creating", async () => {
    render(<Harness />);
    await waitFor(() =>
      expect(screen.getByTestId("action-create-assignee")).toHaveValue(
        "member-1",
      ),
    );
    expect(screen.getByTestId("action-create-due")).toBeRequired();
    expect(screen.getByTestId("action-create-assignee")).toBeRequired();
    fireEvent.submit(screen.getByTestId("actions-create-form"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Due date is required.",
    );
    expect(createProblemSolvingPlannerActionMock).not.toHaveBeenCalled();
  });

  it("creates the containment action through the problem-solving path with the sole assignee", async () => {
    const onCreated = vi.fn();
    render(<Harness onCreated={onCreated} />);
    await waitFor(() =>
      expect(screen.getByTestId("action-create-assignee")).toHaveValue(
        "member-1",
      ),
    );
    fireEvent.change(screen.getByTestId("action-create-due"), {
      target: { value: "2026-12-20" },
    });
    fireEvent.submit(screen.getByTestId("actions-create-form"));

    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(createProblemSolvingPlannerActionMock).toHaveBeenCalledTimes(1);
    expect(createProblemSolvingPlannerActionMock).toHaveBeenCalledWith({
      caseId: "case-1",
      contextRole: "containment",
      containmentId: "cont-1",
      countermeasureId: null,
      title: "Containment follow-up",
      description: "",
      expectedResult: "",
      dueAt: new Date("2026-12-20T12:00:00").toISOString(),
      assigneeMembershipId: "member-1",
      labelIds: [],
      checklistTitles: [],
    });
    expect(vi.mocked(createPlannerAction)).not.toHaveBeenCalled();
    expect(vi.mocked(linkActionToCiProject)).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith("action-1", {
      title: "Containment follow-up",
      expectedResult: null,
    });
    expect(screen.queryByTestId("actions-create-discard-dialog")).toBeNull();
  });

  it("passes the countermeasure id and expected result for countermeasure actions", async () => {
    const onCreated = vi.fn();
    render(
      <Harness
        onCreated={onCreated}
        linkContext={{
          caseId: "case-1",
          contextRole: "countermeasure",
          countermeasureId: "cm-9",
          defaultTitle: "Fix guide",
          defaultAssigneeMembershipId: "member-1",
        }}
      />,
    );
    expect(
      await screen.findByText(
        "Assign an owner and due date for this countermeasure.",
      ),
    ).toBeInTheDocument();
    const expected = screen.getByLabelText("Expected result");
    expect(expected).toHaveAttribute("maxlength", "2000");
    fireEvent.change(expected, {
      target: { value: " Defects fall below 2% " },
    });
    fireEvent.change(screen.getByTestId("action-create-due"), {
      target: { value: "2026-12-20" },
    });
    fireEvent.submit(screen.getByTestId("actions-create-form"));

    await waitFor(() =>
      expect(createProblemSolvingPlannerActionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          contextRole: "countermeasure",
          countermeasureId: "cm-9",
          containmentId: null,
          expectedResult: "Defects fall below 2%",
        }),
      ),
    );
    await waitFor(() =>
      expect(onCreated).toHaveBeenCalledWith("action-1", {
        title: "Fix guide",
        expectedResult: "Defects fall below 2%",
      }),
    );
  });

  it("keeps the dialog open and shows the error when the case refuses the action", async () => {
    const onCreated = vi.fn();
    createProblemSolvingPlannerActionMock.mockResolvedValueOnce({
      error: "You cannot add actions to this case.",
    });
    render(<Harness onCreated={onCreated} />);
    await waitFor(() =>
      expect(screen.getByTestId("action-create-assignee")).toHaveValue(
        "member-1",
      ),
    );
    fireEvent.change(screen.getByTestId("action-create-due"), {
      target: { value: "2026-12-20" },
    });
    fireEvent.click(screen.getByTestId("actions-create-submit"));

    expect(
      await screen.findByText("You cannot add actions to this case."),
    ).toBeVisible();
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByTestId("harness-open")).toHaveTextContent("open");
  });
});
