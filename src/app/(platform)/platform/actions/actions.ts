"use server";

import { revalidatePath } from "next/cache";

import type { ActionPlannerComment } from "@/components/actions/action-planner-comments";
import type { EvidenceItem } from "@/components/attachments/evidence-uploader";
import type { CommentRow } from "@/components/comments/resource-comments";
import { z } from "zod";
import { loadActionPlannerCardDetails } from "@/lib/actions/load-planner-summaries";
import { mapActionMutationError } from "@/lib/actions/errors";
import { callActionRpc } from "@/lib/actions/supabase-untyped";
import type {
  ActionDetail,
  ActionLabel,
  AssignablePerson,
} from "@/lib/actions/types";
import {
  loadProjectPickerOptions,
  type ProjectPickerOptions,
} from "@/lib/projects/load-project-picker-options";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { ACTIONS_PERMISSIONS } from "@/modules/operational/permissions";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { createServerSupabaseClient } from "@/platform/supabase/server";
import { mapProjectMutationError } from "@/lib/projects/errors";
import { createProblemSolvingAction } from "@/app/(platform)/platform/problem-solving/actions";
import { createCapabilityAction } from "@/app/(platform)/platform/training/actions";

type ActionResult = {
  error?: string;
  ok?: true;
  id?: string;
  warning?: string;
  /** The id is an action that already existed; nothing new was applied. */
  existing?: true;
};

function revalidateActionPaths(actionId?: string, suggestionId?: string) {
  revalidatePath("/platform/actions");
  revalidatePath("/platform");
  if (actionId) {
    revalidatePath(`/platform/actions/${actionId}`);
  }
  if (suggestionId) {
    revalidatePath(`/platform/suggestions/${suggestionId}`);
  }
}

async function loadManualActionUnitArgs() {
  const { context } = await loadActiveSiteContext();
  // Use the same server-resolved site as the planner. The RPC still checks
  // creation permission at that unit and the DB snapshots its site ownership.
  return context.mode === "site" && context.activeSiteId
    ? { target_unit_id: context.activeSiteId }
    : {};
}

export async function createAction(formData: FormData): Promise<ActionResult> {
  const canCreate = await currentMemberHasPermission(
    ACTIONS_PERMISSIONS.create,
  );
  if (!canCreate) {
    return { error: "You do not have permission to create actions." };
  }

  const title = String(formData.get("title") ?? "").trim();
  if (!title) {
    return { error: "Title is required." };
  }

  const [supabase, unitArgs] = await Promise.all([
    createServerSupabaseClient(),
    loadManualActionUnitArgs(),
  ]);
  const description = String(formData.get("description") ?? "").trim();
  const { data, error } = await supabase.rpc("create_action", {
    ...unitArgs,
    target_title: title,
    ...(description ? { target_description: description } : {}),
    target_priority: "normal",
  });

  if (error) return { error: mapActionMutationError(error) };

  const id = data as string;
  revalidateActionPaths(id);
  return { ok: true, id };
}

export async function updateActionFields(input: {
  actionId: string;
  title: string;
  description: string;
  priority: string;
  dueAt: string | null;
  expectedVersion: number;
}): Promise<ActionResult> {
  const title = input.title.trim();
  if (!title) {
    return { error: "Title is required." };
  }

  const supabase = await createServerSupabaseClient();
  const { error } = await callActionRpc(supabase, "update_action", {
    target_action_id: input.actionId,
    target_title: title,
    target_description: input.description.trim(),
    target_priority: input.priority,
    ...(input.dueAt
      ? { target_due_at: input.dueAt, target_clear_due_at: false }
      : { target_clear_due_at: true }),
    target_expected_version: input.expectedVersion,
  });

  if (error) return { error: mapActionMutationError(error) };

  revalidateActionPaths(input.actionId);
  return { ok: true };
}

export async function setActionAssignee(input: {
  actionId: string;
  membershipId: string | null;
}): Promise<ActionResult> {
  const supabase = await createServerSupabaseClient();
  const { error } = await callActionRpc(supabase, "set_action_assignee", {
    target_action_id: input.actionId,
    target_membership_id: input.membershipId,
  });

  if (error) return { error: mapActionMutationError(error) };

  revalidateActionPaths(input.actionId);
  return { ok: true };
}

