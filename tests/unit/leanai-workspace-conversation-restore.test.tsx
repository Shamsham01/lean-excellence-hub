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
import type {
  SiteSetupReadiness,
  SiteSetupStep,
} from "@/modules/leanai-context/workspace/site-setup-readiness-types";

const { send, apply, getScope, reload, restore } = vi.hoisted(() => ({
  send: vi.fn(),
  apply: vi.fn(),
  getScope: vi.fn(),
  reload: vi.fn(),
  restore: vi.fn(),
}));
vi.mock("@/lib/navigation/reload-current-location", () => ({
  reloadCurrentLocation: reload,
}));
vi.mock("@/app/(platform)/platform/leanai/assistant/actions", () => ({
  sendLeanAiAssistantMessageAction: send,
  applyLeanAiProposalAction: apply,
  getLeanAiWorkspaceScopeAction: getScope,
  loadLeanAiAssistantConversationAction: restore,
}));

import { workspaceConversationKeys } from "@/components/leanai/workspace-conversation-storage";
import {
  assistantStorageScope,
  LEANAI_ASSISTANT_SESSION_STORAGE_PREFIX,
  LEANAI_ASSISTANT_CLEARED_AT_STORAGE_PREFIX,
} from "@/modules/leanai-context/assistant/constants";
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
  sessionId: "a1111111-1111-4111-8111-111111111111",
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

const structureStep: SiteSetupStep = {
  key: "site_structure",
  order: 1,
  scope: "site",
  label: "Site structure",
  status: "missing",
  count: 0,
  why: "Areas and lines are where other setup attaches.",
  route: "/platform/settings/structure",
  routeLabel: "Open organisation structure",
  canApplyInChat: true,
};

const blankSiteSetup: Extract<SiteSetupReadiness, { mode: "site" }> = {
  mode: "site",
  siteName: "Bodmin Bakery",
  steps: [
    structureStep,
    {
      ...structureStep,
      key: "org_ci_foundations",
      order: 3,
      label: "CI foundations",
      scope: "organisation",
      status: "restricted",
      canApplyInChat: false,
    },
  ],
  nextPrerequisite: structureStep,
  readyCount: 0,
  checkedCount: 1,
};

