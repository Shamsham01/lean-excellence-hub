import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFiveSPlannerAction,
  createPlannerAction,
  loadActionCreateContext,
} from "@/app/(platform)/platform/actions/actions";
import { ActionCreateDialog } from "@/components/actions/action-create-form";
import { ResponsiveFormDialog } from "@/components/ui/responsive-form-dialog";
import { useFormDialogGuard } from "@/components/ui/use-form-dialog-guard";

vi.mock("@/app/(platform)/platform/actions/actions", () => ({
  createPlannerAction: vi.fn(),
  createFiveSPlannerAction: vi.fn(),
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

const createPlannerActionMock = vi.mocked(createPlannerAction);
const createFiveSActionMock = vi.mocked(createFiveSPlannerAction);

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
  props: Partial<React.ComponentProps<typeof ActionCreateDialog>>,
) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <span data-testid="harness-open">{open ? "open" : "closed"}</span>
      <ActionCreateDialog open={open} onOpenChange={setOpen} {...props} />
    </>
  );
}

const fiveSLinkContext = {
  auditId: "audit-1",
  sectionId: "section-sort",
  questionId: "question-visibility",
  defaultTitle: "How visible are the expected workplace standards?",
};

function submitForm() {
  fireEvent.submit(
    within(screen.getByTestId("actions-create-dialog")).getByTestId(
      "actions-create-form",
    ),
  );
}

describe("ActionCreateDialog shared shell", () => {
  beforeEach(() => {
    mockViewport(false);
    vi.mocked(loadActionCreateContext).mockResolvedValue({
      labels: [],
      assignablePeople: [
        {
          membership_id: "member-1",
          display_name: "Audit lead",
          avatar_url: null,
        },
      ],
      canManageLabels: false,
      canAssign: true,
      currentMembershipId: "member-1",
    });
    createPlannerActionMock.mockResolvedValue({ ok: true, id: "action-1" });
    createFiveSActionMock.mockResolvedValue({ ok: true, id: "action-5s" });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders in the responsive form shell with the standard title and CTA", async () => {
    render(<Harness />);
    const shell = await screen.findByTestId("actions-create-dialog");
    expect(shell).toHaveAttribute("role", "dialog");
    expect(
      screen.getByRole("dialog", { name: "Create action" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("actions-create-submit")).toHaveTextContent(
      "Create action",
    );
    expect(shell.className).not.toMatch(/max-h-\[min\(90dvh/);
  });

  it("uses the bottom sheet on phone-width viewports", async () => {
    mockViewport(true);
    render(<Harness />);
    const shell = await screen.findByTestId("actions-create-dialog");
    await waitFor(() => expect(shell.className).toMatch(/max-h-\[min\(90dvh/));
    expect(within(shell).getByTestId("actions-create-form")).toBeVisible();
  });

  it("closes without a prompt when nothing was edited", async () => {
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(screen.queryByTestId("actions-create-discard-dialog")).toBeNull();
  });

  it("treats audit prefills (title, auto-assignee) as defaults, not edits", async () => {
    render(<Harness fiveSLinkContext={fiveSLinkContext} />);
    await waitFor(() =>
      expect(screen.getByTestId("action-create-assignee")).toHaveValue(
        "member-1",
      ),
    );
    expect(screen.getByLabelText("Title")).toHaveValue(
      fiveSLinkContext.defaultTitle,
    );
    fireEvent.keyDown(screen.getByTestId("actions-create-dialog"), {
      key: "Escape",
      code: "Escape",
    });
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(screen.queryByTestId("actions-create-discard-dialog")).toBeNull();
  });

  it("asks before discarding a dirty draft, including state-only edits", async () => {
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.change(screen.getByTestId("action-create-due"), {
      target: { value: "2026-12-20" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      await screen.findByTestId("actions-create-discard-dialog"),
    ).toBeVisible();
    expect(screen.queryByTestId("form-dialog-discard-dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByTestId("harness-open")).toHaveTextContent("open");
    expect(screen.getByTestId("action-create-due")).toHaveValue("2026-12-20");

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Fix guard" },
    });
    fireEvent.keyDown(screen.getByTestId("actions-create-dialog"), {
      key: "Escape",
      code: "Escape",
    });
    fireEvent.click(
      await screen.findByTestId("actions-create-discard-confirm"),
    );
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
  });

  it("asks before discarding an edited audit prefill", async () => {
    render(<Harness fiveSLinkContext={fiveSLinkContext} />);
    await waitFor(() =>
      expect(screen.getByTestId("action-create-assignee")).toHaveValue(
        "member-1",
      ),
    );
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      await screen.findByTestId("actions-create-discard-dialog"),
    ).toBeVisible();
  });

  it("submits the same planner payload and closes", async () => {
    const onCreated = vi.fn();
    render(<Harness onCreated={onCreated} />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "  Replace guard  " },
    });
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Bolt is loose" },
    });
    fireEvent.change(screen.getByTestId("action-create-due"), {
      target: { value: "2026-12-20" },
    });
    submitForm();
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("action-1"));
    expect(createPlannerActionMock).toHaveBeenCalledWith({
      title: "Replace guard",
      description: "Bolt is loose",
      dueAt: new Date("2026-12-20T12:00:00").toISOString(),
      assigneeMembershipId: null,
      labelIds: [],
      checklistTitles: [],
    });
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(screen.queryByTestId("actions-create-discard-dialog")).toBeNull();
  });

  it("submits the same 5S payload with the audit link", async () => {
    render(<Harness fiveSLinkContext={fiveSLinkContext} />);
    await waitFor(() =>
      expect(screen.getByTestId("action-create-assignee")).toHaveValue(
        "member-1",
      ),
    );
    fireEvent.change(screen.getByTestId("action-create-due"), {
      target: { value: "2026-12-01" },
    });
    submitForm();
    await waitFor(() => expect(createFiveSActionMock).toHaveBeenCalledTimes(1));
    expect(createFiveSActionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        auditId: "audit-1",
        sectionId: "section-sort",
        questionId: "question-visibility",
        title: fiveSLinkContext.defaultTitle,
        description: "",
        assigneeMembershipId: "member-1",
        dueAt: new Date("2026-12-01T12:00:00").toISOString(),
        idempotencyKey: expect.any(String),
      }),
    );
  });

  it("keeps the dialog open and shows the server error", async () => {
    createPlannerActionMock.mockResolvedValue({ error: "Could not save" });
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Fails" },
    });
    submitForm();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save",
    );
    expect(screen.getByTestId("harness-open")).toHaveTextContent("open");
  });

  it("blocks a double submit and dismissal while the create is running", async () => {
    let resolveCreate: (value: { ok: true; id: string }) => void = () => {};
    createPlannerActionMock.mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );
    render(<Harness />);
    await screen.findByTestId("actions-create-dialog");
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Once only" },
    });
    submitForm();
    submitForm();
    expect(createPlannerActionMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("actions-create-submit")).toBeDisabled();
    fireEvent.keyDown(screen.getByTestId("actions-create-dialog"), {
      key: "Escape",
      code: "Escape",
    });
    expect(screen.getByTestId("harness-open")).toHaveTextContent("open");
    expect(screen.queryByTestId("actions-create-discard-dialog")).toBeNull();
    await act(async () => {
      resolveCreate({ ok: true, id: "action-1" });
    });
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(createPlannerActionMock).toHaveBeenCalledTimes(1);
  });
});

