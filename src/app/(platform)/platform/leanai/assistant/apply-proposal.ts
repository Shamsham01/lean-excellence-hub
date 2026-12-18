import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { mapActionMutationError } from "@/lib/actions/errors";
import { callActionRpc } from "@/lib/actions/supabase-untyped";
import { loadWorkspaceFormOptions } from "@/modules/leanai-context/workspace/form-options";
import { validateWorkspaceRecordProposal } from "@/modules/leanai-context/workspace/form-grounding";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceRecordProposal,
} from "@/platform/ai/workspace-interactive";
import type { Database } from "@/platform/supabase/database.types";

const uuid = z.string().uuid();
const TTL_MS = 30 * 60 * 1000;
const MAX_RECEIPTS = 512;

export type WorkspaceApprovalBinding = {
  proposal: WorkspaceRecordProposal;
  sessionId: string;
  turnId: string;
  proposalKey: string;
  organisationId: string;
  membershipId: string;
  siteUnitId: string | null;
  siteMode: string;
};

export type ApplyWorkspaceProposalInput = {
  proposal: unknown;
  sessionId: string;
  turnId: string;
  proposalKey: string;
  approvalToken: string;
  draftSuggestionId?: string;
  draftRetryToken?: string;
};

type Created = {
  ok: true;
  recordType: "suggestion" | "action";
  id: string;
  label: string;
  href: string;
  warning?: string;
  alreadyCreated?: true;
};

export type ApplyWorkspaceProposalResult =
  | Created
  | {
      ok: false;
      message: string;
      scopeChanged?: true;
      draftSuggestionId?: string;
      draftRetryToken?: string;
    };

function digest(
  binding: WorkspaceApprovalBinding,
  expiresAt: number,
  draftId?: string,
): string | null {
  // Existing server-only key; used only as HMAC key material, never to make DB calls here.
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) return null;
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "leanai-workspace-approval/v1",
        draftId ?? null,
        expiresAt,
        binding.organisationId,
        binding.membershipId,
        binding.siteMode,
        binding.siteUnitId,
        binding.sessionId,
        binding.turnId,
        binding.proposalKey,
        binding.proposal,
      ]),
    )
    .digest("hex");
}

export function signWorkspaceApproval(
  binding: WorkspaceApprovalBinding,
): string | null {
  const proposal = parseWorkspaceRecordProposal(binding.proposal);
  if (!proposal) return null;
  const expiresAt = Date.now() + TTL_MS;
  const signature = digest({ ...binding, proposal }, expiresAt);
  return signature ? `${expiresAt}.${signature}` : null;
}

function verifyToken(
  binding: WorkspaceApprovalBinding,
  token: unknown,
  draftId?: string,
): number | null {
  if (typeof token !== "string" || !/^\d{13}\.[a-f\d]{64}$/.test(token))
    return null;
  const [expiry, signature] = token.split(".");
  const expiresAt = Number(expiry);
  if (expiresAt <= Date.now()) return null;
  const expected = digest(binding, expiresAt, draftId);
  return expected &&
    timingSafeEqual(
      Buffer.from(signature!, "hex"),
      Buffer.from(expected, "hex"),
    )
    ? expiresAt
    : null;
}

type Receipt =
  | { expiresAt: number; draftId: string; result?: never }
  | { expiresAt: number; result: Created; draftId?: never };

const inFlight = new Set<string>();
const receipts = new Map<string, Receipt>();

function remember(key: string, receipt: Receipt) {
  if (receipts.has(key)) receipts.delete(key);
  if (receipts.size >= MAX_RECEIPTS) {
    for (const [oldKey, value] of receipts) {
      if (value.expiresAt <= Date.now()) receipts.delete(oldKey);
    }
    if (receipts.size >= MAX_RECEIPTS)
      receipts.delete(receipts.keys().next().value!);
  }
  receipts.set(key, receipt);
}

function refreshRecord(collection: string, id: string) {
  const href = `/platform/${collection}/${id}`;
  revalidatePath("/platform");
  revalidatePath(`/platform/${collection}`);
  revalidatePath(href);
  return href;
}

function suggestionError(error: unknown, fallback: string): string {
  const e =
    typeof error === "object" && error !== null
      ? (error as { message?: string; code?: string })
      : {};
  const message = e.message ?? "";
  if (/trial|read.only/i.test(message))
    return "This workspace is currently read-only.";
  if (/primary/i.test(message))
    return "Set your primary work area before submitting a suggestion.";
  if (/programme|category/i.test(message))
    return "The programme or category is no longer available. Request a new proposal.";
  if (e.code === "42501")
    return "You do not have permission to submit suggestions here.";
  return fallback;
}

