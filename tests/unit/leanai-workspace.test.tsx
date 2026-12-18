import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LeanAiAssistantView } from "@/modules/leanai-context/assistant/types";

const { send, getScope, reload } = vi.hoisted(() => ({
  send: vi.fn(),
  getScope: vi.fn(),
  reload: vi.fn(),
}));
vi.mock("@/lib/navigation/reload-current-location", () => ({
  reloadCurrentLocation: reload,
}));
vi.mock("@/app/(platform)/platform/leanai/assistant/actions", () => ({
  sendLeanAiAssistantMessageAction: send,
  getLeanAiWorkspaceScopeAction: getScope,
}));

import { LeanAiWorkspace } from "@/components/leanai/leanai-workspace";

const view: LeanAiAssistantView = {
  organisationId: "org-a",
  membershipId: "member-a",
  organisation: { name: "Harbourfield" },
  capabilities: { webSearchEnabled: false },
  applicationAiAvailable: true,
  conversationAvailable: true,
  conversationUnavailableReason: null,
  conversationUnavailableCta: null,
  contextLabel: "Workspace",
  page: {
    module: "lean_ai",
    workflow: "lean_ai_workspace",
    route: "/platform/leanai",
    pageTitle: "LeanAI Workspace",
    authoringStep: null,
    entityValidated: false,
  },
  site: { mode: "site", activeSiteName: "Bodmin Bakery" },
  terminology: [],
  starterPrompts: [],
  summary: "",
  relevantState: {},
  allowedActions: [],
  fieldGuidance: [],
  guidanceFacts: [],
  recommendation: null,
  remainingSetup: [
    { key: "five_s", status: "blocked", reason: "Set up a site first." },
    { key: "sites", status: "incomplete", reason: "Add your area structure." },
  ],
};

const reply = {
  ok: true,
  sessionId: "session-1",
  externalSources: [],
  envelope: {
    message: "Here is a **draft**.",
    follow_up_prompts: ["Show the setup sequence"],
    suggested_next_step: {
      label: "Open structure",
      route: "/platform/settings/structure",
    },
    permission_note: null,
    proposal: {
      title: "Draft area name",
      target: "Organisation structure",
      rows: [{ label: "Name", before: "Line 1", value: "Assembly" }],
      why: "Use the name operators recognise.",
    },
  },
};

function mount(overrides: Partial<LeanAiAssistantView> = {}) {
  return render(
    <LeanAiWorkspace view={{ ...view, ...overrides }} siteUnitId="site-a" />,
  );
}

async function ask(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Ask LeanAI" }), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Draft area name");
}

