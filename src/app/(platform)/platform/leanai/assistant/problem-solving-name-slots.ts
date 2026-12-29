import {
  cardAnswerValues,
  normalizeStrictName,
  resolveRequestName,
  trimRequestPoliteness,
  type StrictNameEntry,
} from "./strict-name-match";
import { isWithdrawn } from "./withdrawal";

/**
 * Keep delimiters inside a quoted name literal. The returned substring
 * retains its quotes so the common exact-name resolver can reject stray
 * or unmatched quotes rather than accidentally resolving a fragment.
 */
function maskQuoted(value: string): string {
  return value.replace(
    /"[^"]*"|“[^”]*”|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])|‘[^’]*’/gu,
    (part) => "§".repeat(part.length),
  );
}

export function nameSlot(
  text: string,
  introducer: RegExp,
  boundary?: RegExp,
  following?: string | null,
): string | null {
  const start = introducer.exec(maskQuoted(text));
  if (!start) return null;
  const rest = text.slice(start.index + start[0].length).trim();
  if (!rest) return null;
  const boundaries = boundary
    ? [
        ...maskQuoted(rest).matchAll(
          new RegExp(boundary.source, boundary.flags.replace("g", "") + "g"),
        ),
      ]
    : [];
  const next = following && normalizeStrictName(following);
  // In a request that also includes a new free-text field, find the
  // delimiter that actually introduces that field. Do not truncate a
  // longer case name at an earlier colon within the noun slot.
  const stop =
    (next
      ? boundaries.find((match) => {
          const tail = normalizeStrictName(
            rest.slice(match.index + match[0].length),
          );
          return (
            tail === next ||
            tail.startsWith(next + " ") ||
            tail.startsWith(next + ";") ||
            tail.startsWith(next + ".")
          );
        })
      : undefined) ?? boundaries[0];
  return (stop ? rest.slice(0, stop.index) : rest).trim() || null;
}

export type NameSlots = (text: string) => readonly (string | null)[];

/**
 * Resolve entire slots from the user's own message or card answer.
 * A later explicit slot overrides an earlier one, even when unresolved.
 * Do not use question text, generated proposal text or partial names.
 */
export function groundCatalogueReference<T extends StrictNameEntry>(
  texts: readonly string[],
  proposed: string | null,
  catalogue: readonly T[],
  slots: NameSlots,
  question?: RegExp,
  resolve = resolveRequestName,
): T | null {
  if (!proposed) return null;
  for (const message of [...texts].reverse()) {
    const answers = cardAnswerValues(message);
    if (/^my answers:\s*/i.test(message)) {
      const raw = message.split(/;\s*\d+\)\s*/);
      const explicit = raw.flatMap((part) => {
        const arrow = part.indexOf(" → ");
        return arrow >= 0 && question?.test(part.slice(0, arrow))
          ? [part.slice(arrow + 3).trim()]
          : [];
      });
      if (explicit.length)
        return explicit.length === 1
          ? resolve(explicit[0], proposed, catalogue)
          : null;
      const exact = answers
        // An unrelated field answer is not a case correction. Only an
        // exact literal card value may serve as an unlabelled reference.
        .map((answer) => resolveRequestName(answer, proposed, catalogue))
        .filter((value): value is T => value !== null);
      if (exact.length === 1) return exact[0]!;
      if (exact.length > 1) return null;
      continue;
    }
    const extracted = slots(message).filter(
      (value): value is string => !!value,
    );
    if (extracted.length) {
      const matches = extracted.map((value) =>
        resolve(value, proposed, catalogue),
      );
      return matches.every((match) => match && match.id === matches[0]?.id)
        ? matches[0]!
        : null;
    }
    // An entire follow-up may itself be the selection.
    const exact = resolve(message, proposed, catalogue);
    if (exact) return exact;
    // A complete typed name which belongs to a different (or ambiguous)
    // catalogue record is a conflicting selection, not new free text.
    if (resolve(message, null, catalogue)) return null;
    const typed = normalizeStrictName(message);
    if (
      typed &&
      catalogue.some((entry) =>
        [entry.name, ...(entry.aliases ?? []), entry.label ?? ""].some(
          (candidate) => normalizeStrictName(candidate) === typed,
        ),
      )
    )
      return null;
    // A direct reply naming a case by number must not fall back to an
    // earlier reference merely because the newly entered number is wrong.
    if (
      /^\s*(?:PS|PPS)-\d/i.test(message) &&
      /^(?:PS|PPS)-\d/i.test(normalizeStrictName(proposed))
    )
      return null;
  }
  return null;
}

type CaseReference = {
  id: string;
  title: string;
  case_number: string | null;
  method_version_id?: string | null;
};

