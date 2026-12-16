import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LEANAI_ASSISTANT_DESKTOP_OPEN_STORAGE_KEY } from "@/modules/leanai-context/assistant/constants";
import type { LeanAiAssistantView } from "@/modules/leanai-context/assistant/types";

const view: LeanAiAssistantView = {
  organisationId: "org-a",
  membershipId: "mem-a",
  organisation: { name: "Apex Manufacturing" },
  capabilities: { webSearchEnabled: false },
  applicationAiAvailable: false,
  conversationAvailable: false,
  conversationUnavailableReason:
    "LeanAI conversation is turned off in this environment. Setup guidance below still works.",
  conversationUnavailableCta: null,
  contextLabel: "Suggestions · Configuration",
  page: {
    module: "suggestions",
    workflow: "programme_configuration",
    route: "/platform/suggestions/programmes",
    pageTitle: "Suggestions configuration",
    authoringStep: null,
    entityValidated: false,
  },
  site: { mode: "all", activeSiteName: null },
  terminology: [
    {
      term: "Programme",
      meaning: "The campaign people submit ideas under.",
    },
  ],
  starterPrompts: ["What is a programme?"],
  summary: "No published Suggestion Programme exists yet.",
  remainingSetup: [
    {
      key: "suggestions",
      status: "not_started",
      reason: "No published Suggestion Programme exists yet.",
    },
  ],
  relevantState: { programmeCount: 0 },
  allowedActions: ["Create or edit programmes"],
  fieldGuidance: [],
  guidanceFacts: [],
  recommendation: {
    key: "suggestions_programme_setup",
    moduleKey: "suggestions",
    readinessKey: "suggestions",
    status: "not_started",
    priority: 50,
    title: "Set up a Suggestion Programme",
    body: "No published Suggestion Programme exists yet.",
    explain: "A programme is the campaign people submit under.",
    primaryCtaLabel: "Set it up",
    targetRoute: "/platform/suggestions/programmes",
    snoozeMinutes: 1440,
    organisationId: "org-a",
  },
};

const loadView = vi.fn();
const loadConversation = vi.fn();
const sendMessage = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => "/platform/suggestions/programmes",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/app/(platform)/platform/leanai/assistant/actions", () => ({
  loadLeanAiAssistantViewAction: (...args: unknown[]) => loadView(...args),
  loadLeanAiAssistantConversationAction: (...args: unknown[]) =>
    loadConversation(...args),
  sendLeanAiAssistantMessageAction: (...args: unknown[]) =>
    sendMessage(...args),
}));

vi.mock("@/app/(platform)/platform/leanai/coach/actions", () => ({
  explainLeanAiCoachIntervention: vi.fn(),
}));

vi.mock("@/app/(platform)/platform/leanai/context/actions", () => ({
  recordLeanAiSemanticEventAction: vi.fn().mockResolvedValue({ ok: true }),
}));

import { LeanAiAssistantChrome } from "@/components/leanai/leanai-assistant-chrome";
import { LeanAiAssistantProvider } from "@/components/leanai/leanai-assistant-provider";

