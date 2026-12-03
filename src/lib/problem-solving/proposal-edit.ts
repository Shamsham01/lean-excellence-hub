import {
  HYPOTHESIS_CATEGORIES,
  hypothesisCategoryLabel,
} from "@/lib/problem-solving/hypothesis";

/**
 * Inline editing for pending Lean AI proposals. The human edits the draft text
 * on the card and the edited payload is what Accept saves (acceptAiProposal
 * already validates and persists the payload it is given).
 */

export type ProposalEditField = {
  /** Path in the payload: "statement", or "steps.1.label". */
  path: string;
  label: string;
  value: string;
  required: boolean;
  multiline: boolean;
  options?: ReadonlyArray<{ value: string; label: string }>;
};

type FieldSpec = {
  key: string;
  label: string;
  required?: boolean;
  multiline?: boolean;
};

const TEST_PLAN_FIELDS: FieldSpec[] = [
  {
    key: "test_question",
    label: "Test question",
    required: true,
    multiline: true,
  },
  {
    key: "expected_result",
    label: "Expected result",
    required: true,
    multiline: true,
  },
  { key: "method", label: "Verification method", required: true },
];

const TEXT_FIELDS: Record<string, FieldSpec[]> = {
  problem_statement: [
    {
      key: "statement",
      label: "Problem statement",
      required: true,
      multiline: true,
    },
  ],
  target_condition: [
    {
      key: "statement",
      label: "Target condition",
      required: true,
      multiline: true,
    },
  ],
  current_condition_item: [
    { key: "statement", label: "Fact", required: true, multiline: true },
  ],
  hypothesis: [
    { key: "statement", label: "Hypothesis", required: true, multiline: true },
    { key: "rationale", label: "Rationale / how to test", multiline: true },
  ],
  hypothesis_test: TEST_PLAN_FIELDS,
  containment: [
    {
      key: "description",
      label: "Containment",
      required: true,
      multiline: true,
    },
    { key: "rationale", label: "Rationale", multiline: true },
  ],
  countermeasure: [
    { key: "title", label: "Countermeasure", required: true },
    { key: "description", label: "Description", multiline: true },
  ],
  universal_action: [
    { key: "title", label: "Action", required: true },
    { key: "description", label: "Description", multiline: true },
  ],
  effectiveness_check: [
    { key: "criterion", label: "Criterion", required: true, multiline: true },
  ],
  sustainment_item: [
    { key: "what", label: "What to sustain", required: true, multiline: true },
    { key: "check_method", label: "Check method", multiline: true },
  ],
  lessons_learned: [
    {
      key: "what_happened",
      label: "What happened",
      required: true,
      multiline: true,
    },
    {
      key: "what_learned",
      label: "What we learned",
      required: true,
      multiline: true,
    },
  ],
  fishbone_cause: [
    { key: "label", label: "Cause", required: true, multiline: true },
  ],
};

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function proposalSupportsInlineEdit(proposalType: string): boolean {
  return proposalType === "five_why_chain" || proposalType in TEXT_FIELDS;
}

export function editableProposalFields(
  proposalType: string,
  payload: Record<string, unknown>,
): ProposalEditField[] {
  if (proposalType === "five_why_chain") {
    const steps = Array.isArray(payload.steps) ? payload.steps : [];
    const fields: ProposalEditField[] = [];
    if (typeof payload.extends_analysis_id !== "string") {
      fields.push({
        path: "title",
        label: "Chain title",
        value: asText(payload.title),
        required: false,
        multiline: false,
      });
    }
    steps.forEach((step, index) => {
      const row = (step ?? {}) as Record<string, unknown>;
      fields.push({
        path: `steps.${index}.label`,
        label: `Why ${index + 1}`,
        value: asText(row.label),
        required: true,
        multiline: true,
      });
      fields.push({
        path: `steps.${index}.evidence`,
        label: `Why ${index + 1} — evidence / how to verify`,
        value: asText(row.evidence),
        required: false,
        multiline: true,
      });
    });
    fields.push({
      path: "root_cause_summary",
      label: "Candidate root cause (saved as a hypothesis)",
      value: asText(payload.root_cause_summary),
      required: false,
      multiline: true,
    });
    return fields;
  }

  const specs = TEXT_FIELDS[proposalType] ?? [];
  const fields: ProposalEditField[] = specs.map((spec) => ({
    path: spec.key,
    label: spec.label,
    value: asText(payload[spec.key]),
    required: spec.required ?? false,
    multiline: spec.multiline ?? false,
  }));
  if (
    proposalType === "hypothesis" &&
    payload.first_test &&
    typeof payload.first_test === "object"
  ) {
    const firstTest = payload.first_test as Record<string, unknown>;
    fields.push(
      ...TEST_PLAN_FIELDS.map((spec) => ({
        path: `first_test.${spec.key}`,
        label: spec.label,
        value: asText(firstTest[spec.key]),
        required: spec.required ?? false,
        multiline: spec.multiline ?? false,
      })),
    );
  }
  if (proposalType === "fishbone_cause") {
    fields.push({
      path: "category",
      label: "Category",
      value: asText(payload.category),
      required: true,
      multiline: false,
      options: HYPOTHESIS_CATEGORIES.map((value) => ({
        value,
        label: hypothesisCategoryLabel(value),
      })),
    });
  }
  return fields;
}

export type ProposalEditResult =
  { ok: true; payload: Record<string, unknown> } | { ok: false; error: string };

/** Applies edited field values to a copy of the payload. */
export function applyProposalEdits(
  proposalType: string,
  payload: Record<string, unknown>,
  values: Record<string, string>,
): ProposalEditResult {
  const fields = editableProposalFields(proposalType, payload);
  const next: Record<string, unknown> = structuredClone(payload);
  for (const field of fields) {
    const raw = values[field.path];
    if (raw === undefined) continue;
    const value = raw.trim();
    if (field.required && value.length === 0) {
      return { ok: false, error: `${field.label} can't be empty.` };
    }
    const parts = field.path.split(".");
    if (parts.length === 2 && parts[0] === "first_test") {
      const test = next.first_test as Record<string, unknown>;
      test[parts[1] as string] = value;
      continue;
    }
    if (parts.length === 3 && parts[0] === "steps") {
      const steps = next.steps as Array<Record<string, unknown>>;
      const step = steps[Number(parts[1])];
      if (!step) continue;
      const key = parts[2] as string;
      if (value.length === 0) delete step[key];
      else step[key] = value;
      continue;
    }
    if (value.length === 0) delete next[field.path];
    else next[field.path] = value;
  }
  return { ok: true, payload: next };
}
