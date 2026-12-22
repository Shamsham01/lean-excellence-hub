import { workspaceSetupCiMethodologyOptions } from "./ci-methodology-starters";
import { actionStatusLabel, actionPriorityLabel } from "@/lib/actions/status";
import { COMMON_UNIT_TYPES } from "@/modules/organisation/unit-types";
import type {
  WorkspaceQuestion,
  WorkspaceQuestionCard,
  WorkspaceRecordProposal,
} from "@/platform/ai/workspace-interactive";

import {
  WORKSPACE_DRAFT_QUESTION_FIELDS,
  WORKSPACE_ACTION_UPDATE_STATUSES,
  WORKSPACE_ACTION_PRIORITIES,
} from "@/platform/ai/workspace-interactive";

import type {
  ShopfloorStartOptions,
  ShopfloorKind,
} from "./shopfloor-start-options";
import type { MaturityAssessmentOptions } from "./maturity-assessment-options";
import type { WorkspaceFormOptions } from "./form-options";

const uuidInText = /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi;

export function workspaceSetupAreaOptions(
  names: readonly string[] = [],
): Array<{ id: string; name: string }> {
  const clean = names.filter(
    (name) =>
      name.trim() === name &&
      name.length > 0 &&
      name.length <= 80 &&
      !/[<>]|\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/iu.test(name) &&
      !["all_site_areas", "all areas at this site"].includes(
        name.toLowerCase(),
      ),
  );
  const normalise = (name: string) => name.normalize("NFKC").toLowerCase();
  const counts = new Map<string, number>();
  for (const name of clean) {
    const key = normalise(name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return names.length
    ? [
        { id: "all_site_areas", name: "All areas at this site" },
        ...clean
          .filter((name) => counts.get(normalise(name)) === 1)
          .slice(0, 5)
          .map((name) => ({ id: name, name })),
      ]
    : [];
}

export function workspaceSetupInviteOptions(
  options: readonly { value: string; label: string }[] = [],
) {
  return options
    .slice(0, 6)
    .map(({ value, label }) => ({ id: value, name: label }));
}

export function workspaceSetupSkillsPackOptions() {
  return [
    { id: "leh-general-manufacturing-skills", name: "General manufacturing" },
    { id: "leh-food-production-skills", name: "Food production" },
  ];
}

export function workspaceDraftOptionMap(
  formOptions: WorkspaceFormOptions | undefined,
): Record<
  (typeof WORKSPACE_DRAFT_QUESTION_FIELDS)[number],
  { id: string; name: string }[]
> {
  const ps = formOptions?.problemSolving;
  const project = formOptions?.projects;
  const a = ps && !("unavailable" in ps) ? ps : undefined;
  const b = project && !("unavailable" in project) ? project : undefined;
  const enums = (values: readonly string[] = []) =>
    values.map((id) => ({
      id,
      name: id.charAt(0).toUpperCase() + id.slice(1),
    }));
  const owners = (
    values: { membershipId: string; displayName: string }[] = [],
  ) => values.map((o) => ({ id: o.membershipId, name: o.displayName }));
  return {
    problem_solving_unit_id: a?.units ?? [],
    problem_solving_owner_membership_id: owners(a?.owners),
    problem_solving_method_version_id:
      a?.methods.map((m) => ({
        id: m.methodVersionId,
        name: m.name + " v" + m.versionNumber,
      })) ?? [],
    problem_solving_priority: enums(a?.priorities),
    problem_solving_severity: enums(a?.severities),
    project_unit_id: b?.units ?? [],
    project_owner_membership_id: owners(b?.owners),
    project_methodology_version_id:
      b?.methodologies.map((m) => ({
        id: m.methodologyVersionId,
        name: m.label,
      })) ?? [],
    project_priority: enums(b?.priorities),
  };
}

export function workspaceMaturityAssessmentOptionMap(
  options?: MaturityAssessmentOptions,
) {
  return {
    setup_maturity_assessment_type: (options?.types ?? []).map((id) => ({
      id,
      name: id === "self" ? "Self assessment" : "Formal assessment",
    })),
    setup_maturity_framework: (options?.frameworks ?? []).map((name) => ({
      id: name,
      name,
    })),
  };
}

export function workspaceShopfloorOptionMap(
  options?: ShopfloorStartOptions,
  kind?: ShopfloorKind,
) {
  const map = (names: string[]) =>
    names.slice(0, 6).map((name) => ({ id: name, name }));
  return {
    setup_five_s_standard: map(options?.fiveS.templates ?? []),
    setup_gemba_definition: map(options?.gemba.templates ?? []),
    setup_shopfloor_unit: map([
      ...new Set(
        kind
          ? (options?.[kind].units ?? [])
          : [...(options?.fiveS.units ?? []), ...(options?.gemba.units ?? [])],
      ),
    ]),
  };
}

export function groundWorkspaceQuestionCard(
  card: WorkspaceQuestionCard | undefined,
  formOptions: WorkspaceFormOptions | undefined,
  setupAreaNames?: readonly string[],
  inviteOptions?: readonly { value: string; label: string }[],
  maturityOptions?: MaturityAssessmentOptions,
  shopfloorOptions?: ShopfloorStartOptions,
  shopfloorKind?: ShopfloorKind,
  actionUpdateInChat = false,
): { card?: WorkspaceQuestionCard; messages: string[] } {
  const suggestions = formOptions?.suggestions;
  const actions = formOptions?.actions;
  const questions: WorkspaceQuestion[] = [];
  const messages: string[] = [];
  for (const question of card?.questions ?? []) {
    const field = question.field_key;
    let allowed: Map<string | null, string> | undefined;
    let emptyMessage: string | undefined;
    const draftFields = workspaceDraftOptionMap(formOptions);
    if (field && Object.hasOwn(draftFields, field)) {
      const allowedOptions = draftFields[field as keyof typeof draftFields];
      const selected = question.options.flatMap(({ value }) =>
        allowedOptions.filter((o) => o.id === value),
      );
      const ordered = [
        ...new Map(
          [...selected, ...allowedOptions].map((o) => [o.id, o]),
        ).values(),
      ];
      const options = ordered
        .slice(0, 6)
        .map(({ id, name }) => ({
          value: id,
          label: name.replace(uuidInText, "").trim(),
        }))
        .filter((o) => o.label);
      const prompt = question.prompt.replace(uuidInText, "").trim();
      if (options.length && prompt)
        questions.push({ ...question, prompt, options, allow_custom: false });
      else
        messages.push(
          "No permitted options are available for this draft field. Choose a specific site or check your permissions and configuration.",
        );
      continue;
    }
    if (field === "suggestion_impact" || field === "suggestion_effort") {
      questions.push({
        ...question,
        prompt: question.prompt.replace(uuidInText, "").trim(),
        options: ["low", "medium", "high"].map((value) => ({
          value,
          label: value[0]!.toUpperCase() + value.slice(1),
        })),
        allow_custom: false,
      });
      continue;
    }
    // Schedule catalogues are resolved by the schedule preparer (no model options or IDs).
    if (
      field?.startsWith("schedule_") ||
      field?.startsWith("suggestion_review_") ||
      field === "suggestion_reference" ||
      field === "suggestion_employee_feedback" ||
      field === "suggestion_impact" ||
      field === "suggestion_effort"
    ) {
      questions.push({
        ...question,
        prompt: question.prompt.replace(uuidInText, "").trim(),
        options: [],
        allow_custom: true,
      });
      continue;
    }
    if (field === "action_status") {
      questions.push({
        ...question,
        prompt: question.prompt.replace(uuidInText, "").trim(),
        options: WORKSPACE_ACTION_UPDATE_STATUSES.map((value) => ({
          value,
          label: actionStatusLabel(value),
        })),
        allow_custom: false,
      });
      continue;
    }
    if (field === "action_reference" || field === "action_assignee") {
      questions.push({
        ...question,
        prompt: question.prompt.replace(uuidInText, "").trim(),
        options: [],
        allow_custom: true,
      });
      continue;
    }
    if (
      field === "priority" &&
      actionUpdateInChat &&
      (!actions || "unavailable" in actions)
    ) {
      questions.push({
        ...question,
        prompt: question.prompt.replace(uuidInText, "").trim(),
        options: WORKSPACE_ACTION_PRIORITIES.map((value) => ({
          value,
          label: actionPriorityLabel(value),
        })),
        allow_custom: false,
      });
      continue;
    }
    if (field === "programme_version_id" || field === "category_id") {
      const published =
        suggestions && !("unavailable" in suggestions) && suggestions.canSubmit
          ? field === "programme_version_id"
            ? suggestions.programmes
            : suggestions.categories
          : [];
      allowed = new Map(published.map(({ id, name }) => [id, name]));
      emptyMessage = !suggestions
        ? "You don't have permission to submit suggestions here."
        : "unavailable" in suggestions
          ? "Suggestion form options couldn't be loaded. Please try again."
          : !suggestions.canSubmit
            ? suggestions.reason ||
              "Please assign a primary work area before submitting a suggestion."
            : field === "programme_version_id"
              ? "No published programme was available among the proposed options for this site."
              : "No active category was available among the proposed options.";
    } else if (field === "priority" || field === "assignee_membership_id") {
      const available =
        actions && !("unavailable" in actions) ? actions : undefined;
      allowed = new Map(
        field === "priority"
          ? available?.priorities.map((priority) => [
              priority,
              priority[0]!.toUpperCase() + priority.slice(1),
            ])
          : available?.assignees.map(({ membershipId, displayName }) => [
              membershipId,
              displayName,
            ]),
      );
      if (available && field === "assignee_membership_id")
        allowed.set(null, "Unassigned");
      emptyMessage = available
        ? "No allowed option was available for this action field."
        : "Action form options aren't available in this workspace.";
    }
    const prompt = question.prompt.replace(uuidInText, "").trim();
    if (!prompt) continue;
    if (field === "unit_type") {
      questions.push({
        ...question,
        prompt,
        options: COMMON_UNIT_TYPES.map(({ label, value }) => ({
          label,
          value,
        })),
        allow_custom: false,
      });
      continue;
    }
    if (
      field === "setup_maturity_assessment_type" ||
      field === "setup_maturity_framework"
    ) {
      const options = workspaceMaturityAssessmentOptionMap(maturityOptions)[
        field
      ].map(({ id, name }) => ({ value: id, label: name }));
      if (options.length)
        questions.push({ ...question, prompt, options, allow_custom: false });
      else
        messages.push(
          "No permitted site Maturity assessment options are available. Check the site's permissions and published frameworks.",
        );
      continue;
    }
    if (
      field === "setup_five_s_standard" ||
      field === "setup_gemba_definition" ||
      field === "setup_shopfloor_unit"
    ) {
      const kind = card?.questions.some(
        (q) => q.field_key === "setup_five_s_standard",
      )
        ? "fiveS"
        : card?.questions.some((q) => q.field_key === "setup_gemba_definition")
          ? "gemba"
          : shopfloorKind;
      const options = workspaceShopfloorOptionMap(shopfloorOptions, kind)[
        field
      ].map(({ id, name }) => ({ value: id, label: name }));
      if (options.length)
        questions.push({ ...question, prompt, options, allow_custom: false });
      else
        messages.push(
          "No permitted shop-floor options are available at this site. Check applicable published standards or definitions and permissions.",
        );
      continue;
    }
    if (field === "setup_ci_methodology") {
      questions.push({
        ...question,
        prompt,
        options: workspaceSetupCiMethodologyOptions().map(({ id, name }) => ({
          value: id,
          label: name,
        })),
        allow_custom: false,
      });
      continue;
    }
    if (field === "setup_invite_access" || field === "setup_skills_pack") {
      const options = (
        field === "setup_invite_access"
          ? workspaceSetupInviteOptions(inviteOptions)
          : workspaceSetupSkillsPackOptions()
      ).map(({ id, name }) => ({ value: id, label: name }));
      if (options.length)
        questions.push({ ...question, prompt, options, allow_custom: false });
      else messages.push("No delegatable access is available for this site.");
      continue;
    }
    if (field === "setup_areas") {
      const options = workspaceSetupAreaOptions(setupAreaNames).map(
        ({ id, name }) => ({ label: name, value: id }),
      );
      if (options.length)
        questions.push({ ...question, prompt, options, allow_custom: false });
      else
        messages.push(
          "Set up active areas at this site before choosing where the starter applies.",
        );
      continue;
    }
    if (
      field === "unit_name" ||
      field === "unit_parent" ||
      field === "setup_category_names" ||
      field === "setup_programme_name" ||
      field === "setup_review_target_days" ||
      field === "setup_invite_email" ||
      field === "setup_invite_name" ||
      field === "setup_threshold"
    ) {
      questions.push({ ...question, prompt, options: [], allow_custom: true });
      continue;
    }
    if (!allowed) {
      const options = question.options.flatMap(({ label, value }) => {
        const cleanLabel = label.replace(uuidInText, "").trim();
        return cleanLabel
          ? [
              {
                label: cleanLabel,
                value: value?.replace(uuidInText, "").trim() || null,
              },
            ]
          : [];
      });
      if (options.length || question.allow_custom)
        questions.push({ ...question, prompt, options });
      continue;
    }
    const seen = new Set<string | null>();
    const options = question.options.flatMap(({ value }) => {
      const label = allowed.get(value)?.replace(uuidInText, "").trim();
      if (!label || seen.has(value)) return [];
      seen.add(value);
      return [{ value, label }];
    });
    if (!options.length) {
      if (emptyMessage && !messages.includes(emptyMessage))
        messages.push(emptyMessage);
      continue;
    }
    questions.push({ ...question, prompt, options, allow_custom: false });
  }
  return { ...(questions.length ? { card: { questions } } : {}), messages };
}

type Preview =
  | { ok: true; rows: { label: string; value: string }[] }
  | { ok: false; message: string };

export function validateWorkspaceRecordProposal(
  proposal: Extract<
    WorkspaceRecordProposal,
    { type: "suggestion.create" | "action.create" }
  >,
  formOptions: WorkspaceFormOptions | undefined,
): Preview {
  const row = (label: string, value: string | null | undefined) => ({
    label,
    value: value?.replace(uuidInText, "").trim() || "Not specified",
  });
  if (proposal.type === "suggestion.create") {
    const options = formOptions?.suggestions;
    if (!options)
      return {
        ok: false,
        message: "You don't have permission to submit suggestions here.",
      };
    if ("unavailable" in options)
      return {
        ok: false,
        message:
          "Suggestion form options couldn't be loaded. Please try again.",
      };
    if (!options.canSubmit)
      return {
        ok: false,
        message:
          options.reason ||
          "Your primary work area must be set before submitting a suggestion.",
      };
    const draft = proposal.suggestion;
    const programme = options.programmes.find(
      ({ id }) => id === draft.programme_version_id,
    );
    const category = options.categories.find(
      ({ id }) => id === draft.category_id,
    );
    if (!programme)
      return {
        ok: false,
        message:
          "Choose a currently available suggestion programme for this site.",
      };
    if (!category)
      return { ok: false, message: "Choose an active suggestion category." };
    return {
      ok: true,
      rows: [
        row("Title", draft.title || draft.proposed_idea.slice(0, 80)),
        row("Programme", programme.name),
        row("Category", category.name),
        row("What you noticed", draft.problem_or_opportunity),
        row("What you would change", draft.proposed_idea),
        row("Expected benefit", draft.expected_benefit_summary),
        row(
          "Site / primary work area",
          options.primaryUnitName || "Your primary work area",
        ),
      ],
    };
  }
  const options = formOptions?.actions;
  if (!options)
    return {
      ok: false,
      message: "You don't have permission to create actions here.",
    };
  if ("unavailable" in options)
    return {
      ok: false,
      message: "Action form options couldn't be loaded. Please try again.",
    };
  const draft = proposal.action;
  if (!options.priorities.includes(draft.priority))
    return { ok: false, message: "Choose a valid action priority." };
  const assignee = draft.assignee_membership_id
    ? options.assignees.find(
        ({ membershipId }) => membershipId === draft.assignee_membership_id,
      )
    : undefined;
  if (draft.assignee_membership_id && !assignee)
    return {
      ok: false,
      message:
        "Choose an available assignee for this site or leave the action unassigned.",
    };
  return {
    ok: true,
    rows: [
      row("Title", draft.title),
      row("Description", draft.description),
      row("Site", options.site ?? "All sites (not tied to a site)"),
      row(
        "Priority",
        draft.priority[0]!.toUpperCase() + draft.priority.slice(1),
      ),
      row("Due date", draft.due_date),
      row("Assignee", assignee?.displayName ?? "Unassigned"),
    ],
  };
}
