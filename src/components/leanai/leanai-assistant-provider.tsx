"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { usePathname, useSearchParams } from "next/navigation";

import { AUTHORING_STEP_CHANGE_EVENT } from "@/lib/authoring/authoring-query";
import {
  loadLeanAiAssistantConversationAction,
  loadLeanAiAssistantViewAction,
  sendLeanAiAssistantMessageAction,
} from "@/app/(platform)/platform/leanai/assistant/actions";
import {
  LEANAI_ASSISTANT_CLEARED_AT_STORAGE_PREFIX,
  LEANAI_ASSISTANT_DESKTOP_OPEN_STORAGE_KEY,
  LEANAI_ASSISTANT_MAX_MESSAGE_CHARS,
  LEANAI_ASSISTANT_SESSION_STORAGE_PREFIX,
  assistantConversationScope,
  assistantStorageScope,
} from "@/modules/leanai-context/assistant/constants";
import { parseConversationBoundary } from "@/modules/leanai-context/assistant/conversation-boundary";
import { LEANAI_ASSISTANT_OPEN_EVENT } from "@/modules/leanai-context/assistant/open-request";
import type {
  LeanAiAssistantChatMessage,
  LeanAiAssistantView,
} from "@/modules/leanai-context/assistant/types";

type LeanAiAssistantContextValue = {
  organisationId: string;
  siteUnitId: string | null;
  view: LeanAiAssistantView | null;
  viewLoading: boolean;
  viewError: string | null;
  messages: LeanAiAssistantChatMessage[];
  sessionId: string | null;
  sending: boolean;
  chatError: string | null;
  desktopOpen: boolean;
  mobileOpen: boolean;
  isDesktop: boolean;
  setDesktopOpen: (open: boolean) => void;
  setMobileOpen: (open: boolean) => void;
  sendMessage: (text: string) => void;
  clearConversation: () => void;
};

const EMPTY_MESSAGES: LeanAiAssistantChatMessage[] = [];

const LeanAiAssistantContext =
  createContext<LeanAiAssistantContextValue | null>(null);

function readStoredBoolean(key: string, fallback: boolean): boolean {
  if (typeof window === "undefined") {
    return fallback;
  }
  try {
    const value = window.localStorage.getItem(key);
    if (value === "1") return true;
    if (value === "0") return false;
  } catch {
    // localStorage may be unavailable.
  }
  return fallback;
}

const DESKTOP_MEDIA_QUERY = "(min-width: 1024px)";
const desktopOpenListeners = new Set<() => void>();

function subscribeDesktopOpen(onStoreChange: () => void) {
  desktopOpenListeners.add(onStoreChange);
  window.addEventListener("storage", onStoreChange);
  return () => {
    desktopOpenListeners.delete(onStoreChange);
    window.removeEventListener("storage", onStoreChange);
  };
}

function getDesktopOpenSnapshot() {
  return readStoredBoolean(LEANAI_ASSISTANT_DESKTOP_OPEN_STORAGE_KEY, false);
}

export function setDesktopOpenPreference(open: boolean) {
  try {
    window.localStorage.setItem(
      LEANAI_ASSISTANT_DESKTOP_OPEN_STORAGE_KEY,
      open ? "1" : "0",
    );
  } catch {
    // Preference persistence is best-effort.
  }
  desktopOpenListeners.forEach((listener) => listener());
}

function subscribeDesktopMedia(onStoreChange: () => void) {
  const media = window.matchMedia(DESKTOP_MEDIA_QUERY);
  media.addEventListener("change", onStoreChange);
  return () => media.removeEventListener("change", onStoreChange);
}

