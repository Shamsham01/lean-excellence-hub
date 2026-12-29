import { cardAnswerValues } from "./strict-name-match";

// Mask quoted content rather than deleting it: a masked quoted withdrawal
// cannot become the end of an otherwise genuine request.
function maskQuotes(value: string): string {
  return value
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(
      /"[^"]*"|(?<![\p{L}\p{N}])'(?:[^']|'(?=[\p{L}\p{N}]))*'(?![\p{L}\p{N}])/gu,
      " [quoted] ",
    );
}

const cancel =
  /^(?:actually\s*,?\s*)?(?:no\s*,?\s*)?(?:cancel(?:\s+(?:that|it))?|scratch that|never mind|forget it|don't bother|do not bother|stop|leave it|no)$/i;

// Withdrawals are complete clauses, not keywords buried in names or notes.
// Caller should pass only the request clause(s), excluding unquoted supplied
// free-text content if the operation accepts any.
export function isWithdrawn(text: string): boolean {
  if (/^my answers:\s*/i.test(text))
    return cardAnswerValues(text).some(isWithdrawn);
  const message = maskQuotes(text)
    .trim()
    .replace(/[.!?]+$/, "")
    .trim();
  if (cancel.test(message)) return true;
  // A sentence/semicolon/newline boundary or explicit last clause.
  const clauses = message.split(
    /[.!?;\n]+\s*|,\s*(?=(?:actually|no\b|cancel\b|scratch\b|never mind\b|forget\b|don't bother\b|stop\b|leave it\b))|\s+(?:and|but)\s+(?=(?:actually|no\b|cancel\b|scratch\b|never mind\b|forget\b|don't bother\b|stop\b|leave it\b))/i,
  );
  return cancel.test(clauses.at(-1)?.trim() ?? "");
}
