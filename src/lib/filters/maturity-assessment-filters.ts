/**
 * URL filters for the Maturity assessments list. It uses the shared
 * portfolio filter bar so assessments can be narrowed by status and type
 * like the other registers, and the filters survive refresh and sharing.
 */
import {
  parseFilterParams,
  type FilterParamSchema,
} from "@/lib/filters/portfolio-filters";

export const MATURITY_ASSESSMENT_STATUS_OPTIONS = [
  { value: "draft", label: "Draft" },
  { value: "in_progress", label: "In progress" },
  { value: "submitted", label: "Submitted" },
  { value: "assessor_review", label: "In review" },
  { value: "approved", label: "Approved" },
  { value: "published", label: "Published" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
] as const;

export const MATURITY_ASSESSMENT_TYPE_OPTIONS = [
  { value: "self", label: "Self assessment" },
  { value: "formal", label: "Formal assessment" },
] as const;

export const MATURITY_ASSESSMENT_FILTER_SCHEMA = {
  status: {
    type: "string",
    allowed: MATURITY_ASSESSMENT_STATUS_OPTIONS.map((option) => option.value),
  },
  type: {
    type: "string",
    allowed: MATURITY_ASSESSMENT_TYPE_OPTIONS.map((option) => option.value),
  },
} as const satisfies FilterParamSchema;

export type MaturityAssessmentFilters = {
  status: string | null;
  type: string | null;
};

type SearchParamsLike =
  URLSearchParams | Record<string, string | string[] | undefined>;

/** Status and type from the URL; unknown values are ignored. */
export function parseMaturityAssessmentFilters(
  searchParams: SearchParamsLike,
): MaturityAssessmentFilters {
  const values = parseFilterParams(
    searchParams,
    MATURITY_ASSESSMENT_FILTER_SCHEMA,
  );
  return {
    status: typeof values.status === "string" ? values.status : null,
    type: typeof values.type === "string" ? values.type : null,
  };
}

export function hasMaturityAssessmentFilters(
  filters: MaturityAssessmentFilters,
): boolean {
  return Boolean(filters.status || filters.type);
}