export async function transitionActionStatus(input: {
  actionId: string;
  toStatus: string;
  reason?: string;
  expectedVersion: number;
}): Promise<ActionResult> {
  const supabase = await createServerSupabaseClient();
  const { error } = await callActionRpc(supabase, "transition_action_status", {
    target_action_id: input.actionId,
    target_to_status: input.toStatus,
    ...(input.reason ? { target_reason: input.reason } : {}),
    target_expected_version: input.expectedVersion,
  });

  if (error) return { error: mapActionMutationError(error) };

  revalidateActionPaths(input.actionId);
  return { ok: true };
}

export async function completeAction(input: {
  actionId: string;
  expectedVersion: number;
}): Promise<ActionResult> {
  const supabase = await createServerSupabaseClient();
  const { error } = await callActionRpc(supabase, "complete_action", {
    target_action_id: input.actionId,
    target_expected_version: input.expectedVersion,
  });

  if (error) return { error: mapActionMutationError(error) };

  revalidateActionPaths(input.actionId);
  return { ok: true };
}

export async function reopenAction(input: {
  actionId: string;
  expectedVersion: number;
}): Promise<ActionResult> {
  const supabase = await createServerSupabaseClient();
  const { error } = await callActionRpc(supabase, "reopen_action", {
    target_action_id: input.actionId,
    target_expected_version: input.expectedVersion,
  });

  if (error) return { error: mapActionMutationError(error) };

  revalidateActionPaths(input.actionId);
  return { ok: true };
}

export async function loadPlannerCardDetails(actionIds: string[]) {
  const ids = z.array(z.guid()).max(1000).parse(actionIds);
  return loadActionPlannerCardDetails([...new Set(ids)]);
}

export async function listActionLabels(): Promise<{
  error?: string;
  labels?: ActionLabel[];
}> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await callActionRpc<ActionLabel[]>(
    supabase,
    "list_action_labels",
  );
  if (error) return { error: mapActionMutationError(error) };
  const labels = Array.isArray(data) ? data : [];
  return { labels: labels as ActionLabel[] };
}

export async function setActionLabelsForAction(
  actionId: string,
  labelIds: string[],
): Promise<ActionResult> {
  const supabase = await createServerSupabaseClient();
  const { error } = await callActionRpc(supabase, "set_action_labels", {
    target_action_id: actionId,
    target_label_ids: labelIds,
  });
  if (error) return { error: mapActionMutationError(error) };
  revalidateActionPaths(actionId);
  return { ok: true };
}

export async function addActionChecklistItem(
  actionId: string,
  title: string,
): Promise<ActionResult & { id?: string }> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await callActionRpc<string>(
    supabase,
    "add_action_checklist_item",
    {
      target_action_id: actionId,
      target_title: title.trim(),
    },
  );
  if (error) return { error: mapActionMutationError(error) };
  revalidateActionPaths(actionId);
  if (typeof data === "string" && data.length > 0) {
    return { ok: true, id: data };
  }
  return { ok: true };
}

export async function setActionChecklistItemDone(
  itemId: string,
  done: boolean,
  actionId: string,
): Promise<ActionResult> {
  const supabase = await createServerSupabaseClient();
  const { error } = await callActionRpc(
    supabase,
    "set_action_checklist_item_done",
    {
      target_item_id: itemId,
      target_done: done,
    },
  );
  if (error) return { error: mapActionMutationError(error) };
  revalidateActionPaths(actionId);
  return { ok: true };
}

export async function deleteActionChecklistItem(
  itemId: string,
  actionId: string,
): Promise<ActionResult> {
  const supabase = await createServerSupabaseClient();
  const { error } = await callActionRpc(
    supabase,
    "delete_action_checklist_item",
    { target_item_id: itemId },
  );
  if (error) return { error: mapActionMutationError(error) };
  revalidateActionPaths(actionId);
  return { ok: true };
}

export async function moveActionChecklistItem(
  itemId: string,
  sortOrder: number,
  actionId: string,
): Promise<ActionResult> {
  const supabase = await createServerSupabaseClient();
  const { error } = await callActionRpc(
    supabase,
    "move_action_checklist_item",
    {
      target_item_id: itemId,
      target_sort_order: sortOrder,
    },
  );
  if (error) return { error: mapActionMutationError(error) };
  revalidateActionPaths(actionId);
  return { ok: true };
}

export async function upsertActionLabel(input: {
  labelId?: string | null;
  name: string;
  color: string;
}): Promise<ActionResult & { labelId?: string }> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await callActionRpc<string>(
    supabase,
    "upsert_action_label",
    {
      ...(input.labelId ? { target_label_id: input.labelId } : {}),
      target_name: input.name.trim(),
      target_color: input.color,
    },
  );
  if (error) return { error: mapActionMutationError(error) };
  revalidateActionPaths();
  if (typeof data === "string" && data.length > 0) {
    return { ok: true, labelId: data };
  }
  return { ok: true };
}

