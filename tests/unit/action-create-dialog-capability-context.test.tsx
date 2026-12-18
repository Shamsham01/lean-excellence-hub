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
  createCapabilityPlannerAction,
  loadActionCreateContext,
} from "@/app/(platform)/platform/actions/actions";
import {
  ActionCreateDialog,
  type CapabilityActionLinkContext,
} from "@/components/actions/action-create-form";

vi.mock("@/app/(platform)/platform/actions/actions", () => ({
  loadActionCreateContext: vi.fn(),
  createCapabilityPlannerAction: vi.fn(),
  createPlannerAction: vi.fn(),
  createFiveSPlannerAction: vi.fn(),
  createGembaPlannerAction: vi.fn(),
  createSuggestionPlannerAction: vi.fn(),
  createProjectPlannerAction: vi.fn(),
  createProblemSolvingPlannerAction: vi.fn(),
  initiateActionEvidenceUpload: vi.fn(),
  confirmActionEvidenceUpload: vi.fn(),
}));

const createAction = vi.mocked(createCapabilityPlannerAction);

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

const trainingGap: CapabilityActionLinkContext = {
  membershipId: "member-1",
  displayName: "Sam",
  gapType: "training_gap",
  courseId: "course-1",
  defaultTitle: "Complete forklift refresher",
};

function Harness({
  context = trainingGap,
  onCreated,
}: {
  context?: CapabilityActionLinkContext;
  onCreated?: (actionId: string) => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <span data-testid="harness-open">{open ? "open" : "closed"}</span>
      <ActionCreateDialog
        open={open}
        onOpenChange={setOpen}
        capabilityLinkContext={context}
        {...(onCreated ? { onCreated } : {})}
      />
    </>
  );
}

