import { recordInSiteScope } from "@/lib/organisation/record-site-scope";

/** Query value for the Home "Benefits awaiting validation" count. */
export const BENEFITS_AWAITING_VALIDATION_ATTENTION = "awaiting_validation";

/**
 * Benefit status counted by get_benefits_overview.awaiting_validation.benefits
 * and requested from get_benefits_list.
 */
export const AWAITING_VALIDATION_BENEFIT_STATUS = "submitted";

/**
 * Realisation status counted by
 * get_benefits_overview.awaiting_validation.realisation_entries.
 * Readable through benefit_realisation_entries RLS, which uses
 * can_read_improvement_benefit. The count does not require
 * can_validate_benefit_realisation.
 */
export const AWAITING_VALIDATION_REALISATION_STATUS = "submitted";

export const AWAITING_VALIDATION_PAGE_SIZE = 25;

export type AwaitingValidationBenefitRecord = {
  id: string;
  status: string;
  siteUnitId: string | null;
};

export type AwaitingValidationEntryRecord = {
  id: string;
  status: string;
  benefitSiteUnitId: string | null;
};

export function isBenefitsAwaitingValidationAttention(
  value: string | null | undefined,
): boolean {
  return value === BENEFITS_AWAITING_VALIDATION_ATTENTION;
}

export function parseAttentionPage(value: string | undefined): number {
  return Math.min(100000, Math.max(1, Number.parseInt(value ?? "", 10) || 1));
}

export function benefitsAwaitingValidationHref(input?: {
  page?: number;
  entriesPage?: number;
}): string {
  const params = new URLSearchParams();
  params.set("attention", BENEFITS_AWAITING_VALIDATION_ATTENTION);
  if (input?.page && input.page > 1) {
    params.set("page", String(input.page));
  }
  if (input?.entriesPage && input.entriesPage > 1) {
    params.set("entriesPage", String(input.entriesPage));
  }
  const query = params.toString();
  return query ? `/platform/benefits?${query}` : "/platform/benefits";
}

/** Submitted benefits the overview counts, in the active site scope. */
export function benefitInAwaitingValidationCount(
  benefit: AwaitingValidationBenefitRecord,
  siteUnitIds: readonly string[] | null,
): boolean {
  return (
    benefit.status === AWAITING_VALIDATION_BENEFIT_STATUS &&
    recordInSiteScope(benefit.siteUnitId, siteUnitIds)
  );
}

/**
 * Submitted realisation entries the overview counts. Assignment and
 * validation permission are not part of the count.
 */
export function realisationEntryInAwaitingValidationCount(
  entry: AwaitingValidationEntryRecord,
  siteUnitIds: readonly string[] | null,
): boolean {
  return (
    entry.status === AWAITING_VALIDATION_REALISATION_STATUS &&
    recordInSiteScope(entry.benefitSiteUnitId, siteUnitIds)
  );
}

export function awaitingValidationRecords<
  TBenefit extends AwaitingValidationBenefitRecord,
  TEntry extends AwaitingValidationEntryRecord,
>(input: {
  benefits: readonly TBenefit[];
  realisationEntries: readonly TEntry[];
  siteUnitIds: readonly string[] | null;
}): { benefits: TBenefit[]; realisationEntries: TEntry[] } {
  return {
    benefits: input.benefits.filter((benefit) =>
      benefitInAwaitingValidationCount(benefit, input.siteUnitIds),
    ),
    realisationEntries: input.realisationEntries.filter((entry) =>
      realisationEntryInAwaitingValidationCount(entry, input.siteUnitIds),
    ),
  };
}

export function awaitingValidationCount(input: {
  benefits: readonly AwaitingValidationBenefitRecord[];
  realisationEntries: readonly AwaitingValidationEntryRecord[];
  siteUnitIds: readonly string[] | null;
}): number {
  const records = awaitingValidationRecords(input);
  return records.benefits.length + records.realisationEntries.length;
}

/** Arguments for get_benefits_list that match the benefit half of the count. */
export function submittedBenefitListArgs(page: number): {
  target_search: null;
  target_status: typeof AWAITING_VALIDATION_BENEFIT_STATUS;
  target_benefit_class: null;
  target_page: number;
  target_page_size: number;
} {
  return {
    target_search: null,
    target_status: AWAITING_VALIDATION_BENEFIT_STATUS,
    target_benefit_class: null,
    target_page: parseAttentionPage(String(page)),
    target_page_size: AWAITING_VALIDATION_PAGE_SIZE,
  };
}
