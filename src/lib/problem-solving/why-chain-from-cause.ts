export function fishboneNodeIdFromMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }
  const value = (metadata as { fishbone_node_id?: unknown }).fishbone_node_id;
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function existingWhyChainIdForFishboneCause(
  fishboneNodeId: string,
  analyses: Array<{ id: string; analysis_type: string }>,
  nodes: Array<{ analysis_id: string; display_metadata?: unknown }>,
): string | null {
  const target = fishboneNodeId.trim();
  if (!target) return null;
  const whyIds = new Set(
    analyses
      .filter((analysis) => analysis.analysis_type === "five_whys")
      .map((analysis) => analysis.id),
  );
  const match = nodes.find(
    (node) =>
      whyIds.has(node.analysis_id) &&
      fishboneNodeIdFromMetadata(node.display_metadata) === target,
  );
  return match?.analysis_id ?? null;
}
