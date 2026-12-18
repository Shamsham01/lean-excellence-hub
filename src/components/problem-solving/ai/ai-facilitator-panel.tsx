"use client";

import { ChevronLeft, ChevronRight, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import {
  createProblemSolvingAiSession,
  reconcileProblemSolvingAiTurn,
  sendProblemSolvingAiMessage,
} from "@/app/(platform)/platform/problem-solving/ai/actions";
import {
  invokeProblemSolvingTurnAction,
  PROBLEM_SOLVING_TURN_WAIT_CAP_MS,
  waitForProblemSolvingTurn,
} from "@/lib/problem-solving/problem-solving-ai-turn-client";
import { resolveFacilitatorTurnPayload } from "@/lib/problem-solving/resolve-facilitator-turn";
import type { InlineAiProposal } from "@/components/problem-solving/inline-ai-proposals";
import { LeanAiMarkdown } from "@/components/leanai/leanai-markdown";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  AI_TURN_STILL_WORKING_MESSAGE,
  problemSolvingClientTurnError,
  retainProblemSolvingTurnKey,
} from "@/platform/ai/ai-turn-messages";
import type { AiSessionMode, FacilitatorEnvelope } from "@/platform/ai/types";
import { isLeanAiManualFallbackError } from "@/lib/problem-solving/five-why-chain";
import { isProblemSolvingCaseOpenForAiDraft } from "@/lib/problem-solving/status";
import { cn } from "@/lib/utils";

export type PendingProposal = InlineAiProposal;

type AiFacilitatorPanelProps = {
  caseId: string;
  caseTitle?: string;
  stageKey?: string | null;
  viewStageKey?: string | null;
  currentStageKey?: string | null;
  stageTitle?: string | null;
  caseStatus?: string;
  canUseAi: boolean;
  /** When false, case is terminal: show copilot read-only but block sends. */
  caseDraftingEnabled?: boolean;
  providerAvailable: boolean;
  layout?: "card" | "dock";
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  pendingProposals: PendingProposal[];
  /** Stage-scoped count shown in canvas (server + chat); aligns footer with pending list. */
  visibleStagePendingCount?: number;
  onPendingProposalsChange: (proposals: PendingProposal[]) => void;
  draftOverride?: string;
  onDraftOverrideConsumed?: () => void;
  onWriteYourself?: (draftText: string) => void;
};

const MODES: AiSessionMode[] = ["facilitate", "challenge", "review", "ask"];

function buildGreeting(
  caseTitle: string,
  stageTitle: string | null | undefined,
  stageKey: string | null | undefined,
): string {
  const stage = stageTitle ?? stageKey ?? "this stage";
  return `I'm facilitating **${caseTitle}** at **${stage}**. What should we capture or clarify next? I'll turn your answers into proposals you can accept before anything is saved.`;
}

