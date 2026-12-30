// The caller extracts a complete noun slot using the operation's grammar.
// Never search for a known name inside an arbitrary user sentence.
export interface StrictNameEntry {
  id: string;
  name: string;
  aliases?: readonly string[];
  label?: string;
  disambiguator?: string;
}

function normalizeName(value: string, ignoreTerminalPeriod: boolean): string {
  let text = value
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (ignoreTerminalPeriod) text = text.replace(/\.$/, "").trim();
  else if (/^".*"\.$|^'.*'\.$/u.test(text)) text = text.slice(0, -1);

  // A quote may enclose the entire slot, or occur in the real name. Never
  // repair a malformed slot by throwing away the unmatched part.
  if ((text.match(/"/g)?.length ?? 0) % 2 !== 0) return "";
  const singleQuoteDelimiters = [
    ...text.matchAll(/(?<![\p{L}\p{N}])'|'(?![\p{L}\p{N}])/gu),
  ];
  let singleOpen = false;
  for (const match of singleQuoteDelimiters) {
    const index = match.index;
    if (singleOpen) {
      singleOpen = false;
    } else if (index > 0 && /s$/u.test(text.slice(0, index))) {
      // Preserve plural possessives, e.g. Operators' workspace.
      continue;
    } else if (index === 0 || !/[\p{L}\p{N}]/u.test(text[index - 1]!)) {
      singleOpen = true;
    } else {
      return "";
    }
  }
  if (singleOpen) return "";
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1).trim();
    if (ignoreTerminalPeriod) text = text.replace(/\.$/, "").trim();
  }
  return text;
}

export function normalizeStrictName(value: string): string {
  return normalizeName(value, true);
}

export function normalizeLiteralName(value: string): string {
  return normalizeName(value, false);
}

// The single request-edge courtesy vocabulary shared by all planners,
// correction detection and withdrawal detection. Longest phrases first so
// "please proceed" cannot be mistaken for just "please".
export const REQUEST_COURTESY_PHRASES = [
  "thanks for the update",
  "please proceed",
  "please check",
  "thank you",
  "go ahead",
  "kindly",
  "please",
  "thanks",
  "pls",
] as const;

const courtesyPattern = REQUEST_COURTESY_PHRASES.map((phrase) =>
  phrase.replace(/ /g, "\\s+"),
).join("|");
const trailingCourtesy = new RegExp(
  "(?:\\s+|(?<=[,.!?;])\\s*)(?:" + courtesyPattern + ")[.!?,;]*\\s*$",
  "i",
);
const leadingCourtesy = new RegExp(
  "^(?:" + courtesyPattern + ")(?=\\s|[,.!?;]|$)[\\s,.!?;]*",
  "i",
);

// Only use this on a requesting clause (not a free-text value or name).
export function stripRequestLeadingCourtesy(value: string): string {
  let text = value.trim();
  for (;;) {
    const next = text.replace(leadingCourtesy, "").trimStart();
    if (text === next) return text;
    text = next;
  }
}

// Remove only a courtesy at the *outside* edge of a requesting clause.
// The caller must prefer the full literal slot first and must never use this
// for free-text content. A quote at the edge shields the text inside it.
export function requestPolitenessCandidates(value: string): string[] {
  const original = value.trim();
  if (!normalizeStrictName(original)) return [];
  const candidates: string[] = [];
  let text = original;
  for (;;) {
    // Preserve punctuation before the courtesy as a possible literal part
    // of a real catalogue name, then consider the shorter slot.
    const withoutCourtesy = text.replace(trailingCourtesy, "").trimEnd();
    if (withoutCourtesy !== text) {
      candidates.push(withoutCourtesy);
      const withoutSeparator = withoutCourtesy
        .replace(/[,.;!?]$/, "")
        .trimEnd();
      if (withoutSeparator !== withoutCourtesy)
        candidates.push(withoutSeparator);
      text = withoutSeparator;
      continue;
    }
    const next = text.replace(/[?!]\s*$/, "").trimEnd();
    if (next === text) return candidates;
    candidates.push(next);
    text = next;
  }
}

export function trimRequestPoliteness(value: string): string {
  return requestPolitenessCandidates(value).at(-1) ?? value.trim();
}

// Lifecycle requests have no authored free-text fields. These additional
// conversational edges are opt-in; the Step 1–34 vocabulary above remains
// unchanged.
export const LIFECYCLE_REQUEST_OPENINGS = [
  "please go ahead and",
  "let's go ahead and",
  "go ahead and",
  "i'd like you to",
  "i want you to",
  "i need you to",
  "i'd like to",
  "i want to",
  "i need to",
  "could we",
  "shall we",
  "can we",
  "could you",
  "would you",
  "can you",
  "let's",
  "hello",
  "kindly",
  "please",
  "okay",
  "hey",
  "hi",
  "ok",
  "so",
] as const;
export const LIFECYCLE_REQUEST_ENDINGS = [
  "please and thank you",
  "thanks in advance",
  "thanks for the update",
  "please proceed",
  "when you can",
  "if possible",
  "now please",
  "yes please",
  "please check",
  "thank you",
  "please do",
  "go ahead",
  "for me",
  "cheers",
  "please",
  "thanks",
  "kindly",
  "today",
  "okay",
  "asap",
  "now",
  "pls",
  "ok",
] as const;

const lifecycleOpening = new RegExp(
  "^(?:" +
    LIFECYCLE_REQUEST_OPENINGS.map((p) => p.replace(/ /g, "\\s+")).join("|") +
    ")(?=\\s|[,.!?;…—–-]|$)[\\s,.!?;…—–-]*",
  "i",
);
const lifecycleEnding = new RegExp(
  "(?:\\s+|(?<=[,.!?;…—–-])\\s*)(?:" +
    LIFECYCLE_REQUEST_ENDINGS.map((p) => p.replace(/ /g, "\\s+")).join("|") +
    ")[.!?,;]*\\s*$",
  "i",
);
export function stripLifecycleRequestOpening(value: string): string {
  let text = value.trim().replace(/[‘’]/g, "'");
  for (;;) {
    const next = text.replace(lifecycleOpening, "").trimStart();
    if (text === next) return text;
    text = next;
  }
}
export function lifecycleRequestCandidates(value: string): string[] {
  if (!normalizeStrictName(value)) return [];
  const candidates: string[] = [];
  let text = value.trim();
  for (;;) {
    const withoutCourtesy = text.replace(lifecycleEnding, "").trimEnd();
    if (withoutCourtesy !== text) {
      candidates.push(withoutCourtesy);
      const withoutSeparator = withoutCourtesy
        .replace(/(?:\.{3}|…|[,.;!?—–-])$/, "")
        .trimEnd();
      if (withoutSeparator !== withoutCourtesy)
        candidates.push(withoutSeparator);
      text = withoutSeparator;
      continue;
    }
    const next = text.replace(/(?:\.{3}|…|[.!?;])$/, "").trimEnd();
    if (text === next) return candidates;
    candidates.push(next);
    text = next;
  }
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
  // Index the labels and aliases once. A paged catalogue may contain
  // thousands of rows; comparing every option with every row is quadratic.
  const rawNames = new Map<string, Set<string>>();
  for (const entry of catalogue) {
    for (const value of [entry.name, ...(entry.aliases ?? [])]) {
      const key = normalizeStrictName(value);
      const ids = rawNames.get(key) ?? new Set<string>();
      ids.add(entry.id);
      rawNames.set(key, ids);
    }
  }
  function counts(all: readonly { id: string; label: string }[]) {
    const result = new Map<string, number>();
    for (const option of all) {
      const key = normalizeStrictName(option.label);
      result.set(key, (result.get(key) ?? 0) + 1);
    }
    return result;
  }
  const unique = (
    option: { id: string; label: string },
    labelCounts: ReadonlyMap<string, number>,
  ) => {
    const key = normalizeStrictName(option.label);
    const ids = rawNames.get(key);
    return (
      !!key &&
      labelCounts.get(key) === 1 &&
      (!ids || (ids.size === 1 && ids.has(option.id)))
    );
  };
  const initialCounts = counts(options);
  const expanded = options.map((option) => {
    if (unique(option, initialCounts) || !option.disambiguator) return option;
    const suffix = safeLabel(option.disambiguator, 60);
    return {
      ...option,
      label: safeLabel(option.label, 157 - suffix.length) + " · " + suffix,
    };
  });
  const expandedCounts = counts(expanded);
  return expanded
    .filter((option) => unique(option, expandedCounts))
    .map(({ id, label }) => ({ id, label }));
}

export function resolveStrictName<T extends StrictNameEntry>(
  slot: string | null | undefined,
  proposed: string | null | undefined,
  catalogue: readonly T[],
): T | null {
  if (!slot) return null;
  const labels = new Map(
    strictNameOptions(catalogue).map((option) => [option.id, option.label]),
  );
  const names = (entry: T) =>
    [entry.name, ...(entry.aliases ?? []), labels.get(entry.id) ?? ""].map(
      normalizeStrictName,
    );
  const user = normalizeStrictName(slot);
  if (!user) return null;
  // Respect a unique explicitly offered label, but reject duplicate raw names.
  const matches = catalogue.filter((entry) => names(entry).includes(user));
  if (matches.length !== 1) return null;
  const match = matches[0]!;
  return proposed &&
    (!normalizeStrictName(proposed) ||
      !names(match).includes(normalizeStrictName(proposed)))
    ? null
    : match;
}

// Request slots may include exterior politeness or terminal question
// punctuation. Literal catalogue matches take precedence, including real
// names ending in "please" or punctuation, and ambiguity is never a reason
// to shorten a slot. The strict resolver used by existing Step 34 callers
// remains unchanged.
export function resolveRequestName<T extends StrictNameEntry>(
  slot: string | null | undefined,
  proposed: string | null | undefined,
  catalogue: readonly T[],
  alternateSlot?: string | null,
  courtesyCandidates = requestPolitenessCandidates,
): T | null {
  // Alternate grammar is only considered when the raw slot did not identify
  // any entry. It cannot disambiguate or override a real (possibly longer)
  // name. Malformed quoting also never triggers fallback.
  if (slot && !normalizeStrictName(slot)) return null;
  if (!slot && !alternateSlot) return null;
  const labels = new Map(
    strictNameOptions(catalogue).map((option) => [option.id, option.label]),
  );
  const named = catalogue.map((entry) => ({
    entry,
    names: [entry.name, ...(entry.aliases ?? []), labels.get(entry.id) ?? ""],
  }));
  function exact(value: string, terminalPeriod: boolean) {
    const key = normalizeName(value, terminalPeriod);
    if (!key) return [];
    return named
      .filter(({ names }) =>
        names.some((name) => normalizeName(name, terminalPeriod) === key),
      )
      .map(({ entry }) => entry);
  }
  function matches(value: string): T[] {
    const literal = exact(value, false);
    if (literal.length) return literal;
    const normalized = exact(value, true);
    if (normalized.length) return normalized;
    for (const courtesy of courtesyCandidates(value)) {
      const courteousLiteral = exact(courtesy, false);
      if (courteousLiteral.length) return courteousLiteral;
      const courteousNormalized = exact(courtesy, true);
      if (courteousNormalized.length) return courteousNormalized;
    }
    return [];
  }
  const raw = slot ? matches(slot) : [];
  const found = raw.length ? raw : alternateSlot ? matches(alternateSlot) : [];
  if (found.length !== 1) return null;
  const match = found[0]!;
  return proposed && !matches(proposed).some((entry) => entry.id === match.id)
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

// Apply the operation's grammar to the requesting text without letting
// delimiters inside a balanced quoted slot become grammar boundaries.
// Captures are restored verbatim using match indices, never shortened.
export function matchStrictSlots(
  pattern: RegExp,
  text: string,
): RegExpExecArray | null {
  const masked = text.replace(
    /"[^"]*"|“[^”]*”|(?<![\p{L}\p{N}])'(?:[^']|'(?=[\p{L}\p{N}]))*'(?![\p{L}\p{N}])|‘[^’]*’/gu,
    (quoted) =>
      quoted[0] +
      "\uFFFD".repeat(Math.max(0, quoted.length - 2)) +
      quoted.at(-1),
  );
  const match = new RegExp(
    pattern.source,
    pattern.flags.includes("d") ? pattern.flags : pattern.flags + "d",
  ).exec(masked);
  if (!match?.indices) return null;
  for (let i = 0; i < match.length; i++) {
    const span = match.indices[i];
    if (span) match[i] = text.slice(span[0], span[1]);
  }
  if (match.groups && match.indices.groups) {
    for (const [name, span] of Object.entries(match.indices.groups)) {
      if (span) match.groups[name] = text.slice(span[0], span[1]);
    }
  }
  match.input = text;
  return match;
}
