import {
  hypothesisCategoryLabel,
  normalizeFishboneCategory,
} from "@/lib/problem-solving/hypothesis";

/** Longest cause label shown inside the select; the full text is in the tooltip. */
export const LINKED_CAUSE_LABEL_MAX = 72;

export type FishboneCauseOption = {
  id: string;
  /** Normalised fishbone category (man, machine, …). */
  category: string;
  /** Full cause text, used for the tooltip. */
  fullLabel: string;
  /** Option text, truncated for the select. */
  label: string;
};

export function truncateCauseLabel(
  label: string,
  max = LINKED_CAUSE_LABEL_MAX,
): string {
  const trimmed = label.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

export function buildFishboneCauseOptions(
  nodes: Array<{
    id: string;
    category?: string | null;
    label: string;
    linked_hypothesis_id?: string | null;
  }>,
): FishboneCauseOption[] {
  return nodes
    .filter((node) => !node.linked_hypothesis_id)
    .map((node) => {
      const category = normalizeFishboneCategory(node.category ?? "other");
      return {
        id: node.id,
        category,
        fullLabel: `${hypothesisCategoryLabel(category)}: ${node.label.trim()}`,
        label: truncateCauseLabel(node.label),
      };
    });
}

/**
 * Cause options for the selected category. With no category chosen every
 * cause is offered (prefixed with its category so the list stays readable).
 */
export function fishboneCauseOptionsForCategory(
  options: FishboneCauseOption[],
  category: string,
): FishboneCauseOption[] {
  if (!category) {
    return options.map((option) => ({
      ...option,
      label: truncateCauseLabel(option.fullLabel),
    }));
  }
  const normalized = normalizeFishboneCategory(category);
  return options.filter((option) => option.category === normalized);
}

/** Category to auto-select when a linked cause is picked. */
export function categoryForLinkedCause(
  options: FishboneCauseOption[],
  causeId: string,
): string | null {
  if (!causeId) return null;
  return options.find((option) => option.id === causeId)?.category ?? null;
}

/** Keeps the linked cause only if it still belongs to the chosen category. */
export function reconcileLinkedCause(
  options: FishboneCauseOption[],
  category: string,
  causeId: string,
): string {
  if (!causeId || !category) return causeId;
  const cause = options.find((option) => option.id === causeId);
  if (!cause) return "";
  return cause.category === normalizeFishboneCategory(category) ? causeId : "";
}