describe("LeanAI Workspace", () => {
  beforeEach(() => {
    send.mockReset();
    getScope.mockReset();
    reload.mockReset();
    send.mockResolvedValue(reply);
  });
  afterEach(cleanup);

  it("shows the active site and server-visible readiness in prerequisite order", () => {
    mount();
    expect(screen.getByText("Bodmin Bakery")).toBeVisible();
    const setup = within(
      screen.getByRole("region", { name: "Site setup readiness" }),
    );
    expect(setup.getByText("Add your area structure.")).toBeVisible();
    expect(setup.getAllByRole("term").map((node) => node.textContent)).toEqual([
      "Sites and structure",
      "5S",
    ]);
    expect(send).not.toHaveBeenCalled();
  });

  it("uses the existing assistant action with scope and renders inline reply cards", async () => {
    mount();
    await ask("Draft my area description");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        pathname: "/platform/leanai",
        message: "Draft my area description",
        sessionId: null,
        expectedWorkspaceScope: {
          organisationId: "org-a",
          membershipId: "member-a",
          siteUnitId: "site-a",
          siteMode: "site",
        },
      }),
    );
    expect(screen.getByText("After: Assembly")).toBeVisible();
    expect(
      screen.getByText("Draft only. Approval here does not change a record."),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Open structure" }),
    ).toHaveAttribute("href", "/platform/settings/structure");
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await screen.findByText("Approved");
    expect(send).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Show the setup sequence" }),
    );
    await waitFor(() =>
      expect(send).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: "Show the setup sequence",
          sessionId: "session-1",
        }),
      ),
    );
  });

  it("opens a tweak prompt with draft context and resets to a fresh conversation", async () => {
    mount();
    await ask("Draft a field");
    fireEvent.click(screen.getByRole("button", { name: "Request tweak" }));
    expect(screen.getByText(/Describe what to change/)).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "Ask LeanAI" }), {
      target: { value: "Use the local name" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(send).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: expect.stringContaining(
            "Requested change: Use the local name",
          ),
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(
      screen.getByRole("region", { name: "Site setup readiness" }),
    ).toBeVisible();
    expect(screen.queryByText("Draft area name")).not.toBeInTheDocument();
  });

  it("retries with the same request key and keeps one user message", async () => {
    send.mockRejectedValueOnce(new Error("Connection lost"));
    mount();
    fireEvent.change(screen.getByRole("textbox", { name: "Ask LeanAI" }), {
      target: { value: "Review this plan" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connection lost",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Draft area name");
    expect(send.mock.calls[1]?.[0].idempotencyKey).toBe(
      send.mock.calls[0]?.[0].idempotencyKey,
    );
    expect(screen.getAllByText("Review this plan")).toHaveLength(1);
  });

  it("requires organisation policy and per-conversation consent for web search", async () => {
    mount({ capabilities: { webSearchEnabled: true } });
    const toggle = screen.getByRole("button", { name: "Web search" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    send.mockResolvedValueOnce({ ...reply, usedWebSearch: true });
    await ask("Find an industry source");
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ webSearchRequested: true }),
    );
    expect(screen.getByText("Web")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await ask("Draft a field");
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ webSearchRequested: false }),
    );
  });

  it("shows a disabled web toggle and policy explanation", async () => {
    mount();
    expect(screen.getByRole("button", { name: "Web search" })).toBeDisabled();
    expect(screen.getByText(/Public web research is disabled/)).toBeVisible();
    await ask("Draft a field");
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ webSearchRequested: false }),
    );
  });

  it("refreshes the workspace instead of offering a retry on scope mismatch", async () => {
    send.mockResolvedValueOnce({
      ok: false,
      reason: "scope_changed",
      scopeChanged: true,
      message: "Refreshing for the current site…",
    });
    mount();
    fireEvent.click(
      screen.getByRole("button", { name: /Review active CI priorities/ }),
    );
    await waitFor(() => expect(reload).toHaveBeenCalledWith(true));
    expect(screen.getByRole("status")).toHaveTextContent(/Refreshing/);
    expect(
      screen.queryByRole("button", { name: "Retry" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("list", { name: "Messages" }),
    ).not.toBeInTheDocument();
  });

  it("rechecks a restored tab and discards a late reply from the previous site", async () => {
    let deliver!: (value: typeof reply) => void;
    send.mockReturnValueOnce(
      new Promise((resolve) => {
        deliver = resolve;
      }),
    );
    getScope.mockResolvedValue({
      organisationId: "org-a",
      membershipId: "member-a",
      siteUnitId: "site-b",
      siteMode: "site",
    });
    mount();
    fireEvent.click(
      screen.getByRole("button", { name: /Review active CI priorities/ }),
    );
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    await act(async () => {
      deliver(reply);
    });
    expect(screen.queryByText("Draft area name")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("list", { name: "Messages" }),
    ).not.toBeInTheDocument();
  });

  it("keeps guidance visible but disables sends when existing eligibility denies chat", () => {
    mount({
      conversationAvailable: false,
      conversationUnavailableReason: "LeanAI is paused.",
    });
    expect(screen.getByText("LeanAI is paused.")).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Check site setup order/ }),
    ).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Ask LeanAI" })).toBeDisabled();
    expect(send).not.toHaveBeenCalled();
  });
});
