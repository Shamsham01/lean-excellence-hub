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
  /^(?:actually\s*,?\s*)?(?:no\s*,?\s*)?(?:please\s+)?(?:cancel(?:\s+(?:that|it))?|dismiss(?:\s+(?:that|it))?|scratch that|never\s?mind|forget it|don't bother|do not bother|(?:don't|do not) (?:submit|complete|start|save|create|do) (?:it|that)|stop|leave it|no(?:,?\s+(?:thanks|thank you))?)$/i;

// Withdrawals are complete clauses, not keywords buried in names or notes.
// Caller should pass only the request clause(s), excluding unquoted supplied
// free-text content if the operation accepts any.
export function isWithdrawn(
  text: string,
  { allowBareNo = false }: { allowBareNo?: boolean } = {},
): boolean {
  if (/^my answers:\s*/i.test(text))
    return cardAnswerValues(text).some((value) =>
      isWithdrawn(value, { allowBareNo }),
    );
  const message = maskQuotes(text)
    .trim()
    .replace(/[.!?]+$/, "")
    // A final courtesy is not a separate comma-delimited clause.
    .replace(/,?\s+please$/i, "")
    .trim();
  if (allowBareNo && /^no$/i.test(message)) return false;
  if (cancel.test(message)) return true;
  // A sentence/semicolon/newline boundary or explicit last clause.
  const clauses = message.split(
    /[.!?;\n]+\s*|,\s*(?=(?:actually|no\b|please\b|cancel\b|dismiss\b|scratch\b|never\s?mind\b|forget\b|(?:don't|do not)\b|stop\b|leave it\b))|\s+(?:and|but)\s+(?=(?:actually|no\b|please\b|cancel\b|dismiss\b|scratch\b|never\s?mind\b|forget\b|(?:don't|do not)\b|stop\b|leave it\b))/i,
  );
  return cancel.test(clauses.at(-1)?.trim() ?? "");
}