export function caseNameCatalogue<T extends CaseReference>(rows: readonly T[]) {
  return rows.map((row) => ({
    ...row,
    name: row.title,
    aliases: row.case_number
      ? [
          row.case_number,
          row.title + " (" + row.case_number + ")",
          row.case_number + " · " + row.title,
          (row.case_number + " · " + row.title)
            .replace(/[<>\p{Cc}\p{Cf}]/gu, "")
            .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "")
            .slice(0, 160)
            .trim(),
        ]
      : [],
    label: [row.case_number, row.title].filter(Boolean).join(" · "),
  }));
}

/** Resolve a full case slot first; only then interpret exterior case nouns
 * belonging to the request grammar. A real title ending in "case" (or one
 * starting "draft case") must not be shortened. */
function hasLiteralName(
  value: string,
  catalogue: readonly StrictNameEntry[],
): boolean {
  const key = normalizeStrictName(value);
  return (
    !!key &&
    catalogue.some((entry) =>
      [entry.name, ...(entry.aliases ?? []), entry.label ?? ""].some(
        (candidate) => normalizeStrictName(candidate) === key,
      ),
    )
  );
}

function resolveCaseGrammar<T extends StrictNameEntry>(
  slot: string | null | undefined,
  catalogue: readonly T[],
): T | null {
  if (!slot) return null;
  const literal = resolveRequestName(slot, null, catalogue);
  if (
    literal ||
    hasLiteralName(slot, catalogue) ||
    hasLiteralName(trimRequestPoliteness(slot), catalogue)
  )
    return literal;
  let value = trimRequestPoliteness(slot);
  // "the draft case" / "the ... case" describe a case rather than its
  // name. Remove only complete exterior grammatical words, never quotes.
  const prefix =
    /^(?:the\s+)?(?:(?:draft|active|closed)\s+)?case\s+|^the\s+/i.exec(
      maskQuoted(value),
    );
  if (prefix) {
    value = value.slice(prefix[0].length).trim();
    if (
      resolveRequestName(value, null, catalogue) ||
      hasLiteralName(value, catalogue)
    )
      return resolveRequestName(slot, null, catalogue, value);
  }
  const suffix = /\s+case$/i.exec(maskQuoted(value));
  if (suffix) value = value.slice(0, suffix.index).trim();
  return resolveRequestName(slot, null, catalogue, value);
}

function resolveCaseRequest<T extends StrictNameEntry>(
  slot: string | null | undefined,
  proposed: string | null | undefined,
  catalogue: readonly T[],
): T | null {
  const pick = (value: string | null | undefined) => {
    if (!value) return null;
    const literal = resolveCaseGrammar(value, catalogue);
    if (
      literal ||
      hasLiteralName(value, catalogue) ||
      hasLiteralName(trimRequestPoliteness(value), catalogue)
    )
      return literal;
    // A typed answer in a case Question Card may itself be a correction.
    return resolveCaseGrammar(caseCorrection(value, catalogue), catalogue);
  };
  const match = pick(slot);
  return match && (!proposed || pick(proposed)?.id === match.id) ? match : null;
}

export function resolveCaseProposal<T extends CaseReference>(
  rows: readonly T[],
  target: string,
) {
  const match = resolveCaseRequest(target, null, caseNameCatalogue(rows));
  // Return the original row, not the catalogue wrapper. Approval snapshots
  // and recovery must continue to contain only the existing database fields.
  return match ? (rows.find((row) => row.id === match.id) ?? null) : null;
}

/** A separate correction turn changes the case selection, including when
 * the named case is unresolved. Do not interpret words inside supplied or
 * quoted content as correction commands. */
const correctionPrefix =
  /^\s*(?:(?:actually|sorry|instead|please)[,:\s]+)*(?:use|switch\s+to|change\s+to|i\s+meant|i\s+mean)\s+/i;
const explicitCaseChoice =
  /^\s*(?:(?:actually|sorry|instead|please)[,:\s]+)*(?:choose|select)\s+(?=(?:the\s+)?(?:(?:draft|active|closed)\s+)?case\s+|(?:PS|PPS)-\d)/i;
