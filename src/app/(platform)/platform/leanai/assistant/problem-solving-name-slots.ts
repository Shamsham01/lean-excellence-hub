import {
  cardAnswerValues,
  normalizeStrictName,
  resolveStrictName,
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
          ? resolveStrictName(explicit[0], proposed, catalogue)
          : null;
      const exact = answers
        .map((answer) => resolveStrictName(answer, proposed, catalogue))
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
        resolveStrictName(value, proposed, catalogue),
      );
      return matches.every((match) => match && match.id === matches[0]?.id)
        ? matches[0]!
        : null;
    }
    // An entire follow-up may itself be the selection.
    const exact = resolveStrictName(message, proposed, catalogue);
    if (exact) return exact;
    // A complete typed name which belongs to a different (or ambiguous)
    // catalogue record is a conflicting selection, not new free text.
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

type CaseReference = { id: string; title: string; case_number: string | null };

export function caseNameCatalogue<T extends CaseReference>(rows: readonly T[]) {
  return rows.map((row) => ({
    ...row,
    name: row.title,
    aliases: row.case_number
      ? [
          row.case_number,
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

/** Common explicit case field and operation-specific case noun slots. */
export function groundCaseReference<T extends CaseReference>(
  texts: readonly string[],
  proposed: string | null,
  rows: readonly T[],
  operationSlots: NameSlots,
) {
  return groundCatalogueReference(
    texts,
    proposed,
    caseNameCatalogue(rows),
    (text) => [
      nameSlot(
        text,
        /\btarget:\s*/i,
        /\s+(?:description|statement|category|title|method|stage|role|hypothesis|test|item|countermeasure|rationale|outcome|reason|owner|standardised|monitoring|review date):\s*/i,
      ),
      nameSlot(text, /^\s*use\s+/i),
      ...operationSlots(text),
    ],
    /(?:which|what|choose|select)\s+(?:exact\s+|active\s+|a\s+|the\s+)?(?:problem solving\s+)?case\b/i,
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
): NameSlots {
  return (text) => {
    // Support an explicit case-first statement such as "PS-0007: …".
    const caseFirst = /^\s*(?:PS|PPS)-\d[^:]*:/i.test(text)
      ? [nameSlot(text, /^\s*/i, /:\s*/i, following)]
      : [];
    switch (operation) {
      case "activation":
        return [
          nameSlot(
            text,
            /\bactivate\s+(?!target:)(?:the\s+)?(?:case\s+)?/i,
            /\s+(?:with|using)(?:\s+|$)/i,
          ),
        ];
      case "stage":
        return [
          nameSlot(
            text,
            /\bmove\s+(?:the\s+)?(?:case\s+)?/i,
            /\s+to(?:\s+|$)/i,
          ),
        ];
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
