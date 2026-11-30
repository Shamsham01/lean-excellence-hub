import type { SupabaseClient } from "@supabase/supabase-js";

export const CAUSE_ANALYSIS_ANALYSES_LIMIT = 20;
export const CAUSE_ANALYSIS_NODES_LIMIT = 100;
const SNAPSHOT_LABEL_MAX = 180;

export const CAUSE_ANALYSIS_DO_NOT_REPEAT_INSTRUCTION =
  "Existing items are listed above. Refer to them by name and build on them; do not propose rewordings of them. To continue a 5 Why chain, call propose_five_why_chain with extends_analysis_id set to that chain's analysis_id and only the NEW why steps. If your idea overlaps an existing item, say which one and extend it rather than restating it. Unverified earlier links are not a reason to stop: propose the best next why as a hypothesis with a verification check.";

export type CauseAnalysisRecord = {
  id: string;
  analysis_type: string;
  title: string;
  created_at: string;
};

export type CauseAnalysisNodeRecord = {
  id: string;
  analysis_id: string;
  parent_node_id: string | null;
  category: string | null;
  label: string;
  sort_order: number;
  linked_hypothesis_id: string | null;
};

export type CaseCauseAnalysis = {
  analyses: CauseAnalysisRecord[];
  analysis_nodes: CauseAnalysisNodeRecord[];
};

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function mapAnalysis(row: Record<string, unknown>): CauseAnalysisRecord {
  return {
    id: asString(row.id),
    analysis_type: asString(row.analysis_type),
    title: asString(row.title),
    created_at: asString(row.created_at),
  };
}

function mapNode(row: Record<string, unknown>): CauseAnalysisNodeRecord {
  return {
    id: asString(row.id),
    analysis_id: asString(row.analysis_id),
    parent_node_id: asNullableString(row.parent_node_id),
    category: asNullableString(row.category),
    label: asString(row.label),
    sort_order: asNumber(row.sort_order),
    linked_hypothesis_id: asNullableString(row.linked_hypothesis_id),
  };
}

/**
 * Loads cause-analysis rows for one case through the caller's Supabase client,
 * so RLS and case-read permissions apply the same way as get_current_condition.
 * Does not use get_problem_solving_detail (that RPC does not return analyses).
 */
export async function loadCaseCauseAnalysis(
  supabase: SupabaseClient,
  caseId: string,
): Promise<CaseCauseAnalysis> {
  const { data: analysisRows, error: analysisError } = await supabase
    .from("problem_solving_analyses")
    .select("id, analysis_type, title, created_at")
    .eq("problem_solving_case_id", caseId)
    .order("created_at")
    .limit(CAUSE_ANALYSIS_ANALYSES_LIMIT);

  if (analysisError) {
    throw analysisError;
  }

  const analyses = ((analysisRows ?? []) as Array<Record<string, unknown>>)
    .map(mapAnalysis)
    .filter((row) => row.id.length > 0);

  if (analyses.length === 0) {
    return { analyses: [], analysis_nodes: [] };
  }

  const analysisIds = analyses.map((row) => row.id);
  const { data: nodeRows, error: nodeError } = await supabase
    .from("problem_solving_analysis_nodes")
    .select(
      "id, analysis_id, parent_node_id, category, label, sort_order, linked_hypothesis_id",
    )
    .in("analysis_id", analysisIds)
    .order("sort_order")
    .limit(CAUSE_ANALYSIS_NODES_LIMIT);

  if (nodeError) {
    throw nodeError;
  }

  const analysisIdSet = new Set(analysisIds);
  const analysis_nodes = ((nodeRows ?? []) as Array<Record<string, unknown>>)
    .map(mapNode)
    .filter((row) => row.id.length > 0 && analysisIdSet.has(row.analysis_id));

  return { analyses, analysis_nodes };
}

export function orderedCauseChainNodes(
  analysisId: string,
  nodes: CauseAnalysisNodeRecord[],
): CauseAnalysisNodeRecord[] {
  const forAnalysis = nodes.filter((node) => node.analysis_id === analysisId);
  const roots = forAnalysis
    .filter((node) => !node.parent_node_id)
    .sort((a, b) => a.sort_order - b.sort_order);
  const chain: CauseAnalysisNodeRecord[] = [];
  let cursor: CauseAnalysisNodeRecord | undefined = roots[0];
  const guard = new Set<string>();
  while (cursor && !guard.has(cursor.id)) {
    chain.push(cursor);
    guard.add(cursor.id);
    cursor = forAnalysis.find((node) => node.parent_node_id === cursor?.id);
  }
  if (chain.length === 0) {
    return forAnalysis.sort((a, b) => a.sort_order - b.sort_order);
  }
  return chain;
}

function truncateLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed.length <= SNAPSHOT_LABEL_MAX) {
    return trimmed;
  }
  return `${trimmed.slice(0, SNAPSHOT_LABEL_MAX - 1)}…`;
}

export function formatCauseAnalysisSnapshot(
  analyses: CauseAnalysisRecord[],
  nodes: CauseAnalysisNodeRecord[],
): string | null {
  if (analyses.length === 0) {
    return null;
  }

  const lines = [
    "Authorised cause analysis already saved on this case (untrusted record text):",
  ];

  for (const analysis of analyses) {
    const type = analysis.analysis_type || "analysis";
    const title = truncateLabel(analysis.title || "Untitled analysis");
    lines.push(`[${type}] ${title} (analysis_id ${analysis.id})`);

    if (type === "five_whys") {
      const chain = orderedCauseChainNodes(analysis.id, nodes);
      if (chain.length === 0) {
        lines.push("  (no why steps yet)");
        continue;
      }
      chain.forEach((node, index) => {
        lines.push(`  Why ${index + 1}: ${truncateLabel(node.label)}`);
      });
      continue;
    }

    const branch = nodes
      .filter((node) => node.analysis_id === analysis.id)
      .sort((a, b) => a.sort_order - b.sort_order);
    if (branch.length === 0) {
      lines.push("  (no causes yet)");
      continue;
    }
    for (const node of branch) {
      const category = node.category ? `${node.category}: ` : "";
      lines.push(`  ${category}${truncateLabel(node.label)}`);
    }
  }

  lines.push(CAUSE_ANALYSIS_DO_NOT_REPEAT_INSTRUCTION);
  return lines.join("\n");
}

/** Best-effort snapshot for a facilitator turn. Never throws. */
export async function loadCauseAnalysisSnapshot(
  supabase: SupabaseClient,
  caseId: string,
): Promise<string | null> {
  try {
    const loaded = await loadCaseCauseAnalysis(supabase, caseId);
    return formatCauseAnalysisSnapshot(loaded.analyses, loaded.analysis_nodes);
  } catch {
    return null;
  }
}
