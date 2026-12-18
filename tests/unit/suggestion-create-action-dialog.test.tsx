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
  createSuggestionPlannerAction,
  loadActionCreateContext,
} from "@/app/(platform)/platform/actions/actions";
import { SuggestionDetail } from "@/components/suggestions/suggestion-detail";

const refresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));

vi.mock("@/app/(platform)/platform/suggestions/actions", () => ({
  createProjectFromSuggestion: vi.fn(),
  markSuggestionImplemented: vi.fn(),
}));

vi.mock("@/app/(platform)/platform/actions/actions", () => ({
  loadActionCreateContext: vi.fn(),
  createPlannerAction: vi.fn(),
  createFiveSPlannerAction: vi.fn(),
  createGembaPlannerAction: vi.fn(),
  createSuggestionPlannerAction: vi.fn(),
}));

const suggestionId = "11111111-1111-4111-8111-111111111111";
const createdActionId = "33333333-3333-4333-8333-333333333333";
const createSuggestionAction = vi.mocked(createSuggestionPlannerAction);

function renderDetail(linkedActions: unknown[] = []) {
  render(
    <SuggestionDetail
      detail={{
        id: suggestionId,
        suggestion_number: "IDEA-2026-0001",
        title: "Pre-stage tooling",
        problem_or_opportunity: "Lost time",
        proposed_idea: "Use a pre-stage trolley",
        status: "accepted",
        programme_name_snapshot: "Ideas",
        linked_actions: linkedActions,
      }}
      comments={[]}
      statusHistory={[]}
      evidence={[]}
      benefits={[]}
      canManage
      canCreateProject={false}
      canUploadEvidence={false}
    />,
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Implementation" }));
}

describe("suggestion Create action opens the shared action dialog", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    refresh.mockReset();
    vi.mocked(loadActionCreateContext).mockResolvedValue({
      labels: [],
      assignablePeople: [
        {
          membership_id: "member-1",
          display_name: "Area lead",
          avatar_url: null,
        },
      ],
      canManageLabels: false,
      canAssign: true,
      currentMembershipId: "member-1",
    });
    createSuggestionAction.mockReset();
    createSuggestionAction.mockResolvedValue({ ok: true, id: createdActionId });
    vi.mocked(createPlannerAction).mockReset();
  });

  it("prefills from the suggestion and creates the action linked to it", async () => {
    renderDetail();

    expect(screen.queryByTestId("actions-create-dialog")).toBeNull();
    fireEvent.click(screen.getByTestId("suggestion-create-action"));

    expect(
      await screen.findByTestId("actions-create-dialog"),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByLabelText("Title")).toHaveValue(
        "Action: Pre-stage tooling",
      );
    });
    expect(screen.getByLabelText("Description")).toHaveValue(
      "Use a pre-stage trolley",
    );

    await waitFor(() => {
      expect(screen.getByTestId("action-create-assignee")).not.toBeDisabled();
    });
    fireEvent.change(screen.getByTestId("action-create-assignee"), {
      target: { value: "member-1" },
    });
    fireEvent.change(screen.getByTestId("action-create-due"), {
      target: { value: "2026-12-01" },
    });
    fireEvent.click(screen.getByTestId("actions-create-submit"));

    await waitFor(() => {
      expect(createSuggestionAction).toHaveBeenCalledTimes(1);
    });
    expect(createSuggestionAction).toHaveBeenCalledWith({
      suggestionId,
      title: "Action: Pre-stage tooling",
      description: "Use a pre-stage trolley",
      dueAt: new Date("2026-12-01T12:00:00").toISOString(),
      assigneeMembershipId: "member-1",
      labelIds: [],
      checklistTitles: [],
    });
    expect(createPlannerAction).not.toHaveBeenCalled();

    const openCreated = await screen.findByTestId(
      "suggestion-open-created-action",
    );
    expect(openCreated).toHaveAttribute(
      "href",
      `/platform/actions/${createdActionId}`,
    );
    expect(screen.getByTestId("suggestion-handoff-message")).toHaveTextContent(
      "Action created",
    );
    expect(refresh).toHaveBeenCalled();
  });

  it("closes without applying dialog setup when the server returns an existing action", async () => {
    const existingId = "33333333-3333-4333-8333-333333333333";
    createSuggestionAction.mockResolvedValue({
      ok: true,
      id: existingId,
      existing: true,
      warning:
        "This suggestion already has a linked action. Open it to make changes.",
    });
    renderDetail();

    fireEvent.click(screen.getByTestId("suggestion-create-action"));
    await screen.findByTestId("actions-create-dialog");
    fireEvent.click(screen.getByTestId("actions-create-submit"));

    await waitFor(() => {
      expect(screen.queryByTestId("actions-create-dialog")).toBeNull();
    });
    expect(createSuggestionAction).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("suggestion-handoff-message")).toHaveTextContent(
      "already has a linked action",
    );
    expect(
      screen.getByTestId("suggestion-open-created-action"),
    ).toHaveAttribute("href", `/platform/actions/${existingId}`);
  });

  it("shows the existing linked action instead of opening the dialog", () => {
    renderDetail([
      {
        id: "22222222-2222-4222-8222-222222222222",
        action_number: "ACT-2026-0004",
        title: "Create standard pre-stage trolley",
        status: "open",
        href: "/platform/actions/22222222-2222-4222-8222-222222222222",
        can_open: true,
      },
    ]);

    fireEvent.click(screen.getByTestId("suggestion-create-action"));

    expect(screen.queryByTestId("actions-create-dialog")).toBeNull();
    expect(createSuggestionAction).not.toHaveBeenCalled();
    expect(screen.getByTestId("suggestion-handoff-message")).toHaveTextContent(
      "already has a linked action",
    );
    expect(
      screen.getByTestId("suggestion-open-created-action"),
    ).toHaveAttribute(
      "href",
      "/platform/actions/22222222-2222-4222-8222-222222222222",
    );
  });
});
