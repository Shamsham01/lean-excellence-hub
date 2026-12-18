"use client";

import {
  ArrowUpRight,
  Building2,
  Compass,
  FilePenLine,
  Layers3,
  MapPin,
  Plus,
  Sparkles,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { sendLeanAiAssistantMessageAction } from "@/app/(platform)/platform/leanai/assistant/actions";
import { LeanAiCardRenderer } from "@/components/leanai/cards";
import type {
  LeanAiAdaptiveCard,
  LeanAiCardAction,
} from "@/components/leanai/cards/types";
import {
  LeanAiComposer,
  LEANAI_COMPOSER_MAX_LENGTH,
} from "@/components/leanai/leanai-composer";
import { LeanAiMarkdown } from "@/components/leanai/leanai-markdown";
import { LeanAiMessageActions } from "@/components/leanai/leanai-message-actions";
import {
  setupStatusCard,
  workspaceReplyCards,
} from "@/components/leanai/leanai-workspace-cards";
import { Button } from "@/components/ui/button";
import { safeMarkdownHref } from "@/lib/leanai/safe-markdown-url";
import type {
  LeanAiAssistantChatMessage,
  LeanAiAssistantView,
} from "@/modules/leanai-context/assistant/types";

type WorkspaceMessage = LeanAiAssistantChatMessage & {
  cards?: LeanAiAdaptiveCard[];
};
type Turn = {
  id: string;
  text: string;
  visibleText: string;
  startedAt: string;
};
const WORKSPACE_PATH = "/platform/leanai";
const starters = [
  {
    label: "Check site setup order",
    detail: "See what to configure next",
    icon: Compass,
    mode: "Setup guidance",
    prompt:
      "Check the setup order for my current site. What is the next prerequisite I should complete and why?",
  },
  {
    label: "Help me fill a form",
    detail: "Draft fields before saving",
    icon: FilePenLine,
    mode: "Form drafting",
    prompt:
      "Help me fill a Lean Excellence Hub form. Ask which form and any details you need, then offer a draft I can review.",
  },
  {
    label: "Review active CI priorities",
    detail: "Find what needs attention",
    icon: Layers3,
    mode: "CI priorities",
    prompt:
      "Review active continuous improvement priorities I can access in my current site scope. Tell me what needs attention first.",
  },
];

export function LeanAiWorkspace({
  view,
  siteUnitId,
}: {
  view: LeanAiAssistantView;
  siteUnitId: string | null;
}) {
  const [messages, setMessages] = useState<WorkspaceMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState("Workspace assistant");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ message: string; turn: Turn } | null>(
    null,
  );
  const [tweak, setTweak] = useState<Extract<
    LeanAiAdaptiveCard,
    { kind: "proposal" }
  > | null>(null);
  const pending = useRef(false);
  const generation = useRef(0);
  const sessionId = useRef<string | null>(null);
  const boundary = useRef<string | null>(null);
  const tail = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const canSend = view.conversationAvailable;
  const scopeName =
    view.site.activeSiteName ??
    (view.site.mode === "all" ? "All sites" : "Organisation scope");

  useEffect(() => {
    tail.current?.scrollIntoView?.({ block: "nearest" });
  }, [messages, sending, error]);

  function focusComposer() {
    composer.current?.querySelector("textarea")?.focus();
  }

  function newConversation() {
    generation.current++;
    pending.current = false;
    sessionId.current = null;
    boundary.current = new Date().toISOString();
    setMessages([]);
    setSending(false);
    setError(null);
    setDraft("");
    setTweak(null);
    setMode("Workspace assistant");
  }

  async function send(
    text: string,
    retry?: Turn,
    visibleText?: string,
  ): Promise<void> {
    if (!canSend || pending.current || (!retry && error)) {
      throw new Error("Finish the current reply first.");
    }
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > LEANAI_COMPOSER_MAX_LENGTH) {
      throw new Error("Enter a message within the character limit.");
    }
    const turn = retry ?? {
      id: crypto.randomUUID(),
      text: trimmed,
      visibleText: visibleText ?? trimmed,
      startedAt: boundary.current ?? new Date().toISOString(),
    };
    boundary.current = turn.startedAt;
    const current = generation.current;
    pending.current = true;
    setSending(true);
    setError(null);
    if (!retry) {
      setMessages((rows) => [
        ...rows,
        {
          id: turn.id,
          role: "user",
          content: turn.visibleText,
          createdAt: turn.startedAt,
          source: "deterministic",
        },
      ]);
    }
    try {
      const result = await sendLeanAiAssistantMessageAction({
        pathname: WORKSPACE_PATH,
        message: turn.text,
        sessionId: sessionId.current,
        idempotencyKey: turn.id,
        conversationStartedAt: turn.startedAt,
        expectedWorkspaceScope: {
          organisationId: view.organisationId,
          membershipId: view.membershipId,
          siteUnitId,
        },
      });
      if (generation.current !== current) return;
      if (!result.ok) throw new Error(result.message);
      sessionId.current = result.sessionId;
      const replyId = `${turn.id}-answer`;
      const permissionNote = result.envelope.permission_note;
      setMessages((rows) => [
        ...rows,
        {
          id: replyId,
          role: "assistant",
          content: [result.envelope.message, permissionNote]
            .filter(Boolean)
            .join("\n\n"),
          source: "ai",
          createdAt: new Date().toISOString(),
          ...(result.externalSources?.length
            ? { externalSources: result.externalSources }
            : {}),
          cards: workspaceReplyCards(replyId, result.envelope),
        },
      ]);
    } catch (cause) {
      if (generation.current === current) {
        setError({
          message:
            cause instanceof Error
              ? cause.message
              : "The reply did not arrive.",
          turn,
        });
      }
      // Cards keep their own retryable, unsettled state on a failed turn.
      throw cause;
    } finally {
      if (generation.current === current) {
        pending.current = false;
        setSending(false);
      }
    }
  }

  async function handleCard(
    card: LeanAiAdaptiveCard,
    action: LeanAiCardAction,
  ) {
    if (card.kind === "choice") {
      if (action.type === "skip") return;
      const text =
        action.type === "custom"
          ? action.text
          : action.type === "choose"
            ? card.options.find((option) => option.id === action.optionId)
                ?.label
            : null;
      if (text) {
        // The workspace owns Retry; resolving marks this choice as submitted.
        await send(text).catch(() => {});
      }
      return;
    }
    if (card.kind === "proposal" && action.type === "request-tweak") {
      setTweak(card);
      focusComposer();
    }
    // Approve and Decline are draft-review choices only, not record writes.
  }

  return (
    <section
      aria-labelledby="leanai-workspace-title"
      data-testid="leanai-workspace"
      className="flex h-[calc(100dvh-8rem)] min-h-[25rem] flex-col overflow-hidden rounded-3xl border border-border/70 bg-card shadow-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-4 py-4 sm:px-7">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary-text">
            <Sparkles className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <h1
              id="leanai-workspace-title"
              className="text-base font-semibold tracking-tight"
            >
              LeanAI Workspace
            </h1>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Building2 className="size-3" aria-hidden />
                {view.organisation.name}
              </span>
              <span className="inline-flex items-center gap-1">
                <MapPin className="size-3" aria-hidden />
                {scopeName}
              </span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-border/70 px-2.5 py-1 text-xs text-muted-foreground">
            {mode}
          </span>
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={sending}
            onClick={newConversation}
          >
            <Plus className="size-4" aria-hidden /> New conversation
          </Button>
        </div>
      </header>

      <div
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain bg-muted/15"
        aria-label="Workspace conversation"
      >
        <div className="mx-auto w-full max-w-[48rem] px-4 py-6 sm:px-7 sm:py-9">
          {messages.length === 0 ? (
            <div className="space-y-6">
              <div>
                <p className="text-xs font-semibold tracking-[0.14em] text-primary-text uppercase">
                  Your improvement workspace
                </p>
                <h2 className="mt-2 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
                  What do you want to work on?
                </h2>
                <p className="mt-2 max-w-lg text-sm leading-relaxed text-muted-foreground">
                  Get your bearings, draft the next change, or make sense of
                  what needs attention.
                </p>
              </div>
              <LeanAiCardRenderer
                card={setupStatusCard(view.remainingSetup)}
                onAction={() => {}}
              />
              <div
                className="grid gap-2 sm:grid-cols-3"
                aria-label="Quick-start prompts"
              >
                {starters.map(
                  ({ label, detail, icon: Icon, prompt, mode: nextMode }) => (
                    <button
                      type="button"
                      key={label}
                      disabled={!canSend || sending}
                      className="group flex min-h-24 flex-col items-start gap-1 rounded-xl border border-border/70 bg-card p-3 text-left transition-colors hover:border-primary/50 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none"
                      onClick={() => {
                        setMode(nextMode);
                        void send(prompt).catch(() => {});
                      }}
                    >
                      <span className="flex w-full items-center justify-between text-primary-text">
                        <Icon className="size-4" aria-hidden />
                        <ArrowUpRight
                          className="size-4 opacity-60"
                          aria-hidden
                        />
                      </span>
                      <span className="mt-0.5 text-sm font-medium text-foreground">
                        {label}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {detail}
                      </span>
                    </button>
                  ),
                )}
              </div>
            </div>
          ) : (
            <ol className="space-y-6" aria-label="Messages">
              {messages.map((entry) => (
                <li
                  key={entry.id}
                  className={
                    entry.role === "user" ? "flex justify-end" : "min-w-0"
                  }
                >
                  {entry.role === "user" ? (
                    <p className="max-w-[92%] rounded-2xl rounded-br-md bg-primary/10 px-4 py-3 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
                      <span className="sr-only">You: </span>
                      {entry.content}
                    </p>
                  ) : (
                    <div className="space-y-3">
                      <p className="flex items-center gap-2 text-xs font-semibold text-primary-text">
                        <Sparkles className="size-4" aria-hidden /> LeanAI
                      </p>
                      <LeanAiMarkdown text={entry.content} />
                      {entry.externalSources?.map(({ title, url }) => {
                        const href = safeMarkdownHref(url);
                        return href ? (
                          <a
                            key={url}
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mr-3 text-xs text-primary-text underline underline-offset-2"
                          >
                            {title}
                          </a>
                        ) : null;
                      })}
                      {entry.cards?.map((card) => (
                        <LeanAiCardRenderer
                          key={card.id}
                          card={
                            card.kind === "status"
                              ? card
                              : {
                                  ...card,
                                  loading: sending || !!error || !canSend,
                                }
                          }
                          onAction={(action) => handleCard(card, action)}
                        />
                      ))}
                      <LeanAiMessageActions content={entry.content} />
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          {sending && (
            <p role="status" className="mt-4 text-sm text-muted-foreground">
              LeanAI is thinking…
            </p>
          )}
          <div ref={tail} />
        </div>
      </div>

      <div
        className="sticky bottom-0 z-10 shrink-0 border-t border-border/70 bg-card px-4 py-3 sm:px-7"
        ref={composer}
      >
        <div className="mx-auto w-full max-w-[44.5rem]">
          {!canSend && (
            <p className="mb-2 text-sm text-muted-foreground">
              {view.conversationUnavailableReason ??
                "LeanAI conversation is unavailable."}
              {view.conversationUnavailableCta && (
                <>
                  {" "}
                  <a
                    className="text-primary-text underline"
                    href={view.conversationUnavailableCta.href}
                  >
                    {view.conversationUnavailableCta.label}
                  </a>
                </>
              )}
            </p>
          )}
          {error && (
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 p-2 text-sm">
              <p className="flex-1" role="alert">
                {error.message}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void send(error.turn.text, error.turn).catch(() => {})
                }
              >
                Retry
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setDraft(error.turn.visibleText);
                  setMessages((rows) =>
                    rows.filter((row) => row.id !== error.turn.id),
                  );
                  setError(null);
                  requestAnimationFrame(focusComposer);
                }}
              >
                Edit message
              </Button>
            </div>
          )}
          {tweak && (
            <p className="mb-2 flex items-center justify-between gap-2 text-sm text-muted-foreground">
              <span>
                Describe what to change in <strong>{tweak.title}</strong>.
              </span>
              <Button variant="ghost" size="sm" onClick={() => setTweak(null)}>
                Cancel tweak
              </Button>
            </p>
          )}
          <LeanAiComposer
            value={draft}
            onChange={setDraft}
            disabled={!canSend || Boolean(error)}
            sending={sending}
            showAttachment={false}
            placeholder={
              tweak
                ? "What should LeanAI change?"
                : "Ask LeanAI about your workspace"
            }
            onSubmit={() => {
              const note = draft.trim();
              const context = tweak
                ? JSON.stringify({
                    title: tweak.title,
                    target: tweak.target,
                    rows: tweak.rows,
                  })
                : "";
              const prefix = tweak
                ? "Revise the following draft. The draft is not a saved record.\n\n"
                : "";
              const suffix = tweak ? "\n\nRequested change: " : "";
              const room =
                LEANAI_COMPOSER_MAX_LENGTH -
                prefix.length -
                suffix.length -
                note.length;
              const message =
                room > 0
                  ? prefix + context.slice(0, room) + suffix + note
                  : note;
              setDraft("");
              setTweak(null);
              void send(message, undefined, note).catch(() => {});
            }}
          />
        </div>
      </div>
    </section>
  );
}