export async function setActionCardCover(
  actionId: string,
  attachmentId: string | null,
): Promise<ActionResult> {
  const supabase = await createServerSupabaseClient();
  const { error } = await callActionRpc(
    supabase,
    "set_action_card_cover_attachment",
    {
      target_action_id: actionId,
      target_attachment_id: attachmentId,
    },
  );
  if (error) return { error: mapActionMutationError(error) };
  revalidateActionPaths(actionId);
  return { ok: true };
}

export async function loadActionCreateContext(projectScope?: {
  siteUnitId: string | null;
}): Promise<{
  labels: ActionLabel[];
  assignablePeople: AssignablePerson[];
  canManageLabels: boolean;
  canAssign: boolean;
  currentMembershipId: string | null;
  projectPicker?: ProjectPickerOptions;
}> {
  const supabase = await createServerSupabaseClient();
  const { listEligibleOrganisations } =
    await import("@/modules/organisations/context");
  const [labelsResult, canAssign, canUpdate, organisations] = await Promise.all(
    [
      listActionLabels(),
      currentMemberHasPermission(ACTIONS_PERMISSIONS.assign),
      currentMemberHasPermission(ACTIONS_PERMISSIONS.update),
      listEligibleOrganisations(),
    ],
  );

  const currentMembershipId =
    organisations.find((row) => row.selected)?.membership_id ?? null;

  let assignablePeople: AssignablePerson[] = [];
  if (canAssign) {
    const { data: directory } = await supabase.rpc("get_people_directory", {
      target_page: 1,
      target_page_size: 100,
    });
    type DirectoryPayload = {
      people?: Array<{
        membership_id: string;
        display_name: string | null;
        avatar_url?: string | null;
      }>;
    };
    const people = (directory as DirectoryPayload | null)?.people ?? [];
    assignablePeople = people.map((person) => ({
      membership_id: person.membership_id,
      display_name: person.display_name?.trim() || "Team member",
      avatar_url: person.avatar_url ?? null,
    }));
  }

  return {
    labels: labelsResult.labels ?? [],
    assignablePeople,
    canManageLabels: canUpdate,
    canAssign,
    currentMembershipId,
    ...(canUpdate && projectScope
      ? {
          projectPicker: await loadProjectPickerOptions(undefined, {
            ...projectScope,
            forAction: true,
          }),
        }
      : {}),
  };
}

function requireRaisedActionOwnership(input: {
  dueAt: string | null;
  assigneeMembershipId: string | null;
}): { error?: string } {
  if (!input.assigneeMembershipId) {
    return { error: "Assignee is required." };
  }
  if (!input.dueAt?.trim()) {
    return { error: "Due date is required." };
  }
  return {};
}

export async function createPlannerAction(input: {
  title: string;
  description: string;
  dueAt: string | null;
  assigneeMembershipId: string | null;
  labelIds: string[];
  checklistTitles: string[];
}): Promise<ActionResult> {
  const canCreate = await currentMemberHasPermission(
    ACTIONS_PERMISSIONS.create,
  );
  if (!canCreate) {
    return { error: "You do not have permission to create actions." };
  }

  const title = input.title.trim();
  if (!title) return { error: "Title is required." };

  const [supabase, unitArgs] = await Promise.all([
    createServerSupabaseClient(),
    loadManualActionUnitArgs(),
  ]);
  const { data, error } = await supabase.rpc("create_action", {
    ...unitArgs,
    target_title: title,
    ...(input.description.trim()
      ? { target_description: input.description.trim() }
      : {}),
    target_priority: "normal",
    ...(input.dueAt ? { target_due_at: input.dueAt } : {}),
  });
  if (error) return { error: mapActionMutationError(error) };
  const actionId = data as string;

  function partialSuccess(failedStep: string, message: string): ActionResult {
    revalidateActionPaths(actionId);
    return {
      ok: true,
      id: actionId,
      warning: `${failedStep} could not be applied: ${message} The action was created — open it to finish setup.`,
    };
  }

  if (input.assigneeMembershipId) {
    const assignResult = await setActionAssignee({
      actionId,
      membershipId: input.assigneeMembershipId,
    });
    if (assignResult.error) {
      return partialSuccess("Assignee", assignResult.error);
    }
  }

  if (input.labelIds.length > 0) {
    const labelResult = await setActionLabelsForAction(
      actionId,
      input.labelIds,
    );
    if (labelResult.error) {
      return partialSuccess("Labels", labelResult.error);
    }
  }

  for (const checklistTitle of input.checklistTitles) {
    const trimmed = checklistTitle.trim();
    if (!trimmed) continue;
    const itemResult = await addActionChecklistItem(actionId, trimmed);
    if (itemResult.error) {
      return partialSuccess("Checklist", itemResult.error);
    }
  }

  revalidateActionPaths(actionId);
  return { ok: true, id: actionId };
}

