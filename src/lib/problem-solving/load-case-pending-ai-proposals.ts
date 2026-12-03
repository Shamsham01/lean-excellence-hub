import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { HypothesisProposalCoverage } from "@/lib/problem-solving/proposal-near-duplicate";

export type CasePendingAiProposal = {
  id: string;
  proposal_type: string;
  payload_json: Record<string, unknown>;
  human_explanation: string;
  status: string;
  ai_session_id: string;
  semantic_stage_key?: string | null;
  created_at?: string | null;
  coveredBy?: HypothesisProposalCoverage | null;
  stale?: boolean;
  staleReason?: "analysis_changed" | "near_duplicate" | null;
  staleMessage?: string | null;
};

function canDisplayProposal(
  displayPermissionKey: string | null,
  permissions: { canManage: boolean; canContribute: boolean },
): boolean {
  if (displayPermissionKey === "problem_solving.contribute") {
    return permissions.canContribute || permissions.canManage;
  }
  return permissions.canManage;
}

export async function loadCasePendingAiProposals(
  supabase: SupabaseClient,
  caseId: string,
  permissions: { canManage: boolean; canContribute: boolean },
): Promise<CasePendingAiProposal[]> {
  const { data, error } = await supabase
    .from("ai_proposals")
    .select(
      "id, proposal_type, payload_json, human_explanation, status, display_permission_key, ai_session_id, semantic_stage_key, created_at",
    )
    .eq("problem_solving_case_id", caseId)
    .eq("status", "pending")
    .order("created_at", { ascending: true });

  if (error || !data) {
    return [];
  }

  const rows = data.filter((row) =>
    canDisplayProposal(row.display_permission_key, permissions),
  );

  return rows.map((row) => ({
    id: row.id,
    proposal_type: row.proposal_type,
    payload_json: (row.payload_json ?? {}) as Record<string, unknown>,
    human_explanation: row.human_explanation,
    status: row.status,
    ai_session_id: row.ai_session_id,
    semantic_stage_key: row.semantic_stage_key ?? null,
    created_at: row.created_at ?? null,
  }));
}