export async function applyValidatedWorkspaceProposal({
  input,
  supabase,
  site,
  organisationId,
  membershipId,
}: {
  input: ApplyWorkspaceProposalInput;
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
}): Promise<ApplyWorkspaceProposalResult> {
  const proposal = parseWorkspaceRecordProposal(input.proposal);
  if (!proposal || !uuid.safeParse(input.proposalKey).success) {
    return {
      ok: false,
      message: "This proposal is invalid. Request a new proposal.",
    };
  }
  const binding = {
    proposal,
    sessionId: input.sessionId,
    turnId: input.turnId,
    proposalKey: input.proposalKey,
    organisationId,
    membershipId,
    siteMode: site.mode,
    siteUnitId: site.mode === "site" ? site.activeSiteId : null,
  };
  const expiresAt = verifyToken(binding, input.approvalToken);
  if (!expiresAt)
    return {
      ok: false,
      message:
        "This proposal is expired or has changed. Request a new proposal.",
    };
  if (
    input.draftSuggestionId !== undefined ||
    input.draftRetryToken !== undefined
  ) {
    if (
      proposal.type !== "suggestion.create" ||
      !uuid.safeParse(input.draftSuggestionId).success ||
      verifyToken(binding, input.draftRetryToken, input.draftSuggestionId) !==
        expiresAt
    ) {
      return {
        ok: false,
        message: "This retry does not match the saved suggestion draft.",
      };
    }
  }

  const key = JSON.stringify([
    organisationId,
    membershipId,
    input.sessionId,
    input.proposalKey,
  ]);
  if (inFlight.has(key))
    return { ok: false, message: "This proposal is still being saved." };
  inFlight.add(key);
  try {
    const options = await loadWorkspaceFormOptions({
      supabase,
      site,
      organisationId,
      membershipId,
    });
    const validated = validateWorkspaceRecordProposal(proposal, options);
    if (!validated.ok) return { ok: false, message: validated.message };

    const receipt = receipts.get(key);
    if (receipt?.result && receipt.expiresAt > Date.now()) {
      return { ...receipt.result, alreadyCreated: true };
    }

    if (proposal.type === "suggestion.create") {
      const s = proposal.suggestion;
      const label = s.title || s.proposed_idea.slice(0, 80);
      let draftId = receipt?.draftId ?? input.draftSuggestionId;
      if (!draftId) {
        const { data, error } = await callActionRpc<string>(
          supabase,
          "create_suggestion_draft",
          {
            target_programme_version_id: s.programme_version_id,
            target_category_id: s.category_id,
            target_title: label,
            target_problem_or_opportunity: s.problem_or_opportunity,
            target_proposed_idea: s.proposed_idea,
            ...(s.expected_benefit_summary
              ? { target_expected_benefit_summary: s.expected_benefit_summary }
              : {}),
          },
        );
        if (error || !data || !uuid.safeParse(data).success) {
          return {
            ok: false,
            message: suggestionError(
              error,
              "The suggestion could not be saved.",
            ),
          };
        }
        draftId = data;
        remember(key, { expiresAt, draftId });
      }

      try {
        const { error } = await callActionRpc(supabase, "submit_suggestion", {
          target_suggestion_id: draftId,
        });
        if (error) throw error;
      } catch (error) {
        remember(key, { expiresAt, draftId });
        const signature = digest(binding, expiresAt, draftId);
        return {
          ok: false,
          message: suggestionError(
            error,
            "The suggestion draft was saved but could not be submitted. Retry to submit the same draft.",
          ),
          draftSuggestionId: draftId,
          ...(signature
            ? { draftRetryToken: `${expiresAt}.${signature}` }
            : {}),
        };
      }
      const result: Created = {
        ok: true,
        recordType: "suggestion",
        id: draftId,
        label,
        href: `/platform/suggestions/${draftId}`,
      };
      remember(key, { expiresAt, result });
      refreshRecord("suggestions", draftId);
      return result;
    }

    const a = proposal.action;
    const { data: actionId, error } = await callActionRpc<string>(
      supabase,
      "create_action",
      {
        ...(binding.siteUnitId ? { target_unit_id: binding.siteUnitId } : {}),
        target_title: a.title,
        ...(a.description ? { target_description: a.description } : {}),
        target_priority: a.priority,
        ...(a.due_date ? { target_due_at: `${a.due_date}T00:00:00.000Z` } : {}),
        target_idempotency_key: `leanai-${input.proposalKey}`,
      },
    );
    if (error || !actionId || !uuid.safeParse(actionId).success) {
      return { ok: false, message: mapActionMutationError(error) };
    }

    let warning: string | undefined;
    if (a.assignee_membership_id) {
      try {
        const { error: assignError } = await callActionRpc(
          supabase,
          "set_action_assignee",
          {
            target_action_id: actionId,
            target_membership_id: a.assignee_membership_id,
          },
        );
        if (assignError) throw assignError;
      } catch (assignError) {
        warning = `Assignee could not be applied: ${mapActionMutationError(assignError)} The action was created; open it to finish setup.`;
      }
    }
    const result: Created = {
      ok: true,
      recordType: "action",
      id: actionId,
      label: a.title,
      href: `/platform/actions/${actionId}`,
      ...(warning ? { warning } : {}),
    };
    remember(key, { expiresAt, result });
    refreshRecord("actions", actionId);
    return result;
  } catch {
    return {
      ok: false,
      message:
        "LeanAI could not save this proposal. Check the records before retrying.",
    };
  } finally {
    inFlight.delete(key);
  }
}