/**
 * Creates the action for an accepted suggestion through the shared create
 * dialog. The create_suggestion_action RPC owns authorisation and the
 * suggestion linkage (action source, suggestion_action_context and
 * implementation link); the extra planner fields are applied afterwards the
 * same way as a manual planner action, but only to a newly created action.
 */
export async function createSuggestionPlannerAction(input: {
  suggestionId: string;
  title: string;
  description: string;
  dueAt: string | null;
  assigneeMembershipId: string | null;
  labelIds: string[];
  checklistTitles: string[];
}): Promise<ActionResult> {
  const title = input.title.trim();
  if (!title) return { error: "Title is required." };

  const supabase = await createServerSupabaseClient();

  // The RPC returns the existing linked action instead of creating a second
  // one; never apply this dialog's fields to that earlier action. The RPC
  // creates suggestion actions with source_resource_id = the suggestion, and
  // `actions` is readable by members (suggestion_action_context is not), so
  // snapshot the suggestion's actions before calling it. Fail closed: if the
  // snapshot cannot be read, stop before anything is created or changed.
  const { data: existingRows, error: existingError } = await supabase
    .from("actions")
    .select("id")
    .eq("source_resource_id", input.suggestionId);
  if (existingError) {
    return {
      error:
        "Could not check this suggestion's existing actions. Nothing was created — please try again.",
    };
  }
  const existingActionIds = new Set((existingRows ?? []).map((row) => row.id));

  const { data, error } = await supabase.rpc("create_suggestion_action", {
    target_suggestion_id: input.suggestionId,
    target_title: title,
    ...(input.description.trim()
      ? { target_description: input.description.trim() }
      : {}),
    target_priority: "normal",
    ...(input.dueAt ? { target_due_at: input.dueAt } : {}),
  });
  if (error) return { error: error.message };
  const actionId = data as string;

  if (existingActionIds.has(actionId)) {
    revalidateActionPaths(actionId, input.suggestionId);
    return {
      ok: true,
      id: actionId,
      existing: true,
      warning:
        "This suggestion already has a linked action. Open it to make changes.",
    };
  }

  function partialSuccess(failedStep: string, message: string): ActionResult {
    revalidateActionPaths(actionId, input.suggestionId);
    return {
      ok: true,
      id: actionId,
      warning: `${failedStep} could not be applied: ${message} The action was created — open it to finish setup.`,
    };
  }

  if (input.assigneeMembershipId) {
    const assignResult = await setActionAssignee({
      actionId,
      membershipId: input.assigneeMembershipId,
    });
    if (assignResult.error) {
      return partialSuccess("Assignee", assignResult.error);
    }
  }

  if (input.labelIds.length > 0) {
    const labelResult = await setActionLabelsForAction(
      actionId,
      input.labelIds,
    );
    if (labelResult.error) {
      return partialSuccess("Labels", labelResult.error);
    }
  }

  for (const checklistTitle of input.checklistTitles) {
    const trimmed = checklistTitle.trim();
    if (!trimmed) continue;
    const itemResult = await addActionChecklistItem(actionId, trimmed);
    if (itemResult.error) {
      return partialSuccess("Checklist", itemResult.error);
    }
  }

  revalidateActionPaths(actionId, input.suggestionId);
  return { ok: true, id: actionId };
}

/**
 * Creates an action from a CI project's Actions tab through the project RPC,
 * so it inherits the project's unit and project action context, then applies
 * the shared dialog's planner fields.
 */