describe("LeanAI assistant panel", () => {
  beforeEach(() => {
    loadView.mockReset();
    loadConversation.mockReset();
    sendMessage.mockReset();
    loadView.mockResolvedValue({ ok: true, view });
    loadConversation.mockResolvedValue({
      ok: true,
      sessionId: null,
      messages: [],
    });
    window.localStorage.clear();
    window.localStorage.setItem(LEANAI_ASSISTANT_DESKTOP_OPEN_STORAGE_KEY, "1");
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/platform/suggestions/programmes");
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: String(query).includes("1024"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
  });

  it("renders context, deterministic guidance, and collapse/reopen without sending a chat", async () => {
    render(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={null}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("leanai-assistant-context-label"),
      ).toHaveTextContent("Suggestions · Configuration");
    });
    expect(screen.getByTestId("leanai-assistant-summary")).toHaveTextContent(
      "No published Suggestion Programme exists yet.",
    );
    expect(screen.getByTestId("leanai-coach")).toHaveAttribute(
      "data-intervention-key",
      "suggestions_programme_setup",
    );
    expect(screen.getByTestId("leanai-assistant-ai-unavailable")).toBeVisible();
    expect(screen.getByLabelText("Ask LeanAI")).toBeDisabled();
    expect(sendMessage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("leanai-assistant-close"));
    expect(screen.getByTestId("leanai-assistant-rail")).toBeVisible();
    expect(screen.getByTestId("leanai-assistant-rail-guidance")).toBeVisible();
    expect(screen.getByTestId("leanai-assistant-open")).toHaveAttribute(
      "title",
      "Open LeanAI",
    );
    fireEvent.click(screen.getByTestId("leanai-assistant-open"));
    expect(screen.getByTestId("leanai-assistant-pane")).toBeVisible();
    expect(loadView).toHaveBeenCalledWith({
      pathname: "/platform/suggestions/programmes",
      search: "",
    });
  });

  it("opens an accessible mobile drawer without invoking chat", async () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    render(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={null}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );

    const openButton = screen.getByTestId("leanai-assistant-open");
    expect(openButton).toHaveAttribute("aria-label", "Open LeanAI assistant");
    expect(
      screen.queryByTestId("leanai-assistant-pane"),
    ).not.toBeInTheDocument();
    fireEvent.click(openButton);

    await waitFor(() => {
      expect(screen.getByTestId("leanai-assistant-pane")).toBeVisible();
    });
    expect(
      screen.getByRole("region", { name: "LeanAI assistant" }),
    ).toBeVisible();
    expect(screen.getByLabelText("Ask LeanAI")).toBeDisabled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("sends a user message through the Coach assistant action when chat is allowed", async () => {
    loadView.mockResolvedValue({
      ok: true,
      view: {
        ...view,
        applicationAiAvailable: true,
        conversationAvailable: true,
        conversationUnavailableReason: null,
        conversationUnavailableCta: null,
      },
    });
    sendMessage.mockResolvedValue({
      ok: true,
      sessionId: "session-1",
      envelope: { message: "A programme is the campaign people submit under." },
      modelClass: "standard",
    });

    render(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={null}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Ask LeanAI")).toBeEnabled();
    });
    fireEvent.change(screen.getByLabelText("Ask LeanAI"), {
      target: { value: "What is a programme?" },
    });
    fireEvent.click(screen.getByTestId("leanai-assistant-send"));

    await waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          pathname: "/platform/suggestions/programmes",
          message: "What is a programme?",
        }),
      );
    });
    expect(
      await screen.findByTestId("leanai-assistant-user-message"),
    ).toHaveTextContent("What is a programme?");
    expect(
      await screen.findByTestId("leanai-assistant-assistant-message"),
    ).toHaveTextContent("campaign");
  });

  it("keeps multiline user text literal and restores formatted answers and verified sources on reload", async () => {
    const draft =
      "**Research HODL Token Club.**\n\nCompare the public sources.";
    const reply = "## Public findings\n\n[Background](https://example.com/)";
    loadView.mockResolvedValue({
      ok: true,
      view: {
        ...view,
        applicationAiAvailable: true,
        conversationAvailable: true,
        conversationUnavailableReason: null,
        conversationUnavailableCta: null,
        capabilities: { webSearchEnabled: true },
      },
    });
    sendMessage.mockResolvedValue({
      ok: true,
      sessionId: "session-sources",
      envelope: { message: reply },
      modelClass: "standard",
      externalSources: [
        {
          title: "HODL Token Club",
          url: "https://www.hodltokenclub.com/",
        },
      ],
    });

    render(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={null}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Ask LeanAI")).toBeEnabled();
    });
    fireEvent.change(screen.getByLabelText("Ask LeanAI"), {
      target: { value: draft },
    });
    fireEvent.click(screen.getByTestId("leanai-assistant-send"));

    const userMessage = screen.getByTestId("leanai-assistant-user-message");
    expect(userMessage.querySelector(".whitespace-pre-wrap")?.textContent).toBe(
      draft,
    );
    expect(userMessage.querySelector("strong")).toBeNull();
    expect(
      await screen.findByRole("heading", { name: "Public findings" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Background" })).toHaveAttribute(
      "href",
      "https://example.com/",
    );
    expect(sendMessage.mock.calls[0]?.[0]).toHaveProperty("message", draft);

    const sourceLink = await screen.findByTestId(
      "leanai-assistant-source-link",
    );
    expect(sourceLink).toHaveAttribute(
      "href",
      "https://www.hodltokenclub.com/",
    );
    expect(sourceLink).toHaveAttribute("rel", "noopener noreferrer");
    expect(sourceLink).toHaveAttribute("target", "_blank");
    expect(screen.getByTestId("leanai-assistant-sources")).toHaveTextContent(
      "hodltokenclub.com",
    );
    expect(sendMessage.mock.calls[0]?.[0]).not.toHaveProperty(
      "webSearchEnabled",
    );

    cleanup();
    loadConversation.mockResolvedValue({
      ok: true,
      sessionId: "session-sources",
      messages: [
        {
          id: "user-1",
          role: "user",
          content: draft,
          createdAt: "2026-10-03T09:00:00.000Z",
          source: "user",
        },
        {
          id: "assistant-1",
          role: "assistant",
          content: reply,
          createdAt: "2026-10-03T09:00:01.000Z",
          source: "ai",
          externalSources: [
            {
              title: "HODL Token Club",
              url: "https://www.hodltokenclub.com/",
            },
          ],
        },
      ],
    });
    window.sessionStorage.setItem(
      "leanai-assistant-session:org-a:mem-a:all-sites",
      "session-sources",
    );

    render(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={null}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );

    expect(
      await screen.findByTestId("leanai-assistant-source-link"),
    ).toHaveAttribute("href", "https://www.hodltokenclub.com/");
    expect(
      screen.getByRole("heading", { name: "Public findings" }),
    ).toBeVisible();
    const restoredUserMessage = screen.getByTestId(
      "leanai-assistant-user-message",
    );
    expect(
      restoredUserMessage.querySelector(".whitespace-pre-wrap")?.textContent,
    ).toBe(draft);
    expect(restoredUserMessage.querySelector("strong")).toBeNull();
  });

  it("disables New while a message is sending", async () => {
    loadView.mockResolvedValue({
      ok: true,
      view: {
        ...view,
        applicationAiAvailable: true,
        conversationAvailable: true,
        conversationUnavailableReason: null,
        conversationUnavailableCta: null,
      },
    });
    sendMessage.mockImplementation(() => new Promise(() => undefined));

    render(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={null}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Ask LeanAI")).toBeEnabled();
    });
    fireEvent.change(screen.getByLabelText("Ask LeanAI"), {
      target: { value: "Conversation A question" },
    });
    fireEvent.click(screen.getByTestId("leanai-assistant-send"));
    expect(
      await screen.findByTestId("leanai-assistant-user-message"),
    ).toHaveTextContent("Conversation A question");
    expect(
      screen.getByTestId("leanai-assistant-new-conversation"),
    ).toBeDisabled();
  });

  it("starts a logical conversation boundary on New", async () => {
    loadView.mockResolvedValue({
      ok: true,
      view: {
        ...view,
        applicationAiAvailable: true,
        conversationAvailable: true,
        conversationUnavailableReason: null,
        conversationUnavailableCta: null,
      },
    });
    sendMessage
      .mockResolvedValueOnce({
        ok: true,
        sessionId: "session-1",
        envelope: { message: "Conversation A answer." },
        modelClass: "standard",
      })
      .mockResolvedValueOnce({
        ok: true,
        sessionId: "session-1",
        envelope: { message: "Conversation B answer." },
        modelClass: "standard",
      });

    render(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={null}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Ask LeanAI")).toBeEnabled();
    });
    fireEvent.change(screen.getByLabelText("Ask LeanAI"), {
      target: { value: "Conversation A question" },
    });
    fireEvent.click(screen.getByTestId("leanai-assistant-send"));
    expect(
      await screen.findByTestId("leanai-assistant-user-message"),
    ).toHaveTextContent("Conversation A question");
    expect(
      await screen.findByTestId("leanai-assistant-assistant-message"),
    ).toHaveTextContent("Conversation A answer.");
    expect(sendMessage.mock.calls[0]?.[0]).not.toHaveProperty(
      "conversationStartedAt",
    );

    fireEvent.click(screen.getByTestId("leanai-assistant-new-conversation"));
    await waitFor(() => {
      expect(
        screen.queryByTestId("leanai-assistant-user-message"),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.queryByText("Conversation A answer."),
    ).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Ask LeanAI"), {
      target: { value: "Conversation B question" },
    });
    fireEvent.click(screen.getByTestId("leanai-assistant-send"));

    await waitFor(() => {
      expect(sendMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: "Conversation B question",
          conversationStartedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        }),
      );
    });
    expect(
      await screen.findByTestId("leanai-assistant-user-message"),
    ).toHaveTextContent("Conversation B question");
    expect(
      screen.queryByText("Conversation A question"),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByTestId("leanai-assistant-assistant-message"),
    ).toHaveTextContent("Conversation B answer.");
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({
        message: "Conversation B question",
        conversationStartedAt: window.sessionStorage.getItem(
          "leanai-assistant-cleared-at:org-a:mem-a:all-sites",
        ),
      }),
    );
  });

  it("fail-closes an invalid stored boundary instead of loading cross-boundary history", async () => {
    window.sessionStorage.setItem(
      "leanai-assistant-session:org-a:mem-a:all-sites",
      "session-1",
    );
    window.sessionStorage.setItem(
      "leanai-assistant-cleared-at:org-a:mem-a:all-sites",
      "not-an-iso-timestamp",
    );
    loadConversation.mockResolvedValue({
      ok: true,
      sessionId: "session-1",
      messages: [],
    });
    loadView.mockResolvedValue({
      ok: true,
      view: {
        ...view,
        applicationAiAvailable: true,
        conversationAvailable: true,
        conversationUnavailableReason: null,
        conversationUnavailableCta: null,
      },
    });

    render(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={null}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );

    await waitFor(() => {
      expect(loadConversation).toHaveBeenCalledWith({
        sessionId: "session-1",
        conversationStartedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      });
    });
    expect(loadConversation.mock.calls[0]?.[0]?.conversationStartedAt).not.toBe(
      "not-an-iso-timestamp",
    );
    expect(
      window.sessionStorage.getItem(
        "leanai-assistant-cleared-at:org-a:mem-a:all-sites",
      ),
    ).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("reloads conversation B only when a stored boundary exists", async () => {
    window.sessionStorage.setItem(
      "leanai-assistant-session:org-a:mem-a:all-sites",
      "session-1",
    );
    window.sessionStorage.setItem(
      "leanai-assistant-cleared-at:org-a:mem-a:all-sites",
      "2026-10-02T12:00:00.000Z",
    );
    loadConversation.mockResolvedValue({
      ok: true,
      sessionId: "session-1",
      messages: [
        {
          id: "b-user",
          role: "user",
          content: "Conversation B after reload",
          createdAt: "2026-10-02T12:01:00.000Z",
          source: "deterministic",
        },
      ],
    });
    loadView.mockResolvedValue({
      ok: true,
      view: {
        ...view,
        applicationAiAvailable: true,
        conversationAvailable: true,
        conversationUnavailableReason: null,
        conversationUnavailableCta: null,
      },
    });

    render(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={null}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );

    await waitFor(() => {
      expect(loadConversation).toHaveBeenCalledWith({
        sessionId: "session-1",
        conversationStartedAt: "2026-10-02T12:00:00.000Z",
      });
    });
    expect(
      await screen.findByTestId("leanai-assistant-user-message"),
    ).toHaveTextContent("Conversation B after reload");
  });

  it("does not reuse another organisation's visible assistant messages", async () => {
    loadView.mockResolvedValue({
      ok: true,
      view: {
        ...view,
        applicationAiAvailable: true,
        conversationAvailable: true,
        conversationUnavailableReason: null,
        conversationUnavailableCta: null,
      },
    });
    sendMessage.mockResolvedValue({
      ok: true,
      sessionId: "session-a",
      envelope: { message: "Org A answer." },
      modelClass: "standard",
    });

    const { rerender } = render(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={null}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );
    await waitFor(() => {
      expect(screen.getByLabelText("Ask LeanAI")).toBeEnabled();
    });
    fireEvent.change(screen.getByLabelText("Ask LeanAI"), {
      target: { value: "Org A question" },
    });
    fireEvent.click(screen.getByTestId("leanai-assistant-send"));
    expect(
      await screen.findByTestId("leanai-assistant-user-message"),
    ).toHaveTextContent("Org A question");

    loadView.mockResolvedValue({
      ok: true,
      view: {
        ...view,
        organisationId: "org-b",
        applicationAiAvailable: true,
        conversationAvailable: true,
        conversationUnavailableReason: null,
        conversationUnavailableCta: null,
      },
    });
    rerender(
      <LeanAiAssistantProvider
        organisationId="org-b"
        membershipId="mem-b"
        siteUnitId={null}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );
    await waitFor(() => {
      expect(screen.queryByText("Org A question")).not.toBeInTheDocument();
    });
  });

  it("shows an empty thread after switching site and never loads the other site's session", async () => {
    const siteA = "site-harbourfield";
    const siteB = "site-deserts-deluxe";
    loadView.mockResolvedValue({
      ok: true,
      view: {
        ...view,
        applicationAiAvailable: true,
        conversationAvailable: true,
        conversationUnavailableReason: null,
        conversationUnavailableCta: null,
      },
    });
    loadConversation.mockResolvedValue({
      ok: true,
      sessionId: "session-site-a",
      messages: [
        {
          id: "site-a-user",
          role: "user",
          content: "Skill Standards question",
          createdAt: "2026-10-02T12:00:00.000Z",
          source: "deterministic",
        },
      ],
    });
    window.sessionStorage.setItem(
      `leanai-assistant-session:org-a:mem-a:${siteA}`,
      "session-site-a",
    );

    const { rerender } = render(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={siteA}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );
    expect(
      await screen.findByTestId("leanai-assistant-user-message"),
    ).toHaveTextContent("Skill Standards question");
    expect(loadConversation).toHaveBeenCalledWith({
      sessionId: "session-site-a",
    });

    loadConversation.mockClear();
    rerender(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={siteB}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );

    await waitFor(() => {
      expect(
        screen.queryByText("Skill Standards question"),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("leanai-assistant-user-message"),
    ).not.toBeInTheDocument();
    // Site B has no stored session, so nothing is fetched for it.
    expect(loadConversation).not.toHaveBeenCalled();
    expect(
      window.sessionStorage.getItem(
        `leanai-assistant-session:org-a:mem-a:${siteB}`,
      ),
    ).toBeNull();
  });

  it("loads the site's own stored session and keys storage per site", async () => {
    const siteA = "site-harbourfield";
    const siteB = "site-deserts-deluxe";
    loadView.mockResolvedValue({
      ok: true,
      view: {
        ...view,
        site: { mode: "site", activeSiteName: "Deserts Deluxe LTD" },
        applicationAiAvailable: true,
        conversationAvailable: true,
        conversationUnavailableReason: null,
        conversationUnavailableCta: null,
      },
    });
    loadConversation.mockResolvedValue({
      ok: true,
      sessionId: "session-site-b",
      messages: [
        {
          id: "site-b-user",
          role: "user",
          content: "Deserts Deluxe question",
          createdAt: "2026-10-02T12:00:00.000Z",
          source: "deterministic",
        },
      ],
    });
    window.sessionStorage.setItem(
      `leanai-assistant-session:org-a:mem-a:${siteA}`,
      "session-site-a",
    );
    window.sessionStorage.setItem(
      `leanai-assistant-session:org-a:mem-a:${siteB}`,
      "session-site-b",
    );
    sendMessage.mockResolvedValue({
      ok: true,
      sessionId: "session-site-b",
      envelope: { message: "Site B answer." },
      modelClass: "standard",
    });

    render(
      <LeanAiAssistantProvider
        organisationId="org-a"
        membershipId="mem-a"
        siteUnitId={siteB}
      >
        <LeanAiAssistantChrome />
      </LeanAiAssistantProvider>,
    );

    expect(
      await screen.findByTestId("leanai-assistant-user-message"),
    ).toHaveTextContent("Deserts Deluxe question");
    expect(loadConversation).toHaveBeenCalledWith({
      sessionId: "session-site-b",
    });

    fireEvent.change(screen.getByLabelText("Ask LeanAI"), {
      target: { value: "Another question" },
    });
    fireEvent.click(screen.getByTestId("leanai-assistant-send"));
    await waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ message: "Another question" }),
      );
    });
    expect(
      window.sessionStorage.getItem(
        `leanai-assistant-session:org-a:mem-a:${siteB}`,
      ),
    ).toBe("session-site-b");
    // The other site's stored pointer is untouched.
    expect(
      window.sessionStorage.getItem(
        `leanai-assistant-session:org-a:mem-a:${siteA}`,
      ),
    ).toBe("session-site-a");
  });
});
