"use client";

import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  applyProposalEdits,
  editableProposalFields,
  proposalSupportsInlineEdit,
} from "@/lib/problem-solving/proposal-edit";
import {
  formatProposalPreview,
  proposalTypeLabel,
} from "@/lib/problem-solving/proposal-display";
import { cn } from "@/lib/utils";

import type { HypothesisProposalCoverage } from "@/lib/problem-solving/proposal-near-duplicate";

export type AiProposalCardModel = {
  id: string;
  proposal_type: string;
  payload_json: Record<string, unknown>;
  human_explanation: string;
  coveredBy?: HypothesisProposalCoverage | null;
  stale?: boolean;
  staleReason?: "analysis_changed" | "near_duplicate" | null;
  staleMessage?: string | null;
};

type AiProposalCardProps = {
  proposal: AiProposalCardModel;
  busy?: boolean;
  variant?: "card" | "inline";
  onAccept: (proposal: AiProposalCardModel) => void | Promise<void>;
  onReject: (proposalId: string) => void | Promise<void>;
  /**
   * Optional override for Edit. By default Edit opens an inline editor on the
   * card and "Save and accept" accepts the edited payload.
   */
  onEdit?: (proposal: AiProposalCardModel) => void | Promise<void>;
};

export function AiProposalCard({
  proposal,
  busy,
  variant = "card",
  onAccept,
  onReject,
  onEdit,
}: AiProposalCardProps) {
  const coveredBy = proposal.coveredBy;
  const includesFirstTest =
    proposal.proposal_type === "hypothesis" &&
    Boolean(proposal.payload_json.first_test);
  const label = includesFirstTest
    ? "Hypothesis and first test"
    : proposalTypeLabel(proposal.proposal_type);
  const preview = formatProposalPreview(
    proposal.proposal_type,
    proposal.payload_json,
    proposal.human_explanation,
  );
  const idPrefix = useId();
  const canInlineEdit =
    !onEdit && proposalSupportsInlineEdit(proposal.proposal_type);
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [editError, setEditError] = useState<string | null>(null);
  const fields = editing
    ? editableProposalFields(proposal.proposal_type, proposal.payload_json)
    : [];

  function startEditing() {
    const initial: Record<string, string> = {};
    for (const field of editableProposalFields(
      proposal.proposal_type,
      proposal.payload_json,
    )) {
      initial[field.path] = field.value;
    }
    setValues(initial);
    setEditError(null);
    setEditing(true);
  }

  async function saveAndAccept() {
    if (coveredBy) return;
    const result = applyProposalEdits(
      proposal.proposal_type,
      proposal.payload_json,
      values,
    );
    if (!result.ok) {
      setEditError(result.error);
      return;
    }
    setEditError(null);
    await onAccept({ ...proposal, payload_json: result.payload });
  }

  const editor = editing ? (
    <form
      className="flex min-w-0 flex-col gap-3"
      data-testid="ai-proposal-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void saveAndAccept();
      }}
    >
      {fields.map((field) => {
        const inputId = `${idPrefix}-${field.path}`;
        const common = {
          id: inputId,
          name: field.path,
          value: values[field.path] ?? "",
          disabled: busy,
          "data-testid": `ai-proposal-edit-${field.path}`,
        };
        return (
          <div key={field.path} className="flex min-w-0 flex-col gap-1">
            <label
              htmlFor={inputId}
              className="text-xs font-medium text-muted-foreground"
            >
              {field.label}
              {field.required ? "" : " (optional)"}
            </label>
            {field.options ? (
              <Select
                {...common}
                onChange={(event) =>
                  setValues((prev) => ({
                    ...prev,
                    [field.path]: event.target.value,
                  }))
                }
              >
                {field.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            ) : field.multiline ? (
              <Textarea
                {...common}
                rows={2}
                className="min-h-16"
                onChange={(event) =>
                  setValues((prev) => ({
                    ...prev,
                    [field.path]: event.target.value,
                  }))
                }
              />
            ) : (
              <Input
                {...common}
                onChange={(event) =>
                  setValues((prev) => ({
                    ...prev,
                    [field.path]: event.target.value,
                  }))
                }
              />
            )}
          </div>
        );
      })}
      {editError ? (
        <p className="text-xs text-destructive" role="alert">
          {editError}
        </p>
      ) : null}
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          data-testid="ai-proposal-save-accept"
          disabled={busy}
          onClick={() => void saveAndAccept()}
        >
          Save and accept
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setEditing(false);
            setEditError(null);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  ) : null;

  const body = (
    <>
      {coveredBy ? (
        <p
          className="text-sm text-muted-foreground"
          data-testid="ai-proposal-covered"
        >
          Already covered by:{" "}
          {coveredBy.id ? (
            <a
              className="text-primary underline underline-offset-4"
              href={`#${coveredBy.kind}-${coveredBy.id}`}
            >
              {coveredBy.text}
            </a>
          ) : (
            coveredBy.text
          )}
        </p>
      ) : null}
      {proposal.stale && proposal.staleMessage ? (
        <p
          className="text-xs text-amber-900 dark:text-amber-200"
          data-testid="ai-proposal-stale"
        >
          {proposal.staleMessage}
        </p>
      ) : null}
      {editing && !coveredBy ? (
        editor
      ) : (
        <>
          <p className="min-w-0 text-sm leading-relaxed break-words whitespace-pre-line text-foreground">
            {preview}
          </p>
          {(includesFirstTest ||
            proposal.proposal_type === "hypothesis_test") &&
          proposal.human_explanation.trim() ? (
            <p className="text-xs text-muted-foreground">
              {proposal.human_explanation}
            </p>
          ) : null}
          <div className="flex min-w-0 flex-wrap gap-2">
            {!coveredBy ? (
              <Button
                size="sm"
                data-testid="ai-proposal-accept"
                disabled={busy}
                onClick={() => onAccept(proposal)}
              >
                Accept
              </Button>
            ) : null}
            {!coveredBy && (onEdit || canInlineEdit) ? (
              <Button
                size="sm"
                variant="outline"
                data-testid="ai-proposal-edit"
                disabled={busy}
                onClick={() => (onEdit ? onEdit(proposal) : startEditing())}
              >
                Edit
              </Button>
            ) : null}
            <Button
              size="sm"
              variant={onEdit || canInlineEdit ? "ghost" : "outline"}
              data-testid="ai-proposal-reject"
              disabled={busy}
              onClick={() => onReject(proposal.id)}
            >
              Reject
            </Button>
          </div>
        </>
      )}
    </>
  );

  if (variant === "inline") {
    return (
      <article
        id={`ai-proposal-${proposal.id}`}
        data-testid="ai-proposal-card"
        className={cn(
          "max-w-full min-w-0 rounded-xl border-2 border-dashed border-primary/45 bg-primary/5 p-5 shadow-sm",
        )}
      >
        <p className="text-xs font-semibold tracking-wide text-primary uppercase">
          Lean AI proposal · {label}
        </p>
        <div className="mt-3 flex flex-col gap-3">{body}</div>
      </article>
    );
  }

  return (
    <Card
      id={`ai-proposal-${proposal.id}`}
      data-testid="ai-proposal-card"
      className="max-w-full min-w-0"
    >
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">{label}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">{body}</CardContent>
    </Card>
  );
}