export async function createProjectPlannerAction(input: {
  projectId: string;
  title: string;
  description: string;
  dueAt: string | null;
  assigneeMembershipId: string | null;
  labelIds: string[];
  checklistTitles: string[];
}): Promise<ActionResult> {
  const title = input.title.trim();
  if (!title) return { error: "Title is required." };

  const supabase = await createServerSupabaseClient();
  const description = input.description.trim();
  const { data, error } = await supabase.rpc("create_project_action", {
    target_title: title,
    target_project_id: input.projectId,
    ...(description ? { target_description: description } : {}),
    target_priority: "normal",
    ...(input.dueAt ? { target_due_at: input.dueAt } : {}),
  });
  if (error) return { error: mapProjectMutationError(error) };
  const actionId = data as string;
  if (!actionId) return { error: "The action could not be created." };

  function revalidateProjectAction() {
    revalidateActionPaths(actionId);
    revalidatePath(`/platform/projects/${input.projectId}`);
    revalidatePath("/platform/projects");
  }

  function partialSuccess(failedStep: string, message: string): ActionResult {
    revalidateProjectAction();
    return {
      ok: true,
      id: actionId,
      warning: `${failedStep} could not be applied: ${message} The action was created — open it to finish setup.`,
    };
  }

  if (input.assigneeMembershipId) {
    const assignResult = await setActionAssignee({
      actionId,
      membershipId: input.assigneeMembershipId,
    });
    if (assignResult.error) {
      return partialSuccess("Assignee", assignResult.error);
    }
  }

  if (input.labelIds.length > 0) {
    const labelResult = await setActionLabelsForAction(
      actionId,
      input.labelIds,
    );
    if (labelResult.error) {
      return partialSuccess("Labels", labelResult.error);
    }
  }

  for (const checklistTitle of input.checklistTitles) {
    const trimmed = checklistTitle.trim();
    if (!trimmed) continue;
    const itemResult = await addActionChecklistItem(actionId, trimmed);
    if (itemResult.error) {
      return partialSuccess("Checklist", itemResult.error);
    }
  }

  revalidateProjectAction();
  return { ok: true, id: actionId };
}

/**
 * Creates an action from a Problem Solving containment or countermeasure
 * through the existing problem-solving action path (module gate, RPC
 * permission checks and case links unchanged), then applies the shared
 * dialog's labels and checklist.
 */
export async function createProblemSolvingPlannerAction(input: {
  caseId: string;
  contextRole: "containment" | "countermeasure";
  containmentId: string | null;
  countermeasureId: string | null;
  title: string;
  description: string;
  expectedResult: string;
  dueAt: string | null;
  assigneeMembershipId: string | null;
  labelIds: string[];
  checklistTitles: string[];
}): Promise<ActionResult> {
  const title = input.title.trim();
  if (!title) return { error: "Title is required." };

  const description = input.description.trim();
  const expectedResult = input.expectedResult.trim();
  const created = await createProblemSolvingAction({
    caseId: input.caseId,
    title,
    contextRole: input.contextRole,
    ...(input.containmentId ? { containmentId: input.containmentId } : {}),
    ...(input.countermeasureId
      ? { countermeasureId: input.countermeasureId }
      : {}),
    ...(description ? { description } : {}),
    ...(expectedResult ? { expectedResult } : {}),
    ...(input.dueAt ? { dueAt: input.dueAt } : {}),
    ...(input.assigneeMembershipId
      ? { assigneeMembershipId: input.assigneeMembershipId }
      : {}),
  });
  if (created.error || !created.id) {
    return { error: created.error ?? "The action could not be created." };
  }
  const actionId = created.id;

  function partialSuccess(failedStep: string, message: string): ActionResult {
    revalidateActionPaths(actionId);
    return {
      ok: true,
      id: actionId,
      warning: `${failedStep} could not be applied: ${message} The action was created — open it to finish setup.`,
    };
  }

  if (input.labelIds.length > 0) {
    const labelResult = await setActionLabelsForAction(
      actionId,
      input.labelIds,
    );
    if (labelResult.error) {
      return partialSuccess("Labels", labelResult.error);
    }
  }

  for (const checklistTitle of input.checklistTitles) {
    const trimmed = checklistTitle.trim();
    if (!trimmed) continue;
    const itemResult = await addActionChecklistItem(actionId, trimmed);
    if (itemResult.error) {
      return partialSuccess("Checklist", itemResult.error);
    }
  }

  revalidateActionPaths(actionId);
  return { ok: true, id: actionId };
}

/**
 * Creates an action from a People capability gap through the existing
 * capability RPC (permission and training module checks unchanged). The RPC
 * takes no owner, labels or checklist, so the dialog does not offer them.
 */
