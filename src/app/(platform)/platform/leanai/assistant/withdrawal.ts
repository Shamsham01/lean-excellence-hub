import {
  cardAnswerValues,
  stripRequestLeadingCourtesy,
  trimRequestPoliteness,
} from "./strict-name-match";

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
  /^(?:actually\s*,?\s*)?(?:no\s*,?\s*)?(?:cancel(?:\s+(?:that|it))?|dismiss(?:\s+(?:that|it))?|scratch that|never\s?mind|forget it|don't bother|do not bother|(?:don't|do not) (?:submit|complete|start|save|create|do) (?:it|that)|stop|leave it|no)$/i;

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
  const masked = maskQuotes(text).trim();
  if (allowBareNo && /^no[.!?]*$/i.test(masked)) return false;
  // Remove the common exterior courtesies before looking at clause
  // boundaries, so e.g. "Cancel that, thanks" is not split into a
  // cancellation followed by an unrelated clause.
  const tidy = (value: string) =>
    stripRequestLeadingCourtesy(trimRequestPoliteness(value))
      .replace(/^[,.!?;\s]+|[,.!?;\s]+$/g, "")
      .trim();
  const matchesCancel = (value: string) => {
    if (cancel.test(value)) return true;
    // Discourse markers may precede the courtesy, e.g. "Actually please
    // cancel that". This still uses the same courtesy grammar.
    const afterMarker = value.replace(/^(?:(?:actually|no)[,\s]+)+/i, "");
    return afterMarker !== value && cancel.test(tidy(afterMarker));
  };
  const message = tidy(masked);
  if (matchesCancel(message)) return true;
  // Test suffixes at actual clause boundaries, rather than splitting on
  // every comma: "actually, cancel that" / "no, cancel" are whole clauses.
  const boundaries = message.matchAll(/[.!?;\n]+|,\s*|\s+(?:and|but)\s+/gi);
  for (const boundary of boundaries) {
    if (matchesCancel(tidy(message.slice(boundary.index + boundary[0].length))))
      return true;
  }
  return false;
}
