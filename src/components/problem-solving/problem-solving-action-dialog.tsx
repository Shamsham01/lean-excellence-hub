"use client";

import { useEffect, useRef, useState } from "react";

import { createProblemSolvingAction } from "@/app/(platform)/platform/problem-solving/actions";
import { loadActionCreateContext } from "@/app/(platform)/platform/actions/actions";
import { linkActionToCiProject } from "@/app/(platform)/platform/projects/linking-actions";
import { ActionProjectPicker } from "@/components/actions/action-project-picker";
import type { ProjectPickerOptions } from "@/lib/projects/load-project-picker-options";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ResponsiveFormDialog } from "@/components/ui/responsive-form-dialog";
import { Textarea } from "@/components/ui/textarea";

type ProblemSolvingActionDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  caseId: string;
  siteUnitId?: string | null;
  contextRole: "containment" | "countermeasure";
  containmentId?: string | null;
  countermeasureId?: string | null;
  defaultTitle?: string;
  defaultMembershipId?: string | null;
  onCreated?: (action: {
    id: string;
    title: string;
    expected_result: string | null;
  }) => void;
};

export function ProblemSolvingActionDialog({
  open,
  onOpenChange,
  caseId,
  siteUnitId = null,
  contextRole,
  containmentId,
  countermeasureId,
  defaultTitle = "",
  defaultMembershipId,
  onCreated,
}: ProblemSolvingActionDialogProps) {
  const [title, setTitle] = useState(defaultTitle);
  const [description, setDescription] = useState("");
  const [expectedResult, setExpectedResult] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [projectPicker, setProjectPicker] = useState<ProjectPickerOptions>();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [createdActionId, setCreatedActionId] = useState<string | null>(null);
  const [assigneeId, setAssigneeId] = useState(defaultMembershipId ?? "");
  // The assignee the dialog prefilled (default or sole-person auto-select).
  const [baselineAssigneeId, setBaselineAssigneeId] = useState(
    defaultMembershipId ?? "",
  );
  const [assignablePeople, setAssignablePeople] = useState<
    Array<{ membership_id: string; display_name: string }>
  >([]);
  const formRef = useRef<HTMLFormElement>(null);
  const submitting = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void loadActionCreateContext({ siteUnitId }).then((ctx) => {
      if (cancelled) return;
      setProjectPicker(ctx.projectPicker);
      setAssignablePeople(
        ctx.assignablePeople.map((person) => ({
          membership_id: person.membership_id,
          display_name: person.display_name,
        })),
      );
      const solePerson = ctx.assignablePeople[0];
      if (
        !defaultMembershipId &&
        ctx.assignablePeople.length === 1 &&
        solePerson
      ) {
        setAssigneeId(solePerson.membership_id);
        setBaselineAssigneeId(solePerson.membership_id);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, defaultMembershipId, siteUnitId]);

  function resetDraft() {
    setTitle(defaultTitle);
    setAssigneeId(defaultMembershipId ?? "");
    setBaselineAssigneeId(defaultMembershipId ?? "");
    setDueAt("");
    setProjectId(null);
    setCreatedActionId(null);
    setDescription("");
    setExpectedResult("");
    setError(null);
  }

  function handleDialogOpenChange(next: boolean) {
    if (submitting.current) return;
    if (next) resetDraft();
    onOpenChange(next);
  }

  // Prefilled defaults (title, assignee) are not user edits, so the discard
  // guard only engages once the user changes something or an action exists.
  // Changing a prefilled field (including clearing it) counts as an edit.
  const prefillEdited =
    title.trim() !== defaultTitle.trim() || assigneeId !== baselineAssigneeId;
  const guardDraftFieldNames = [
    "description",
    "expected_result",
    "due_at",
    "project_id",
    "created_action_id",
    "prefill_edited",
  ];

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!open || submitting.current || loading) return;
    const trimmedTitle = title.trim();
    const trimmedExpectedResult = expectedResult.trim();
    if (!trimmedTitle) {
      setError("Title is required.");
      return;
    }
    if (!dueAt.trim()) {
      setError("Due date is required.");
      return;
    }
    submitting.current = true;
    setLoading(true);
    setError(null);
    try {
      let actionId = createdActionId;
      if (!actionId) {
        const resolvedAssignee = assigneeId || defaultMembershipId || "";
        const result = await createProblemSolvingAction({
          caseId,
          title: trimmedTitle,
          contextRole,
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(trimmedExpectedResult
            ? { expectedResult: trimmedExpectedResult }
            : {}),
          ...(containmentId ? { containmentId } : {}),
          ...(countermeasureId ? { countermeasureId } : {}),
          dueAt: new Date(`${dueAt}T12:00:00`).toISOString(),
          ...(resolvedAssignee
            ? { assigneeMembershipId: resolvedAssignee }
            : {}),
        });
        if (result.error || !result.id) {
          setError(result.error ?? "The action could not be created.");
          return;
        }
        actionId = result.id;
        setCreatedActionId(actionId);
      }

      if (projectId) {
        const link = await linkActionToCiProject(actionId, projectId);
        if (link.error) {
          setError(
            `Action created. ${link.error} Choose a project or clear the selection, then submit again.`,
          );
          return;
        }
      }
      onCreated?.({
        id: actionId,
        title: trimmedTitle,
        expected_result: trimmedExpectedResult || null,
      });
    } catch {
      setError("The action setup could not finish. Try again.");
      return;
    } finally {
      submitting.current = false;
      setLoading(false);
    }
    handleDialogOpenChange(false);
  }

  return (
    <ResponsiveFormDialog
      open={open}
      onOpenChange={handleDialogOpenChange}
      title="Create action"
      description={
        contextRole === "countermeasure"
          ? "Assign an owner and due date for this countermeasure."
          : "Assign an owner and due date for this containment."
      }
      testId="pps-action-create-dialog"
      enableGuard
      guardPending={loading}
      guardFormRef={formRef}
      guardDraftFieldNames={guardDraftFieldNames}
      onGuardReset={resetDraft}
      guardDiscardTestId="pps-action-create-discard-confirm"
    >
      <form
        ref={formRef}
        className="flex min-w-0 flex-col gap-4"
        onSubmit={handleSubmit}
        data-testid="pps-action-create-form"
      >
        <input type="hidden" name="project_id" value={projectId ?? ""} />
        <input
          type="hidden"
          name="created_action_id"
          value={createdActionId ?? ""}
        />
        <input
          type="hidden"
          name="prefill_edited"
          value={prefillEdited ? "1" : ""}
        />
        <div className="flex flex-col gap-2">
          <Label htmlFor="pps-action-title">Title</Label>
          <Input
            id="pps-action-title"
            name="title"
            placeholder="Action title"
            value={title}
            disabled={loading || Boolean(createdActionId)}
            onChange={(event) => setTitle(event.target.value)}
            data-testid="pps-action-create-title"
            required
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="pps-action-description">Description</Label>
          <Textarea
            id="pps-action-description"
            name="description"
            rows={2}
            value={description}
            disabled={loading || Boolean(createdActionId)}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        {contextRole === "countermeasure" ? (
          <div className="flex flex-col gap-2">
            <Label htmlFor="pps-action-expected">Expected result</Label>
            <Textarea
              id="pps-action-expected"
              name="expected_result"
              rows={2}
              maxLength={2000}
              value={expectedResult}
              disabled={loading || Boolean(createdActionId)}
              onChange={(event) => setExpectedResult(event.target.value)}
              data-testid="pps-action-create-expected"
              placeholder="What should change after this action is done?"
            />
          </div>
        ) : null}
        {projectPicker ? (
          <ActionProjectPicker
            picker={projectPicker}
            value={projectId}
            onChange={setProjectId}
            disabled={loading}
          />
        ) : null}
        <div className="flex flex-col gap-2">
          <Label htmlFor="pps-action-assignee">Assignee</Label>
          <select
            id="pps-action-assignee"
            name="assignee"
            className="border-input min-h-11 rounded-md border bg-background px-3 py-2 text-sm"
            value={assigneeId}
            disabled={loading || Boolean(createdActionId)}
            onChange={(event) => setAssigneeId(event.target.value)}
            data-testid="pps-action-create-assignee"
            required
          >
            <option value="">Select assignee…</option>
            {assignablePeople.map((person) => (
              <option key={person.membership_id} value={person.membership_id}>
                {person.display_name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="pps-action-due">Due date</Label>
          <Input
            id="pps-action-due"
            name="due_at"
            type="date"
            value={dueAt}
            disabled={loading || Boolean(createdActionId)}
            onChange={(event) => setDueAt(event.target.value)}
            data-testid="pps-action-create-due"
            required
          />
        </div>
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button
            type="submit"
            disabled={loading}
            data-testid="pps-action-create-submit"
          >
            {createdActionId
              ? loading
                ? "Saving…"
                : "Finish setup"
              : loading
                ? "Creating…"
                : "Create action"}
          </Button>
        </div>
      </form>
    </ResponsiveFormDialog>
  );
}