export async function createCapabilityPlannerAction(input: {
  gapType: "training_gap" | "skill_gap" | "skill_assessment_follow_up";
  membershipId: string;
  courseId?: string;
  skillId?: string;
  title: string;
  description: string;
  dueAt: string | null;
}): Promise<ActionResult> {
  const title = input.title.trim();
  if (!title) return { error: "Title is required." };

  const description = input.description.trim();
  const created = await createCapabilityAction({
    title,
    gapType: input.gapType,
    membershipId: input.membershipId,
    ...(input.courseId ? { courseId: input.courseId } : {}),
    ...(input.skillId ? { skillId: input.skillId } : {}),
    ...(description ? { description } : {}),
    ...(input.dueAt ? { dueAt: input.dueAt } : {}),
  });
  if ("error" in created && created.error) return { error: created.error };
  if (!("actionId" in created) || !created.actionId) {
    return { error: "The action could not be created." };
  }
  return { ok: true, id: created.actionId };
}

export async function createFiveSPlannerAction(input: {
  auditId: string;
  sectionId: string;
  questionId: string;
  title: string;
  description: string;
  dueAt: string | null;
  assigneeMembershipId: string | null;
  idempotencyKey: string;
  labelIds: string[];
  checklistTitles: string[];
}): Promise<ActionResult> {
  const canCreate = await currentMemberHasPermission(
    ACTIONS_PERMISSIONS.create,
  );
  if (!canCreate) {
    return { error: "You do not have permission to create actions." };
  }

  const title = input.title.trim();
  if (!title) return { error: "Title is required." };

  const ownership = requireRaisedActionOwnership(input);
  if (ownership.error) return { error: ownership.error };

  const supabase = await createServerSupabaseClient();
  const rpcArgs: {
    target_title: string;
    target_audit_id: string;
    target_assignee_membership_id: string;
    target_due_at: string;
    target_idempotency_key: string;
    target_section_id: string;
    target_question_id: string;
    target_description?: string;
    target_priority?: string;
  } = {
    target_title: title,
    target_audit_id: input.auditId,
    target_assignee_membership_id: input.assigneeMembershipId!,
    target_due_at: input.dueAt!,
    target_idempotency_key: input.idempotencyKey,
    target_section_id: input.sectionId,
    target_question_id: input.questionId,
    target_priority: "normal",
  };
  if (input.description.trim()) {
    rpcArgs.target_description = input.description.trim();
  }

  const { data, error } = await supabase.rpc("create_five_s_action", rpcArgs);
  if (error) return { error: mapActionMutationError(error) };
  const actionId = data as string;

  function partialSuccess(failedStep: string, message: string): ActionResult {
    revalidateActionPaths(actionId);
    return {
      ok: true,
      id: actionId,
      warning: `${failedStep} could not be applied: ${message} The action was created — open it to finish setup.`,
    };
  }

  if (input.labelIds.length > 0) {
    const labelResult = await setActionLabelsForAction(
      actionId,
      input.labelIds,
    );
    if (labelResult.error) {
      return partialSuccess("Labels", labelResult.error);
    }
  }

  for (const checklistTitle of input.checklistTitles) {
    const trimmed = checklistTitle.trim();
    if (!trimmed) continue;
    const itemResult = await addActionChecklistItem(actionId, trimmed);
    if (itemResult.error) {
      return partialSuccess("Checklist", itemResult.error);
    }
  }

  revalidateActionPaths(actionId);
  return { ok: true, id: actionId };
}

export async function createGembaPlannerAction(input: {
  walkId: string;
  sectionId?: string | null;
  questionId?: string | null;
  observationId?: string | null;
  title: string;
  description: string;
  dueAt: string | null;
  assigneeMembershipId: string | null;
  idempotencyKey: string;
  labelIds: string[];
  checklistTitles: string[];
}): Promise<ActionResult> {
  const canCreate = await currentMemberHasPermission(
    ACTIONS_PERMISSIONS.create,
  );
  if (!canCreate) {
    return { error: "You do not have permission to create actions." };
  }

  const title = input.title.trim();
  if (!title) return { error: "Title is required." };

  const ownership = requireRaisedActionOwnership(input);
  if (ownership.error) return { error: ownership.error };

  const supabase = await createServerSupabaseClient();
  const rpcArgs: {
    target_title: string;
    target_walk_id: string;
    target_assignee_membership_id: string;
    target_due_at: string;
    target_idempotency_key: string;
    target_section_id?: string;
    target_question_id?: string;
    target_observation_id?: string;
    target_description?: string;
    target_priority?: string;
  } = {
    target_title: title,
    target_walk_id: input.walkId,
    target_assignee_membership_id: input.assigneeMembershipId!,
    target_due_at: input.dueAt!,
    target_idempotency_key: input.idempotencyKey,
    target_priority: "normal",
  };
  if (input.sectionId) rpcArgs.target_section_id = input.sectionId;
  if (input.questionId) rpcArgs.target_question_id = input.questionId;
  if (input.observationId) rpcArgs.target_observation_id = input.observationId;
  if (input.description.trim()) {
    rpcArgs.target_description = input.description.trim();
  }

  const { data, error } = await supabase.rpc("create_gemba_action", rpcArgs);
  if (error) return { error: mapActionMutationError(error) };
  const actionId = data as string;

  function partialSuccess(failedStep: string, message: string): ActionResult {
    revalidateActionPaths(actionId);
    return {
      ok: true,
      id: actionId,
      warning: `${failedStep} could not be applied: ${message} The action was created — open it to finish setup.`,
    };
  }

  if (input.labelIds.length > 0) {
    const labelResult = await setActionLabelsForAction(
      actionId,
      input.labelIds,
    );
    if (labelResult.error) {
      return partialSuccess("Labels", labelResult.error);
    }
  }

  for (const checklistTitle of input.checklistTitles) {
    const trimmed = checklistTitle.trim();
    if (!trimmed) continue;
    const itemResult = await addActionChecklistItem(actionId, trimmed);
    if (itemResult.error) {
      return partialSuccess("Checklist", itemResult.error);
    }
  }

  revalidateActionPaths(actionId);
  return { ok: true, id: actionId };
}

