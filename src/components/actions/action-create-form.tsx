"use client";

import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";

import {
  confirmActionEvidenceUpload,
  createCapabilityPlannerAction,
  createFiveSPlannerAction,
  createGembaPlannerAction,
  createPlannerAction,
  createProblemSolvingPlannerAction,
  createProjectPlannerAction,
  createSuggestionPlannerAction,
  initiateActionEvidenceUpload,
  loadActionCreateContext,
} from "@/app/(platform)/platform/actions/actions";
import { createMaturityAction } from "@/app/(platform)/platform/maturity/actions";
import { linkActionToCiProject } from "@/app/(platform)/platform/projects/linking-actions";
import {
  ActionCreateEvidencePicker,
  type ActionCreateEvidenceDraft,
} from "@/components/actions/action-create-evidence-picker";
import { ActionProjectPicker } from "@/components/actions/action-project-picker";
import { labelChipTextClass } from "@/lib/actions/label-contrast";
import type { ActionLabel, AssignablePerson } from "@/lib/actions/types";
import { RelatedRecordsPanel } from "@/components/improvement/related-records-panel";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EphemeralToast } from "@/components/ui/ephemeral-toast";
import { ResponsiveFormDialog } from "@/components/ui/responsive-form-dialog";
import { Textarea } from "@/components/ui/textarea";
import { uploadEvidenceFileClient } from "@/lib/attachments/upload-evidence-client";
import type { ProjectPickerOptions } from "@/lib/projects/load-project-picker-options";
import { cn } from "@/lib/utils";

type MaturityActionContext = {
  assessmentId: string;
  pillarId: string;
  criterionId: string;
  questions: Array<{ id: string; prompt: string }>;
};

export type FiveSActionLinkContext = {
  auditId: string;
  sectionId: string;
  questionId: string;
  defaultTitle: string;
  siteUnitId?: string | null;
};

export type GembaActionLinkContext = {
  defaultDescription?: string;
  evidenceNames?: string[];
  walkId: string;
  sectionId?: string | null;
  questionId?: string | null;
  observationId?: string | null;
  defaultTitle: string;
  siteUnitId?: string | null;
};

/** Links a new action to the accepted suggestion it implements. */
export type SuggestionActionLinkContext = {
  suggestionId: string;
  defaultTitle: string;
  defaultDescription?: string;
};

/** Creates the action inside a CI project, linked from the start. */
export type ProjectActionLinkContext = {
  projectId: string;
  /** Shown in the dialog so the user sees where the action will live. */
  projectLabel: string;
};

/**
 * Creates the action from a Problem Solving containment or countermeasure,
 * linked to the case and that record from the start.
 */
export type ProblemSolvingActionLinkContext = {
  caseId: string;
  contextRole: "containment" | "countermeasure";
  containmentId?: string | null;
  countermeasureId?: string | null;
  defaultTitle: string;
  /** Pre-selected owner; when absent a sole assignable person is picked. */
  defaultAssigneeMembershipId?: string | null;
  siteUnitId?: string | null;
};

/**
 * Creates the action from a People capability gap through the capability RPC,
 * which links it to the person and course/skill. The RPC only takes a title,
 * description and due date, so owner, labels, checklist, project and evidence
 * are not offered here; they are set on the action after it is created.
 */
export type CapabilityActionLinkContext = {
  membershipId: string;
  displayName: string;
  gapType: "training_gap" | "skill_gap" | "skill_assessment_follow_up";
  courseId?: string;
  skillId?: string;
  defaultTitle: string;
};

type ActionCreateDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Fires when the action record exists; uploads may still be in flight.
   * `title` is the submitted title when a new action was created, and is
   * omitted when the server returned an action that already existed.
   */
  onActionPersisted?: (actionId: string, title?: string) => void;
  /**
   * Fires when create and all pending uploads succeeded, before the dialog
   * closes. Problem Solving callers also get `details` with the submitted
   * title and expected result.
   */
  onCreated?: (
    actionId: string,
    details?: { title: string; expectedResult: string | null },
  ) => void;
  maturityContext?: MaturityActionContext;
  fiveSLinkContext?: FiveSActionLinkContext;
  gembaLinkContext?: GembaActionLinkContext;
  suggestionLinkContext?: SuggestionActionLinkContext;
  projectLinkContext?: ProjectActionLinkContext;
  problemSolvingLinkContext?: ProblemSolvingActionLinkContext;
  capabilityLinkContext?: CapabilityActionLinkContext;
};