function getIsDesktopSnapshot() {
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

function readSessionValue(scopeKey: string): string | null {
  try {
    return window.sessionStorage.getItem(scopeKey);
  } catch {
    return null;
  }
}

function writeSessionValue(scopeKey: string, value: string | null) {
  try {
    if (value) {
      window.sessionStorage.setItem(scopeKey, value);
    } else {
      window.sessionStorage.removeItem(scopeKey);
    }
  } catch {
    // sessionStorage may be unavailable.
  }
}

function conversationStartedAtScope(
  organisationId: string,
  membershipId: string,
  siteUnitId: string | null,
): string {
  return assistantStorageScope(
    LEANAI_ASSISTANT_CLEARED_AT_STORAGE_PREFIX,
    organisationId,
    membershipId,
    siteUnitId,
  );
}

function readConversationStartedAt(
  organisationId: string,
  membershipId: string,
  siteUnitId: string | null,
): string | null {
  const scopeKey = conversationStartedAtScope(
    organisationId,
    membershipId,
    siteUnitId,
  );
  const stored = readSessionValue(scopeKey);
  const parsed = parseConversationBoundary(stored);
  if (parsed.kind === "valid") {
    return parsed.startedAt;
  }
  if (parsed.kind === "invalid") {
    const startedAt = new Date().toISOString();
    writeSessionValue(scopeKey, startedAt);
    return startedAt;
  }
  return null;
}

export function LeanAiAssistantProvider({
  organisationId,
  membershipId,
  siteUnitId,
  children,
}: {
  organisationId: string;
  membershipId: string;
  siteUnitId: string | null;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "/platform";
  const searchParams = useSearchParams();
  const routerSearch = searchParams?.toString()
    ? `?${searchParams.toString()}`
    : "";
  const [authoringLocation, setAuthoringLocation] = useState<{
    pathname: string;
    search: string;
  } | null>(null);
  const search =
    authoringLocation?.pathname === pathname
      ? authoringLocation.search
      : routerSearch;
  const routeKey = `${organisationId}|${siteUnitId ?? "all-sites"}|${pathname}|${search}`;
  const conversationScope = assistantConversationScope(
    organisationId,
    membershipId,
    siteUnitId,
  );
  const sessionStorageKey = assistantStorageScope(
    LEANAI_ASSISTANT_SESSION_STORAGE_PREFIX,
    organisationId,
    membershipId,
    siteUnitId,
  );

  const [loadedView, setLoadedView] = useState<{
    key: string;
    view: LeanAiAssistantView | null;
    error: string | null;
  }>({ key: "", view: null, error: null });
  const [conversation, setConversation] = useState<{
    scope: string;
    sessionId: string | null;
    messages: LeanAiAssistantChatMessage[];
    error: string | null;
    startedAt: string | null;
  }>({
    scope: "",
    sessionId: null,
    messages: [],
    error: null,
    startedAt: null,
  });
  const [sendingScope, setSendingScope] = useState<string | null>(null);
  const conversationGenerationRef = useRef(0);
  const [mobileOpen, setMobileOpen] = useState(false);
  const desktopOpen = useSyncExternalStore(
    subscribeDesktopOpen,
    getDesktopOpenSnapshot,
    () => false,
  );
  const isDesktop = useSyncExternalStore(
    subscribeDesktopMedia,
    getIsDesktopSnapshot,
    () => true,
  );

  const viewLoading = loadedView.key !== routeKey;
  const view = loadedView.view;
  const viewError = loadedView.key === routeKey ? loadedView.error : null;
  // Everything is derived from the active conversation scope: after a site or
  // organisation switch the stored thread belongs to the previous scope, so it
  // is not rendered, no session id is used and no turn is treated as in flight.
  const messages =
    conversation.scope === conversationScope
      ? conversation.messages
      : EMPTY_MESSAGES;
  const sessionId =
    conversation.scope === conversationScope ? conversation.sessionId : null;
  const chatError =
    conversation.scope === conversationScope ? conversation.error : null;
  const sending = sendingScope === conversationScope;

  useEffect(() => {
    const syncFromWindow = () => {
      setAuthoringLocation({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    };
    window.addEventListener(AUTHORING_STEP_CHANGE_EVENT, syncFromWindow);
    window.addEventListener("popstate", syncFromWindow);
    return () => {
      window.removeEventListener(AUTHORING_STEP_CHANGE_EVENT, syncFromWindow);
      window.removeEventListener("popstate", syncFromWindow);
    };
  }, []);

  const setDesktopOpen = useCallback((open: boolean) => {
    setDesktopOpenPreference(open);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadLeanAiAssistantViewAction({ pathname, search }).then((result) => {
      if (cancelled) {
        return;
      }
      if (!result.ok) {
        setLoadedView({ key: routeKey, view: null, error: result.error });
        return;
      }
      if (result.view.organisationId !== organisationId) {
        setLoadedView({
          key: routeKey,
          view: null,
          error: "The workspace organisation changed. Reload LeanAI.",
        });
        return;
      }
      setLoadedView({ key: routeKey, view: result.view, error: null });
    });
    return () => {
      cancelled = true;
    };
  }, [organisationId, pathname, routeKey, search]);

  useEffect(() => {
    // Invalidate any in-flight turn from the previous scope. `sending` is
    // derived from the active scope, so a late reply can neither land in the
    // new site's thread nor leave it looking busy.
    conversationGenerationRef.current += 1;
  }, [conversationScope]);

  useEffect(() => {
    let cancelled = false;
    const storedSession = readSessionValue(sessionStorageKey);
    const startedAt = readConversationStartedAt(
      organisationId,
      membershipId,
      siteUnitId,
    );
    if (!storedSession) {
      return () => {
        cancelled = true;
      };
    }
    void loadLeanAiAssistantConversationAction(
      startedAt
        ? { sessionId: storedSession, conversationStartedAt: startedAt }
        : { sessionId: storedSession },
    ).then((result) => {
      if (cancelled) {
        return;
      }
      if (!result.ok) {
        writeSessionValue(sessionStorageKey, null);
        setConversation({
          scope: conversationScope,
          sessionId: null,
          messages: [],
          error: null,
          startedAt,
        });
        return;
      }
      setConversation({
        scope: conversationScope,
        sessionId: result.sessionId,
        messages: result.messages,
        error: null,
        startedAt,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [
    conversationScope,
    membershipId,
    organisationId,
    sessionStorageKey,
    siteUnitId,
  ]);

  const sendMessage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || sending) {
        return;
      }
      if (trimmed.length > LEANAI_ASSISTANT_MAX_MESSAGE_CHARS) {
        setConversation((current) => ({
          ...current,
          scope: conversationScope,
          error: "Please ask a shorter question.",
        }));
        return;
      }
      const generation = conversationGenerationRef.current;
      const startedAtForSend = readConversationStartedAt(
        organisationId,
        membershipId,
        siteUnitId,
      );
      const userMessage: LeanAiAssistantChatMessage = {
        id: `local-user-${Date.now()}`,
        role: "user",
        content: trimmed,
        createdAt: new Date().toISOString(),
        source: "deterministic",
      };
      setConversation((current) => ({
        scope: conversationScope,
        sessionId:
          current.scope === conversationScope ? current.sessionId : sessionId,
        startedAt:
          current.scope === conversationScope
            ? current.startedAt
            : startedAtForSend,
        messages: [
          ...(current.scope === conversationScope ? current.messages : []),
          userMessage,
        ],
        error: null,
      }));
      setSendingScope(conversationScope);
      void sendLeanAiAssistantMessageAction({
        pathname,
        search,
        message: trimmed,
        sessionId,
        idempotencyKey: crypto.randomUUID(),
        ...(startedAtForSend
          ? { conversationStartedAt: startedAtForSend }
          : {}),
      }).then((result) => {
        if (conversationGenerationRef.current !== generation) {
          // The scope changed (or the thread was cleared); the reply belongs to
          // the previous conversation and must not touch the active one.
          return;
        }
        setSendingScope(null);
        if (!result.ok) {
          setConversation((current) => ({
            ...current,
            scope: conversationScope,
            error: result.message,
          }));
          return;
        }
        writeSessionValue(sessionStorageKey, result.sessionId);
        setConversation((current) => ({
          scope: conversationScope,
          sessionId: result.sessionId,
          startedAt:
            current.scope === conversationScope
              ? current.startedAt
              : startedAtForSend,
          messages: [
            ...(current.scope === conversationScope ? current.messages : []),
            {
              id: `local-assistant-${Date.now()}`,
              role: "assistant",
              content: result.envelope.message,
              createdAt: new Date().toISOString(),
              source: "ai",
              ...(result.externalSources && result.externalSources.length > 0
                ? { externalSources: result.externalSources }
                : {}),
            },
          ],
          error: null,
        }));
      });
    },
    [
      conversationScope,
      membershipId,
      organisationId,
      pathname,
      search,
      sending,
      sessionId,
      sessionStorageKey,
      siteUnitId,
    ],
  );

  const clearConversation = useCallback(() => {
    conversationGenerationRef.current += 1;
    const startedAt = new Date().toISOString();
    writeSessionValue(
      conversationStartedAtScope(organisationId, membershipId, siteUnitId),
      startedAt,
    );
    setSendingScope(null);
    setConversation({
      scope: conversationScope,
      sessionId,
      messages: [],
      error: null,
      startedAt,
    });
  }, [conversationScope, membershipId, organisationId, sessionId, siteUnitId]);

  useEffect(() => {
    const onOpenRequest = (event: Event) => {
      const message = (event as CustomEvent<{ message?: string }>).detail
        ?.message;
      if (window.matchMedia(DESKTOP_MEDIA_QUERY).matches) {
        setDesktopOpenPreference(true);
      } else {
        setMobileOpen(true);
      }
      if (message) {
        window.setTimeout(() => {
          sendMessage(message);
        }, 0);
      }
    };
    window.addEventListener(LEANAI_ASSISTANT_OPEN_EVENT, onOpenRequest);
    return () => {
      window.removeEventListener(LEANAI_ASSISTANT_OPEN_EVENT, onOpenRequest);
    };
  }, [sendMessage]);

  const value = useMemo<LeanAiAssistantContextValue>(
    () => ({
      organisationId,
      siteUnitId,
      view,
      viewLoading,
      viewError,
      messages,
      sessionId,
      sending,
      chatError,
      desktopOpen,
      mobileOpen,
      isDesktop,
      setDesktopOpen,
      setMobileOpen,
      sendMessage,
      clearConversation,
    }),
    [
      organisationId,
      siteUnitId,
      view,
      viewLoading,
      viewError,
      messages,
      sessionId,
      sending,
      chatError,
      desktopOpen,
      mobileOpen,
      isDesktop,
      setDesktopOpen,
      sendMessage,
      clearConversation,
    ],
  );

  return (
    <LeanAiAssistantContext.Provider value={value}>
      {children}
    </LeanAiAssistantContext.Provider>
  );
}

export function useLeanAiAssistant() {
  const value = useContext(LeanAiAssistantContext);
  if (!value) {
    throw new Error(
      "useLeanAiAssistant must be used within LeanAiAssistantProvider",
    );
  }
  return value;
}