export async function initiateActionEvidenceUpload(
  actionId: string,
  filename: string,
  mimeType: string,
  byteSize: number,
) {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.rpc("initiate_attachment_upload", {
    target_resource_id: actionId,
    target_filename: filename,
    target_mime_type: mimeType,
    target_byte_size: byteSize,
  });

  if (error) return { error: mapActionMutationError(error) };

  const row = (
    data as Array<{ attachment_id: string; storage_object_path: string }>
  )[0];

  if (!row) return { error: "Upload initiation failed" };

  return {
    attachmentId: row.attachment_id,
    storagePath: row.storage_object_path,
  };
}

export async function confirmActionEvidenceUpload(
  actionId: string,
  attachmentId: string,
) {
  const supabase = await createServerSupabaseClient();
  const { error } = await supabase.rpc("confirm_attachment_upload", {
    target_attachment_id: attachmentId,
  });

  if (error) return { error: mapActionMutationError(error) };

  revalidateActionPaths(actionId);
  return {};
}

export type ActionCommentAuthor = {
  membership_id: string;
  display_name: string;
  avatar_url: string | null;
};

type ActionSheetPayload = {
  detail: ActionDetail;
  comments: ActionPlannerComment[];
  legacyComments: CommentRow[];
  evidence: EvidenceItem[];
  assignablePeople: AssignablePerson[];
  canUploadEvidence: boolean;
  canPostComments: boolean;
  currentCommentAuthor: ActionCommentAuthor | null;
  assigneeAvatarUrl: string | null;
  fiveSQuestionPrompt: string | null;
  projectPicker?: ProjectPickerOptions;
};

