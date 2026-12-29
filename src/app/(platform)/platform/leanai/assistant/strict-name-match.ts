// The caller extracts a complete noun slot using the operation's grammar.
// Never search for a known name inside an arbitrary user sentence.
export interface StrictNameEntry {
  id: string;
  name: string;
  aliases?: readonly string[];
  label?: string;
  disambiguator?: string;
}

export function normalizeStrictName(value: string): string {
  let text = value
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  text = text.replace(/\.$/, "").trim();
  if (/^"[^"]*"$|^'(?:[^']|'(?=[\p{L}\p{N}]))*'$/u.test(text))
    text = text.slice(1, -1).trim().replace(/\.$/, "").trim();
  return text;
}

function safeLabel(value: string, limit = 160): string {
  const text = value
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, "[redacted]")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length <= limit ? text : text.slice(0, limit - 1).trimEnd() + "…";
}

// Labels may be shorter than their source names. Compare their normalised
// forms after shortening; do not offer ambiguous or misleading choices.
export function strictNameOptions(
  catalogue: readonly StrictNameEntry[],
): { id: string; label: string }[] {
  const options = catalogue.map((entry) => ({
    id: entry.id,
    label: safeLabel(entry.label || entry.name),
    disambiguator: entry.disambiguator,
  }));
  const unique = (
    option: { id: string; label: string },
    all: readonly { id: string; label: string }[],
  ) =>
    !!option.label &&
    all.filter(
      (o) => normalizeStrictName(o.label) === normalizeStrictName(option.label),
    ).length === 1 &&
    !catalogue.some(
      (entry) =>
        entry.id !== option.id &&
        [entry.name, ...(entry.aliases ?? [])].some(
          (name) =>
            normalizeStrictName(name) === normalizeStrictName(option.label),
        ),
    );
  const expanded = options.map((option) => {
    if (unique(option, options) || !option.disambiguator) return option;
    const suffix = safeLabel(option.disambiguator, 60);
    return {
      ...option,
      label: safeLabel(option.label, 157 - suffix.length) + " · " + suffix,
    };
  });
  return expanded
    .filter((option) => unique(option, expanded))
    .map(({ id, label }) => ({ id, label }));
}

export function resolveStrictName<T extends StrictNameEntry>(
  slot: string | null | undefined,
  proposed: string | null | undefined,
  catalogue: readonly T[],
): T | null {
  if (!slot) return null;
  const options = strictNameOptions(catalogue);
  const names = (entry: T) =>
    [
      entry.name,
      ...(entry.aliases ?? []),
      ...options.filter((o) => o.id === entry.id).map((o) => o.label),
    ].map(normalizeStrictName);
  const user = normalizeStrictName(slot);
  if (!user) return null;
  // Respect a unique explicitly offered label, but reject duplicate raw names.
  const matches = catalogue.filter((entry) => names(entry).includes(user));
  if (matches.length !== 1) return null;
  const match = matches[0]!;
  return proposed && !names(match).includes(normalizeStrictName(proposed))
    ? null
    : match;
}

// Question Card messages are server-formatted user replies. The question
// itself is generated, and must never count as grounding.
export function cardAnswerValues(message: string): string[] {
  if (!/^my answers:\s*/i.test(message)) return [];
  return message.split(/;\s*\d+\)\s*/).flatMap((part) => {
    const separator = part.indexOf(" → ");
    return separator < 0 ? [] : [part.slice(separator + 3).trim()];
  });
}
