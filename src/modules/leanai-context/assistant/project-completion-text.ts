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
// The larger request allowance is only a transport allowance. The charter
// planner checks the exact field, value length, scope and approval.
export function projectCharterTurn(text: string) {
  return (
    /^(?:my answers:\s*\d+\)\s*what should the .+? → |change the (?:new )?(?:value|title|name|objective|problem statement|expected impact|scope in|scope out|baseline(?: summary)?|target(?: summary)?|constraints(?: and risks)?|sustainment(?: expectation)?|priority) to\s+)/is.test(
      text,
    ) ||
    /\b(?:rename|set|change|update|edit)\b[^\n]*(?:\b(?:title|name|problem(?: statement)?|objective|expected impact|scope in|in scope|scope out|out of scope|baseline(?: summary)?|target(?: summary)?|constraints(?: and risks)?|risks|sustainment(?: expectation)?|priority)\b|\brename\b)[^\n]*?(?:\s+to\s+|:\s*)/i.test(
      text,
    ) ||
    /^(?:the )?(?:title|name|problem(?: statement)?|objective|expected impact|scope in|in scope|scope out|out of scope|baseline(?: summary)?|target(?: summary)?|constraints(?: and risks)?|risks|sustainment(?: expectation)?|priority) (?:of|for|on|in) .+?:/i.test(
      text,
    ) ||
    /\brename\s+[^\n]+?\s+to\s+/i.test(text)
  );
}
export function workspaceTextLimit(text: string, awaitingOutcome = false) {
  return projectCompletionTurn(text) || projectCharterTurn(text)
    ? PROJECT_COMPLETION_TURN_LIMIT
    : awaitingOutcome
      ? PROJECT_COMPLETION_TEXT_LIMIT + 1
      : 2000;
}