export function AiFacilitatorPanel({
  caseId,
  caseTitle = "this case",
  stageKey,
  viewStageKey,
  currentStageKey,
  stageTitle,
  caseStatus,
  canUseAi,
  caseDraftingEnabled,
  providerAvailable,
  layout = "dock",
  collapsed = false,
  onCollapsedChange,
  pendingProposals,
  visibleStagePendingCount,
  onPendingProposalsChange,
  draftOverride,
  onDraftOverrideConsumed,
  onWriteYourself,
}: AiFacilitatorPanelProps) {
  const router = useRouter();
  const [mode, setMode] = useState<AiSessionMode>("facilitate");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<
    Array<{
      role: "user" | "assistant";
      content: string;
      envelope?: FacilitatorEnvelope;
    }>
  >([]);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draftInputRef = useRef<HTMLTextAreaElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const pendingTurnRef = useRef<{
    message: string;
    idempotencyKey: string;
    /** When the user first pressed Send for this turn (ms epoch). */
    sentAt: number;
  } | null>(null);
  // Aborted on unmount so in-flight re-collect polling stops.
  const unmountAbortRef = useRef<AbortController | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [hasPendingTurn, setHasPendingTurn] = useState(false);
  const [manualFallbackOffer, setManualFallbackOffer] = useState(false);
  const activeGreeting = useMemo(
    () =>
      caseStatus === "active"
        ? buildGreeting(caseTitle, stageTitle, stageKey ?? viewStageKey ?? null)
        : null,
    [caseStatus, caseTitle, stageKey, stageTitle, viewStageKey],
  );

  const visibleMessages = useMemo(() => {
    if (!activeGreeting) {
      return messages;
    }
    if (messages.some((row) => row.role === "user")) {
      return messages;
    }
    if (messages.length === 0) {
      return [{ role: "assistant" as const, content: activeGreeting }];
    }
    const [first, ...rest] = messages;
    if (
      first?.role === "assistant" &&
      rest.every((row) => row.role !== "user")
    ) {
      return [{ role: "assistant" as const, content: activeGreeting }, ...rest];
    }
    return messages;
  }, [messages, activeGreeting]);

  useEffect(() => {
    const controller = new AbortController();
    unmountAbortRef.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    // block: "nearest" keeps scroll inside the copilot transcript; the default "start"
    // can scroll outer platform ancestors and hide the case header / stage rail on load.
    messagesEndRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
      inline: "nearest",
    });
  }, [visibleMessages, loading]);

  async function applyCompletedTurn(data: {
    envelope: FacilitatorEnvelope;
    pendingProposals: PendingProposal[];
  }) {
    setMessages((prev) => [
      ...prev,
      {
        role: "assistant",
        content: data.envelope.message,
        envelope: data.envelope,
      },
    ]);
    onPendingProposalsChange(data.pendingProposals ?? []);
    pendingTurnRef.current = null;
    setHasPendingTurn(false);
    setDraft("");
    setError(null);
    router.refresh();
  }

  async function attemptReconcileTurn(
    userMessage: string,
    userRequested = false,
  ): Promise<boolean> {
    const pending = pendingTurnRef.current;
    if (!pending || pending.message !== userMessage) {
      return false;
    }
    if (
      !userRequested &&
      Date.now() - pending.sentAt >= PROBLEM_SOLVING_TURN_WAIT_CAP_MS
    ) {
      setError(AI_TURN_STILL_WORKING_MESSAGE);
      return true;
    }
    const signal = unmountAbortRef.current?.signal;
    setReconciling(true);
    try {
      const activeSessionId = sessionId ?? (await ensureSession());
      // Re-collect the same idempotency key: keeps waiting while the turn is
      // still running and never starts a second provider call. The wait cap
      // counts from the original Send, not from this second wait.
      const result = await waitForProblemSolvingTurn(
        () =>
          reconcileProblemSolvingAiTurn({
            caseId,
            sessionId: activeSessionId,
            idempotencyKey: pending.idempotencyKey,
          }),
        { checkImmediately: true, startedAt: pending.sentAt, signal },
      );
      // An aborted wait (unmounted) returns a sentinel; drop it silently.
      if (signal?.aborted) {
        return true;
      }
      if (result.error === AI_TURN_STILL_WORKING_MESSAGE) {
        setError(AI_TURN_STILL_WORKING_MESSAGE);
        return true;
      }
      if (result.error || !result.data) {
        if (result.error && !retainProblemSolvingTurnKey(result.error)) {
          pendingTurnRef.current = null;
          setHasPendingTurn(false);
          setDraft(userMessage);
          setError(result.error);
          return true;
        }
        return false;
      }
      const resolved = resolveFacilitatorTurnPayload(result.data);
      if (resolved.status === "completed") {
        await applyCompletedTurn({
          envelope: resolved.envelope,
          pendingProposals: resolved.pendingProposals,
        });
        return true;
      }
      if (resolved.status === "failed") {
        setError(resolved.message);
        pendingTurnRef.current = null;
        setHasPendingTurn(false);
        return true;
      }
      if (resolved.status === "in_progress") {
        setError(resolved.message);
        return true;
      }
      return false;
    } finally {
      if (!signal?.aborted) setReconciling(false);
    }
  }

  const draftingEnabled =
    caseDraftingEnabled ?? isProblemSolvingCaseOpenForAiDraft(caseStatus ?? "");

  const disabledReason = !canUseAi
    ? "You do not have permission to use Lean AI on this case."
    : !providerAvailable
      ? "Lean AI is not enabled or configured for this environment."
      : !draftingEnabled
        ? "This case is closed or cancelled; Lean AI is not available."
        : null;

  async function ensureSession(): Promise<string> {
    if (sessionId) return sessionId;
    const result = await createProblemSolvingAiSession({ caseId, mode });
    if (result.error || !result.data?.sessionId) {
      throw new Error(result.error ?? "Could not create AI session");
    }
    setSessionId(result.data.sessionId);
    return result.data.sessionId;
  }

  async function handleSend() {
    const userMessage = (draftInputRef.current?.value ?? draft).trim();
    if (!userMessage || disabledReason || loading || reconciling) return;
    setLoading(true);
    setError(null);
    setManualFallbackOffer(false);
    const sentAt = Date.now();
    const signal = unmountAbortRef.current?.signal;
    try {
      if (pendingTurnRef.current?.message === userMessage) {
        // A resend is a re-collect of the existing turn, not another start.
        if (
          !(await attemptReconcileTurn(userMessage, true)) &&
          !signal?.aborted
        ) {
          setError(AI_TURN_STILL_WORKING_MESSAGE);
        }
        return;
      }
      const activeSessionId = await ensureSession();
      if (signal?.aborted) return;
      const idempotencyKey = `${activeSessionId}-${crypto.randomUUID()}`;
      pendingTurnRef.current = { message: userMessage, idempotencyKey, sentAt };
      setHasPendingTurn(true);

      setMessages((prev) => [...prev, { role: "user", content: userMessage }]);

      const result = await invokeProblemSolvingTurnAction({
        invoke: () =>
          sendProblemSolvingAiMessage({
            caseId,
            sessionId: activeSessionId,
            mode,
            stageKey: stageKey ?? viewStageKey ?? null,
            viewStageKey: viewStageKey ?? stageKey ?? null,
            currentStageKey: currentStageKey ?? null,
            message: userMessage,
            idempotencyKey,
            conversationHistory: messages.map((message) => ({
              role: message.role,
              content: message.content,
            })),
          }),
        reconcile: () =>
          reconcileProblemSolvingAiTurn({
            caseId,
            sessionId: activeSessionId,
            idempotencyKey,
          }),
        wait: { startedAt: sentAt, signal },
      });

      // An aborted wait (unmounted) returns a sentinel; drop it silently.
      if (signal?.aborted) {
        return;
      }

      if (result.error || !result.data) {
        throw new Error(result.error ?? "Lean AI failed");
      }

      const resolved = resolveFacilitatorTurnPayload(result.data);
      if (resolved.status === "completed") {
        await applyCompletedTurn({
          envelope: resolved.envelope,
          pendingProposals: resolved.pendingProposals,
        });
        if (isLeanAiManualFallbackError(resolved.envelope.message)) {
          setDraft(userMessage);
          setManualFallbackOffer(true);
        }
        return;
      }
      if (resolved.status === "in_progress") {
        throw new Error(resolved.message);
      }
      if (resolved.status === "failed") {
        throw new Error(resolved.message);
      }

      const collected = await attemptReconcileTurn(userMessage);
      if (collected) {
        return;
      }

      throw new Error(
        "Lean AI did not return a completed turn. Wait a moment and send again to collect the result.",
      );
    } catch (sendError) {
      if (signal?.aborted) return;
      const message =
        sendError instanceof Error ? sendError.message : "Lean AI failed";
      const displayMessage = problemSolvingClientTurnError(message);
      setError(displayMessage);
      if (isLeanAiManualFallbackError(displayMessage)) {
        setManualFallbackOffer(true);
      }
      if (
        userMessage &&
        retainProblemSolvingTurnKey(message) &&
        message !== AI_TURN_STILL_WORKING_MESSAGE
      ) {
        const collected = await attemptReconcileTurn(userMessage);
        if (collected) {
          return;
        }
      }
      if (userMessage) {
        setMessages((previous) => {
          const last = previous.at(-1);
          if (last?.role === "user" && last.content === userMessage) {
            return previous.slice(0, -1);
          }
          return previous;
        });
        setDraft(userMessage);
      }
      if (!retainProblemSolvingTurnKey(message)) {
        pendingTurnRef.current = null;
        setHasPendingTurn(false);
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  const shellClass =
    layout === "dock"
      ? cn(
          "pps-lean-ai-copilot flex min-h-0 min-w-0 max-w-full flex-1 flex-col overflow-x-hidden bg-copilot-surface shadow-[var(--shadow-theme-sm)] lg:border-l lg:border-primary/20",
          collapsed
            ? "lg:w-12 lg:max-w-12 lg:flex-none"
            : "w-full max-w-full lg:w-[380px] lg:max-w-[380px] lg:shrink-0",
        )
      : "rounded-xl border border-border bg-card shadow-sm";

  if (layout === "dock" && collapsed) {
    return (
      <aside
        className={shellClass}
        data-testid="lean-ai-panel"
        aria-label="Lean AI copilot"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="m-2"
          aria-label="Expand Lean AI"
          data-testid="lean-ai-expand"
          onClick={() => onCollapsedChange?.(false)}
        >
          <ChevronLeft className="size-4" aria-hidden />
        </Button>
      </aside>
    );
  }

  return (
    <aside
      className={shellClass}
      data-testid="lean-ai-panel"
      aria-label="Lean AI copilot"
    >
      <div className="flex max-w-full min-w-0 shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          {layout === "card" ? (
            <Sparkles className="size-4 shrink-0 text-primary" aria-hidden />
          ) : null}
          <span className="truncate text-sm font-semibold">Lean AI</span>
        </div>
        <div className="flex items-center gap-2">
          {layout === "dock" ? (
            <>
              <Badge
                variant="secondary"
                className="font-mono-data rounded-md bg-primary/15 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-primary uppercase"
              >
                {mode}
              </Badge>
              <Label htmlFor="lean-ai-mode" className="sr-only">
                Mode
              </Label>
              <select
                id="lean-ai-mode"
                data-testid="lean-ai-mode"
                className="sr-only"
                value={mode}
                onChange={(event) =>
                  setMode(event.target.value as AiSessionMode)
                }
              >
                {MODES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <>
              <Label htmlFor="lean-ai-mode" className="sr-only">
                Mode
              </Label>
              <select
                id="lean-ai-mode"
                data-testid="lean-ai-mode"
                className="border-input h-8 max-w-[7rem] rounded-md border bg-background px-2 text-xs"
                value={mode}
                onChange={(event) =>
                  setMode(event.target.value as AiSessionMode)
                }
              >
                {MODES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </>
          )}
          {layout === "dock" ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8"
              aria-label="Collapse Lean AI"
              onClick={() => onCollapsedChange?.(true)}
            >
              <ChevronRight className="size-4" aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {disabledReason ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            {disabledReason}
          </p>
        ) : null}
        <div
          className={cn(
            "min-h-0 flex-1 overflow-y-auto px-4 py-3",
            layout === "card" && "max-h-80",
          )}
        >
          <div className="flex flex-col gap-3 text-sm">
            {visibleMessages.map((message, index) => (
              <div
                key={`${message.role}-${index}`}
                className={cn(
                  "rounded-xl px-3 py-2.5 leading-relaxed",
                  message.role === "user"
                    ? "ml-2 max-w-full border border-border/60 bg-card sm:ml-6"
                    : "mr-0 max-w-full bg-muted/70 sm:mr-2",
                )}
              >
                {message.role === "user" ? (
                  <p className="break-words whitespace-pre-wrap">
                    {message.content}
                  </p>
                ) : (
                  <LeanAiMarkdown text={message.content} />
                )}
              </div>
            ))}
            <div ref={messagesEndRef} />
          </div>
          {(visibleStagePendingCount ?? pendingProposals.length) > 0 ? (
            <p
              className="mt-3 text-xs text-muted-foreground"
              data-testid="lean-ai-proposals"
            >
              {visibleStagePendingCount ?? pendingProposals.length} proposal(s)
              waiting in the stage canvas.
            </p>
          ) : null}
        </div>

        <div className="max-w-full min-w-0 shrink-0 border-t border-border bg-card p-3">
          <Textarea
            ref={draftInputRef}
            data-testid="lean-ai-input"
            value={draftOverride ?? draft}
            onChange={(event) => {
              setDraft(event.target.value);
              if (draftOverride) {
                onDraftOverrideConsumed?.();
              }
            }}
            placeholder="Reply to Lean AI…"
            className="min-h-[72px] max-w-full resize-none bg-background"
            disabled={Boolean(disabledReason) || loading}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void handleSend();
              }
            }}
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              className="flex-1"
              data-testid="lean-ai-send"
              onClick={() => handleSend()}
              disabled={Boolean(disabledReason) || loading || reconciling}
            >
              {loading ? "Thinking…" : "Send"}
            </Button>
            {error && (hasPendingTurn || isLeanAiManualFallbackError(error)) ? (
              <Button
                type="button"
                variant="outline"
                data-testid="lean-ai-retry-turn"
                disabled={Boolean(disabledReason) || loading || reconciling}
                onClick={() => {
                  const pending = pendingTurnRef.current;
                  if (!pending) {
                    void handleSend();
                    return;
                  }
                  void attemptReconcileTurn(pending.message, true);
                }}
              >
                {reconciling ? "Checking…" : "Retry"}
              </Button>
            ) : null}
            {onWriteYourself &&
            (manualFallbackOffer ||
              (error != null && isLeanAiManualFallbackError(error))) ? (
              <Button
                type="button"
                variant="outline"
                data-testid="lean-ai-write-yourself"
                disabled={loading || reconciling}
                onClick={() => onWriteYourself(draft)}
              >
                Write it yourself
              </Button>
            ) : null}
          </div>
          {error ? (
            <p className="mt-2 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
