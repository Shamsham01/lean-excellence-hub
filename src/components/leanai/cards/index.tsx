"use client";

import { PROJECT_COMPLETION_TEXT_LIMIT } from "@/modules/leanai-context/assistant/project-completion-text";

import { useId, useRef, useState, type ReactNode } from "react";

import {
  decisionApprovalLabel,
  isCaseSustainLongAnswer,
} from "../leanai-workspace-cards";
import { LEANAI_COMPOSER_MAX_LENGTH } from "../leanai-composer";
import styles from "./adaptive-cards.module.css";

import type {
  LeanAiActionHandler,
  LeanAiAdaptiveCard,
  LeanAiCardAction,
  LeanAiChoice,
  LeanAiChoiceAction,
  LeanAiProposal,
  LeanAiProposalAction,
  LeanAiQuestions,
  LeanAiQuestionsAction,
  LeanAiStatus,
} from "./types";

export type { LeanAiAdaptiveCard, LeanAiCardAction } from "./types";

const control =
  "min-h-10 rounded-lg border border-border px-3 py-2 text-sm font-medium transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 motion-reduce:transition-none";
const primary = `${control} border-primary bg-primary text-primary-foreground hover:bg-primary/90`;

function Frame({
  title,
  children,
  busy,
}: {
  title: string;
  children: ReactNode;
  busy?: boolean;
}) {
  const heading = useId();
  return (
    <section
      aria-labelledby={heading}
      aria-busy={busy}
      className={`${styles.frame} min-w-0 space-y-3 rounded-xl border border-border bg-card p-4 text-card-foreground`}
    >
      <h3
        id={heading}
        className="text-sm leading-relaxed font-semibold break-words"
      >
        {title}
      </h3>
      {children}
    </section>
  );
}

function useAction<Action extends LeanAiCardAction>(
  card: { loading?: boolean; settled?: string },
  onAction: LeanAiActionHandler<Action>,
) {
  const active = useRef(false);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [submitted, setSubmitted] = useState<Action["type"] | null>(null);
  const busy = working;
  const disabled = Boolean(card.loading || busy || submitted || card.settled);
  function submit(action: Action) {
    if (active.current || disabled) return;
    active.current = true;
    setWorking(true);
    setFailed(false);
    // The ref is set before invoking the callback, including synchronously
    // resolved handlers, so two events cannot submit the same decision.
    void (async () => {
      try {
        await onAction(action);
        if (action.type === "request-tweak") active.current = false;
        else setSubmitted(action.type);
      } catch {
        active.current = false;
        setFailed(true);
      } finally {
        setWorking(false);
      }
    })();
  }
  return { busy, disabled, failed, submitted, submit };
}

function ActionFeedback({ busy, failed }: { busy: boolean; failed: boolean }) {
  return (
    <>
      {busy && (
        <p role="status" className="text-sm text-muted-foreground">
          Working…
        </p>
      )}
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          That action didn’t complete. Try again.
        </p>
      )}
    </>
  );
}

