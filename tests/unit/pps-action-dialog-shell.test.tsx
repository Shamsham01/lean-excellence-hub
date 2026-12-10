import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadActionCreateContext } from "@/app/(platform)/platform/actions/actions";
import { createProblemSolvingAction } from "@/app/(platform)/platform/problem-solving/actions";
import { linkActionToCiProject } from "@/app/(platform)/platform/projects/linking-actions";
import { ProblemSolvingActionDialog } from "@/components/problem-solving/problem-solving-action-dialog";

vi.mock("@/app/(platform)/platform/problem-solving/actions", () => ({
  createProblemSolvingAction: vi.fn(),
}));
vi.mock("@/app/(platform)/platform/actions/actions", () => ({
  loadActionCreateContext: vi.fn(),
}));
vi.mock("@/app/(platform)/platform/projects/linking-actions", () => ({
  linkActionToCiProject: vi.fn(),
}));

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

function Harness(
  props: Partial<React.ComponentProps<typeof ProblemSolvingActionDialog>>,
) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <span data-testid="harness-open">{open ? "open" : "closed"}</span>
      <ProblemSolvingActionDialog
        open={open}
        onOpenChange={setOpen}
        caseId="case-1"
        contextRole="containment"
        containmentId="cont-1"
        defaultTitle="Containment follow-up"
        {...props}
      />
    </>
  );
}

describe("ProblemSolvingActionDialog shared shell", () => {
  beforeEach(() => {
    mockViewport(false);
    vi.mocked(loadActionCreateContext).mockResolvedValue({
      assignablePeople: [{ membership_id: "member-1", display_name: "Sam" }],
    } as unknown as Awaited<ReturnType<typeof loadActionCreateContext>>);
    vi.mocked(createProblemSolvingAction).mockResolvedValue({
      id: "action-1",
    } as Awaited<ReturnType<typeof createProblemSolvingAction>>);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders in the responsive form shell with the standard title and CTA", async () => {
    render(<Harness />);
    const shell = await screen.findByTestId("pps-action-create-dialog");
    expect(shell).toHaveAttribute("role", "dialog");
    expect(
      screen.getByRole("dialog", { name: "Create action" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("pps-action-create-submit")).toHaveTextContent(
      "Create action",
    );
  });

  it("uses the bottom sheet on phone-width viewports", async () => {
    mockViewport(true);
    render(<Harness />);
    const shell = await screen.findByTestId("pps-action-create-dialog");
    await waitFor(() => expect(shell.className).toMatch(/max-h-\[min\(90dvh/));
  });

  it("closes without a prompt when only defaults are present", async () => {
    render(<Harness />);
    await screen.findByTestId("pps-action-create-dialog");
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(screen.queryByTestId("form-dialog-discard-dialog")).toBeNull();
  });

  it("asks before discarding a dirty draft", async () => {
    render(<Harness />);
    await screen.findByTestId("pps-action-create-dialog");
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Quarantine pallets" },
    });
    fireEvent.keyDown(screen.getByLabelText("Description"), {
      key: "Escape",
    });
    expect(
      await screen.findByTestId("form-dialog-discard-dialog"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("harness-open")).toHaveTextContent("open");

    fireEvent.click(screen.getByTestId("pps-action-create-discard-confirm"));
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(createProblemSolvingAction).not.toHaveBeenCalled();
  });

  it("asks before discarding when only the assignee changed", async () => {
    vi.mocked(loadActionCreateContext).mockResolvedValue({
      assignablePeople: [
        { membership_id: "member-1", display_name: "Sam" },
        { membership_id: "member-2", display_name: "Alex" },
      ],
    } as unknown as Awaited<ReturnType<typeof loadActionCreateContext>>);
    render(<Harness defaultMembershipId="member-1" />);
    await screen.findByRole("option", { name: "Alex" });
    fireEvent.change(screen.getByTestId("pps-action-create-assignee"), {
      target: { value: "member-2" },
    });
    fireEvent.keyDown(screen.getByTestId("pps-action-create-assignee"), {
      key: "Escape",
    });
    expect(
      await screen.findByTestId("form-dialog-discard-dialog"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("harness-open")).toHaveTextContent("open");
  });

  it("asks before discarding when the prefilled title is cleared", async () => {
    render(<Harness />);
    await screen.findByTestId("pps-action-create-dialog");
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "" },
    });
    fireEvent.keyDown(screen.getByLabelText("Title"), { key: "Escape" });
    expect(
      await screen.findByTestId("form-dialog-discard-dialog"),
    ).toBeInTheDocument();
  });

  it("does not treat the sole-person auto-select as an edit", async () => {
    render(<Harness />);
    await waitFor(() =>
      expect(screen.getByTestId("pps-action-create-assignee")).toHaveValue(
        "member-1",
      ),
    );
    fireEvent.keyDown(screen.getByTestId("pps-action-create-assignee"), {
      key: "Escape",
    });
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(screen.queryByTestId("form-dialog-discard-dialog")).toBeNull();
  });

  it("submits the PPS action with containment link ids and the sole assignee", async () => {
    const onCreated = vi.fn();
    render(<Harness onCreated={onCreated} />);
    await waitFor(() =>
      expect(screen.getByTestId("pps-action-create-assignee")).toHaveValue(
        "member-1",
      ),
    );
    fireEvent.change(screen.getByLabelText("Due date"), {
      target: { value: "2026-12-20" },
    });
    fireEvent.submit(screen.getByTestId("pps-action-create-form"));

    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(createProblemSolvingAction).toHaveBeenCalledTimes(1);
    expect(createProblemSolvingAction).toHaveBeenCalledWith(
      expect.objectContaining({
        caseId: "case-1",
        title: "Containment follow-up",
        contextRole: "containment",
        containmentId: "cont-1",
        assigneeMembershipId: "member-1",
      }),
    );
    expect(
      vi.mocked(createProblemSolvingAction).mock.calls[0]?.[0],
    ).not.toHaveProperty("countermeasureId");
    expect(linkActionToCiProject).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith({
      id: "action-1",
      title: "Containment follow-up",
      expected_result: null,
    });
    expect(screen.queryByTestId("form-dialog-discard-dialog")).toBeNull();
  });

  it("passes the countermeasure id for countermeasure actions", async () => {
    render(
      <Harness
        contextRole="countermeasure"
        containmentId={null}
        countermeasureId="cm-9"
        defaultTitle="Fix guide"
        defaultMembershipId="member-1"
      />,
    );
    await screen.findByTestId("pps-action-create-dialog");
    fireEvent.change(screen.getByLabelText("Due date"), {
      target: { value: "2026-12-20" },
    });
    fireEvent.submit(screen.getByTestId("pps-action-create-form"));
    await waitFor(() =>
      expect(createProblemSolvingAction).toHaveBeenCalledWith(
        expect.objectContaining({
          contextRole: "countermeasure",
          countermeasureId: "cm-9",
        }),
      ),
    );
    expect(
      vi.mocked(createProblemSolvingAction).mock.calls[0]?.[0],
    ).not.toHaveProperty("containmentId");
  });
});