function mount(
  overrides: Partial<LeanAiAssistantView> = {},
  siteUnitId: string | null = "site-a",
) {
  return render(
    <LeanAiWorkspace
      view={{ ...view, ...overrides }}
      siteUnitId={siteUnitId}
      siteSetupReadiness={blankSiteSetup}
    />,
  );
}
const sid = reply.sessionId;
const keys = workspaceConversationKeys("org-a", "member-a", "site-a");
const start = "2026-10-01T10:00:00.000Z";
const history = [
  {
    id: "user-1",
    role: "user",
    content: "Earlier question",
    createdAt: "2026-10-01T10:00:01.000Z",
    source: "deterministic",
  },
  {
    id: "assistant-1",
    role: "assistant",
    content: "Earlier response",
    createdAt: "2026-10-01T10:00:02.000Z",
    source: "ai",
    externalSources: [
      { title: "Reference", url: "https://example.com/reference" },
    ],
  },
] as const;
const note = /Earlier conversation restored/;
function storeThread(boundary: string | null = start) {
  sessionStorage.setItem(keys.session, sid);
  if (boundary !== null) sessionStorage.setItem(keys.startedAt, boundary);
}
function sendQuestion(text = "New question") {
  fireEvent.change(screen.getByRole("textbox", { name: "Ask LeanAI" }), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
beforeEach(() => {
  sessionStorage.clear();
  for (const m of [send, apply, getScope, reload, restore]) m.mockReset();
  send.mockResolvedValue(reply);
  restore.mockResolvedValue({ ok: true, sessionId: sid, messages: history });
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});
describe("Workspace conversation restoration", () => {
  it("does not restore with no stored session and shows empty-state readiness and starters", () => {
    mount();
    expect(restore).not.toHaveBeenCalled();
    expect(
      screen.getByRole("region", {
        name: "Site setup readiness · Bodmin Bakery",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Check site setup order/ }),
    ).toBeVisible();
    expect(
      screen.queryByRole("list", { name: "Messages" }),
    ).not.toBeInTheDocument();
  });
  it("restores ordered text only, sources and note without any cards", async () => {
    storeThread();
    restore.mockResolvedValueOnce({
      ok: true,
      sessionId: sid,
      messages: [
        history[0],
        {
          ...history[1],
          cards: [{ kind: "proposal", id: "old", title: "Old proposal" }],
        },
      ],
    });
    mount();
    expect(await screen.findByText(note)).toBeVisible();
    expect(restore).toHaveBeenCalledExactlyOnceWith({
      sessionId: sid,
      conversationStartedAt: start,
    });
    const items = within(
      screen.getByRole("list", { name: "Messages" }),
    ).getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringContaining("Earlier question"),
      expect.stringContaining("Earlier response"),
    ]);
    expect(screen.getByRole("link", { name: "Reference" })).toHaveAttribute(
      "href",
      "https://example.com/reference",
    );
    expect(screen.queryByText("Old proposal")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Approve/ }),
    ).not.toBeInTheDocument();
  });
  it("continues with same trusted session and boundary and hides note on send", async () => {
    storeThread();
    mount();
    await screen.findByText(note);
    sendQuestion();
    await screen.findByText("Draft area name");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: sid,
        conversationStartedAt: start,
        message: "New question",
      }),
    );
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    expect(screen.getByText("Earlier response")).toBeVisible();
  });
  it("saves only scoped Workspace session and boundary on successful send", async () => {
    mount();
    sendQuestion("First question");
    await screen.findByText("Draft area name");
    expect(sessionStorage.getItem(keys.session)).toBe(sid);
    expect(sessionStorage.getItem(keys.startedAt)).toBe(
      send.mock.calls[0]?.[0].conversationStartedAt,
    );
    expect(sessionStorage.length).toBe(2);
    expect(keys.session).toBe("leanai-workspace-session:org-a:member-a:site-a");
    expect(keys.startedAt).toBe(
      "leanai-workspace-started-at:org-a:member-a:site-a",
    );
    expect(
      workspaceConversationKeys("org-a", "member-a", null).session,
    ).toContain(":all-sites");
  });
  it("New conversation persists boundary and prevents old history after remount", async () => {
    storeThread();
    const first = mount();
    await screen.findByText(note);
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    const next = sessionStorage.getItem(keys.startedAt)!;
    expect(Date.parse(next)).toBeGreaterThan(Date.parse(start));
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    expect(sessionStorage.getItem(keys.session)).toBeNull();
    first.unmount();
    restore.mockClear();
    mount();
    expect(restore).not.toHaveBeenCalled();
    expect(
      screen.getByRole("region", {
        name: "Site setup readiness · Bodmin Bakery",
      }),
    ).toBeVisible();
    sendQuestion();
    await screen.findByText("Draft area name");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: null, conversationStartedAt: next }),
    );
  });
  it.each(["refused", "thrown", "empty"])(
    "quietly clears a %s restore",
    async (kind) => {
      storeThread();
      if (kind === "refused")
        restore.mockResolvedValueOnce({ ok: false, error: "Denied" });
      if (kind === "thrown") restore.mockRejectedValueOnce(Error("Network"));
      if (kind === "empty")
        restore.mockResolvedValueOnce({
          ok: true,
          sessionId: sid,
          messages: [],
        });
      mount();
      await waitFor(() =>
        expect(sessionStorage.getItem(keys.session)).toBeNull(),
      );
      expect(screen.queryByText(note)).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(
        screen.getByRole("region", {
          name: "Site setup readiness · Bodmin Bakery",
        }),
      ).toBeVisible();
    },
  );
  it.each(["invalid", "", "2999-01-01T00:00:00.000Z"])(
    "fails closed for malformed stored boundary %j",
    async (invalid) => {
      storeThread(invalid);
      mount();
      await waitFor(() =>
        expect(sessionStorage.getItem(keys.session)).toBeNull(),
      );
      const next = sessionStorage.getItem(keys.startedAt)!;
      expect(Date.parse(next)).toBeGreaterThan(Date.parse(start));
      expect(restore).toHaveBeenCalledWith({
        sessionId: sid,
        conversationStartedAt: next,
      });
      expect(screen.queryByText("Earlier response")).not.toBeInTheDocument();
    },
  );
  it("omits absent boundary from restore payload", async () => {
    storeThread(null);
    mount();
    await screen.findByText(note);
    expect(restore).toHaveBeenCalledExactlyOnceWith({ sessionId: sid });
  });
  it("ignores invalid session IDs", () => {
    sessionStorage.setItem(keys.session, "not-a-uuid");
    mount();
    expect(restore).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(keys.session)).toBeNull();
  });
  it.each(["send", "new", "unmount"])(
    "ignores late restore after %s",
    async (action) => {
      storeThread();
      const d = deferred();
      restore.mockReturnValueOnce(d.promise);
      const first = mount();
      if (action === "send") {
        sendQuestion();
        await screen.findByText("Draft area name");
      }
      if (action === "new")
        fireEvent.click(
          screen.getByRole("button", { name: "New conversation" }),
        );
      if (action === "unmount") first.unmount();
      await act(async () => {
        d.resolve({ ok: true, sessionId: sid, messages: history });
        await d.promise;
      });
      expect(screen.queryByText(note)).not.toBeInTheDocument();
      expect(screen.queryByText("Earlier response")).not.toBeInTheDocument();
      if (action === "send")
        expect(screen.getByText("Draft area name")).toBeVisible();
      if (action === "new")
        expect(sessionStorage.getItem(keys.session)).toBeNull();
    },
  );
  it.each([
    { site: "site-b", overrides: {} },
    { site: "site-a", overrides: { membershipId: "member-b" } },
    { site: "site-a", overrides: { organisationId: "org-b" } },
  ])("isolates scope %j", ({ site, overrides }) => {
    storeThread();
    mount(overrides, site);
    expect(restore).not.toHaveBeenCalled();
    expect(screen.queryByText("Earlier response")).not.toBeInTheDocument();
    expect(sessionStorage.getItem(keys.session)).toBe(sid);
  });
  it("never reads or writes side-panel storage keys", async () => {
    const panelSession = assistantStorageScope(
      LEANAI_ASSISTANT_SESSION_STORAGE_PREFIX,
      "org-a",
      "member-a",
      "site-a",
    );
    const panelBoundary = assistantStorageScope(
      LEANAI_ASSISTANT_CLEARED_AT_STORAGE_PREFIX,
      "org-a",
      "member-a",
      "site-a",
    );
    sessionStorage.setItem(panelSession, sid);
    sessionStorage.setItem(panelBoundary, start);
    mount();
    expect(restore).not.toHaveBeenCalled();
    sendQuestion();
    await screen.findByText("Draft area name");
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(sessionStorage.getItem(panelSession)).toBe(sid);
    expect(sessionStorage.getItem(panelBoundary)).toBe(start);
  });
  it("works with unavailable browser storage", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw Error("blocked");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw Error("blocked");
    });
    mount();
    expect(restore).not.toHaveBeenCalled();
    sendQuestion();
    await screen.findByText("Draft area name");
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(
      screen.getByRole("region", {
        name: "Site setup readiness · Bodmin Bakery",
      }),
    ).toBeVisible();
  });
});