export function isCaseCorrection(text: string): boolean {
  const plain = maskQuoted(text);
  return correctionPrefix.test(plain) || explicitCaseChoice.test(plain);
}
export function caseCorrectionTurn(
  text: string,
  rows: readonly CaseReference[] = [],
  suppliedContent: readonly (string | null | undefined)[] = [],
): boolean {
  if (isCaseCorrection(text)) {
    const catalogue = caseNameCatalogue(rows);
    const value = caseCorrection(text, catalogue);
    return (
      !!value &&
      !suppliedNonCaseCorrection(text, value, catalogue, suppliedContent)
    );
  }
  if (!/^my answers:\s*/i.test(text)) return false;
  return text.split(/;\s*\d+\)\s*/).some((part) => {
    const split = part.indexOf(" → ");
    return (
      split >= 0 &&
      /(?:which|what|choose|select)\s+(?:exact\s+|active\s+|a\s+|the\s+)?(?:problem solving\s+)?case\b/i.test(
        part.slice(0, split),
      ) &&
      isCaseCorrection(part.slice(split + 3))
    );
  });
}
function caseCorrection(
  text: string,
  catalogue: readonly StrictNameEntry[],
): string | null {
  const correction =
    nameSlot(text, correctionPrefix) ?? nameSlot(text, explicitCaseChoice);
  if (!correction) return null;
  if (
    resolveCaseGrammar(correction, catalogue) ||
    hasLiteralName(correction, catalogue)
  )
    return correction;
  const plain = trimRequestPoliteness(correction);
  const instead = /(?:,?\s+)instead$/i.exec(maskQuoted(plain));
  return instead ? plain.slice(0, instead.index).trim() : correction;
}

function suppliedNonCaseCorrection(
  text: string,
  correction: string,
  catalogue: readonly StrictNameEntry[],
  suppliedContent: readonly (string | null | undefined)[],
): boolean {
  const plainUse = /^\s*use\s+/i.test(maskQuoted(text));
  const isCase =
    resolveCaseRequest(correction, null, catalogue) ||
    /\b(?:PS|PPS)-\d|^\s*(?:the\s+)?(?:draft\s+|active\s+)?case\b/i.test(
      correction,
    );
  return (
    plainUse &&
    !isCase &&
    suppliedContent.some(
      (v) => v && normalizeStrictName(v) === normalizeStrictName(text),
    )
  );
}

/**
 * Activation and stage movement are paired noun slots. Delimiters can be
 * part of a genuine case title, so enumerate quote-aware grammar splits
 * and resolve the complete left-hand slot against the case catalogue.
 * Multiple possible case boundaries are ambiguous, not a prefix match.
 */
export function pairedCaseRequest(
  text: string,
  operation: "activation" | "stage",
  rows: readonly CaseReference[],
  secondary: readonly StrictNameEntry[] = [],
): { target: string | null; value: string | null } {
  const verb =
    operation === "activation"
      ? /\bactivate(?=\s)(?!\s+target:)/i
      : /\bmove(?=\s)(?!\s+target:)/i;
  const start = verb.exec(maskQuoted(text));
  if (!start) return { target: null, value: null };
  const tail = text.slice(start.index + start[0].length);
  const boundary =
    operation === "activation"
      ? /\s+(?:with|using)(?:\s+|$)/gi
      : /\s+to(?:\s+|$)/gi;
  const pairs = [...maskQuoted(tail).matchAll(boundary)].map((match) => ({
    target: tail.slice(0, match.index).trim(),
    value: tail.slice(match.index + match[0].length).trim() || null,
  }));
  const catalogue = caseNameCatalogue(rows);
  const matches = pairs.flatMap((pair) => {
    const row = resolveCaseRequest(pair.target, null, catalogue);
    return row ? [{ pair, row }] : [];
  });
  if (matches.length === 1) return matches[0]!.pair;
  if (matches.length > 1) {
    // Potential cases sharing the same method scope have the same eligible
    // methods/stages. Resolve both complete slots so a shorter case whose
    // residual text is not a real method/stage cannot make a valid long
    // title ambiguous. Different method scopes still require clarification.
    if (
      secondary.length &&
      new Set(matches.map(({ row }) => row.method_version_id ?? null)).size ===
        1
    ) {
      const complete = matches.filter(({ pair }) =>
        resolveRequestName(pair.value, null, secondary),
      );
      if (complete.length === 1) return complete[0]!.pair;
    }
    return { target: tail.trim(), value: null };
  }
  // The target still needs to be grounded; when the case slot is empty or
  // unresolved and there is only one separator, the method/stage slot can
  // be selected independently from a later case-card answer.
  if (pairs.length === 1) return pairs[0]!;
  return { target: tail.trim() || null, value: null };
}

