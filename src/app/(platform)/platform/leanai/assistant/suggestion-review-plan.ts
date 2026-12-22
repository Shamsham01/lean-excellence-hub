import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { SuggestionReviewContext } from "@/lib/suggestions/types";
import { fetchSuggestionReviewContext } from "@/lib/suggestions/fetch-suggestion-review-context";
import { mapSuggestionReviewActionError } from "@/lib/suggestions/review-action-errors";
import { suggestionStatusLabel } from "@/lib/suggestions/status";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import {
  SUGGESTION_REVIEW_OPERATIONS,
  type SuggestionReviewOperation,
  type WorkspaceSuggestionReviewProposal,
  type WorkspaceSuggestionReviewDraft,
  type WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceSuggestionReviewProposal;
  userTexts?: readonly string[];
};
type Review = Database["public"]["Tables"]["suggestion_reviews"]["Row"];
type History = Database["public"]["Tables"]["suggestion_status_history"]["Row"];
type Row = Pick<
  Database["public"]["Tables"]["improvement_suggestions"]["Row"],
  "id" | "suggestion_number" | "title" | "status"
>;
type State = {
  context: SuggestionReviewContext;
  review: Review | null;
  history: History | null;
};
export type SuggestionReviewPlan = {
  siteId: string;
  suggestionId: string;
  operation: SuggestionReviewOperation;
  steps: SuggestionReviewOperation[];
  fields: WorkspaceSuggestionReviewDraft;
  status: string;
  updatedAt: string;
  reviewerId: string | null;
  reviewId: string | null;
  historyId: string | null;
  label: string;
  preparedAt: number;
};
const route = "/platform/suggestions/review";
const stale =
  "This Suggestion changed since the proposal was prepared. Request a new proposal before approving.";
const fail = (message: string, href = route) => ({
  ok: false as const,
  message,
  href,
});
const exception = (e: unknown) =>
  fail(
    e instanceof ScheduleRefusal
      ? e.message
      : "Suggestion review details could not be verified safely. Open the review workspace before trying again.",
  );
const reviewable = ["submitted", "under_review", "parked"];
const operations = {
  claim: "Claim",
  begin_review: "Begin review",
  approve: "Approve",
  decline: "Decline",
  park: "Park",
  request_more_information: "Request more information",
} as const;
const resultLabels = {
  claim: "Claimed by you",
  begin_review: "Under review",
  approve: "Accepted",
  decline: "Rejected",
  park: "Parked",
  request_more_information: "Under review (more information requested)",
} as const;
const resultKinds = {
  claim: "claimed",
  begin_review: "review_started",
  approve: "approved",
  decline: "declined",
  park: "parked",
  request_more_information: "more_information_requested",
} as const;
const decisionStatus = {
  approve: "accepted",
  decline: "rejected",
  park: "parked",
  request_more_information: "under_review",
} as const;
const decisionName = {
  approve: "accept",
  decline: "reject",
  park: "park",
  request_more_information: "needs_more_information",
} as const;
const isDecision = (
  s: SuggestionReviewOperation,
): s is keyof typeof decisionStatus => s !== "claim" && s !== "begin_review";
const label = (r: Row) =>
  [r.suggestion_number, r.title].filter(Boolean).join(" · ");
const cleanLabel = (v: string) =>
  v
    .replace(/[<>\p{Cc}\p{Cf}]/gu, "")
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "")
    .trim();