export function LeanAiChoiceCard({
  card,
  onAction,
}: {
  card: LeanAiChoice;
  onAction: LeanAiActionHandler<LeanAiChoiceAction>;
}) {
  const state = useAction(card, onAction);
  const input = useId();
  const [custom, setCustom] = useState("");
  return (
    <Frame title={card.prompt} busy={state.busy}>
      {card.settled || state.submitted ? (
        <p role="status" className={`${styles.settled} text-sm`}>
          {card.settled ||
            (state.submitted === "skip" ? "Skipped" : "Answered")}
        </p>
      ) : (
        <>
          <ul className="grid list-none gap-2 sm:grid-cols-2">
            {card.options.slice(0, 6).map((option) => (
              <li key={option.id} className="min-w-0">
                <button
                  className={`${control} w-full text-left ${option.recommended ? "border-primary" : ""}`}
                  type="button"
                  disabled={state.disabled}
                  onClick={() =>
                    state.submit({ type: "choose", optionId: option.id })
                  }
                >
                  <span className="block break-words">{option.label}</span>{" "}
                  {option.recommended && (
                    <span className="block text-xs text-muted-foreground">
                      Recommended
                    </span>
                  )}
                  {option.description && (
                    <span className="block text-xs break-words text-muted-foreground">
                      {option.description}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {card.allowCustom && (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (custom.trim())
                  state.submit({ type: "custom", text: custom.trim() });
              }}
            >
              <div className="min-w-36 flex-1">
                <label htmlFor={input} className="mb-1 block text-sm">
                  Your answer
                </label>
                <input
                  id={input}
                  maxLength={500}
                  value={custom}
                  disabled={state.disabled}
                  className="min-h-10 w-full rounded-lg border border-border bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
                  onChange={(event) => setCustom(event.target.value)}
                />
              </div>
              <button
                className={primary}
                type="submit"
                disabled={state.disabled || !custom.trim()}
              >
                Submit answer
              </button>
            </form>
          )}
          {card.allowSkip && (
            <button
              className={control}
              type="button"
              disabled={state.disabled}
              onClick={() => state.submit({ type: "skip" })}
            >
              Skip
            </button>
          )}
        </>
      )}
      <ActionFeedback busy={state.busy} failed={state.failed} />
    </Frame>
  );
}

export function LeanAiQuestionCard({
  card,
  onAction,
}: {
  card: LeanAiQuestions;
  onAction: LeanAiActionHandler<LeanAiQuestionsAction>;
}) {
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<LeanAiQuestionsAction["answers"]>([]);
  const state = useAction(card, onAction);
  const inputId = useId();
  const heading = useRef<HTMLParagraphElement>(null);
  const current = card.questions[index];
  if (!current) return null;
  const last = index === card.questions.length - 1;
  const disabled = state.disabled;
  const answer = answers[index];
  // New case fields can use the remaining text-turn capacity. Older cards
  // retain their existing input limits.
  const completionAnswer =
    current.field_key === "project_outcome_summary" ||
    current.field_key === "project_charter_value";
  const longAnswer =
    completionAnswer || isCaseSustainLongAnswer(current.field_key);
  const answerMax = completionAnswer
    ? PROJECT_COMPLETION_TEXT_LIMIT + 1
    : longAnswer
      ? Math.max(
          1,
          Math.floor(
            (LEANAI_COMPOSER_MAX_LENGTH - 15) / card.questions.length,
          ) - 170,
        )
      : 500;

  function select(next: LeanAiQuestionsAction["answers"][number]) {
    const selected = answers.slice();
    selected[index] = next;
    setAnswers(selected);
    if (
      card.questions.length === 1 &&
      next.optionIndex !== undefined &&
      !current?.allow_custom
    ) {
      state.submit({ type: "answer-questions", answers: selected });
    }
  }

  function move(next: number) {
    setIndex(next);
    requestAnimationFrame(() => heading.current?.focus());
  }

  return (
    <Frame title={current.prompt} busy={state.busy}>
      {state.submitted || card.settled ? (
        <p role="status" className={styles.settled}>
          Answered
        </p>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (disabled || !answer?.text.trim()) return;
            if (last) state.submit({ type: "answer-questions", answers });
            else move(index + 1);
          }}
        >
          <p
            ref={heading}
            tabIndex={-1}
            className="text-xs text-muted-foreground"
            aria-label={`Step ${index + 1} of ${card.questions.length}. ${current.prompt}`}
          >
            Step {index + 1} of {card.questions.length}
          </p>
          <div className="flex flex-wrap gap-2">
            {current.options.map((option, optionIndex) => (
              <button
                key={optionIndex}
                type="button"
                aria-pressed={answer?.optionIndex === optionIndex}
                disabled={disabled}
                className={
                  answer?.optionIndex === optionIndex ? primary : control
                }
                onClick={() => select({ text: option.label, optionIndex })}
              >
                {option.label}
              </button>
            ))}
          </div>
          {current.allow_custom && (
            <div className="grid gap-1">
              <label htmlFor={inputId} className="text-sm">
                Your answer
              </label>
              {longAnswer ||
              [
                "problem_or_opportunity",
                "proposed_idea",
                "expected_benefit_summary",
                "action_description",
              ].includes(current.field_key ?? "") ? (
                <textarea
                  id={inputId}
                  rows={3}
                  maxLength={answerMax}
                  className="rounded-lg border border-border bg-background p-2 text-sm"
                  disabled={disabled}
                  value={
                    answer?.optionIndex === undefined
                      ? (answer?.text ?? "")
                      : ""
                  }
                  onChange={(event) => select({ text: event.target.value })}
                />
              ) : (
                <input
                  id={inputId}
                  maxLength={500}
                  className="rounded-lg border border-border bg-background p-2 text-sm"
                  disabled={disabled}
                  value={
                    answer?.optionIndex === undefined
                      ? (answer?.text ?? "")
                      : ""
                  }
                  onChange={(event) => select({ text: event.target.value })}
                />
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {index > 0 && (
              <button
                type="button"
                className={control}
                disabled={disabled}
                onClick={() => move(index - 1)}
              >
                Back
              </button>
            )}
            <button
              type="submit"
              className={primary}
              disabled={disabled || !answer?.text.trim()}
            >
              {last ? "Send answers" : "Next"}
            </button>
          </div>
        </form>
      )}
      <ActionFeedback busy={state.busy} failed={state.failed} />
    </Frame>
  );
}

export function LeanAiProposalCard({
  card,
  onAction,
}: {
  card: LeanAiProposal;
  onAction: LeanAiActionHandler<LeanAiProposalAction>;
}) {
  const state = useAction(card, onAction);
  return (
    <Frame title={card.title} busy={state.busy}>
      <p className="text-sm break-words text-muted-foreground">
        Target: {card.target}
      </p>
      {card.rows.length > 0 && (
        <dl className="divide-y divide-border rounded-lg border border-border text-sm">
          {card.rows.map((row, index) => (
            <div
              key={index}
              className="grid gap-1 p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
            >
              <dt className="font-medium break-words">{row.label}</dt>
              <dd className="break-words">
                {row.value}
                {row.before !== undefined && (
                  <span className="block text-muted-foreground">
                    Before: {row.before}
                  </span>
                )}
                {row.after !== undefined && (
                  <span className="block">After: {row.after}</span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {card.why && (
        <p
          className={
            card.approval && decisionApprovalLabel(card.approval.proposal.type)
              ? "rounded-md border border-amber-500 p-3 text-sm font-medium break-words"
              : "text-sm break-words"
          }
        >
          <strong>
            {card.approval && decisionApprovalLabel(card.approval.proposal.type)
              ? "Review carefully:"
              : "Why:"}
          </strong>{" "}
          {card.why}
        </p>
      )}
      {card.note && (
        <p
          className={
            card.approval?.proposal.type.startsWith("maturity.")
              ? "rounded border border-amber-500 p-3 text-sm font-semibold break-words"
              : "text-sm break-words text-muted-foreground"
          }
        >
          {card.note}
        </p>
      )}
      {card.settled || state.submitted ? (
        <p role="status" className={`${styles.settled} text-sm`}>
          {card.settled ||
            (state.submitted === "approve" ? "Approved" : "Declined")}
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button
            className={primary}
            type="button"
            disabled={state.disabled}
            onClick={() => state.submit({ type: "approve" })}
          >
            {card.approval
              ? (decisionApprovalLabel(card.approval.proposal.type) ??
                (card.approval.proposal.type === "schedule.create"
                  ? "Approve & Schedule"
                  : card.approval.proposal.type ===
                      "problem_solving.cancel_hypothesis_test"
                    ? "Approve & Cancel Test"
                    : card.approval.proposal.type ===
                          "problem_solving.complete_hypothesis_test" ||
                        card.approval.proposal.type ===
                          "problem_solving.move_stage" ||
                        card.approval.proposal.type === "unit.update" ||
                        card.approval.proposal.type === "action.update" ||
                        card.approval.proposal.type === "schedule.update" ||
                        card.approval.proposal.type === "suggestion.review" ||
                        card.approval.proposal.type ===
                          "suggestion.implement" ||
                        card.approval.proposal.type ===
                          "problem_solving.activate_case"
                      ? "Approve & Update"
                      : "Approve & Create"))
              : "Approve"}
          </button>
          <button
            className={control}
            type="button"
            disabled={state.disabled}
            onClick={() => state.submit({ type: "request-tweak" })}
          >
            Request tweak
          </button>
          <button
            className={control}
            type="button"
            disabled={state.disabled}
            onClick={() => state.submit({ type: "decline" })}
          >
            Decline
          </button>
        </div>
      )}
      {card.error && (
        <p role="alert" className="text-sm text-destructive">
          {card.error}
          {(card.shopfloorHref === "/platform/5s" ||
            card.shopfloorHref === "/platform/gemba") && (
            <>
              {" "}
              <a
                className="underline underline-offset-2"
                href={card.shopfloorHref}
              >
                {card.shopfloorHref === "/platform/5s"
                  ? "Open 5S audits"
                  : "Open Gemba walks"}
              </a>
            </>
          )}
          {card.suggestionReviewHref === "/platform/suggestions/review" && (
            <>
              {" "}
              <a
                className="underline underline-offset-2"
                href={card.suggestionReviewHref}
              >
                Open Suggestion review
              </a>
            </>
          )}
          {card.scheduleHref === "/platform/schedule" && (
            <>
              {" "}
              <a
                className="underline underline-offset-2"
                href={card.scheduleHref}
              >
                Open Schedule
              </a>
            </>
          )}
          {card.assessmentHref === "/platform/maturity/assessments" && (
            <>
              {" "}
              <a
                className="underline underline-offset-2"
                href={card.assessmentHref}
              >
                Open Maturity assessments
              </a>
            </>
          )}
        </p>
      )}
      <ActionFeedback busy={state.busy} failed={state.failed && !card.error} />
    </Frame>
  );
}

export function LeanAiStatusCard({ card }: { card: LeanAiStatus }) {
  const href = card.link?.href;
  // Only app-relative links are supported; never invoke model-supplied protocols.
  const localOrigin = "https://leanai.local";
  const safeLink =
    href?.startsWith("/") &&
    !href.startsWith("//") &&
    !href.includes("\\") &&
    !/\s/u.test(href) &&
    URL.canParse(href, localOrigin) &&
    new URL(href, localOrigin).origin === localOrigin;
  return (
    <Frame title={card.title}>
      {card.description && (
        <p className="text-sm break-words text-muted-foreground">
          {card.description}
        </p>
      )}
      {card.metrics?.length ? (
        <dl className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          {card.metrics.map((metric, index) => (
            <div key={index}>
              <dt className="text-muted-foreground">{metric.label}</dt>
              <dd className="font-semibold">{metric.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {safeLink && (
        <a
          className="text-sm text-primary underline underline-offset-4"
          href={href}
        >
          {card.link?.label}
        </a>
      )}
    </Frame>
  );
}

export function LeanAiCardRenderer({
  card,
  onAction,
}: {
  card: LeanAiAdaptiveCard;
  onAction: LeanAiActionHandler<LeanAiCardAction>;
}) {
  switch (card.kind) {
    case "choice":
      return <LeanAiChoiceCard key={card.id} card={card} onAction={onAction} />;
    case "questions":
      return (
        <LeanAiQuestionCard key={card.id} card={card} onAction={onAction} />
      );
    case "proposal":
      return (
        <LeanAiProposalCard key={card.id} card={card} onAction={onAction} />
      );
    case "status":
      return <LeanAiStatusCard key={card.id} card={card} />;
    default:
      return null;
  }
}
