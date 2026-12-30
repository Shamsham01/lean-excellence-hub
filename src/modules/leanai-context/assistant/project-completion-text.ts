// Only the workspace CI Project completion flow opts into a larger text turn.
// Actual lifecycle intent, target and permission are still verified server-side.
export const PROJECT_COMPLETION_TEXT_LIMIT = 8000;
export const PROJECT_COMPLETION_TURN_LIMIT = 26000;
export function projectCompletionTurn(text: string) {
  return (
    /^(?:my answers:\s*\d+\)\s*what outcome summary should i record for .+? → |change the outcome to\s+)/is.test(
      text,
    ) ||
    /\b(?:complete|finish|close)\s+[^\n]+?(?:\s+with outcome\s*(?::|\s)|[,.]?\s+outcome\s*:|\s+-\s+|:\s*)/i.test(
      text,
    )
  );
}
export function workspaceTextLimit(text: string, awaitingOutcome = false) {
  return projectCompletionTurn(text)
    ? PROJECT_COMPLETION_TURN_LIMIT
    : awaitingOutcome
      ? PROJECT_COMPLETION_TEXT_LIMIT + 1
      : 2000;
}