function question(
  field: WorkspaceQuestion["field_key"],
  prompt: string,
  options: WorkspaceQuestion["options"] = [],
  custom = true,
) {
  return {
    ...fail(prompt),
    questionCard: {
      questions: [
        {
          id: "suggestion_review_q",
          prompt,
          field_key: field,
          options,
          allow_custom: custom,
        },
      ],
    },
  };
}
function choices(rows: Row[]) {
  return rows
    .filter(
      (r) =>
        r.suggestion_number &&
        rows.filter(
          (o) => key(o.suggestion_number ?? "") === key(r.suggestion_number!),
        ).length === 1,
    )
    .slice(0, 6)
    .map((r) => ({
      label: cleanLabel(label(r)).slice(0, 160),
      value: r.suggestion_number!,
    }));
}
async function scope(c: Context) {
  const site =
    c.site.mode === "site" &&
    c.site.sites.find((s) => s.id === c.site.activeSiteId);
  requireValid(
    site,
    "Choose a specific site before reviewing a Suggestion in chat.",
  );
  const entitlement = await assertPlanModuleWrite("suggestions");
  requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  requireValid(
    (await currentMemberHasPermission("suggestions.review")) ||
      (await currentMemberHasPermission("suggestions.manage")),
    "You do not have permission to review Suggestions.",
  );
  const resolved = await resolveActiveSiteScope(
    c.supabase,
    c.site,
    c.organisationId,
  );
  requireValid(
    resolved.unitIds?.includes(site.id),
    "The active site could not be verified.",
  );
  return { site, unitIds: resolved.unitIds! };
}
async function rows(c: Context, unitIds: string[]) {
  const result: Row[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await c.supabase
      .from("improvement_suggestions")
      .select("id,suggestion_number,title,status")
      .eq("organisation_id", c.organisationId)
      .in("site_unit_id", unitIds)
      .neq("status", "draft")
      .order("id")
      .range(offset, offset + 499);
    requireValid(!error && data, "Suggestions could not be verified safely.");
    result.push(...data);
    if (data.length < 500) return result;
  }
}
async function readState(
  c: Context,
  id: string,
  unitIds: string[],
): Promise<State> {
  const { data, error } = await c.supabase
    .from("improvement_suggestions")
    .select("id,status,updated_at")
    .eq("organisation_id", c.organisationId)
    .eq("id", id)
    .in("site_unit_id", unitIds)
    .maybeSingle();
  requireValid(!error && data, "This Suggestion is no longer available.");
  const [context, reviews, history] = await Promise.all([
    fetchSuggestionReviewContext(c.supabase, id),
    c.supabase
      .from("suggestion_reviews")
      .select("*")
      .eq("organisation_id", c.organisationId)
      .eq("suggestion_id", id)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle(),
    c.supabase
      .from("suggestion_status_history")
      .select("*")
      .eq("organisation_id", c.organisationId)
      .eq("suggestion_id", id)
      .order("changed_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  requireValid(
    context &&
      context.suggestion.id === id &&
      context.suggestion.status === data.status &&
      context.suggestion.updated_at === data.updated_at &&
      !reviews.error &&
      !history.error,
    "This Suggestion is no longer available or changed while being checked.",
  );
  return { context, review: reviews.data, history: history.data };
}
export function planReviewSteps(
  context: SuggestionReviewContext,
  operation: SuggestionReviewOperation,
): SuggestionReviewOperation[] {
  const { status } = context.suggestion;
  const p = context.permissions;
  requireValid(
    reviewable.includes(status),
    "That Suggestion is no longer awaiting review.",
  );
  if (operation === "claim") {
    requireValid(
      p.can_claim && status === "submitted" && !context.reviewer,
      "That Suggestion cannot be claimed or already has a reviewer.",
    );
    return ["claim"];
  }
  if (status === "under_review") {
    requireValid(
      operation !== "begin_review",
      "That Suggestion is already under review.",
    );
    requireValid(
      p.can_record_review,
      "You are not the reviewer for this Suggestion.",
    );
    return [operation];
  }
  const steps: SuggestionReviewOperation[] = [];
  if (status === "submitted" && !context.reviewer && p.can_claim)
    steps.push("claim");
  requireValid(
    steps.length || p.can_begin_review,
    "You are not the reviewer for this Suggestion.",
  );
  steps.push("begin_review");
  if (isDecision(operation)) steps.push(operation);
  return steps;
}
const normText = (v: string) => v.replace(/\s+/gu, " ").trim();
export async function prepareWorkspaceSuggestionReview(
  c: Context & { userTexts: readonly string[] },
) {
  try {
    const { site, unitIds } = await scope(c);
    const d = c.proposal.suggestion_review;
    const all = await rows(c, unitIds);
    const open = all.filter((r) => reviewable.includes(r.status));
    if (!d.target) {
      const q = await c.supabase.rpc("get_suggestion_review_queue", {
        target_site_unit_id: site.id,
      });
      const items =
        (q.data as { items?: Array<{ id: string }> } | null)?.items ?? [];
      return question(
        "suggestion_reference",
        "Which Suggestion would you like to review?",
        choices(
          q.error ? open : open.filter((r) => items.some((o) => o.id === r.id)),
        ),
      );
    }
    const numberMatches = all.filter(
      (r) => key(r.suggestion_number ?? "") === key(d.target!),
    );
    let filtered = numberMatches.length
      ? numberMatches
      : all.filter(
          (r) =>
            key(r.title) === key(d.target!) || key(label(r)) === key(d.target!),
        );
    if (
      !numberMatches.length &&
      filtered.some((r) => reviewable.includes(r.status))
    )
      filtered = filtered.filter((r) => reviewable.includes(r.status));
    if (!filtered.length)
      return fail(
        "I couldn't find that Suggestion at this site. Available: " +
          choices(open)
            .map((o) => o.label)
            .join(", "),
      );
    if (filtered.length > 1) {
      const opts = choices(
        filtered.filter((r) => reviewable.includes(r.status)),
      );
      return opts.length >= 2
        ? question(
            "suggestion_reference",
            "Which Suggestion did you mean?",
            opts,
          )
        : fail(
            "That Suggestion reference is ambiguous. Please use its Suggestion number.",
          );
    }
    const item = filtered[0]!;
    requireValid(
      reviewable.includes(item.status),
      "That Suggestion is no longer awaiting review.",
    );
    const state = await readState(c, item.id, unitIds),
      context = state.context;
    if (!d.operation) {
      const opts = SUGGESTION_REVIEW_OPERATIONS.filter((o) => {
        try {
          planReviewSteps(context, o);
          return true;
        } catch {
          return false;
        }
      }).map((o) => ({ label: operations[o], value: o }));
      return opts.length
        ? question(
            "suggestion_review_operation",
            "What would you like to do with this Suggestion?",
            opts,
            false,
          )
        : fail("You are not the reviewer for this Suggestion.");
    }
    const steps = planReviewSteps(context, d.operation);
    const fields = { ...d };
    if (isDecision(d.operation)) {
      // Do not accept model-written employee feedback or internal notes. Source
      // text comes only from the current site-bound user's messages.
      const sources = c.userTexts.map(normText);
      const supplied = (value: string | null) =>
        !!value && sources.some((t) => t.includes(normText(value)));
      if (!supplied(fields.reviewer_notes))
        return question(
          "suggestion_review_notes",
          "What internal reviewer notes would you like to record?",
        );
      if (
        !supplied(fields.employee_feedback) ||
        (fields.employee_feedback === fields.reviewer_notes &&
          sources.join("\n").split(fields.employee_feedback!).length < 3)
      )
        return question(
          "suggestion_employee_feedback",
          "What feedback should be shared with the employee?",
        );
      if (
        fields.implementation_recommendation &&
        !supplied(fields.implementation_recommendation)
      )
        return fail(
          "Please provide the implementation recommendation in your own words.",
        );
      fields.impact ??= "medium";
      fields.effort ??= "medium";
    }
    const plan: SuggestionReviewPlan = {
      siteId: site.id,
      suggestionId: item.id,
      operation: d.operation,
      steps,
      fields,
      status: context.suggestion.status,
      updatedAt: context.suggestion.updated_at,
      reviewerId: context.reviewer?.member_id ?? null,
      reviewId: state.review?.id ?? null,
      historyId: state.history?.id ?? null,
      label: cleanLabel(label(item)),
      preparedAt: Date.now(),
    };
    const changes = [
      { label: "Suggestion", value: plan.label },
      { label: "Status", value: suggestionStatusLabel(plan.status) },
      ...(steps.length > 1
        ? [
            {
              label: "Steps",
              value: steps.map((s) => operations[s]).join(" → "),
            },
          ]
        : []),
      { label: "Result", value: resultLabels[d.operation] },
    ];
    if (isDecision(d.operation))
      changes.push(
        { label: "Impact", value: fields.impact! },
        { label: "Effort", value: fields.effort! },
        { label: "Internal reviewer notes", value: fields.reviewer_notes! },
        {
          label: "Feedback for employee (shared with the author)",
          value: fields.employee_feedback!,
        },
        ...(fields.implementation_recommendation
          ? [
              {
                label: "Implementation recommendation",
                value: fields.implementation_recommendation,
              },
            ]
          : []),
      );
    return {
      ok: true as const,
      suggestionReviewPlan: plan,
      preview: {
        title: "Review Suggestion action for " + site.name,
        target: "Suggestion",
        changes,
      },
    };
  } catch (e) {
    return exception(e);
  }
}
function reviewer(s: State) {
  return s.context.reviewer?.member_id ?? null;
}
function reviewId(s: State) {
  return s.review?.id ?? null;
}
function historyId(s: State) {
  return s.history?.id ?? null;
}
function original(s: State, p: SuggestionReviewPlan) {
  return (
    s.context.suggestion.status === p.status &&
    s.context.suggestion.updated_at === p.updatedAt &&
    reviewer(s) === p.reviewerId &&
    reviewId(s) === p.reviewId &&
    historyId(s) === p.historyId
  );
}
function decisionDone(c: Context, s: State, p: SuggestionReviewPlan) {
  const step = p.operation;
  if (!isDecision(step)) return false;
  const r = s.review,
    f = p.fields;
  return (
    s.context.suggestion.status === decisionStatus[step] &&
    !!r &&
    r.id !== p.reviewId &&
    Date.parse(r.created_at) >= p.preparedAt &&
    r.reviewer_membership_id === c.membershipId &&
    r.decision === decisionName[step] &&
    r.impact_level === f.impact &&
    r.effort_level === f.effort &&
    r.rationale === f.reviewer_notes &&
    r.employee_feedback === f.employee_feedback &&
    r.implementation_recommendation === f.implementation_recommendation
  );
}
// Only states provably reachable via the signed prefix may resume. Status alone
// is insufficient for decisions (including park and request-more-information).
function progress(c: Context, s: State, p: SuggestionReviewPlan): number {
  if (decisionDone(c, s, p)) return p.steps.length;
  if (original(s, p)) return 0;
  if (reviewId(s) !== p.reviewId) return -1;
  let n = 0;
  if (p.steps[0] === "claim") {
    const r = s.context.reviewer;
    if (
      r?.member_id !== c.membershipId ||
      r.assignment_kind !== "claimed" ||
      !r.assigned_at ||
      Date.parse(r.assigned_at) < p.preparedAt
    )
      return -1;
    n++;
  } else if (reviewer(s) !== p.reviewerId) return -1;
  if (
    p.steps[n] === "begin_review" &&
    s.context.suggestion.status === "under_review"
  ) {
    const h = s.history;
    if (
      !h ||
      h.id === p.historyId ||
      h.from_status !== p.status ||
      h.to_status !== "under_review" ||
      h.changed_by_membership_id !== c.membershipId ||
      Date.parse(h.changed_at) < p.preparedAt ||
      Date.parse(h.changed_at) !== Date.parse(s.context.suggestion.updated_at)
    )
      return -1;
    return n + 1;
  }
  if (
    n &&
    s.context.suggestion.status === p.status &&
    s.context.suggestion.updated_at === p.updatedAt &&
    historyId(s) === p.historyId
  )
    return n;
  return -1;
}
const pending = new Set<string>();
// A transport failure with no observable commit is not proof of rollback.
const uncertain = new Map<string, number>();
async function execute(
  c: Context,
  p: SuggestionReviewPlan,
  step: SuggestionReviewOperation,
) {
  const base = { target_suggestion_id: p.suggestionId };
  if (step === "claim")
    return c.supabase.rpc("claim_suggestion_for_review", base);
  if (step === "begin_review")
    return c.supabase.rpc("begin_suggestion_review", base);
  const f = p.fields;
  const args = {
    ...base,
    target_impact_level: f.impact!,
    target_effort_level: f.effort!,
    target_rationale: f.reviewer_notes!,
    target_employee_feedback: f.employee_feedback!,
  };
  if (step === "approve")
    return c.supabase.rpc("approve_suggestion", {
      ...args,
      ...(f.implementation_recommendation
        ? {
            target_implementation_recommendation:
              f.implementation_recommendation,
          }
        : {}),
    });
  if (step === "decline") return c.supabase.rpc("decline_suggestion", args);
  if (step === "park") return c.supabase.rpc("park_suggestion", args);
  return c.supabase.rpc("record_suggestion_review", {
    ...args,
    target_decision: "needs_more_information",
  });
}
export async function applyWorkspaceSuggestionReview(
  c: Context,
  p: SuggestionReviewPlan,
) {
  const lock = JSON.stringify([c.organisationId, p.suggestionId]);
  if (pending.has(lock))
    return fail("This Suggestion review is already being saved.");
  pending.add(lock);
  for (const [k, expiry] of uncertain)
    if (expiry <= Date.now()) uncertain.delete(k);
  let completed = 0;
  let recovered = false;
  const success = (alreadyCreated: boolean) => ({
    ok: true as const,
    id: p.suggestionId,
    label: p.label,
    href: "/platform/suggestions/" + p.suggestionId,
    suggestionReviewed: resultKinds[p.operation],
    ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
  });
  const partial = (message: string) =>
    fail(
      completed
        ? "Completed: " +
            p.steps
              .slice(0, completed)
              .map((s) => operations[s])
              .join(", ") +
            ". " +
            message +
            " Open the review workspace or request a new proposal to continue."
        : message,
    );
  try {
    const { site, unitIds } = await scope(c);
    requireValid(p.siteId === site.id, stale);
    const state = () => readState(c, p.suggestionId, unitIds);
    let current = await state();
    completed = progress(c, current, p);
    if (completed < 0) return fail(stale);
    if (completed === p.steps.length) {
      uncertain.delete(lock);
      return success(true);
    }
    if ((uncertain.get(lock) ?? 0) > Date.now())
      return partial(
        "The previous review response could not be verified. Check the review workspace before trying again.",
      );
    for (let i = completed; i < p.steps.length; i++) {
      const step = p.steps[i]!;
      const permissions = current.context.permissions;
      if (
        !(step === "claim"
          ? permissions.can_claim
          : step === "begin_review"
            ? permissions.can_begin_review
            : permissions.can_record_review)
      )
        return partial(
          "You no longer have permission to perform this review action.",
        );
      let error: unknown;
      try {
        const r = await execute(c, p, step);
        error = r.error;
      } catch (e) {
        error = e;
      }
      let fresh: State;
      try {
        fresh = await state();
      } catch {
        uncertain.set(lock, Date.now() + 30 * 60 * 1000);
        return partial("The review response could not be verified safely.");
      }
      const n = progress(c, fresh, p);
      if (n !== i + 1) {
        const code =
          error && typeof error === "object" && "code" in error
            ? String(error.code)
            : "";
        if (!code || !/^[0-9A-Z]{5}$/.test(code))
          uncertain.set(lock, Date.now() + 30 * 60 * 1000);
        return partial(error ? mapSuggestionReviewActionError(error) : stale);
      }
      if (error) recovered = true;
      completed = n;
      current = fresh;
      uncertain.delete(lock);
    }
    return success(recovered);
  } catch (e) {
    return completed > 0 ? partial(exception(e).message) : exception(e);
  } finally {
    pending.delete(lock);
  }
}
