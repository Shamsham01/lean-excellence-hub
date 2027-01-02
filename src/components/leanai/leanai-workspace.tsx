"use client";

import {
  workspaceTextLimit,
  projectCharterTurn,
  PROJECT_COMPLETION_TEXT_LIMIT,
} from "@/modules/leanai-context/assistant/project-completion-text";

import {
  ArrowUpRight,
  Building2,
  Compass,
  FilePenLine,
  Globe,
  Layers3,
  MapPin,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  type AssistantChatResult,
  applyLeanAiProposalAction,
  getLeanAiWorkspaceScopeAction,
  loadLeanAiAssistantConversationAction,
  sendLeanAiAssistantMessageAction,
} from "@/app/(platform)/platform/leanai/assistant/actions";
import { LeanAiCardRenderer } from "@/components/leanai/cards";
import type {
  LeanAiAdaptiveCard,
  LeanAiCardAction,
  WorkspaceOptionAnswer,
} from "@/components/leanai/cards/types";
import {
  LeanAiComposer,
  LEANAI_COMPOSER_MAX_LENGTH,
} from "@/components/leanai/leanai-composer";
import { LeanAiMarkdown } from "@/components/leanai/leanai-markdown";
import { LeanAiMessageActions } from "@/components/leanai/leanai-message-actions";
import {
  siteSetupStatusCard,
  workspaceReplyCards,
  isCaseSustainLongAnswer,
} from "@/components/leanai/leanai-workspace-cards";
import { Button } from "@/components/ui/button";
import { filterConversationAfterBoundary } from "@/modules/leanai-context/assistant/conversation-boundary";
import { LEANAI_TERMINAL_ATTEMPT_MESSAGE } from "@/modules/leanai-context/assistant/constants";
import { LEANAI_COST_CAP_MESSAGE } from "@/modules/billing/leanai-cost-cap-denial";
import type { LeanAiAllowanceStatus } from "@/modules/billing/leanai-credit-policy";
import { reloadCurrentLocation } from "@/lib/navigation/reload-current-location";
import { safeMarkdownHref } from "@/lib/leanai/safe-markdown-url";
import type {
  LeanAiAssistantChatMessage,
  LeanAiAssistantView,
} from "@/modules/leanai-context/assistant/types";
import { distinctWorkspacePermissionNote } from "@/modules/leanai-context/workspace/permission-note";
import type { SiteSetupReadiness } from "@/modules/leanai-context/workspace/site-setup-readiness-types";

import {
  attachmentSummary,
  WORKSPACE_ATTACHMENT_ACCEPT,
  WORKSPACE_ATTACHMENT_MAX_COUNT,
  WORKSPACE_ATTACHMENT_MAX_TOTAL_BYTES,
} from "@/modules/leanai-context/workspace/attachments";
import {
  prepareWorkspaceFile,
  workspaceFileMetadata,
} from "./workspace-attachment-client";

import {
  workspaceConversationKeys,
  readWorkspaceConversation,
  saveWorkspaceConversation,
  clearWorkspaceSession,
  startWorkspaceConversation,
} from "./workspace-conversation-storage";

type WorkspaceMessage = LeanAiAssistantChatMessage & {
  cards?: LeanAiAdaptiveCard[];
  attachmentSummary?: string;
  usedWebSearch?: boolean;
};
type Turn = {
  id: string;
  text: string;
  visibleText: string;
  startedAt: string;
  webSearchRequested: boolean;
  workspaceAnswers?: WorkspaceOptionAnswer[];
  files?: readonly File[];
};
const WORKSPACE_PATH = "/platform/leanai";

