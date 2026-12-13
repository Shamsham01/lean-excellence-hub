import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createPlannerAction,
  createProjectPlannerAction,
  loadActionCreateContext,
} from "@/app/(platform)/platform/actions/actions";
import { linkActionToCiProject } from "@/app/(platform)/platform/projects/linking-actions";
import { ActionCreateDialog } from "@/components/actions/action-create-form";

vi.mock("@/app/(platform)/platform/actions/actions", () => ({
  createPlannerAction: vi.fn(),
  createProjectPlannerAction: vi.fn(),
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

const createProjectPlannerActionMock = vi.mocked(createProjectPlannerAction);
const loadActionCreateContextMock = vi.mocked(loadActionCreateContext);

const projectLinkContext = {
  projectId: "project-1",
  projectLabel: "PRJ-7 Reduce changeover time",
};

beforeEach(() => {
  loadActionCreateContextMock.mockResolvedValue({
    labels: [],
    assignablePeople: [
      { membership_id: "member-1", display_name: "Alex", avatar_url: null },
    ],
    canManageLabels: false,
    canAssign: true,
    currentMembershipId: null,
    projectPicker: {
      requiresSiteSelection: false,
      projects: [
        {
          id: "other-project",
          project_number: "PRJ-9",
          title: "Other project",
          status: "active",
          unit_id: "site",
        },
      ],
    },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ActionCreateDialog in a CI project", () => {
  it("shows the fixed project instead of the project picker", async () => {
    render(
      <ActionCreateDialog
        open
        onOpenChange={vi.fn()}
        projectLinkContext={projectLinkContext}
      />,
    );

    expect(
      screen.getByTestId("action-create-project-context"),
    ).toHaveTextContent("Linked to project PRJ-7 Reduce changeover time");
    await waitFor(() => expect(loadActionCreateContextMock).toHaveBeenCalled());
    expect(
      screen.queryByRole("combobox", { name: "CI project (optional)" }),
    ).toBeNull();
  });

  it("creates the action through the project and keeps the planner fields", async () => {
    const onCreated = vi.fn();
    const onOpenChange = vi.fn();
    createProjectPlannerActionMock.mockResolvedValueOnce({
      ok: true,
      id: "action-1",
    });

    render(
      <ActionCreateDialog
        open
        onOpenChange={onOpenChange}
        onCreated={onCreated}
        projectLinkContext={projectLinkContext}
      />,
    );
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Trial new changeover kit" },
    });
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Run on line 3" },
    });
    await screen.findByRole("option", { name: "Alex" });
    fireEvent.change(screen.getByTestId("action-create-assignee"), {
      target: { value: "member-1" },
    });
    fireEvent.click(screen.getByTestId("actions-create-submit"));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("action-1"));
    expect(createProjectPlannerActionMock).toHaveBeenCalledWith({
      projectId: "project-1",
      title: "Trial new changeover kit",
      description: "Run on line 3",
      dueAt: null,
      assigneeMembershipId: "member-1",
      labelIds: [],
      checklistTitles: [],
    });
    expect(vi.mocked(createPlannerAction)).not.toHaveBeenCalled();
    expect(vi.mocked(linkActionToCiProject)).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps the dialog open and shows the error when the project refuses the action", async () => {
    const onCreated = vi.fn();
    createProjectPlannerActionMock.mockResolvedValueOnce({
      error: "You cannot add actions to this project.",
    });

    render(
      <ActionCreateDialog
        open
        onOpenChange={vi.fn()}
        onCreated={onCreated}
        projectLinkContext={projectLinkContext}
      />,
    );
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Blocked action" },
    });
    fireEvent.click(screen.getByTestId("actions-create-submit"));

    expect(
      await screen.findByText("You cannot add actions to this project."),
    ).toBeVisible();
    expect(onCreated).not.toHaveBeenCalled();
  });
});
