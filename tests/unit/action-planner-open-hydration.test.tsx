import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { ActionPlannerCard } from "@/components/actions/action-planner-card";
import { ActionTaskListRow } from "@/components/actions/action-task-list-row";
import type { ActionPlannerListItem } from "@/lib/actions/planner-types";

afterEach(cleanup);

const action = {
  id: "a1",
  title: "Fix the guard",
  action_number: "ACT-0007",
  status: "open",
  priority: "medium",
  due_at: null,
  comment_count: null,
  assignee_display_name: null,
  assignee_avatar_url: null,
  source: null,
  labels: [],
  permissions: { can_complete: true, can_reopen: true },
} as unknown as ActionPlannerListItem;

function openButtonIn(html: string, rowTestId: string) {
  const container = document.createElement("div");
  container.innerHTML = html;
  const row = container.querySelector('[data-testid="' + rowTestId + '"]');
  expect(row).not.toBeNull();
  return row!.tagName === "BUTTON"
    ? row
    : row!.querySelector('button[type="button"]:not([role])');
}

it("server-renders the list row open button disabled until hydration", () => {
  const html = renderToString(
    <ActionTaskListRow
      action={action}
      onOpen={() => {}}
      onTransition={vi.fn()}
    />,
  );
  expect(openButtonIn(html, "action-planner-card-a1")).toHaveProperty(
    "disabled",
    true,
  );
});

it("server-renders the planner card disabled until hydration", () => {
  const html = renderToString(
    <ActionPlannerCard action={action} onOpen={() => {}} />,
  );
  expect(openButtonIn(html, "action-planner-card-a1")).toHaveProperty(
    "disabled",
    true,
  );
});

it("opens the action from a hydrated list row and card", () => {
  const onOpen = vi.fn();
  render(
    <ActionTaskListRow
      action={action}
      onOpen={onOpen}
      onTransition={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Fix the guard/ }));
  cleanup();
  render(<ActionPlannerCard action={action} onOpen={onOpen} />);
  fireEvent.click(screen.getByTestId("action-planner-card-a1"));
  expect(onOpen).toHaveBeenCalledTimes(2);
  expect(onOpen).toHaveBeenCalledWith("a1");
});