async function sendAttachmentTurn(
  payload: Parameters<typeof sendLeanAiAssistantMessageAction>[0],
  files: readonly File[],
): Promise<AssistantChatResult> {
  const body = new FormData();
  body.append("payload", JSON.stringify(payload));
  for (const file of files) body.append("files", file);
  const response = await fetch("/api/leanai/workspace-turn", {
    method: "POST",
    body,
    credentials: "same-origin",
  });
  try {
    const result = await response.json();
    if (result && typeof result.ok === "boolean") return result;
  } catch {
    // Do not surface arbitrary upstream response bodies.
  }
  throw new Error(
    response.status === 413
      ? "These attachments exceed the upload limit."
      : "The attachment request did not complete. Try again.",
  );
}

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
  siteSetupReadiness,
  usageStatus,
}: {
  view: LeanAiAssistantView;
  siteUnitId: string | null;
  siteSetupReadiness: SiteSetupReadiness;
  usageStatus?: LeanAiAllowanceStatus | undefined;
}) {
  const [messages, setMessages] = useState<WorkspaceMessage[]>([]);
  const awaitingCharterValue =
    [...messages]
      .reverse()
      .find((message) => message.role === "assistant")
      ?.cards?.some(
        (card) =>
          card.kind === "questions" &&
          !card.settled &&
          card.questions.some(
            (question) => question.field_key === "project_charter_value",
          ),
      ) ?? false;
  const awaitingProjectOutcome =
    (awaitingCharterValue ||
      [...messages]
        .reverse()
        .find((message) => message.role === "assistant")
        ?.cards?.some(
          (card) =>
            card.kind === "questions" &&
            !card.settled &&
            card.questions.some(
              (question) => question.field_key === "project_outcome_summary",
            ),
        )) ??
    false;
  const [restoredHistory, setRestoredHistory] = useState(false);
  const restoreSuppressed = useRef(false);
  const [draft, setDraft] = useState("");
  const [rejectedTurnMessage, setRejectedTurnMessage] = useState<string | null>(
    null,
  );
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [preparingFiles, setPreparingFiles] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const preparingRef = useRef(false);
  const [mode, setMode] = useState("Workspace assistant");
  const [sending, setSending] = useState(false);
  const [webSearchRequested, setWebSearchRequested] = useState(false);
  const [scopeRefresh, setScopeRefresh] = useState<string | null>(null);
  const refreshing = useRef(false);
  const scopeCheck = useRef<Promise<void> | null>(null);
  const [error, setError] = useState<{ message: string; turn: Turn } | null>(
    null,
  );
  const [tweak, setTweak] = useState<Extract<
    LeanAiAdaptiveCard,
    { kind: "proposal" }
  > | null>(null);
  const pending = useRef(false);
  const generation = useRef(0);
  const recordLinkTokens = useRef<string[]>([]);
  const sessionId = useRef<string | null>(null);
  const boundary = useRef<string | null>(null);
  const tail = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const conversationAvailable = view.conversationAvailable && !scopeRefresh;
  const capReached = usageStatus === "reached";
  const canSend = conversationAvailable && !capReached;
  const webAllowed = view.capabilities.webSearchEnabled;
  const scopeName =
    view.site.activeSiteName ??
    (view.site.mode === "all" ? "All sites" : "Organisation scope");

  useEffect(() => {
    const keys = workspaceConversationKeys(
      view.organisationId,
      view.membershipId,
      siteUnitId,
    );
    const stored = readWorkspaceConversation(keys);
    boundary.current = stored.startedAt;
    restoreSuppressed.current = false;
    const current = generation.current;
    let disposed = false;
    const isCurrent = () =>
      !disposed && generation.current === current && !restoreSuppressed.current;
    if (stored.sessionId) {
      const restore = async () => {
        try {
          const result = await loadLeanAiAssistantConversationAction(
            stored.startedAt
              ? {
                  sessionId: stored.sessionId,
                  conversationStartedAt: stored.startedAt,
                }
              : { sessionId: stored.sessionId },
          );
          if (!isCurrent()) return;
          if (
            !result.ok ||
            !result.sessionId ||
            result.sessionId !== stored.sessionId
          ) {
            clearWorkspaceSession(keys);
            return;
          }
          // The action already applies the site and boundary checks; also
          // enforce the boundary here and explicitly copy only text history.
          const history = filterConversationAfterBoundary(
            result.messages,
            stored.startedAt,
          ).map(
            ({ id, role, content, createdAt, source, externalSources }) => ({
              id,
              role,
              content,
              createdAt,
              source,
              ...(externalSources?.length ? { externalSources } : {}),
            }),
          );
          if (!history.length) {
            clearWorkspaceSession(keys);
            return;
          }
          sessionId.current = result.sessionId;
          boundary.current = stored.startedAt;
          setMessages(history);
          setRestoredHistory(true);
        } catch {
          if (isCurrent()) clearWorkspaceSession(keys);
        }
      };
      void restore();
    }
    return () => {
      disposed = true;
      // Ignore a late send/restore after navigating away as well.
      generation.current++;
    };
  }, [view.organisationId, view.membershipId, siteUnitId]);

  useEffect(() => {
    tail.current?.scrollIntoView?.({ block: "nearest" });
  }, [messages, sending, error]);

  const refreshScope = useCallback(
    (message: string) => {
      if (refreshing.current) return;
      refreshing.current = true;
      generation.current++;
      recordLinkTokens.current = [];
      setRestoredHistory(false);
      setMessages([]);
      setSending(false);
      setError(null);
      setRejectedTurnMessage(null);
      setDraft("");
      setFiles([]);
      setFileError(null);
      setPreparingFiles(false);
      preparingRef.current = false;
      setTweak(null);
      setWebSearchRequested(false);
      setScopeRefresh(message);
      reloadCurrentLocation(true);
    },
    [setError, setDraft, setFiles, setFileError, setTweak],
  );

  useEffect(() => {
    let disposed = false;
    let wasHidden = document.visibilityState === "hidden";
    function checkScope() {
      if (refreshing.current || scopeCheck.current) return;
      scopeCheck.current = getLeanAiWorkspaceScopeAction()
        .then((scope) => {
          if (disposed) return;
          if (
            !scope ||
            scope.organisationId !== view.organisationId ||
            scope.membershipId !== view.membershipId ||
            scope.siteUnitId !== siteUnitId ||
            scope.siteMode !== view.site.mode
          ) {
            refreshScope(
              "Your site selection changed. Refreshing LeanAI for the current site…",
            );
          }
        })
        .catch(() => {
          // The send action still independently checks the server scope.
        })
        .finally(() => {
          scopeCheck.current = null;
        });
    }
    function handleVisibility() {
      if (document.visibilityState === "hidden") wasHidden = true;
      else if (wasHidden) {
        wasHidden = false;
        checkScope();
      }
    }
    function handlePageShow(event: PageTransitionEvent) {
      if (event.persisted) checkScope();
    }
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [
    refreshScope,
    siteUnitId,
    view.membershipId,
    view.organisationId,
    view.site.mode,
  ]);

  function focusComposer() {
    composer.current?.querySelector("textarea")?.focus();
  }

  function newConversation() {
    generation.current++;
    recordLinkTokens.current = [];
    pending.current = false;
    sessionId.current = null;
    boundary.current = new Date().toISOString();
    startWorkspaceConversation(
      workspaceConversationKeys(
        view.organisationId,
        view.membershipId,
        siteUnitId,
      ),
      boundary.current,
    );
    restoreSuppressed.current = true;
    setRestoredHistory(false);
    setMessages([]);
    setSending(false);
    setError(null);
    setRejectedTurnMessage(null);
    setDraft("");
    setFiles([]);
    setFileError(null);
    setPreparingFiles(false);
    preparingRef.current = false;
    setTweak(null);
    setMode("Workspace assistant");
    setWebSearchRequested(false);
  }

  async function addFiles(selected: File[]) {
    if (
      !selected.length ||
      !canSend ||
      pending.current ||
      preparingRef.current ||
      error
    )
      return;
    if (files.length + selected.length > WORKSPACE_ATTACHMENT_MAX_COUNT) {
      setFileError("Attach up to 3 files per turn.");
      return;
    }
    const current = generation.current;
    preparingRef.current = true;
    setPreparingFiles(true);
    setFileError(null);
    try {
      const next = [
        ...files,
        ...(await Promise.all(selected.map(prepareWorkspaceFile))),
      ];
      if (
        next.reduce((total, file) => total + file.size, 0) >
        WORKSPACE_ATTACHMENT_MAX_TOTAL_BYTES
      ) {
        throw new Error("Attachments must be 4 MB or less in total.");
      }
      if (current === generation.current) setFiles(next);
    } catch (cause) {
      if (current === generation.current)
        setFileError(
          cause instanceof Error
            ? cause.message
            : "These files could not be attached.",
        );
    } finally {
      if (current === generation.current) {
        preparingRef.current = false;
        setPreparingFiles(false);
      }
    }
  }

  async function send(
    text: string,
    retry?: Turn,
    visibleText?: string,
    workspaceAnswers?: WorkspaceOptionAnswer[],
    attachments?: readonly File[],
  ): Promise<void> {
    if (
      !canSend ||
      refreshing.current ||
      pending.current ||
      (!retry && error)
    ) {
      throw new Error("Finish the current reply first.");
    }
    const trimmed = text.trim();
    const turnFiles = retry?.files ?? attachments;
    if (
      (!trimmed && !turnFiles?.length) ||
      trimmed.length > workspaceTextLimit(trimmed, awaitingProjectOutcome)
    ) {
      throw new Error("Enter a message within the character limit.");
    }
    const turn = retry ?? {
      id: crypto.randomUUID(),
      text: awaitingCharterValue || projectCharterTurn(text) ? text : trimmed,
      visibleText:
        (visibleText ?? trimmed) || "Please review the attached files.",
      startedAt: boundary.current ?? new Date().toISOString(),
      webSearchRequested: webAllowed && webSearchRequested,
      ...(workspaceAnswers ? { workspaceAnswers } : {}),
      ...(turnFiles?.length ? { files: [...turnFiles] } : {}),
    };
    boundary.current = turn.startedAt;
    restoreSuppressed.current = true;
    setRestoredHistory(false);
    const current = generation.current;
    pending.current = true;
    setSending(true);
    setError(null);
    setRejectedTurnMessage(null);
    if (!retry) {
      setMessages((rows) => [
        ...rows,
        {
          id: turn.id,
          role: "user",
          content: turn.visibleText,
          ...(turn.files?.length
            ? {
                attachmentSummary: attachmentSummary(
                  turn.files.map(workspaceFileMetadata),
                ),
              }
            : {}),
          createdAt: turn.startedAt,
          source: "deterministic",
        },
      ]);
    }
    try {
      const payload: Parameters<typeof sendLeanAiAssistantMessageAction>[0] = {
        pathname: WORKSPACE_PATH,
        message: turn.text,
        sessionId: sessionId.current,
        idempotencyKey: turn.id,
        conversationStartedAt: turn.startedAt,
        webSearchRequested: webAllowed && turn.webSearchRequested,
        ...(recordLinkTokens.current.length
          ? { workspaceRecordLinkTokens: recordLinkTokens.current }
          : {}),
        ...(turn.workspaceAnswers?.length
          ? { workspaceAnswers: turn.workspaceAnswers }
          : {}),
        expectedWorkspaceScope: {
          organisationId: view.organisationId,
          membershipId: view.membershipId,
          siteUnitId,
          siteMode: view.site.mode,
        },
      };
      const result = turn.files?.length
        ? await sendAttachmentTurn(payload, turn.files)
        : await sendLeanAiAssistantMessageAction(payload);
      await scopeCheck.current;
      if (generation.current !== current) return;
      if (!result.ok) {
        if ("scopeChanged" in result && result.scopeChanged) {
          refreshScope(result.message);
          return;
        }
        if (
          (result.reason === "usage_limit" &&
            result.message === LEANAI_COST_CAP_MESSAGE) ||
          result.message === LEANAI_TERMINAL_ATTEMPT_MESSAGE
        ) {
          setRejectedTurnMessage(result.message);
          setMessages((rows) => rows.filter((row) => row.id !== turn.id));
          if (!turn.workspaceAnswers) {
            setDraft(turn.text ? turn.visibleText : "");
            if (turn.files?.length) setFiles([...turn.files]);
          }
          throw new Error(result.message);
        }
        throw new Error(result.message);
      }
      if (turn.files?.length) {
        setFiles([]);
        setFileError(null);
      }
      sessionId.current = result.sessionId;
      saveWorkspaceConversation(
        workspaceConversationKeys(
          view.organisationId,
          view.membershipId,
          siteUnitId,
        ),
        result.sessionId,
        turn.startedAt,
      );
      const replyId = `${turn.id}-answer`;
      const permissionNote = distinctWorkspacePermissionNote(
        result.envelope.message,
        result.envelope.permission_note,
      );
      const replacesMeasurement =
        result.recordApproval &&
        result.envelope.record_proposal?.type ===
          "project.record_measurement" &&
        result.envelope.message.includes(
          "The new measurement proposal replaces your previous proposal.",
        );
      setMessages((rows) => [
        ...(replacesMeasurement
          ? rows.map((row) =>
              row.cards
                ? {
                    ...row,
                    cards: row.cards.map((card) =>
                      card.kind === "proposal" &&
                      !card.settled &&
                      card.approval?.proposal.type ===
                        "project.record_measurement"
                        ? { ...card, settled: "Replaced" }
                        : card,
                    ),
                  }
                : row,
            )
          : result.envelope.message === "Maturity request cancelled."
            ? rows.map((row) =>
                row.cards
                  ? {
                      ...row,
                      cards: row.cards.map((card) =>
                        card.kind === "proposal" &&
                        !card.settled &&
                        card.approval?.proposal.type.startsWith("maturity.")
                          ? { ...card, settled: "Cancelled" }
                          : card,
                      ),
                    }
                  : row,
              )
            : rows),
        {
          id: replyId,
          role: "assistant",
          content: [result.envelope.message, permissionNote]
            .filter(Boolean)
            .join("\n\n"),
          source: "ai",
          usedWebSearch: result.usedWebSearch === true,
          createdAt: new Date().toISOString(),
          ...(result.externalSources?.length
            ? { externalSources: result.externalSources }
            : {}),
          cards: workspaceReplyCards(
            replyId,
            result.envelope,
            result.recordApproval,
            result.sessionId,
          ),
        },
      ]);
    } catch (cause) {
      if (
        generation.current === current &&
        !(
          cause instanceof Error &&
          (cause.message === LEANAI_COST_CAP_MESSAGE ||
            cause.message === LEANAI_TERMINAL_ATTEMPT_MESSAGE)
        )
      ) {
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
    if (card.kind === "questions" && action.type === "answer-questions") {
      const parts: string[] = [];
      const options: WorkspaceOptionAnswer[] = [];
      const answerLimit = Math.min(
        500,
        Math.floor((LEANAI_COMPOSER_MAX_LENGTH - 15) / card.questions.length) -
          170,
      );
      card.questions.forEach((question, index) => {
        const chosen = action.answers[index];
        if (!chosen) return;
        const option =
          chosen.optionIndex === undefined
            ? null
            : question.options[chosen.optionIndex];
        const limit =
          question.field_key === "project_outcome_summary" ||
          question.field_key === "project_charter_value"
            ? PROJECT_COMPLETION_TEXT_LIMIT + 1
            : isCaseSustainLongAnswer(question.field_key)
              ? Math.max(
                  1,
                  Math.floor(
                    (LEANAI_COMPOSER_MAX_LENGTH - 15) / card.questions.length,
                  ) - 170,
                )
              : answerLimit;
        parts.push(
          `${index + 1}) ${question.prompt} → ${(question.field_key === "project_charter_value" ? (option?.label ?? chosen.text) : (option?.label ?? chosen.text).trim()).slice(0, limit)}`,
        );
        if (option?.value && question.field_key)
          options.push({
            fieldKey: question.field_key,
            label: option.label,
            value: option.value,
          });
      });
      await send(
        `My answers: ${parts.join("; ")}`,
        undefined,
        undefined,
        options,
      ).catch(() => {});
      return;
    }
    if (
      card.kind === "proposal" &&
      card.approval &&
      action.type === "approve"
    ) {
      const approval = card.approval;
      if (
        refreshing.current ||
        pending.current ||
        !conversationAvailable ||
        error ||
        scopeCheck.current
      )
        throw new Error("Wait for the current conversation to finish.");
      const current = generation.current;
      const updateProposal = (
        transform: (
          proposal: Extract<LeanAiAdaptiveCard, { kind: "proposal" }>,
        ) => LeanAiAdaptiveCard[],
      ) => {
        setMessages((messages) =>
          messages.map((entry) => ({
            ...entry,
            ...(entry.cards
              ? {
                  cards: entry.cards.flatMap((candidate) =>
                    candidate.id === card.id && candidate.kind === "proposal"
                      ? transform(candidate)
                      : [candidate],
                  ),
                }
              : {}),
          })),
        );
      };
      pending.current = true;
      setSending(true);
      updateProposal((proposal) => [{ ...proposal, error: "" }]);
      try {
        const result = await applyLeanAiProposalAction({
          proposal: approval.proposal,
          sessionId: approval.sessionId,
          proposalKey: approval.proposalKey,
          turnId: approval.turnId,
          approvalToken: approval.token,
          ...(approval.draftSuggestionId
            ? { draftSuggestionId: approval.draftSuggestionId }
            : {}),
          ...(approval.draftRetryToken
            ? { draftRetryToken: approval.draftRetryToken }
            : {}),
          ...(approval.unitRetryToken
            ? { unitRetryToken: approval.unitRetryToken }
            : {}),
          ...(approval.setupRetryToken
            ? { setupRetryToken: approval.setupRetryToken }
            : {}),
          expectedWorkspaceScope: {
            organisationId: view.organisationId,
            membershipId: view.membershipId,
            siteUnitId,
            siteMode: view.site.mode,
          },
        });
        await scopeCheck.current;
        if (generation.current !== current) return;
        if (!result.ok) {
          if ("scopeChanged" in result && result.scopeChanged) {
            refreshScope(result.message);
            return;
          }
          updateProposal((proposal) => [
            {
              ...proposal,
              error: result.message,
              ...("suggestionReviewHref" in result &&
              result.suggestionReviewHref === "/platform/suggestions/review"
                ? { suggestionReviewHref: result.suggestionReviewHref }
                : {}),
              ...("scheduleHref" in result &&
              result.scheduleHref === "/platform/schedule"
                ? { scheduleHref: result.scheduleHref }
                : {}),
              ...("shopfloorHref" in result &&
              (result.shopfloorHref === "/platform/5s" ||
                result.shopfloorHref === "/platform/gemba")
                ? { shopfloorHref: result.shopfloorHref }
                : {}),
              ...("assessmentHref" in result &&
              result.assessmentHref === "/platform/maturity/assessments"
                ? { assessmentHref: result.assessmentHref }
                : {}),
              approval: {
                ...approval,
                ...("draftSuggestionId" in result && result.draftSuggestionId
                  ? { draftSuggestionId: result.draftSuggestionId }
                  : {}),
                ...("draftRetryToken" in result && result.draftRetryToken
                  ? { draftRetryToken: result.draftRetryToken }
                  : {}),
                ...("unitRetryToken" in result && result.unitRetryToken
                  ? { unitRetryToken: result.unitRetryToken }
                  : {}),
                ...("setupRetryToken" in result && result.setupRetryToken
                  ? { setupRetryToken: result.setupRetryToken }
                  : {}),
              },
            },
          ]);
          throw new Error(result.message);
        }
        if (
          "workspaceRecordLinkToken" in result &&
          typeof result.workspaceRecordLinkToken === "string"
        ) {
          const token = result.workspaceRecordLinkToken;
          recordLinkTokens.current = [
            token,
            ...recordLinkTokens.current.filter((recent) => recent !== token),
          ].slice(0, 4);
        }
        const recordStatus = {
          problem_solving_problem_statement_update: [
            "Problem statement updated",
            "Open Problem Solving case",
          ],
          problem_solving_target_condition_update: [
            "Target condition updated",
            "Open Problem Solving case",
          ],
          problem_solving_sustain_plan_upsert: [
            "Sustain plan saved",
            "Open Problem Solving case",
          ],
          problem_solving_lessons_learned_create: [
            "Lessons learned recorded",
            "Open Problem Solving case",
          ],
          problem_solving_case_close: [
            "Case closed",
            "Open Problem Solving case",
          ],

          problem_solving_cause_verify: [
            "Cause verified",
            "Open Problem Solving case",
          ],
          problem_solving_cause_reject: [
            "Cause rejected",
            "Open Problem Solving case",
          ],
          problem_solving_current_condition_verify: [
            "Current condition item verified",
            "Open Problem Solving case",
          ],
          problem_solving_countermeasure_select: [
            "Countermeasure selected",
            "Open Problem Solving case",
          ],
          problem_solving_countermeasure_reject: [
            "Countermeasure rejected",
            "Open Problem Solving case",
          ],
          problem_solving_countermeasure_cause_links: [
            "Countermeasure causes linked",
            "Open Problem Solving case",
          ],

          problem_solving_hypothesis_test_created: [
            "Hypothesis test created",
            "Open Problem Solving case",
          ],
          problem_solving_hypothesis_test_completed: [
            "Hypothesis test completed",
            "Open Problem Solving case",
          ],
          problem_solving_hypothesis_test_cancelled: [
            "Hypothesis test cancelled",
            "Open Problem Solving case",
          ],
          problem_solving_hypothesis: [
            "Hypothesis added",
            "Open Problem Solving case",
          ],
          problem_solving_case_activation: [
            "Case activated",
            "Open Problem Solving case",
          ],
          problem_solving_stage_move: [
            "Stage moved",
            "Open Problem Solving case",
          ],
          problem_solving_action: [
            "Problem Solving action created",
            result.href.startsWith("/platform/actions/")
              ? "Open action"
              : "Open Problem Solving case",
          ],
          problem_solving_countermeasure: [
            "Countermeasure added",
            "Open Problem Solving case",
          ],
          problem_solving_current_condition_item: [
            "Current condition item added",
            "Open Problem Solving case",
          ],
          problem_solving_containment: [
            "Containment added",
            "Open Problem Solving case",
          ],
          problem_solving_case: [
            "Problem Solving case draft created",
            "Open Problem Solving case",
          ],
          project: ["CI Project draft created", "Open CI Project"],
          benefit: ["Benefit draft created", "Open Benefit"],
          ci_project_methodology: [
            "CI methodology published",
            "Open CI methodology",
          ],
          suggestion: ["Suggestion submitted", "Open suggestion"],
          recognition: ["Recognition awarded", "Open recognition"],
          action: ["Action created", "Open action"],
          schedule: ["Schedule created", "Open schedule"],
          unit: ["Areas created", "Open organisation structure"],
          suggestion_categories: [
            "Suggestion categories created",
            "Open Suggestion programmes",
          ],
          suggestion_programme: [
            "Suggestion programme published",
            "Open Suggestion programmes",
          ],
          five_s_standard: ["5S standard published", "Open 5S standard"],
          gemba_definition: [
            "Gemba walk definition published",
            "Open Gemba definition",
          ],
          people_invitation: ["Invitation sent", "Open people settings"],
          five_s_audit: ["5S audit started", "Open 5S audit"],
          five_s_audit_answer: ["5S answer saved", "Open 5S audit"],
          five_s_audit_finding: ["5S finding recorded", "Open 5S audit"],
          five_s_audit_action: ["5S action created", "Open 5S audit"],
          five_s_audit_completed: ["5S audit completed", "Open 5S audit"],
          gemba_walk: ["Gemba walk started", "Open Gemba walk"],
          gemba_walk_answer: ["Gemba answer saved", "Open Gemba walk"],
          gemba_walk_observation: [
            "Gemba observation recorded",
            "Open Gemba walk",
          ],
          gemba_walk_action: ["Gemba action created", "Open Gemba walk"],
          training_participant_removed: [
            "Training participant removed",
            "Open training session",
          ],
          training_participant_added: [
            "Training participant added",
            "Open training session",
          ],
          project_measurement_recorded: [
            "Measurement recorded",
            "Open CI Project",
          ],
          project_metric_added: ["Success measure added", "Open CI Project"],
          project_charter_updated: [
            "Project charter updated",
            "Open CI Project",
          ],
          project_charter_submitted: [
            "Project charter submitted",
            "Open CI Project",
          ],
          project_approved: ["Project approved", "Open CI Project"],
          project_started: ["Project started", "Open CI Project"],
          project_returned_to_draft: [
            "Project returned to draft",
            "Open CI Project",
          ],
          project_held: ["Project put on hold", "Open CI Project"],
          project_resumed: ["Project resumed", "Open CI Project"],
          project_completed: ["Project completed", "Open CI Project"],
          project_cancelled: ["Project cancelled", "Open CI Project"],
          benefit_forecast_submitted: [
            "Benefit forecast submitted",
            "Open Benefit",
          ],
          benefit_realisation_started: [
            "Benefit realisation started",
            "Open Benefit",
          ],
          benefit_marked_realised: ["Benefit marked realised", "Open Benefit"],
          benefit_returned_to_draft: [
            "Benefit returned to draft",
            "Open Benefit",
          ],
          benefit_withdrawn: ["Benefit withdrawn", "Open Benefit"],
          benefit_cancelled: ["Benefit cancelled", "Open Benefit"],
          project_team_member_assigned: [
            "Project team member added",
            "Open CI Project",
          ],
          project_phase_completed: [
            "Project phase completed",
            "Open CI Project",
          ],
          maturity_assessment_started: [
            "Maturity assessment started",
            "Open Maturity assessment",
          ],
          maturity_assessment_answer: [
            "Maturity answer saved",
            "Open Maturity assessment",
          ],
          maturity_assessment_note: [
            "Maturity note saved",
            "Open Maturity assessment",
          ],
          maturity_assessment_action: [
            "Maturity action created",
            "Open Maturity assessment",
          ],
          maturity_self_assessment_completed: [
            "Self-assessment completed",
            "Open Maturity assessment",
          ],
          maturity_assessment_submitted: [
            "Maturity assessment submitted",
            "Open Maturity assessment",
          ],
          gemba_walk_completed: ["Gemba walk completed", "Open Gemba walk"],
          maturity_assessment: [
            "Maturity assessment started",
            "Open Maturity assessment",
          ],
          maturity_framework: [
            "Maturity framework published",
            "Open Maturity framework",
          ],
          skills_bundle: [
            "Skills starter draft saved",
            "Open Skills setup draft",
          ],
          training_bundle: [
            "Training starter published",
            "Open Training setup draft",
          ],
        } as const;
        const [statusTitle, linkLabel] = recordStatus[result.recordType];
        const reviewStatus = result.suggestionReviewed
          ? (
              {
                claimed: ["Suggestion claimed", "Claimed"],
                review_started: ["Suggestion review started", "Review started"],
                approved: ["Suggestion approved", "Approved"],
                declined: ["Suggestion declined", "Declined"],
                parked: ["Suggestion parked", "Parked"],
                more_information_requested: [
                  "More information requested",
                  "Requested",
                ],
              } as const
            )[result.suggestionReviewed]
          : undefined;
        const title = result.suggestionImplemented
          ? "Suggestion implemented"
          : reviewStatus
            ? reviewStatus[0]
            : result.scheduleUpdated
              ? "Schedule " + result.scheduleUpdated
              : result.recordType === "people_invitation" && result.warning
                ? "Invitation created"
                : result.recordType === "unit" && result.unitUpdated
                  ? "Site structure updated"
                  : result.recordType === "action" && result.actionUpdated
                    ? result.multipleActions
                      ? "Actions updated"
                      : "Action updated"
                    : statusTitle;
        const safeCompletionText = (v: string | null | undefined) =>
          v
            ?.replace(
              /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi,
              "[redacted]",
            )
            .trim();
        const completionSummaryRaw = safeCompletionText(
          result.completionSummary,
        );
        const completionSummary =
          completionSummaryRaw?.toLowerCase() === "null"
            ? null
            : completionSummaryRaw;
        const description =
          result.recordType === "maturity_self_assessment_completed"
            ? [result.label, result.completionSummary, result.warning]
                .map(safeCompletionText)
                .filter((v) => v && !/^(null|undefined)$/i.test(v))
                .join("\n")
            : result.recordType === "gemba_walk_completed" ||
                result.recordType === "five_s_audit_completed"
              ? [
                  safeCompletionText(result.label),
                  result.recordType === "gemba_walk_completed" &&
                  completionSummary
                    ? "Summary: " + completionSummary
                    : null,
                  safeCompletionText(result.warning),
                ]
                  .filter(Boolean)
                  .join("\n")
              : result.recordType === "unit" ||
                  result.recordType ===
                    "problem_solving_hypothesis_test_completed" ||
                  result.recordType === "problem_solving_stage_move" ||
                  result.recordType === "problem_solving_case_activation" ||
                  result.actionUpdated
                ? [result.label, result.warning].filter(Boolean).join(". ")
                : result.warning;
        updateProposal((proposal) => [
          {
            ...proposal,
            settled:
              result.recordType === "maturity_assessment_submitted"
                ? "Submitted"
                : result.recordType === "maturity_assessment_answer" ||
                    result.recordType === "maturity_assessment_note"
                  ? "Saved"
                  : result.recordType ===
                        "maturity_self_assessment_completed" ||
                      result.recordType === "gemba_walk_completed"
                    ? "Completed"
                    : result.recordType === "problem_solving_case_close"
                      ? "Closed"
                      : result.recordType ===
                          "problem_solving_lessons_learned_create"
                        ? "Recorded"
                        : result.recordType ===
                              "problem_solving_problem_statement_update" ||
                            result.recordType ===
                              "problem_solving_target_condition_update" ||
                            result.recordType ===
                              "problem_solving_sustain_plan_upsert" ||
                            result.recordType ===
                              "problem_solving_cause_verify" ||
                            result.recordType ===
                              "problem_solving_cause_reject" ||
                            result.recordType ===
                              "problem_solving_current_condition_verify" ||
                            result.recordType ===
                              "problem_solving_countermeasure_select" ||
                            result.recordType ===
                              "problem_solving_countermeasure_reject" ||
                            result.recordType ===
                              "problem_solving_countermeasure_cause_links"
                          ? "Updated"
                          : result.recordType ===
                              "problem_solving_hypothesis_test_cancelled"
                            ? "Cancelled"
                            : result.recordType ===
                                "problem_solving_hypothesis_test_completed"
                              ? "Completed"
                              : result.recordType ===
                                  "problem_solving_stage_move"
                                ? "Updated"
                                : result.recordType ===
                                    "problem_solving_case_activation"
                                  ? "Activated"
                                  : result.suggestionImplemented
                                    ? "Implemented"
                                    : reviewStatus
                                      ? reviewStatus[1]
                                      : result.scheduleUpdated
                                        ? (
                                            {
                                              updated: "Updated",
                                              deactivated: "Deactivated",
                                              reactivated: "Reactivated",
                                            } as const
                                          )[result.scheduleUpdated]
                                        : (result.recordType === "unit" &&
                                              result.unitUpdated) ||
                                            result.actionUpdated
                                          ? "Updated"
                                          : "Created",
          },
          {
            id: `${card.id}-created`,
            kind: "status",
            title,
            ...(description ? { description } : {}),
            link: {
              label:
                result.recordType === "action" &&
                result.actionUpdated &&
                result.multipleActions
                  ? "Open actions"
                  : linkLabel,
              href: result.href,
            },
          },
        ]);
      } finally {
        if (generation.current === current) {
          pending.current = false;
          setSending(false);
        }
      }
      return;
    }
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
    // Generic draft approval and every decline are review choices only.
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
              <span
                data-testid="leanai-workspace-scope"
                className="inline-flex items-center gap-1"
              >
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
            aria-label="Web search"
            aria-pressed={webAllowed && webSearchRequested}
            aria-describedby={webAllowed ? undefined : "leanai-web-disabled"}
            disabled={!webAllowed || sending || !!scopeRefresh}
            onClick={() => setWebSearchRequested((value) => !value)}
          >
            <Globe className="size-4" aria-hidden /> Web search:{" "}
            {webAllowed && webSearchRequested ? "On" : "Off"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={sending || !!scopeRefresh}
            onClick={newConversation}
          >
            <Plus className="size-4" aria-hidden /> New conversation
          </Button>
        </div>
        {!webAllowed && (
          <p
            id="leanai-web-disabled"
            className="w-full text-xs text-muted-foreground"
          >
            Public web research is disabled for this organisation. An
            organisation administrator can enable it in LeanAI Settings.
          </p>
        )}
      </header>

      <div
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain bg-muted/15"
        aria-label="Workspace conversation"
      >
        <div className="mx-auto w-full max-w-[48rem] px-4 py-6 sm:px-7 sm:py-9">
          {restoredHistory && (
            <p className="mb-5 rounded-xl border border-border/70 bg-card p-3 text-xs leading-relaxed text-muted-foreground">
              Earlier conversation restored. Question and proposal cards from
              before the reload are not shown again. Ask LeanAI again to review
              or approve a change.
            </p>
          )}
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
                card={siteSetupStatusCard(siteSetupReadiness)}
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
                      {entry.attachmentSummary && (
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {entry.attachmentSummary}
                        </span>
                      )}
                    </p>
                  ) : (
                    <div className="space-y-3">
                      <p className="flex items-center gap-2 text-xs font-semibold text-primary-text">
                        <Sparkles className="size-4" aria-hidden /> LeanAI
                        {entry.usedWebSearch && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-muted-foreground">
                            <Globe className="size-3" aria-hidden /> Web
                          </span>
                        )}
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
                                  loading:
                                    sending ||
                                    !!error ||
                                    (card.kind === "proposal"
                                      ? !conversationAvailable
                                      : !canSend),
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
        onPaste={(event) => {
          if (
            !canSend ||
            sending ||
            preparingFiles ||
            error ||
            event.clipboardData.getData("text/plain")
          )
            return;
          const images = Array.from(event.clipboardData.files).filter((file) =>
            file.type.startsWith("image/"),
          );
          if (images.length) {
            event.preventDefault();
            void addFiles(images);
          }
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files"))
            event.preventDefault();
        }}
        onDrop={(event) => {
          const dropped = Array.from(event.dataTransfer.files);
          if (dropped.length) {
            event.preventDefault();
            void addFiles(dropped);
          }
        }}
      >
        <div className="mx-auto w-full max-w-[44.5rem]">
          {scopeRefresh && (
            <p className="mb-2 text-sm text-muted-foreground" role="status">
              {scopeRefresh}
            </p>
          )}
          {!scopeRefresh && !view.conversationAvailable && (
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
          {rejectedTurnMessage &&
            !(
              capReached && rejectedTurnMessage === LEANAI_COST_CAP_MESSAGE
            ) && (
              <p role="alert" className="mb-2 text-sm text-muted-foreground">
                {rejectedTurnMessage}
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
                  setDraft(error.turn.text ? error.turn.visibleText : "");
                  if (error.turn.files?.length) setFiles([...error.turn.files]);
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
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            data-testid="leanai-workspace-attachments"
            accept={WORKSPACE_ATTACHMENT_ACCEPT}
            disabled={!canSend || sending || preparingFiles || !!error}
            onChange={(event) => {
              const selected = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              void addFiles(selected);
            }}
          />
          {files.length > 0 && (
            <ul
              aria-label="Attached files"
              className="mb-2 flex flex-wrap gap-2"
            >
              {files.map((file, index) => {
                const metadata = workspaceFileMetadata(file);
                return (
                  <li
                    key={index}
                    className="inline-flex max-w-full min-w-0 items-center gap-2 rounded-full border border-border px-3 py-1 text-xs"
                  >
                    <span className="truncate">
                      {attachmentSummary([metadata]).slice(
                        "[Attached: ".length,
                        -1,
                      )}
                    </span>
                    <button
                      type="button"
                      className="shrink-0 rounded-full p-1 hover:bg-muted focus-visible:outline-2"
                      aria-label={`Remove ${metadata.name}`}
                      disabled={
                        !canSend || sending || preparingFiles || !!error
                      }
                      onClick={() => {
                        setFiles((current) =>
                          current.filter((_, position) => position !== index),
                        );
                        setFileError(null);
                      }}
                    >
                      <X className="size-3.5" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {fileError && (
            <p className="mb-2 text-sm text-destructive" role="alert">
              {fileError}
            </p>
          )}
          {preparingFiles && (
            <p className="mb-2 text-sm text-muted-foreground" role="status">
              Preparing attachments…
            </p>
          )}
          {(capReached || usageStatus === "warning") && (
            <p
              className="mb-2 rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground"
              role="status"
              data-testid="leanai-workspace-allowance"
            >
              {capReached
                ? LEANAI_COST_CAP_MESSAGE
                : "Your organisation has used most of its LeanAI allowance for this billing period."}
            </p>
          )}
          <LeanAiComposer
            value={draft}
            allowProjectCompletionText={!tweak && !files.length}
            awaitingProjectOutcome={awaitingProjectOutcome}
            onChange={setDraft}
            disabled={
              !conversationAvailable || Boolean(error) || preparingFiles
            }
            submitDisabled={capReached}
            sending={sending}
            onAttach={() => fileInput.current?.click()}
            allowEmptySubmit={files.length > 0}
            placeholder={
              tweak
                ? "What should LeanAI change?"
                : "Ask LeanAI about your workspace"
            }
            onSubmit={() => {
              const note =
                awaitingCharterValue && !tweak ? draft : draft.trim();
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
              void send(message, undefined, note, undefined, files).catch(
                () => {},
              );
            }}
          />
        </div>
      </div>
    </section>
  );
}
