import {
  assistantStorageScope,
  isAssistantUuid,
} from "@/modules/leanai-context/assistant/constants";
import { parseConversationBoundary } from "@/modules/leanai-context/assistant/conversation-boundary";

export const WORKSPACE_SESSION_PREFIX = "leanai-workspace-session:";
export const WORKSPACE_STARTED_AT_PREFIX = "leanai-workspace-started-at:";

export function workspaceConversationKeys(
  organisationId: string,
  membershipId: string,
  siteUnitId: string | null,
) {
  return {
    session: assistantStorageScope(
      WORKSPACE_SESSION_PREFIX,
      organisationId,
      membershipId,
      siteUnitId,
    ),
    startedAt: assistantStorageScope(
      WORKSPACE_STARTED_AT_PREFIX,
      organisationId,
      membershipId,
      siteUnitId,
    ),
  };
}

type Keys = ReturnType<typeof workspaceConversationKeys>;

function read(key: string): string | null | undefined {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return undefined;
  }
}

function write(key: string, value: string | null): boolean {
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
    return true;
  } catch {
    // Storage may be disabled; the in-memory conversation still works.
    return false;
  }
}

export function readWorkspaceConversation(keys: Keys) {
  const session = read(keys.session);
  const stored = read(keys.startedAt);
  if (session === undefined || stored === undefined)
    return { sessionId: null, startedAt: null };
  const parsed = parseConversationBoundary(stored);
  let startedAt = parsed.kind === "valid" ? parsed.startedAt : null;
  // A malformed *stored* value is not equivalent to an absent boundary.
  if (stored !== null && parsed.kind !== "valid") {
    startedAt = new Date().toISOString();
    write(keys.startedAt, startedAt);
  }
  const sessionId = isAssistantUuid(session) ? session : null;
  if (session !== null && !sessionId) write(keys.session, null);
  return { sessionId, startedAt };
}

export function saveWorkspaceConversation(
  keys: Keys,
  sessionId: string,
  startedAt: string,
) {
  // Commit the boundary first, so the session never points at older history
  // when a new logical thread is being saved.
  const boundarySaved = write(keys.startedAt, startedAt);
  write(
    keys.session,
    boundarySaved && isAssistantUuid(sessionId) ? sessionId : null,
  );
}

export function clearWorkspaceSession(keys: Keys) {
  write(keys.session, null);
}

export function startWorkspaceConversation(keys: Keys, startedAt: string) {
  write(keys.startedAt, startedAt);
  clearWorkspaceSession(keys);
}
