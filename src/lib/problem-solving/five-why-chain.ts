import type {
  ProblemSolvingAnalysis,
  ProblemSolvingAnalysisNode,
} from "@/lib/problem-solving/types";

export const WHY_STEP_LABEL_MAX_LENGTH = 2000;

export function fiveWhyAnalyses(
  analyses: ProblemSolvingAnalysis[],
): ProblemSolvingAnalysis[] {
  return analyses
    .filter((item) => item.analysis_type === "five_whys")
    .slice()
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export function orderedWhyChainNodes(
  analysisId: string,
  nodes: ProblemSolvingAnalysisNode[],
): ProblemSolvingAnalysisNode[] {
  const forAnalysis = nodes.filter((node) => node.analysis_id === analysisId);
  const roots = forAnalysis
    .filter((node) => !node.parent_node_id)
    .sort((a, b) => a.sort_order - b.sort_order);
  const chain: ProblemSolvingAnalysisNode[] = [];
  let cursor: ProblemSolvingAnalysisNode | undefined = roots[0];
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

export function isLeanAiManualFallbackError(message: string): boolean {
  return /timed out|took too long|tool limit|narrower follow-up|lost contact|hosting limit|wall.?clock/i.test(
    message,
  );
}