describe("ResponsiveFormDialog guard extensions", () => {
  beforeEach(() => mockViewport(false));
  afterEach(() => cleanup());

  function GuardHarness({ dirty }: { dirty: boolean }) {
    const [open, setOpen] = useState(true);
    return (
      <>
        <span data-testid="guard-open">{open ? "open" : "closed"}</span>
        <ResponsiveFormDialog
          open={open}
          onOpenChange={setOpen}
          title="Guarded"
          testId="guarded-dialog"
          enableGuard
          guardHasDraft={() => dirty}
          guardDiscardDialogTestId="custom-discard-dialog"
        >
          <form>
            <input name="note" defaultValue="" aria-label="Note" />
          </form>
        </ResponsiveFormDialog>
      </>
    );
  }

  it("uses guardHasDraft and the custom discard dialog test id", async () => {
    render(<GuardHarness dirty />);
    fireEvent.keyDown(await screen.findByTestId("guarded-dialog"), {
      key: "Escape",
      code: "Escape",
    });
    expect(await screen.findByTestId("custom-discard-dialog")).toBeVisible();
    expect(screen.queryByTestId("form-dialog-discard-dialog")).toBeNull();
  });

  it("closes without a prompt when guardHasDraft reports no draft", async () => {
    render(<GuardHarness dirty={false} />);
    fireEvent.change(await screen.findByLabelText("Note"), {
      target: { value: "typed" },
    });
    fireEvent.keyDown(screen.getByTestId("guarded-dialog"), {
      key: "Escape",
      code: "Escape",
    });
    await waitFor(() =>
      expect(screen.getByTestId("guard-open")).toHaveTextContent("closed"),
    );
    expect(screen.queryByTestId("custom-discard-dialog")).toBeNull();
  });

  it("ignores dismiss events once the dialog is already closed", () => {
    // After a successful create the dialog closes and the detail sheet opens;
    // focus moving into that sheet must not raise the discard confirmation.
    const onOpenChange = vi.fn();
    const { result } = renderHook(() =>
      useFormDialogGuard({
        open: false,
        onOpenChange,
        pending: false,
        hasDraft: () => true,
      }),
    );
    const event = new Event("focusin", { cancelable: true });
    act(() => {
      result.current.onInteractOutside(event);
      result.current.requestDismiss();
    });
    expect(event.defaultPrevented).toBe(false);
    expect(onOpenChange).not.toHaveBeenCalled();
    render(result.current.DiscardConfirmDialog);
    expect(screen.queryByTestId("form-dialog-discard-dialog")).toBeNull();
  });
});
