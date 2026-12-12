import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { linkActionToCiProject } from "@/app/(platform)/platform/projects/linking-actions";
import { ActionCreateDialog } from "@/components/actions/action-create-form";
import {
  createPlannerAction,
  loadActionCreateContext,
} from "@/app/(platform)/platform/actions/actions";

vi.mock("@/app/(platform)/platform/actions/actions", () => ({
  createPlannerAction: vi.fn(),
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

import { uploadEvidenceFileClient } from "@/lib/attachments/upload-evidence-client";

const createPlannerActionMock = vi.mocked(createPlannerAction);
const loadActionCreateContextMock = vi.mocked(loadActionCreateContext);
const uploadEvidenceMock = vi.mocked(uploadEvidenceFileClient);

beforeEach(() => {
  loadActionCreateContextMock.mockResolvedValue({
    labels: [],
    assignablePeople: [],
    canManageLabels: false,
    canAssign: true,
    currentMembershipId: null,
  });
});

describe("ActionCreateDialog", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("opens discard confirmation on Escape when the draft is dirty", () => {
    const onOpenChange = vi.fn();
    render(
      <ActionCreateDialog
        open
        onOpenChange={onOpenChange}
        onCreated={vi.fn()}
      />,
    );
    const title = screen.getByLabelText("Title");
    fireEvent.change(title, { target: { value: "Draft title" } });
    const dialog = screen.getByTestId("actions-create-dialog");
    fireEvent.keyDown(dialog, { key: "Escape", code: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByTestId("actions-create-discard-dialog")).toBeVisible();
  });

  it("discards the draft when confirmation is accepted", () => {
    const onOpenChange = vi.fn();
    const view = render(
      <ActionCreateDialog
        open
        onOpenChange={onOpenChange}
        onCreated={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Temporary" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByTestId("actions-create-discard-confirm"));
    expect(onOpenChange).toHaveBeenCalledWith(false);

    view.rerender(
      <ActionCreateDialog
        open={false}
        onOpenChange={onOpenChange}
        onCreated={vi.fn()}
      />,
    );
    view.rerender(
      <ActionCreateDialog
        open
        onOpenChange={onOpenChange}
        onCreated={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Title")).toHaveValue("");
  });

  it("retains the draft when discard confirmation is dismissed", () => {
    const onOpenChange = vi.fn();
    render(
      <ActionCreateDialog
        open
        onOpenChange={onOpenChange}
        onCreated={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Keep me" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByTestId("actions-create-dialog")).toBeVisible();
    expect(screen.getByLabelText("Title")).toHaveValue("Keep me");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("shows a server error without closing the dialog", async () => {
    createPlannerActionMock.mockResolvedValue({ error: "Could not save" });
    render(
      <ActionCreateDialog open onOpenChange={vi.fn()} onCreated={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Fails" },
    });
    const dialog = screen.getByTestId("actions-create-dialog");
    fireEvent.submit(within(dialog).getByTestId("actions-create-form"));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Could not save"),
    );
    expect(screen.getByTestId("actions-create-dialog")).toBeVisible();
  });

  it("shows a warning toast when the action is created with a partial failure", async () => {
    createPlannerActionMock.mockResolvedValue({
      ok: true,
      id: "action-partial",
      warning: "Checklist could not be applied: timeout",
    });
    render(
      <ActionCreateDialog open onOpenChange={vi.fn()} onCreated={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Partial" },
    });
    fireEvent.submit(
      within(screen.getByTestId("actions-create-dialog")).getByTestId(
        "actions-create-form",
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("platform-ephemeral-toast")).toHaveTextContent(
        "Checklist could not be applied",
      ),
    );
  });

  it("uploads selected evidence after the action is created", async () => {
    createPlannerActionMock.mockResolvedValue({
      ok: true,
      id: "action-evidence",
    });
    uploadEvidenceMock.mockResolvedValue({
      ok: true,
      attachmentId: "att-1",
      storageObjectPath: "org/att-1",
    });

    render(
      <ActionCreateDialog open onOpenChange={vi.fn()} onCreated={vi.fn()} />,
    );

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "With photo" },
    });

    const file = new File(["pixels"], "photo.jpg", { type: "image/jpeg" });
    const fileInput = screen.getByTestId("action-create-evidence-file");
    fireEvent.change(fileInput, { target: { files: [file] } });

    fireEvent.submit(
      within(screen.getByTestId("actions-create-dialog")).getByTestId(
        "actions-create-form",
      ),
    );

    await waitFor(() => {
      expect(createPlannerActionMock).toHaveBeenCalledTimes(1);
      expect(uploadEvidenceMock).toHaveBeenCalledTimes(1);
    });

    expect(uploadEvidenceMock).toHaveBeenCalledWith(
      expect.any(File),
      expect.objectContaining({
        onInitiate: expect.any(Function),
        onConfirm: expect.any(Function),
      }),
    );
  });

  it("does not create a duplicate action when retrying failed evidence uploads", async () => {
    const onActionPersisted = vi.fn();
    const onCreated = vi.fn();
    createPlannerActionMock.mockResolvedValue({ ok: true, id: "action-retry" });
    uploadEvidenceMock
      .mockResolvedValueOnce({ ok: false, error: "storage failed" })
      .mockResolvedValueOnce({
        ok: true,
        attachmentId: "att-2",
        storageObjectPath: "org/att-2",
      });

    const onOpenChange = vi.fn();
    render(
      <ActionCreateDialog
        open
        onOpenChange={onOpenChange}
        onActionPersisted={onActionPersisted}
        onCreated={onCreated}
      />,
    );

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Retry upload case" },
    });
    const file = new File(["notes"], "notes.txt", { type: "text/plain" });
    fireEvent.change(screen.getByTestId("action-create-evidence-file"), {
      target: { files: [file] },
    });

    const form = within(
      screen.getByTestId("actions-create-dialog"),
    ).getByTestId("actions-create-form");
    fireEvent.submit(form);

    await waitFor(() => {
      expect(createPlannerActionMock).toHaveBeenCalledTimes(1);
      expect(onActionPersisted).toHaveBeenCalledWith(
        "action-retry",
        "Retry upload case",
      );
    });
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByTestId("actions-create-submit")).toHaveTextContent(
      /Retry upload/i,
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(uploadEvidenceMock).toHaveBeenCalledTimes(1);

    fireEvent.submit(form);

    await waitFor(() => {
      expect(createPlannerActionMock).toHaveBeenCalledTimes(1);
      expect(uploadEvidenceMock).toHaveBeenCalledTimes(2);
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(onCreated).toHaveBeenCalledWith("action-retry");
    });
  });

  it("calls onCreated only after uploads succeed, not when upload fails", async () => {
    const onActionPersisted = vi.fn();
    const onCreated = vi.fn();
    createPlannerActionMock.mockResolvedValue({ ok: true, id: "action-late" });
    uploadEvidenceMock.mockResolvedValueOnce({ ok: false, error: "denied" });

    render(
      <ActionCreateDialog
        open
        onOpenChange={vi.fn()}
        onActionPersisted={onActionPersisted}
        onCreated={onCreated}
      />,
    );

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Late complete" },
    });
    fireEvent.change(screen.getByTestId("action-create-evidence-file"), {
      target: {
        files: [new File(["a"], "a.jpg", { type: "image/jpeg" })],
      },
    });
    fireEvent.submit(
      within(screen.getByTestId("actions-create-dialog")).getByTestId(
        "actions-create-form",
      ),
    );

    await waitFor(() =>
      expect(onActionPersisted).toHaveBeenCalledWith(
        "action-late",
        "Late complete",
      ),
    );
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByTestId("actions-create-dialog")).toBeVisible();
  });

  it("clears pending when createPlannerAction throws", async () => {
    createPlannerActionMock.mockRejectedValue(new Error("network"));
    render(
      <ActionCreateDialog open onOpenChange={vi.fn()} onCreated={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Throws" },
    });
    const submit = within(
      screen.getByTestId("actions-create-dialog"),
    ).getByTestId("actions-create-submit");
    fireEvent.click(submit);
    await waitFor(() => expect(submit).not.toBeDisabled());
    expect(screen.getByRole("alert")).toHaveTextContent(/went wrong/i);
  });

  it("prevents duplicate submits while create is in flight", async () => {
    let release: () => void = () => undefined;
    const deferred = new Promise<{ id: string }>((resolve) => {
      release = () => resolve({ id: "action-1" });
    });
    createPlannerActionMock.mockImplementation(() => deferred);

    render(
      <ActionCreateDialog open onOpenChange={vi.fn()} onCreated={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Single submit" },
    });
    const dialog = screen.getByTestId("actions-create-dialog");
    const submit = within(dialog).getByTestId("actions-create-submit");
    fireEvent.click(submit);
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(createPlannerActionMock).toHaveBeenCalledTimes(1);

    release();
    await waitFor(() =>
      expect(createPlannerActionMock).toHaveBeenCalledTimes(1),
    );
  });

  it("retries a Draft project link on the action already created", async () => {
    const onCreated = vi.fn();
    loadActionCreateContextMock.mockResolvedValueOnce({
      labels: [],
      assignablePeople: [],
      canManageLabels: true,
      canAssign: true,
      currentMembershipId: null,
      projectPicker: {
        requiresSiteSelection: false,
        projects: [
          {
            id: "draft-project",
            project_number: "PRJ-1",
            title: "Draft project",
            status: "draft",
            unit_id: "site",
          },
        ],
      },
    });
    createPlannerActionMock.mockResolvedValueOnce({ ok: true, id: "action" });
    const link = vi.mocked(linkActionToCiProject);
    link
      .mockResolvedValueOnce({ error: "Please retry." })
      .mockResolvedValueOnce({});

    render(
      <ActionCreateDialog open onOpenChange={vi.fn()} onCreated={onCreated} />,
    );
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Follow up" },
    });
    fireEvent.click(
      await screen.findByRole("combobox", { name: "CI project (optional)" }),
    );
    fireEvent.click(screen.getByRole("option", { name: /PRJ-1/ }));
    fireEvent.click(screen.getByTestId("actions-create-submit"));

    expect(
      await screen.findByText(/Action created\. Please retry\./),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Finish setup" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("action"));
    expect(createPlannerActionMock).toHaveBeenCalledTimes(1);
    expect(link.mock.calls).toEqual([
      ["action", "draft-project"],
      ["action", "draft-project"],
    ]);
  });
});