describe("ActionCreateDialog capability context", () => {
  beforeEach(() => {
    mockViewport(false);
    createAction.mockReset();
    createAction.mockResolvedValue({ ok: true, id: "action-7" });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders the shared shell with the gap's default title and capability copy", async () => {
    render(<Harness />);
    const shell = await screen.findByTestId("actions-create-dialog");
    expect(shell).toHaveAttribute("role", "dialog");
    expect(
      screen.getByRole("dialog", { name: "Create action" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Link a Universal Action to Sam's capability gap. Actions are never auto-created from gaps.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Title")).toHaveValue(
      "Complete forklift refresher",
    );
    expect(screen.getByTestId("actions-create-submit")).toHaveTextContent(
      "Create action",
    );
  });

  it("hides fields the capability RPC cannot take and says where to set them", async () => {
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    expect(screen.getByLabelText("Due date (optional)")).toBeInTheDocument();
    expect(screen.queryByTestId("action-create-assignee")).toBeNull();
    expect(screen.queryByTestId("action-create-labels")).toBeNull();
    expect(screen.queryByTestId("action-create-checklist")).toBeNull();
    expect(screen.queryByTestId("action-create-project-context")).toBeNull();
    expect(screen.queryByLabelText("Related question")).toBeNull();
    expect(
      screen.getByTestId("action-create-capability-note"),
    ).toHaveTextContent(
      "Assignee, labels, checklist, project and evidence can be added on the action after it is created.",
    );
    expect(loadActionCreateContext).not.toHaveBeenCalled();
  });

  it("uses the bottom sheet on phone-width viewports", async () => {
    mockViewport(true);
    render(<Harness />);
    const shell = await screen.findByTestId("actions-create-dialog");
    await waitFor(() => expect(shell.className).toMatch(/max-h-\[min\(90dvh/));
  });

  it("closes without a prompt when only the default title is present", async () => {
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.keyDown(screen.getByLabelText("Title"), { key: "Escape" });
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(screen.queryByTestId("actions-create-discard-dialog")).toBeNull();
  });

  it("closes on Cancel without a prompt when only the default title is present", async () => {
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(screen.queryByTestId("actions-create-discard-dialog")).toBeNull();
  });

  it("asks before discarding a dirty description", async () => {
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Book the next session" },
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
    expect(createAction).not.toHaveBeenCalled();
  });

  it("asks before discarding a picked due date", async () => {
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.change(screen.getByLabelText("Due date (optional)"), {
      target: { value: "2027-01-15" },
    });
    fireEvent.keyDown(screen.getByLabelText("Title"), { key: "Escape" });
    expect(
      await screen.findByTestId("actions-create-discard-dialog"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("harness-open")).toHaveTextContent("open");
  });

  it.each([false, true])(
    "asks before Cancel discards an edited title (phone sheet: %s)",
    async (mobile) => {
      mockViewport(mobile);
      render(<Harness />);
      await screen.findByTestId("actions-create-dialog");
      fireEvent.change(screen.getByLabelText("Title"), {
        target: { value: "Refresher with a buddy" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(
        await screen.findByTestId("actions-create-discard-dialog"),
      ).toBeInTheDocument();
      expect(screen.getByTestId("harness-open")).toHaveTextContent("open");
      expect(screen.getByLabelText("Title")).toHaveValue(
        "Refresher with a buddy",
      );
      fireEvent.click(screen.getByTestId("actions-create-discard-confirm"));
      await waitFor(() =>
        expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
      );
      expect(createAction).not.toHaveBeenCalled();
    },
  );

  it("asks before discarding when the prefilled title is cleared", async () => {
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "" } });
    fireEvent.keyDown(screen.getByLabelText("Title"), { key: "Escape" });
    expect(
      await screen.findByTestId("actions-create-discard-dialog"),
    ).toBeInTheDocument();
  });

  it("creates through the capability RPC with the gap context and reports the new action", async () => {
    const onCreated = vi.fn();
    render(<Harness onCreated={onCreated} />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "  Book the next session  " },
    });
    fireEvent.submit(screen.getByTestId("actions-create-form"));
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(createAction).toHaveBeenCalledTimes(1);
    expect(createAction).toHaveBeenCalledWith({
      gapType: "training_gap",
      membershipId: "member-1",
      courseId: "course-1",
      title: "Complete forklift refresher",
      description: "Book the next session",
      dueAt: null,
    });
    expect(onCreated).toHaveBeenCalledWith("action-7");
    expect(screen.queryByTestId("actions-create-discard-dialog")).toBeNull();
  });

  it("sends the skill gap and due date", async () => {
    render(
      <Harness
        context={{
          membershipId: "member-2",
          displayName: "Alex",
          gapType: "skill_gap",
          skillId: "skill-1",
          defaultTitle: "Close skill gap",
        }}
      />,
    );
    await screen.findByTestId("actions-create-dialog");
    fireEvent.change(screen.getByLabelText("Due date (optional)"), {
      target: { value: "2027-01-15" },
    });
    fireEvent.submit(screen.getByTestId("actions-create-form"));
    await waitFor(() => expect(createAction).toHaveBeenCalledTimes(1));
    expect(createAction).toHaveBeenCalledWith({
      gapType: "skill_gap",
      membershipId: "member-2",
      skillId: "skill-1",
      title: "Close skill gap",
      description: "",
      dueAt: new Date("2027-01-15T12:00:00").toISOString(),
    });
  });

  it("blocks a blank title without calling the RPC", async () => {
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "   " },
    });
    fireEvent.submit(screen.getByTestId("actions-create-form"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Title is required.",
    );
    expect(createAction).not.toHaveBeenCalled();
  });

  it("keeps the dialog open and shows the server error", async () => {
    createAction.mockResolvedValue({ error: "Not allowed" });
    const onCreated = vi.fn();
    render(<Harness onCreated={onCreated} />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.submit(screen.getByTestId("actions-create-form"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not allowed");
    expect(screen.getByTestId("harness-open")).toHaveTextContent("open");
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("starts a reopened dialog from the current gap's default title", async () => {
    const onOpenChange = vi.fn();
    const base = {
      membershipId: "member-1",
      displayName: "Sam",
      gapType: "skill_gap" as const,
      skillId: "skill-1",
    };
    const { rerender } = render(
      <ActionCreateDialog
        open
        onOpenChange={onOpenChange}
        capabilityLinkContext={{ ...base, defaultTitle: "First gap" }}
      />,
    );
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Edited" },
    });
    rerender(
      <ActionCreateDialog
        open={false}
        onOpenChange={onOpenChange}
        capabilityLinkContext={{ ...base, defaultTitle: "First gap" }}
      />,
    );
    rerender(
      <ActionCreateDialog
        open
        onOpenChange={onOpenChange}
        capabilityLinkContext={{ ...base, defaultTitle: "Second gap" }}
      />,
    );
    expect(await screen.findByLabelText("Title")).toHaveValue("Second gap");
  });
});
