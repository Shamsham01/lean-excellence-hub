import { HYPOTHESIS_CATEGORIES } from "@/lib/problem-solving/hypothesis";

export const FISHBONE_OPEN_STORAGE_PREFIX = "pps-fishbone-open:";
export const FISHBONE_TWO_COLUMN_MIN_WIDTH = 672;
export const FISHBONE_THREE_COLUMN_MIN_WIDTH = 1024;

export function fishboneOpenStorageKey(caseId: string): string {
  return `${FISHBONE_OPEN_STORAGE_PREFIX}${caseId}`;
}

export function fishboneColumnCount(canvasWidth: number | null): 1 | 2 | 3 {
  if (canvasWidth == null || canvasWidth < FISHBONE_TWO_COLUMN_MIN_WIDTH) {
    return 1;
  }
  if (canvasWidth < FISHBONE_THREE_COLUMN_MIN_WIDTH) {
    return 2;
  }
  return 3;
}

export function defaultFishboneCategoryOpen(options: {
  category: string;
  canvasWidth: number | null;
  causeCountByCategory: ReadonlyMap<string, number>;
}): boolean {
  const hasCauses =
    (options.causeCountByCategory.get(options.category) ?? 0) > 0;
  if (fishboneColumnCount(options.canvasWidth) === 1) {
    const firstWithCauses = HYPOTHESIS_CATEGORIES.find(
      (category) => (options.causeCountByCategory.get(category) ?? 0) > 0,
    );
    return firstWithCauses === options.category;
  }
  return hasCauses;
}

export function isFishboneCategoryOpen(options: {
  category: string;
  canvasWidth: number | null;
  causeCountByCategory: ReadonlyMap<string, number>;
  overrides: Readonly<Record<string, boolean>>;
}): boolean {
  if (
    Object.prototype.hasOwnProperty.call(options.overrides, options.category)
  ) {
    return options.overrides[options.category] === true;
  }
  return defaultFishboneCategoryOpen(options);
}

export function readFishboneOpenOverrides(
  caseId: string,
): Record<string, boolean> {
  if (typeof window === "undefined") {
    return {};
  }
  try {
    const raw = window.localStorage.getItem(fishboneOpenStorageKey(caseId));
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const overrides: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "boolean") {
        overrides[key] = value;
      }
    }
    return overrides;
  } catch {
    return {};
  }
}

export function writeFishboneOpenOverrides(
  caseId: string,
  overrides: Record<string, boolean>,
): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(
      fishboneOpenStorageKey(caseId),
      JSON.stringify(overrides),
    );
  } catch {
    // ignore quota / private mode
  }
}