/** Common explicit case field and operation-specific case noun slots. */
export function groundCaseReference<T extends CaseReference>(
  texts: readonly string[],
  proposed: string | null,
  rows: readonly T[],
  operationSlots: NameSlots,
  suppliedContent: readonly (string | null | undefined)[] = [],
) {
  const catalogue = caseNameCatalogue(rows);
  return groundCatalogueReference(
    texts,
    proposed,
    catalogue,
    (text) => {
      const correction = caseCorrection(text, catalogue);
      if (correction) {
        // An ordinary description or rationale can begin with "Use".
        // An explicitly qualified correction or a genuine case reference
        // still wins, even if the model calls it supplied content.
        if (
          suppliedNonCaseCorrection(
            text,
            correction,
            catalogue,
            suppliedContent,
          )
        )
          return [];
        return [correction];
      }
      return [
        nameSlot(
          text,
          /\btarget:\s*/i,
          /\s+(?:description|statement|category|title|method|stage|role|hypothesis|test|item|countermeasure|rationale|outcome|reason|owner|standardised|monitoring|review date):\s*/i,
        ),
        ...operationSlots(text),
      ];
    },
    /(?:which|what|choose|select)\s+(?:exact\s+|active\s+|a\s+|the\s+)?(?:problem solving\s+)?case\b/i,
    resolveCaseRequest,
  );
}

const createBoundary = /:\s*/i;

/** Grammar for the seven original Problem Solving proposal operations. */
export function earlyCaseSlots(
  operation:
    | "containment"
    | "current-condition"
    | "hypothesis"
    | "countermeasure"
    | "activation"
    | "stage"
    | "action",
  following?: string | null,
  rows: readonly CaseReference[] = [],
  secondary: readonly StrictNameEntry[] = [],
): NameSlots {
  return (text) => {
    // Support an explicit case-first statement such as "PS-0007: …".
    const caseFirst = /^\s*(?:PS|PPS)-\d[^:]*:/i.test(text)
      ? [nameSlot(text, /^\s*/i, /:\s*/i, following)]
      : [];
    switch (operation) {
      case "activation":
        return [pairedCaseRequest(text, operation, rows, secondary).target];
      case "stage":
        return [pairedCaseRequest(text, operation, rows, secondary).target];
      case "action":
        return [
          nameSlot(
            text,
            /\b(?:add|create|raise)\s+(?:an?\s+)?(?:containment\s+|countermeasure\s+|sustainment\s+|linked\s+)?action\s+(?:to|for|on|in)\s+(?:case\s+)?/i,
            /\s+item(?:\s+|:\s*|$)|\s+role:\s*/i,
          ),
          ...(/^\s*(?:PS|PPS)-\d.*?\s+(?:containment|countermeasure|sustainment)\s+item:/i.test(
            text,
          )
            ? [
                nameSlot(
                  text,
                  /^\s*/i,
                  /\s+(?:containment|countermeasure|sustainment)\s+item:/i,
                ),
              ]
            : caseFirst),
        ];
      case "current-condition":
        return [
          nameSlot(
            text,
            /\b(?:add|create|record)\s+(?:an?\s+)?current condition(?: item)?\s+(?:to|for|on|in)\s+(?:case\s+)?/i,
            /\s+(?:observation|measured fact|process condition|standard|gap|category)\s*:\s*|:\s*/i,
            following,
          ),
          ...caseFirst,
        ];
      default:
        return [
          nameSlot(
            text,
            new RegExp(
              "\\b(?:add|create|record|propose)\\s+(?:an?\\s+)?" +
                operation +
                "\\s+(?:to|for|on|in)\\s+(?:case\\s+)?",
              "i",
            ),
            createBoundary,
            following,
          ),
          ...caseFirst,
        ];
    }
  };
}

/** A later field answer cannot revive a withdrawn request. Only a clear new
 * request for the operation starts a fresh proposal. */
export function problemSolvingRequestWithdrawn(
  texts: readonly string[],
  operation: Parameters<typeof earlyCaseSlots>[0],
): boolean {
  for (const text of [...texts].reverse()) {
    if (isWithdrawn(text)) return true;
    const plain = maskQuoted(text).trim();
    if (/^my answers:\s*/i.test(plain)) continue;
    const noun =
      operation === "current-condition"
        ? "current condition(?: item)?"
        : operation === "action"
          ? "(?:(?:linked|containment|countermeasure|sustainment) )?action"
          : operation;
    const operationPrefix =
      operation === "activation"
        ? "activate\\b"
        : operation === "stage"
          ? "move\\b"
          : "(?:add|create|record|raise|propose)\\s+(?:an?\\s+)?" +
            noun +
            "\\b";
    const request = new RegExp(
      "^(?:please\\s+|(?:can|could|would) you\\s+(?:please\\s+)?|let['’]s\\s+|i['’]d like to\\s+|actually,?\\s+)*" +
        operationPrefix,
      "i",
    );
    if (request.test(plain)) return false;
  }
  return false;
}