function readDraftFromForm(form: HTMLFormElement | null) {
  if (!form) return { title: "", description: "" };
  const formData = new FormData(form);
  return {
    title: String(formData.get("title") ?? "").trim(),
    description: String(formData.get("description") ?? "").trim(),
  };
}

export function ActionCreateDialog({
  open,
  onOpenChange,
  onActionPersisted,
  onCreated,
  maturityContext,
  fiveSLinkContext,
  gembaLinkContext,
  suggestionLinkContext,
  projectLinkContext,
  problemSolvingLinkContext,
  capabilityLinkContext,
}: ActionCreateDialogProps) {
  const formRef = useRef<HTMLFormElement>(null);
  const wasOpenRef = useRef(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const createWarningRef = useRef<string | undefined>(undefined);
  const submittingRef = useRef(false);
  const [queryText, setQueryText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [catalogLabels, setCatalogLabels] = useState<ActionLabel[]>([]);
  const [assignablePeople, setAssignablePeople] = useState<AssignablePerson[]>(
    [],
  );
  const [assigneeId, setAssigneeId] = useState("");
  // Assignee pre-selected for audit-raised actions; not a user edit.
  const [defaultAssigneeId, setDefaultAssigneeId] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [expectedResult, setExpectedResult] = useState("");
  const [projectPicker, setProjectPicker] = useState<ProjectPickerOptions>();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectLinked, setProjectLinked] = useState(false);
  const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>([]);
  const [checklistDraft, setChecklistDraft] = useState("");
  const [checklistTitles, setChecklistTitles] = useState<string[]>([]);
  const [createContextLoaded, setCreateContextLoaded] = useState(false);
  const [canAssignOthers, setCanAssignOthers] = useState(true);
  const [evidenceDrafts, setEvidenceDrafts] = useState<
    ActionCreateEvidenceDraft[]
  >([]);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [createdActionId, setCreatedActionId] = useState<string | null>(null);

  // Maturity and capability actions go through their own RPCs, which do not
  // take the planner extras (owner, labels, checklist, project, evidence).
  const plannerMode = !maturityContext && !capabilityLinkContext;
  const raisedFromAudit = Boolean(fiveSLinkContext ?? gembaLinkContext);
  // Audit and Problem Solving actions both need an owner and a due date.
  const ownerAndDueRequired =
    raisedFromAudit || Boolean(problemSolvingLinkContext);
  const showsExpectedResult =
    problemSolvingLinkContext?.contextRole === "countermeasure";
  const psDefaultAssigneeId =
    problemSolvingLinkContext?.defaultAssigneeMembershipId ?? "";
  const hasProblemSolvingContext = Boolean(problemSolvingLinkContext);
  const siteUnitId =
    (fiveSLinkContext ?? gembaLinkContext ?? problemSolvingLinkContext)
      ?.siteUnitId ?? null;
  const labelsLoading = plannerMode && open && !createContextLoaded;

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      resetForm();
      idempotencyKeyRef.current = crypto.randomUUID();
    } else if (!open && wasOpenRef.current) {
      resetForm();
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open || !plannerMode) return;
    let cancelled = false;
    void loadActionCreateContext({ siteUnitId }).then((ctx) => {
      if (cancelled) return;
      setProjectPicker(ctx.projectPicker);
      setCatalogLabels(ctx.labels);
      setCanAssignOthers(ctx.canAssign);
      const people =
        raisedFromAudit && !ctx.canAssign && ctx.currentMembershipId
          ? [
              {
                membership_id: ctx.currentMembershipId,
                display_name: "You",
                avatar_url: null,
              },
            ]
          : ctx.assignablePeople;
      setAssignablePeople(people);
      if (
        raisedFromAudit &&
        ctx.currentMembershipId &&
        people.some(
          (person) => person.membership_id === ctx.currentMembershipId,
        )
      ) {
        setAssigneeId(ctx.currentMembershipId);
        setDefaultAssigneeId(ctx.currentMembershipId);
      }
      if (hasProblemSolvingContext) {
        // Problem Solving prefills the case's default owner, or the only
        // person who can be assigned. Neither counts as a user edit.
        const solePerson =
          ctx.assignablePeople.length === 1 ? ctx.assignablePeople[0] : null;
        const prefill = psDefaultAssigneeId || solePerson?.membership_id || "";
        if (prefill) {
          setAssigneeId(prefill);
          setDefaultAssigneeId(prefill);
        }
      }
      setCreateContextLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    plannerMode,
    raisedFromAudit,
    siteUnitId,
    hasProblemSolvingContext,
    psDefaultAssigneeId,
  ]);

  useEffect(() => {
    const linkContext =
      fiveSLinkContext ??
      gembaLinkContext ??
      suggestionLinkContext ??
      problemSolvingLinkContext ??
      capabilityLinkContext;
    if (!open || !linkContext || !formRef.current) return;
    const titleInput = formRef.current.elements.namedItem(
      "title",
    ) as HTMLInputElement | null;
    if (titleInput && !titleInput.value.trim()) {
      titleInput.value = linkContext.defaultTitle;
    }
    const descriptionInput = formRef.current.elements.namedItem(
      "description",
    ) as HTMLTextAreaElement | null;
    const defaultDescription =
      gembaLinkContext?.defaultDescription ??
      suggestionLinkContext?.defaultDescription;
    if (
      descriptionInput &&
      !descriptionInput.value.trim() &&
      defaultDescription
    ) {
      descriptionInput.value = defaultDescription;
    }
    syncQueryFromForm();
  }, [
    open,
    fiveSLinkContext,
    gembaLinkContext,
    suggestionLinkContext,
    problemSolvingLinkContext,
    capabilityLinkContext,
  ]);

  function syncQueryFromForm() {
    if (!formRef.current) return;
    const { title, description } = readDraftFromForm(formRef.current);
    setQueryText(`${title} ${description}`.trim());
  }

  function resetPlannerFields() {
    // Problem Solving's default owner is known up front, so it is selected
    // straight away rather than after the create context loads.
    setAssigneeId(psDefaultAssigneeId);
    setDefaultAssigneeId(psDefaultAssigneeId);
    setDueAt("");
    setExpectedResult("");
    setProjectId(null);
    setProjectLinked(false);
    setProjectPicker(undefined);
    setSelectedLabelIds([]);
    setChecklistDraft("");
    setChecklistTitles([]);
    for (const draft of evidenceDrafts) {
      if (draft.previewUrl) URL.revokeObjectURL(draft.previewUrl);
    }
    setEvidenceDrafts([]);
    setEvidenceError(null);
    setCreatedActionId(null);
    createWarningRef.current = undefined;
  }

  function resetForm() {
    formRef.current?.reset();
    setQueryText("");
    setError(null);
    setPending(false);
    resetPlannerFields();
    setCreateContextLoaded(false);
    setCanAssignOthers(true);
    idempotencyKeyRef.current = null;
  }

  function handleShellOpenChange(next: boolean) {
    if (next) setCreateContextLoaded(false);
    onOpenChange(next);
  }

  // Prefilled values (audit title/description, auto-selected assignee) are
  // not user edits; only real changes engage the discard guard.
  function hasDraft() {
    if (createdActionId) return true;
    const { title, description } = readDraftFromForm(formRef.current);
    const linkContext =
      fiveSLinkContext ??
      gembaLinkContext ??
      suggestionLinkContext ??
      problemSolvingLinkContext ??
      capabilityLinkContext;
    const defaultTitle = linkContext?.defaultTitle.trim() ?? "";
    const defaultDescription =
      (
        gembaLinkContext?.defaultDescription ??
        suggestionLinkContext?.defaultDescription
      )?.trim() ?? "";
    if (title !== defaultTitle || description !== defaultDescription) {
      return true;
    }
    if (!plannerMode) return Boolean(dueAt);
    return Boolean(
      assigneeId !== defaultAssigneeId ||
      dueAt ||
      expectedResult.trim() ||
      projectId ||
      selectedLabelIds.length > 0 ||
      checklistTitles.length > 0 ||
      checklistDraft.trim() ||
      evidenceDrafts.length > 0,
    );
  }

  function toggleCreateLabel(labelId: string) {
    setSelectedLabelIds((prev) =>
      prev.includes(labelId)
        ? prev.filter((id) => id !== labelId)
        : [...prev, labelId],
    );
  }

  function addChecklistLine() {
    const title = checklistDraft.trim();
    if (!title) return;
    setChecklistTitles((prev) => [...prev, title]);
    setChecklistDraft("");
  }

  function removeChecklistLine(index: number) {
    setChecklistTitles((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The ref blocks a second submit before the pending state re-renders.
    if (pending || submittingRef.current) return;
    submittingRef.current = true;
    try {
      await submitCreate(new FormData(event.currentTarget));
    } finally {
      submittingRef.current = false;
    }
  }

  async function submitCreate(formData: FormData) {
    setPending(true);
    setError(null);

    if (maturityContext) {
      const result = await createMaturityAction(formData);
      setPending(false);
      if ("error" in result && result.error) {
        setError(result.error);
        return;
      }
      const createdId =
        "actionId" in result && typeof result.actionId === "string"
          ? result.actionId
          : "id" in result && typeof result.id === "string"
            ? result.id
            : null;
      if (createdId) {
        onOpenChange(false);
        resetForm();
        onCreated?.(createdId);
      }
      return;
    }

    const { title, description } = readDraftFromForm(formRef.current);

    if (capabilityLinkContext) {
      if (!title) {
        setError("Title is required.");
        setPending(false);
        return;
      }
      try {
        const result = await createCapabilityPlannerAction({
          gapType: capabilityLinkContext.gapType,
          membershipId: capabilityLinkContext.membershipId,
          ...(capabilityLinkContext.courseId
            ? { courseId: capabilityLinkContext.courseId }
            : {}),
          ...(capabilityLinkContext.skillId
            ? { skillId: capabilityLinkContext.skillId }
            : {}),
          title,
          description,
          dueAt: dueAt ? new Date(`${dueAt}T12:00:00`).toISOString() : null,
        });
        if (result.error || !result.id) {
          setError(result.error ?? "The action could not be created.");
          return;
        }
        const createdId = result.id;
        onOpenChange(false);
        resetForm();
        onCreated?.(createdId);
      } catch {
        setError("The action could not be created. Try again.");
      } finally {
        setPending(false);
      }
      return;
    }

    if (ownerAndDueRequired) {
      if (!assigneeId) {
        setError("Assignee is required.");
        setPending(false);
        return;
      }
      if (!dueAt) {
        setError("Due date is required.");
        setPending(false);
        return;
      }
    }
    const extraChecklist = checklistDraft.trim();
    const allChecklist = extraChecklist
      ? [...checklistTitles, extraChecklist]
      : checklistTitles;

    async function uploadCreateEvidence(
      actionId: string,
      drafts: ActionCreateEvidenceDraft[],
    ) {
      const failures: string[] = [];
      const uploadedDraftIds: string[] = [];
      for (const draft of drafts) {
        const uploaded = await uploadEvidenceFileClient(draft.file, {
          onInitiate: (filename, mimeType, byteSize) =>
            initiateActionEvidenceUpload(
              actionId,
              filename,
              mimeType,
              byteSize,
            ),
          onConfirm: (attachmentId) =>
            confirmActionEvidenceUpload(actionId, attachmentId),
          onLink: async () => ({}),
        });
        if (!uploaded.ok) {
          failures.push(`${draft.file.name}: ${uploaded.error}`);
          continue;
        }
        uploadedDraftIds.push(draft.id);
        if (draft.previewUrl) {
          URL.revokeObjectURL(draft.previewUrl);
        }
      }
      if (uploadedDraftIds.length > 0) {
        setEvidenceDrafts((current) =>
          current.filter((draft) => !uploadedDraftIds.includes(draft.id)),
        );
      }
      return failures;
    }

    let actionId = createdActionId;

    const idempotencyKey =
      idempotencyKeyRef.current ??
      (idempotencyKeyRef.current = crypto.randomUUID());

    try {
      if (!actionId) {
        const result = fiveSLinkContext
          ? await createFiveSPlannerAction({
              auditId: fiveSLinkContext.auditId,
              sectionId: fiveSLinkContext.sectionId,
              questionId: fiveSLinkContext.questionId,
              title,
              description,
              dueAt: dueAt ? new Date(`${dueAt}T12:00:00`).toISOString() : null,
              assigneeMembershipId: assigneeId || null,
              idempotencyKey,
              labelIds: selectedLabelIds,
              checklistTitles: allChecklist,
            })
          : gembaLinkContext
            ? await createGembaPlannerAction({
                walkId: gembaLinkContext.walkId,
                sectionId: gembaLinkContext.sectionId ?? null,
                questionId: gembaLinkContext.questionId ?? null,
                observationId: gembaLinkContext.observationId ?? null,
                title,
                description,
                dueAt: dueAt
                  ? new Date(`${dueAt}T12:00:00`).toISOString()
                  : null,
                assigneeMembershipId: assigneeId || null,
                idempotencyKey,
                labelIds: selectedLabelIds,
                checklistTitles: allChecklist,
              })
            : suggestionLinkContext
              ? await createSuggestionPlannerAction({
                  suggestionId: suggestionLinkContext.suggestionId,
                  title,
                  description,
                  dueAt: dueAt
                    ? new Date(`${dueAt}T12:00:00`).toISOString()
                    : null,
                  assigneeMembershipId: assigneeId || null,
                  labelIds: selectedLabelIds,
                  checklistTitles: allChecklist,
                })
              : problemSolvingLinkContext
                ? await createProblemSolvingPlannerAction({
                    caseId: problemSolvingLinkContext.caseId,
                    contextRole: problemSolvingLinkContext.contextRole,
                    containmentId:
                      problemSolvingLinkContext.containmentId ?? null,
                    countermeasureId:
                      problemSolvingLinkContext.countermeasureId ?? null,
                    title,
                    description,
                    expectedResult: showsExpectedResult
                      ? expectedResult.trim()
                      : "",
                    dueAt: dueAt
                      ? new Date(`${dueAt}T12:00:00`).toISOString()
                      : null,
                    assigneeMembershipId: assigneeId || null,
                    labelIds: selectedLabelIds,
                    checklistTitles: allChecklist,
                  })
                : projectLinkContext
                  ? await createProjectPlannerAction({
                      projectId: projectLinkContext.projectId,
                      title,
                      description,
                      dueAt: dueAt
                        ? new Date(`${dueAt}T12:00:00`).toISOString()
                        : null,
                      assigneeMembershipId: assigneeId || null,
                      labelIds: selectedLabelIds,
                      checklistTitles: allChecklist,
                    })
                  : await createPlannerAction({
                      title,
                      description,
                      dueAt: dueAt
                        ? new Date(`${dueAt}T12:00:00`).toISOString()
                        : null,
                      assigneeMembershipId: assigneeId || null,
                      labelIds: selectedLabelIds,
                      checklistTitles: allChecklist,
                    });
        if (result.error && !result.id) {
          setError(result.error);
          return;
        }
        if (!result.id) {
          return;
        }
        actionId = result.id;
        if ("existing" in result && result.existing) {
          // The server handed back an action that already existed (e.g. the
          // suggestion's linked action from a stale tab). Never apply this
          // dialog's project link or evidence to it.
          onActionPersisted?.(result.id);
          idempotencyKeyRef.current = null;
          onOpenChange(false);
          if (result.warning) setToastMessage(result.warning);
          return;
        }
        setCreatedActionId(result.id);
        onActionPersisted?.(result.id, title.trim());
        createWarningRef.current = result.warning;
      }

      if (projectId && !projectLinked) {
        const link = await linkActionToCiProject(actionId, projectId);
        if (link.error) {
          setError(
            `Action created. ${link.error} Choose a project or clear the selection, then submit again.`,
          );
          return;
        }
        setProjectLinked(true);
      }

      const uploadFailures =
        evidenceDrafts.length > 0
          ? await uploadCreateEvidence(actionId, evidenceDrafts)
          : [];
      if (uploadFailures.length > 0) {
        setEvidenceError(uploadFailures.join(" "));
        setError(
          "One or more attachments could not be uploaded. Fix the issue and use Retry upload — a new action will not be created.",
        );
        return;
      }

      if (problemSolvingLinkContext) {
        onCreated?.(actionId, {
          title,
          expectedResult: showsExpectedResult
            ? expectedResult.trim() || null
            : null,
        });
      } else {
        onCreated?.(actionId);
      }
      idempotencyKeyRef.current = null;
      onOpenChange(false);
      if (createWarningRef.current) {
        setToastMessage(createWarningRef.current);
      }
    } catch {
      setError(
        actionId
          ? "The action was created, but setup could not finish. Try again."
          : "Something went wrong while creating the action. Try again.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <ResponsiveFormDialog
        open={open}
        onOpenChange={handleShellOpenChange}
        title="Create action"
        description={
          plannerMode
            ? problemSolvingLinkContext
              ? problemSolvingLinkContext.contextRole === "countermeasure"
                ? "Assign an owner and due date for this countermeasure."
                : "Assign an owner and due date for this containment."
              : raisedFromAudit
                ? "Assign an owner and due date before raising this corrective action."
                : "Add title, assignee, due date, labels, and checklist items."
            : capabilityLinkContext
              ? `Link a Universal Action to ${capabilityLinkContext.displayName}'s capability gap. Actions are never auto-created from gaps.`
              : "Add a title and description. Save when you are ready."
        }
        testId="actions-create-dialog"
        enableGuard
        guardPending={pending}
        guardFormRef={formRef}
        guardHasDraft={hasDraft}
        onGuardReset={resetForm}
        guardDiscardTestId="actions-create-discard-confirm"
        guardDiscardDialogTestId="actions-create-discard-dialog"
      >
        <form
          ref={formRef}
          id="actions-create-form"
          data-testid="actions-create-form"
          onSubmit={handleSubmit}
          onInput={syncQueryFromForm}
          className="flex min-w-0 flex-col gap-4"
        >
          {maturityContext ? (
            <>
              <input
                type="hidden"
                name="assessmentId"
                value={maturityContext.assessmentId}
              />
              <input
                type="hidden"
                name="pillarId"
                value={maturityContext.pillarId}
              />
              <input
                type="hidden"
                name="criterionId"
                value={maturityContext.criterionId}
              />
            </>
          ) : null}
          <div className="flex flex-col gap-2">
            <Label htmlFor="action-create-title">Title</Label>
            <Input
              id="action-create-title"
              name="title"
              required
              placeholder="Action title"
              disabled={pending || Boolean(createdActionId)}
              defaultValue={
                fiveSLinkContext?.defaultTitle ??
                gembaLinkContext?.defaultTitle ??
                suggestionLinkContext?.defaultTitle ??
                problemSolvingLinkContext?.defaultTitle ??
                capabilityLinkContext?.defaultTitle ??
                undefined
              }
              key={
                fiveSLinkContext
                  ? `five-s-title-${fiveSLinkContext.questionId}-${open ? "open" : "closed"}`
                  : gembaLinkContext
                    ? `gemba-title-${gembaLinkContext.observationId ?? "walk"}-${open ? "open" : "closed"}`
                    : suggestionLinkContext
                      ? `suggestion-title-${suggestionLinkContext.suggestionId}-${open ? "open" : "closed"}`
                      : problemSolvingLinkContext
                        ? `problem-solving-title-${problemSolvingLinkContext.containmentId ?? problemSolvingLinkContext.countermeasureId ?? "case"}-${open ? "open" : "closed"}`
                        : capabilityLinkContext
                          ? `capability-title-${capabilityLinkContext.gapType}-${capabilityLinkContext.courseId ?? capabilityLinkContext.skillId ?? "member"}-${open ? "open" : "closed"}`
                          : "planner-title"
              }
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="action-create-description">Description</Label>
            <Textarea
              id="action-create-description"
              name="description"
              key={JSON.stringify([
                gembaLinkContext?.questionId,
                gembaLinkContext?.observationId,
                open,
                gembaLinkContext?.defaultDescription,
                suggestionLinkContext?.suggestionId,
                suggestionLinkContext?.defaultDescription,
              ])}
              defaultValue={
                gembaLinkContext?.defaultDescription ??
                suggestionLinkContext?.defaultDescription
              }
              rows={3}
              disabled={pending || Boolean(createdActionId)}
            />
          </div>
          {showsExpectedResult ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="action-create-expected-result">
                Expected result
              </Label>
              <Textarea
                id="action-create-expected-result"
                name="expected_result"
                rows={2}
                maxLength={2000}
                value={expectedResult}
                disabled={pending || Boolean(createdActionId)}
                onChange={(event) => setExpectedResult(event.target.value)}
                data-testid="action-create-expected-result"
                placeholder="What should change after this action is done?"
              />
            </div>
          ) : null}

          {capabilityLinkContext ? (
            <>
              <div className="flex flex-col gap-2">
                <Label htmlFor="action-create-due">Due date (optional)</Label>
                <Input
                  id="action-create-due"
                  type="date"
                  value={dueAt}
                  disabled={pending}
                  data-testid="action-create-due"
                  onChange={(event) => setDueAt(event.target.value)}
                />
              </div>
              <p
                className="text-sm text-muted-foreground"
                data-testid="action-create-capability-note"
              >
                Assignee, labels, checklist, project and evidence can be added
                on the action after it is created.
              </p>
            </>
          ) : null}

          {plannerMode ? (
            <>
              {projectLinkContext ? (
                <p
                  className="text-sm text-muted-foreground"
                  data-testid="action-create-project-context"
                >
                  Linked to project{" "}
                  <span className="font-medium text-foreground">
                    {projectLinkContext.projectLabel}
                  </span>
                </p>
              ) : projectPicker ? (
                <ActionProjectPicker
                  picker={projectPicker}
                  value={projectId}
                  onChange={setProjectId}
                  disabled={pending || projectLinked}
                />
              ) : null}
              <div className="flex flex-col gap-2">
                <Label htmlFor="action-create-assignee">
                  Assignee{ownerAndDueRequired ? " *" : ""}
                </Label>
                <select
                  id="action-create-assignee"
                  className="min-h-9 rounded-md border border-border bg-background px-3 text-sm"
                  value={assigneeId}
                  required={ownerAndDueRequired}
                  disabled={
                    pending ||
                    assignablePeople.length === 0 ||
                    (raisedFromAudit && !canAssignOthers)
                  }
                  data-testid="action-create-assignee"
                  onChange={(event) => setAssigneeId(event.target.value)}
                >
                  <option value="">
                    {ownerAndDueRequired ? "Select assignee…" : "Unassigned"}
                  </option>
                  {assignablePeople.map((person) => (
                    <option
                      key={person.membership_id}
                      value={person.membership_id}
                    >
                      {person.display_name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="action-create-due">
                  Due date{ownerAndDueRequired ? " *" : ""}
                </Label>
                <Input
                  id="action-create-due"
                  type="date"
                  value={dueAt}
                  required={ownerAndDueRequired}
                  disabled={pending}
                  data-testid="action-create-due"
                  onChange={(event) => setDueAt(event.target.value)}
                />
              </div>
              <div
                role="group"
                aria-labelledby="action-create-labels-heading"
                className="flex flex-col gap-2"
                data-testid="action-create-labels"
                data-labels-ready={labelsLoading ? "loading" : "ready"}
              >
                <Label id="action-create-labels-heading">Labels</Label>
                {labelsLoading ? (
                  <p className="text-xs text-muted-foreground">
                    Loading labels…
                  </p>
                ) : catalogLabels.length === 0 ? (
                  <p
                    className="text-xs text-muted-foreground"
                    data-testid="action-create-labels-empty"
                  >
                    No labels in the catalogue yet.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {catalogLabels.map((label) => {
                      const active = selectedLabelIds.includes(label.id);
                      return (
                        <Button
                          key={label.id}
                          type="button"
                          size="sm"
                          variant={active ? "default" : "outline"}
                          disabled={pending}
                          aria-pressed={active}
                          data-testid={`action-create-label-${label.id}`}
                          className={cn(
                            "h-7 text-xs",
                            active && labelChipTextClass(label.color),
                          )}
                          style={
                            active
                              ? {
                                  backgroundColor: label.color,
                                  borderColor: label.color,
                                }
                              : undefined
                          }
                          onClick={() => toggleCreateLabel(label.id)}
                        >
                          {label.name}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </div>
              {gembaLinkContext?.evidenceNames?.map((name, index) => (
                <p key={index} className="text-sm text-muted-foreground">
                  Observation evidence: {name}
                </p>
              ))}
              <ActionCreateEvidencePicker
                drafts={evidenceDrafts}
                disabled={pending}
                error={evidenceError}
                onPickError={(message) => setEvidenceError(message)}
                onChange={(next) => {
                  setEvidenceDrafts(next);
                  setEvidenceError(null);
                }}
              />
              <div
                className="flex flex-col gap-2"
                data-testid="action-create-checklist"
              >
                <Label htmlFor="action-create-checklist-input">Checklist</Label>
                <ul className="flex flex-col gap-1">
                  {checklistTitles.map((title, index) => (
                    <li
                      key={`${title}-${index}`}
                      className="flex items-center gap-2"
                    >
                      <span className="min-w-0 flex-1 truncate text-sm">
                        {title}
                      </span>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        aria-label={`Remove ${title}`}
                        disabled={pending}
                        onClick={() => removeChecklistLine(index)}
                      >
                        <X className="size-4" />
                      </Button>
                    </li>
                  ))}
                </ul>
                <div className="flex gap-2">
                  <Input
                    id="action-create-checklist-input"
                    value={checklistDraft}
                    onChange={(event) => setChecklistDraft(event.target.value)}
                    placeholder="Add checklist item"
                    disabled={pending}
                    data-testid="action-create-checklist-add"
                    aria-label="New checklist item"
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        addChecklistLine();
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={pending || !checklistDraft.trim()}
                    onClick={addChecklistLine}
                    aria-label="Add checklist item"
                  >
                    <Plus className="size-4" />
                  </Button>
                </div>
              </div>
            </>
          ) : null}

          {maturityContext && maturityContext.questions.length > 0 ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor={`action-question-${maturityContext.criterionId}`}>
                Related question
              </Label>
              <select
                id={`action-question-${maturityContext.criterionId}`}
                name="questionId"
                className="min-h-9 rounded-md border border-border bg-background px-3 text-sm"
                defaultValue=""
                disabled={pending}
              >
                <option value="">This criterion</option>
                {maturityContext.questions.map((question) => (
                  <option key={question.id} value={question.id}>
                    {question.prompt}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}

          {plannerMode ? (
            <RelatedRecordsPanel
              recordType="action"
              compactHelp
              queryText={queryText}
              resolveQuery={() => {
                const { title, description } = readDraftFromForm(
                  formRef.current,
                );
                if (title || description) {
                  return `${title} ${description}`.trim();
                }
                return queryText;
              }}
              disabled={pending}
            />
          ) : null}

          <DialogFooter className="gap-2 sm:gap-0">
            {/* Close through the dialog root so Cancel goes through the same
                  discard-draft guard as Escape and clicking outside. */}
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={pending}>
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="submit"
              disabled={pending}
              data-testid={
                maturityContext
                  ? "assessment-action-submit"
                  : "actions-create-submit"
              }
            >
              {pending
                ? createdActionId
                  ? "Saving…"
                  : "Creating…"
                : createdActionId
                  ? evidenceError
                    ? "Retry upload"
                    : "Finish setup"
                  : "Create action"}
            </Button>
          </DialogFooter>
        </form>
      </ResponsiveFormDialog>
      <EphemeralToast
        message={toastMessage}
        tone="warning"
        onDismiss={() => setToastMessage(null)}
      />
    </>
  );
}