export async function loadActionSheetPayload(
  actionId: string,
): Promise<{ error?: string; payload?: ActionSheetPayload }> {
  const supabase = await createServerSupabaseClient();
  const { data: detail, error } = await callActionRpc<ActionDetail>(
    supabase,
    "get_action_detail",
    { target_action_id: actionId },
  );

  if (error || !detail) {
    return {
      error: error
        ? mapActionMutationError(error)
        : "This action could not be loaded.",
    };
  }

  const { data: actionFields } = await supabase
    .from("actions")
    .select("expected_result")
    .eq("id", detail.id)
    .maybeSingle();

  const canUploadEvidence =
    await currentMemberHasPermission("attachments.upload");
  const canPostComments = await currentMemberHasPermission("comments.create");
  const canAssign = await currentMemberHasPermission(
    ACTIONS_PERMISSIONS.assign,
  );

  const { data: comments } = await supabase
    .from("comments")
    .select("id, body, created_at, author_membership_id")
    .eq("target_resource_id", actionId)
    .order("created_at");

  const { data: evidence } = await supabase
    .from("attachments")
    .select("id, filename, mime_type, byte_size, storage_object_path")
    .eq("target_resource_id", actionId)
    .eq("lifecycle", "active")
    .order("created_at");
  const { data: inherited, error: inheritedError } = await supabase
    .from("gemba_action_evidence")
    .select(
      "attachments(id, filename, mime_type, byte_size, storage_object_path, lifecycle)",
    )
    .eq("action_id", actionId);
  if (inheritedError) return { error: "Action evidence could not be loaded." };
  const actionEvidence = [
    ...(evidence ?? []),
    ...(inherited ?? []).flatMap((row) =>
      row.attachments?.lifecycle === "active" ? [row.attachments] : [],
    ),
  ];

  let assignablePeople: AssignablePerson[] = [];
  if (canAssign && detail.permissions.can_assign) {
    const { data: directory } = await supabase.rpc("get_people_directory", {
      target_page: 1,
      target_page_size: 200,
    });
    type AssignDirectoryPayload = {
      people?: Array<{
        membership_id: string;
        display_name: string | null;
        avatar_url?: string | null;
      }>;
    };
    const people = (directory as AssignDirectoryPayload | null)?.people ?? [];
    assignablePeople = people.map((person) => ({
      membership_id: person.membership_id,
      display_name: person.display_name?.trim() || "Team member",
      avatar_url: person.avatar_url ?? null,
    }));

    for (const assignee of detail.assignees) {
      if (
        !assignablePeople.some(
          (person) => person.membership_id === assignee.membership_id,
        )
      ) {
        assignablePeople.push({
          membership_id: assignee.membership_id,
          display_name: assignee.display_name,
        });
      }
    }
  }

  const { data: directory } = await supabase.rpc("get_people_directory", {
    target_page: 1,
    target_page_size: 500,
  });
  type DirectoryPayload = {
    people?: Array<{
      membership_id: string;
      display_name: string | null;
      avatar_url?: string | null;
    }>;
  };
  const directoryPeople = (directory as DirectoryPayload | null)?.people ?? [];
  const peopleById = new Map(
    directoryPeople.map((person) => [person.membership_id, person]),
  );

  const enrichedComments: ActionPlannerComment[] = (comments ?? []).map(
    (row) => {
      const author = peopleById.get(row.author_membership_id);
      return {
        id: row.id,
        body: row.body,
        created_at: row.created_at,
        author_membership_id: row.author_membership_id,
        author_display_name: author?.display_name?.trim() || "Team member",
        author_avatar_url: author?.avatar_url ?? null,
      };
    },
  );

  const { data: ownProfile } = await supabase.rpc("get_own_membership_profile");
  type OwnMembership = {
    membership_id?: string;
    display_name?: string | null;
  };
  const own = ownProfile as OwnMembership | null;
  const ownMembershipId = own?.membership_id ?? null;
  const ownFromDirectory = ownMembershipId
    ? peopleById.get(ownMembershipId)
    : undefined;
  const currentCommentAuthor: ActionCommentAuthor | null = ownMembershipId
    ? {
        membership_id: ownMembershipId,
        display_name:
          ownFromDirectory?.display_name?.trim() ||
          own?.display_name?.trim() ||
          "Team member",
        avatar_url: ownFromDirectory?.avatar_url ?? null,
      }
    : null;

  const assigneeMembershipId = detail.assignees[0]?.membership_id ?? null;
  const assigneeAvatarUrl = assigneeMembershipId
    ? (peopleById.get(assigneeMembershipId)?.avatar_url ?? null)
    : null;

  let fiveSQuestionPrompt: string | null = null;
  if (
    detail.source?.resource_type === "five_s_audit" &&
    detail.source_resource_id
  ) {
    const { data: fiveSContext } = await supabase
      .from("five_s_action_context")
      .select("question_id")
      .eq("action_id", actionId)
      .maybeSingle();
    if (fiveSContext?.question_id) {
      const { data: question } = await supabase
        .from("template_questions")
        .select("prompt")
        .eq("id", fiveSContext.question_id)
        .maybeSingle();
      fiveSQuestionPrompt = question?.prompt ?? null;
    }
  }

  const projectPicker = detail.permissions.can_update
    ? await loadProjectPickerOptions(undefined, {
        siteUnitId: detail.site_unit_id,
        forAction: true,
      })
    : undefined;

  return {
    payload: {
      detail: {
        ...detail,
        expected_result: actionFields?.expected_result ?? null,
      },
      ...(projectPicker ? { projectPicker } : {}),
      comments: enrichedComments,
      legacyComments: (comments ?? []) as CommentRow[],
      evidence: actionEvidence
        .filter((item) => item.byte_size != null)
        .map((item): ActionSheetPayload["evidence"][number] => ({
          id: item.id,
          filename: item.filename,
          mime_type: item.mime_type,
          byte_size: item.byte_size as number,
          storage_object_path: item.storage_object_path,
        })),
      assignablePeople,
      canUploadEvidence,
      canPostComments,
      currentCommentAuthor,
      assigneeAvatarUrl,
      fiveSQuestionPrompt,
    },
  };
}
