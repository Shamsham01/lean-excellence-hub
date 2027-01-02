import "server-only";
import { randomBytes } from "node:crypto";
import type { Database } from "@/platform/supabase/database.types";
import type {
  WorkspaceProjectMetricProposal,
  WorkspaceQuestionCard,
} from "@/platform/ai/workspace-interactive";
import { projectStatusLabel } from "@/lib/projects/status";
import {
  type CiProjectAccessContext,
  scope,
  rows,
  permitted,
  loadCiProjectCatalogue,
  label,
  visible,
  hash,
  question,
  choices,
  locks,
} from "./ci-project-benefit-plan";
import { requireValid, ScheduleRefusal } from "./schedule-create-plan";
import {
  lifecycleRequestCandidates,
  LIFECYCLE_REQUEST_ENDINGS,
  resolveRequestName,
  matchStrictSlots,
  normalizeStrictName,
  stripLifecycleRequestOpening,
} from "./strict-name-match";
import { ciProjectCharterWithdrawalRequest } from "./ci-project-charter-plan";

type Project = Database["public"]["Tables"]["ci_projects"]["Row"];
type Metric = Database["public"]["Tables"]["ci_project_metrics"]["Row"];
type Context = CiProjectAccessContext & {
  proposal: WorkspaceProjectMetricProposal;
};
type Catalogue = Awaited<ReturnType<typeof loadCiProjectCatalogue>>;
type OptionalField = "unit" | "baseline" | "targetValue";
type Request = {
  target?: string;
  name?: string;
  confirmName?: boolean;
  nameOrField?: { name: string; field: OptionalField };
  waitingField?: OptionalField;
  declinedName?: boolean;
  unit?: string | null;
  baseline?: string | null;
  targetValue?: string | null;
  ambiguous?: boolean;
  refused?: boolean;
  unsupported?: boolean;
  multiple?: boolean;
};
const measure = "(?:success\\s+measure|measure|metric|kpi)";
const field = "(?:unit|baseline|target(?:\\s+value)?)";
const allowedStatuses = ["draft", "submitted", "approved"];
const unavailable =
  "Success measures can be added only while the CI Project is Draft, Submitted or Approved.";
const stale =
  "This CI Project changed. Request a new proposal before approving.";
const uncertain =
  "I couldn't verify the success measure. Check the CI Project before trying again.";
const numberPrompt = "Enter a number such as 12 or 4.5.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : uncertain);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const blocked =
  /\b(?:don't|do not|shouldn't|should not|never|unless|if|when|suppose|imagine)\b/i;
const decimal = /^-?\d+(?:\.\d+)?$/;
const courtesyOnly = (text: string) =>
  LIFECYCLE_REQUEST_ENDINGS.some(
    (c) => normalizeStrictName(text.replace(/[!?;]+$/, "")) === c,
  );

function resolve(
  slot: string | undefined,
  proposed: string | null,
  catalogue: Catalogue,
) {
  if (!slot) return null;
  const alternate = slot
    .replace(/^(?:the\s+)?(?:ci\s+)?project\s+/i, "")
    .replace(/^the\s+(.+)\s+project$/is, "$1");
  return resolveRequestName(
    slot,
    proposed,
    catalogue,
    alternate,
    lifecycleRequestCandidates,
  );
}
function hasLiteral(slot: string, catalogue: Catalogue) {
  // Duplicates also count as a real slot; never reinterpret them as shorter names.
  const normal = normalizeStrictName(slot);
  return (
    !!normal &&
    catalogue.some((p) =>
      [p.name, ...p.aliases].some((n) => normalizeStrictName(n) === normal),
    )
  );
}

function maskQuotes(text: string) {
  return text.replace(
    /"[^"]*"|“[^”]*”|‘[^’]*’|(?<![\p{L}\p{N}])'(?:[^']|'(?=[\p{L}\p{N}]))*'(?![\p{L}\p{N}])/gu,
    (q) => "�".repeat(q.length),
  );
}

function authored(text: string) {
  const t = text.trim();
  return /^(?:"[^"]*"|“[^”]*”|‘[^’]*’|'[^']*')$/s.test(t)
    ? t.slice(1, -1).trim()
    : t;
}

function setName(request: Request, text: string) {
  request.name = authored(text);
  request.confirmName = /(?:\s+and\s+|,)/i.test(maskQuotes(text));
}
function nameConfirmation(text: string): "yes" | "no" | null {
  const normalized = normalizeStrictName(text);
  if (/^yes(?:,? one measure)?$/.test(normalized)) return "yes";
  if (/^no(?:,? add them one at a time)?$/.test(normalized)) return "no";
  return null;
}
function guidedName(text: string) {
  const raw = text.trim();
  if (authored(raw) !== raw) return raw;
  const opening = stripLifecycleRequestOpening(raw);
  if (!opening || opening.length === raw.length) return raw;
  // Preserve authored case, punctuation and curly apostrophes.
  return raw
    .slice(raw.length - opening.length)
    .replace(/^(?:use|call it|name it)\s+/i, "");
}
const incompleteDecimal = /^-?\d+\.$/;
const shortUnit = /^\S{1,12}$/u;
const fieldLabel = (f: OptionalField) => (f === "targetValue" ? "target" : f);

function labelledOptionalAnswer(text: string) {
  const command = stripLifecycleRequestOpening(text);
  const match = new RegExp(
    "^(?:(set|make)\\s+(?:the\\s+)?)?(" + field + ")\\b([^]*)$",
    "i",
  ).exec(command);
  if (!match) return null;
  const label = optionalField(match[2]!);
  const tail = match[3]!;
  if (!tail.trim() && label !== "unit") return { field: label };
  const explicit = /^(?:\s*[:=]\s*|\s+(to|is|of)(?:\s+|$))([^]*)$/i.exec(tail);
  const value = explicit ? explicit[2]! : tail.trim();
  const parsed = optionalValue(value, label);
  const numeric =
    parsed !== null && (decimal.test(parsed) || incompleteDecimal.test(parsed));
  if (
    explicit ||
    (/^\s+\S/.test(tail) && (numeric || (label === "unit" && match[1])))
  ) {
    const valid =
      label === "unit"
        ? // "Unit of measure" is a name-like phrase, even though "measure"
          // happens to fit the unit length limit.
          parsed !== null &&
          shortUnit.test(parsed) &&
          (explicit?.[1]?.toLowerCase() !== "of" || !!match[1])
        : numeric;
    if (valid) return { field: label, value };
    return { field: label, ambiguity: text.trim() };
  }
  return null;
}

function acceptLabelledAnswer(
  r: Request,
  answer: NonNullable<ReturnType<typeof labelledOptionalAnswer>>,
) {
  if (answer.ambiguity !== undefined) {
    r.nameOrField = { name: answer.ambiguity, field: answer.field };
  } else if (answer.value !== undefined) {
    r[answer.field] = optionalValue(answer.value, answer.field);
  }
}

function answerNameOrField(r: Request, text: string): boolean {
  if (r.nameOrField) {
    const answer = normalizeStrictName(text);
    const { name, field } = r.nameOrField;
    if (answer === "yes" || answer === "yes, use it as the name") {
      r.name = authored(name);
      r.confirmName = false;
      delete r.nameOrField;
      return true;
    }
    if (answer === "no" || answer === "no, set the " + fieldLabel(field)) {
      delete r.nameOrField;
      r.waitingField = field;
      return true;
    }
    // A withdrawal or a new command must still be handled by the caller.
    return false;
  }
  if (r.waitingField && !standaloneWithdrawal(text)) {
    const field = r.waitingField;
    const value = optionalValue(text, field);
    if (
      field === "unit"
        ? value !== null && shortUnit.test(value)
        : value !== null && decimal.test(value)
    ) {
      r[field] = value;
      delete r.waitingField;
    }
    return true;
  }
  return false;
}

function optionalField(text: string): OptionalField {
  return /^target/i.test(text)
    ? "targetValue"
    : /^baseline/i.test(text)
      ? "baseline"
      : "unit";
}

function optionalValue(text: string, field: OptionalField) {
  const value = authored(text);
  if (/^(?:none|skip|no unit)$/i.test(value)) return null;
  if (field === "unit") return value || null;
  for (const candidate of [value, ...lifecycleRequestCandidates(value)]) {
    if (/^(?:none|skip|no unit)$/i.test(candidate)) return null;
    if (incompleteDecimal.test(candidate)) return candidate;
    if (decimal.test(candidate)) return candidate;
  }
  return value;
}

function optionParts(text: string): Request | null {
  // Only explicitly labelled options may be separated from the project/name.
  const pattern = new RegExp(
    "(?:^|\\s*(?:[,;]\\s*|\\s+with\\s+|\\s+and\\s+))(" +
      field +
      ")\\b\\s*(?:[:=]\\s*)?",
    "gi",
  );
  const matches = [...maskQuotes(text).matchAll(pattern)];
  if (!matches.length || matches[0]!.index !== 0) return null;
  const result: Request = {};
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const f = optionalField(m[1]!);
    if (result[f] !== undefined) return { multiple: true };
    const value = text.slice(m.index + m[0].length, matches[i + 1]?.index);
    // Decimal fields are whitespace trimmed, but not normalized to a JS number.
    result[f] = optionalValue(
      f === "unit" ? value : value.replace(/^(?:to|is|of)\s+/i, ""),
      f,
    );
  }
  return result;
}

function withOptions(text: string) {
  const candidates: { slot: string; options: Request }[] = [
    { slot: text, options: {} },
  ];
  const pattern = new RegExp(
    "(?:\\s*[,;]\\s*|\\s+with\\s+)(?=" + field + "\\b)",
    "gi",
  );
  for (const m of maskQuotes(text).matchAll(pattern)) {
    const options = optionParts(text.slice(m.index + m[0].length));
    if (options) candidates.push({ slot: text.slice(0, m.index), options });
  }
  return candidates;
}

function parsedCommand(text: string, catalogue?: Catalogue): Request | null {
  const opening = stripLifecycleRequestOpening(text);
  const original = text.trim();
  const command = original.slice(original.length - opening.length);
  const polite = original.slice(0, original.length - opening.length);
  const questionEnding = /\b(?:can|could|would|shall)\s+(?:you|we)\b/i.test(
    polite,
  );
  // Containment measures, read requests, and ordinary commands from prior
  // modules must not be claimed by this planner.
  if (
    /^(?:show|tell me|what|how|why|when|is|are|has|have|did|can we see)\b/i.test(
      command,
    )
  )
    return null;
  if (/^add\s+(?:an?\s+)?containment\s+measure\b/i.test(command)) return null;
  if (ciProjectMetricOutOfScope(text)) return { unsupported: true };
  if (
    new RegExp(
      "^(?:add|create)\\s+(?:(?:two|three|several|multiple|\\d+)\\s+)?(?:" +
        measure +
        "s)\\b",
      "i",
    ).test(command)
  )
    return { multiple: true };
  if (
    /^(?:add|create)\b/i.test(command) &&
    new RegExp(
      "(?:\\band\\s+|;\\s*)(?:(?:add|create)\\s+|another\\s+|(?:an?\\s+)?(?:new\\s+)?)" +
        measure +
        "\\s+(?:called|named)\\b",
      "i",
    ).test(maskQuotes(command))
  )
    return { multiple: true };
  const forward = matchStrictSlots(
    new RegExp(
      "^(?:add|create)\\s+(?:an?\\s+)?(?:new\\s+)?" +
        measure +
        "\\b(?:\\s+(?:called|named)\\b)?\\s*(.*)$",
      "is",
    ),
    command,
  );
  const reverse = matchStrictSlots(/^(?:add|create)\s+(.*)$/is, command);
  if (!forward && !reverse) {
    return blocked.test(command) &&
      new RegExp("\\b(?:add|create)\\b.*\\b" + measure + "\\b", "i").test(
        command,
      )
      ? { refused: true }
      : null;
  }
  const finish = (
    target: string | undefined,
    name: string | undefined,
    options: Request,
  ): Request => {
    const result = { ...options } as Request;
    if (target !== undefined) result.target = target;
    if (name !== undefined) {
      // In reverse grammar the name comes last; a polite question mark belongs
      // to the asking clause, not the new measure name. Non-polite '?' remains.
      setName(result, name);
      if (
        questionEnding &&
        !target?.endsWith("?") &&
        /\?$/.test(result.name ?? "") &&
        command.endsWith(name)
      )
        result.name = result.name!.slice(0, -1);
    }
    if (
      name &&
      /(?:\band\s+(?:add|create|another|a\s+(?:new\s+)?(?:success measure|metric|kpi))\b|;\s*(?:add|create)\b)/i.test(
        maskQuotes(name),
      )
    )
      result.multiple = true;
    return result;
  };
  type Candidate = { result: Request; rank: number };
  const candidates: Candidate[] = [];
  if (forward) {
    const rest = forward[1]!;
    // An entirely missing project and/or name is a legitimate guided request.
    if (!rest || (!/\b(?:called|named)\b/i.test(command) && courtesyOnly(rest)))
      return {};
    const parts = [
      ...maskQuotes(rest).matchAll(/(?:^|\s+)(?:to|for|on|in)\s+/gi),
    ];
    for (const d of parts) {
      const name = rest.slice(0, d.index).trim();
      const target = rest.slice(d.index + d[0].length);
      const targetOptions =
        catalogue &&
        (resolve(target, null, catalogue) || hasLiteral(target, catalogue))
          ? [{ slot: target, options: {} }]
          : withOptions(target);
      for (const item of targetOptions)
        candidates.push({
          result: finish(item.slot, name || undefined, item.options),
          rank: item.slot.length,
        });
    }
    if (!parts.length) {
      const withoutTarget = /^(.*?)(?:\s+|^)(?:to|for|on|in)\s*$/is.exec(rest);
      if (withoutTarget)
        return finish(undefined, withoutTarget[1]?.trim() || undefined, {});
      const unnamedTarget = restoreOptionalPrefix(rest);
      if (unnamedTarget) return finish(unnamedTarget, undefined, {});
      // Without a project slot, retain a typed name so it can be approved
      // after the project question is answered.
      const item = withOptions(rest).at(-1)!;
      return finish(undefined, item.slot, item.options);
    }
  } else if (reverse) {
    const rest = reverse[1]!;
    const boundary = new RegExp(
      "\\s+(?:an?\\s+)?(?:new\\s+)?" + measure + "\\s+(?:called|named)\\s+",
      "gi",
    );
    for (const m of maskQuotes(rest).matchAll(boundary)) {
      const target = rest.slice(0, m.index);
      const name = rest.slice(m.index + m[0].length);
      // Options after the name are explicit, never unlabelled model guesses.
      for (const item of withOptions(name).reverse())
        candidates.push({
          result: finish(target, item.slot, item.options),
          rank: target.length + (Object.keys(item.options).length ? 0.1 : 0),
        });
    }
    if (!candidates.length) return null;
  }
  const resolved = catalogue
    ? candidates.filter(
        ({ result }) => !!resolve(result.target, null, catalogue),
      )
    : [];
  // A literal complete ambiguous slot must remain ambiguous even if another
  // split happens to identify a shorter title.
  if (
    catalogue &&
    candidates.some(
      ({ result }) =>
        result.target &&
        hasLiteral(result.target, catalogue) &&
        !resolve(result.target, null, catalogue),
    )
  )
    return { ...candidates[0]?.result, ambiguous: true };
  const ids = new Set(
    resolved.map(({ result }) => resolve(result.target, null, catalogue!)!.id),
  );
  if (ids.size > 1) return { ...resolved[0]?.result, ambiguous: true };
  if (resolved.length) {
    const best = resolved.sort((a, b) => b.rank - a.rank)[0]!;
    return best.result;
  }
  // Model output cannot shorten a user's unknown target.
  return candidates[0]?.result ?? {};
}

function restoreOptionalPrefix(rest: string) {
  return /^(?:to|for|on|in)\s+(.+)$/is.exec(rest)?.[1];
}

export function ciProjectMetricOutOfScope(text: string) {
  const command = stripLifecycleRequestOpening(text);
  if (
    /\b(?:BEN-\d[\d-]*|P?PS-\d[\d-]*|benefit|problem solving case|5s audit|gemba walk|maturity assessment|action)\b/i.test(
      maskQuotes(command),
    ) &&
    !/\b(?:PROJ-\d[\d-]*|CI Project)\b/i.test(maskQuotes(command))
  )
    return false;
  // This should not take over charter edits whose value merely contains
  // "metric"/"measure"; only the requested object identifies such a write.
  return (
    new RegExp(
      "^(?:record|remove|delete|edit|update|rename|change)\\s+(?:(?:an?|the|new)\\s+)?(?:" +
        measure +
        "s?|measurements?)\\b",
      "i",
    ).test(command) ||
    /^(?:add|create)\s+(?:an?\s+)?measurements?\b/i.test(command)
  );
}
export function ciProjectMetricIntent(text: string) {
  const p = parsedCommand(text);
  return !!p;
}

export async function ciProjectMetricRoutingIntent(
  _c: CiProjectAccessContext,
  text: string,
): Promise<boolean> {
  const p = parsedCommand(text);
  if (!p) return false;
  // An explicitly metric-oriented write is ours, even when the project
  // is missing or unknown (the planner asks the project question).
  if (!p.target || /\b(?:PROJ-|(?:ci\s+)?project)\b/i.test(text)) return true;
  if (
    /\b(?:BEN-\d[\d-]*|PS-\d[\d-]*|PPS-\d[\d-]*|5s audit|gemba walk|maturity assessment)\b/i.test(
      p.target,
    )
  )
    return false;
  return true;
}

const correctionMarker = /^(?:(?:no|actually|sorry|rather|instead)[,:\s]+)+/i;
const correctionPrefix =
  /^(?:use|make it|switch(?: to)?|change(?: (?:it )?to)?|i meant|i mean|choose|select)\s+/i;
function corrected(text: string, catalogue?: Catalogue) {
  const opening = stripLifecycleRequestOpening(text);
  const body = stripLifecycleRequestOpening(
    opening.replace(correctionMarker, ""),
  );
  const rest = body.replace(correctionPrefix, "");
  const alternate = [rest, ...lifecycleRequestCandidates(rest)].find((s) =>
    /[,\s]+instead[.!?]?$/i.test(s),
  );
  return {
    explicit: body !== opening || body !== rest,
    marked: body !== opening,
    instead: !!alternate,
    slot:
      catalogue &&
      (resolve(rest, null, catalogue) || hasLiteral(rest, catalogue))
        ? rest
        : (alternate ?? rest).replace(/[,\s]+instead[.!?]?$/i, "").trim(),
  };
}
function fieldCorrection(text: string) {
  const opening = stripLifecycleRequestOpening(text);
  const command = stripLifecycleRequestOpening(
    opening.replace(correctionMarker, ""),
  );
  const m =
    /^(?:change|set|update|make)\s+(?:the\s+)?(?:new\s+)?(name|unit|baseline|target(?:\s+value)?)\s+to\s+([^]*)$/i.exec(
      command,
    );
  if (!m) return null;
  return {
    field:
      m[1]!.toLowerCase() === "name" ? ("name" as const) : optionalField(m[1]!),
    value: text.trim().slice(text.trim().length - m[2]!.length),
  };
}
export function ciProjectMetricCorrection(text: string) {
  return (
    !!fieldCorrection(text) ||
    corrected(text).explicit ||
    /^PROJ-\d[\d-]*[.!?]?$/i.test(text.trim())
  );
}
function standaloneWithdrawal(text: string) {
  return [text, ...lifecycleRequestCandidates(text)].some((t) =>
    /^(?:(?:actually|no)[,\s]+)*(?:cancel(?: (?:that|it|the request|this request))?|withdraw (?:that|the request)|dismiss(?: (?:that|it))?|scratch that|never mind|forget it|don't bother|do not bother|stop|leave it|hold off|not now|no)$/i.test(
      stripLifecycleRequestOpening(t)
        .trim()
        .replace(/[.!?;]+$/, ""),
    ),
  );
}
export function ciProjectMetricWithdrawalRequest(text: string) {
  if (/^my answers:/i.test(text)) {
    const i = text.indexOf(" → ");
    return i >= 0 && standaloneWithdrawal(text.slice(i + 3));
  }
  return ciProjectCharterWithdrawalRequest(text) || standaloneWithdrawal(text);
}
export function ciProjectMetricCancelledSince(detail: unknown, turn: string) {
  const messages = (
    detail as { messages?: { id: string; role: string; content: string }[] }
  )?.messages;
  if (!Array.isArray(messages)) return false;
  const i = messages.findIndex((m) => m.id === turn);
  return (
    i >= 0 &&
    messages
      .slice(i + 1)
      .some(
        (m) =>
          m.role === "user" &&
          (ciProjectMetricWithdrawalRequest(m.content) ||
            ciProjectMetricCorrection(m.content) ||
            ciProjectMetricIntent(m.content) ||
            /^my answers:/i.test(m.content)),
      )
  );
}

function requestFrom(
  texts: readonly string[],
  catalogue: Catalogue,
  awaiting?: string | null,
): Request | null {
  let r: Request | null = null;
  for (const [index, text] of texts.entries()) {
    if (text.includes("\n\n[Attached:")) {
      r = null;
      continue;
    }
    if (/^my answers:/i.test(text)) {
      if (!r) continue;
      const i = text.indexOf(" → ");
      if (i < 0) continue;
      const prompt = text.slice(0, i),
        value = text.slice(i + 3);
      if (answerNameOrField(r, value)) continue;
      const confirmed =
        r.confirmName &&
        !r.ambiguous &&
        !!resolve(r.target, null, catalogue) &&
        !!r.name?.trim() &&
        r.name.length <= 160 &&
        !invalidNumber(r) &&
        /as one success measure/i.test(prompt) &&
        nameConfirmation(value);
      if (confirmed) {
        r.confirmName = false;
        if (confirmed === "no") r.declinedName = true;
        continue;
      }
      if (standaloneWithdrawal(value)) {
        r = null;
        continue;
      }
      const change = fieldCorrection(value);
      const labelled = labelledOptionalAnswer(value);
      if (!r.name?.trim() && labelled && !/Which CI Project/i.test(prompt)) {
        acceptLabelledAnswer(r, labelled);
        continue;
      }
      if (change && !/what should the success measure/i.test(prompt)) {
        if (change.field === "name") setName(r, change.value);
        else r[change.field] = optionalValue(change.value, change.field);
      } else if (
        /what should the success measure|measure.*be called|name.*160/i.test(
          prompt,
        )
      )
        setName(r, guidedName(value));
      else if (/as one success measure/i.test(prompt)) {
        // A custom card response is not an implicit approval or project
        // correction; repeat the confirmation until the user chooses.
        continue;
      } else if (r.nameOrField) {
        // Repeat the ambiguity until the user chooses or withdraws.
        continue;
      } else if (/enter a number/i.test(prompt)) {
        const bad = invalidNumber(r);
        if (bad) r[bad] = optionalValue(value, bad);
      } else {
        r.target = resolve(value, null, catalogue)
          ? value
          : corrected(value, catalogue).slot;
        delete r.ambiguous;
      }
      continue;
    }
    if (r && answerNameOrField(r, text)) continue;
    const confirmed =
      r?.confirmName &&
      !r.ambiguous &&
      !!resolve(r.target, null, catalogue) &&
      !!r.name?.trim() &&
      r.name.length <= 160 &&
      !invalidNumber(r) &&
      nameConfirmation(text);
    if (r && confirmed) {
      r.confirmName = false;
      if (confirmed === "no") r.declinedName = true;
      continue;
    }
    if (standaloneWithdrawal(text)) {
      r = null;
      continue;
    }
    const change = fieldCorrection(text);
    const labelled = labelledOptionalAnswer(text);
    if (
      r &&
      !r.name?.trim() &&
      labelled &&
      resolve(r.target, null, catalogue)
    ) {
      acceptLabelledAnswer(r, labelled);
      continue;
    }
    if (r && change) {
      if (change.field === "name") setName(r, change.value);
      else r[change.field] = optionalValue(change.value, change.field);
      continue;
    }
    // An explicit answer to the name question is authored text. The only
    // competing interpretations are a new metric request or a project
    // correction that names a project, not words like "Use" or "Show".
    if (
      r &&
      index === texts.length - 1 &&
      awaiting === "project_metric_name" &&
      !/^(?:add|create)\b/i.test(stripLifecycleRequestOpening(text))
    ) {
      const c = corrected(text, catalogue);
      const named = resolve(c.slot, null, catalogue);
      if (
        c.explicit &&
        (named ||
          c.instead ||
          c.marked ||
          /^PROJ-\d/i.test(c.slot) ||
          /\bproject\b/i.test(c.slot))
      ) {
        r.target = c.slot;
        delete r.ambiguous;
      } else {
        setName(r, guidedName(text));
      }
      continue;
    }
    const p = parsedCommand(text, catalogue);
    if (p) {
      if (ciProjectMetricWithdrawalRequest(text)) {
        r = null;
        continue;
      }
      r = p;
      continue;
    }
    if (!r) continue;
    const found = resolve(r.target, null, catalogue);
    const c = corrected(text, catalogue);
    const direct = resolve(text, null, catalogue);
    const fixed = resolve(c.slot, null, catalogue);
    const correction =
      c.explicit &&
      (fixed ||
        c.marked ||
        c.instead ||
        /^PROJ-\d/i.test(c.slot) ||
        /\bproject\b/i.test(c.slot) ||
        r.name !== undefined);
    if (
      correction ||
      (!found && (direct || !r.target || /^PROJ-\d/i.test(text)))
    ) {
      r.target = direct ? text : c.slot;
      delete r.ambiguous;
      continue;
    }
    const bad = invalidNumber(r);
    if (bad) {
      r[bad] = optionalValue(text, bad);
      continue;
    }
    if (
      found &&
      (r.name === undefined || !r.name.trim() || r.name.length > 160)
    ) {
      setName(r, guidedName(text));
      continue;
    }
    if (direct || c.explicit || /^PROJ-\d/i.test(text)) {
      // A later exact selection, or explicit (possibly unknown) correction,
      // supersedes the prior project. Never fall back to the earlier one.
      r.target = direct ? text : c.slot;
      delete r.ambiguous;
      continue;
    }
  }
  return r;
}
function invalidNumber(r: Request): "baseline" | "targetValue" | null {
  for (const f of ["baseline", "targetValue"] as const) {
    const v = r[f];
    if (v != null && !decimal.test(v)) return f;
  }
  return null;
}

export type CiProjectMetricPlan = {
  operation: "add_metric";
  projectId: string;
  unitId: string;
  siteId: string;
  preparedAt: number;
  snapshotHash: string;
  status: string;
  metricKey: string;
  name: string;
  unit: string | null;
  baseline: string | null;
  targetValue: string | null;
};

function gate(p: Project) {
  requireValid(
    allowedStatuses.includes(p.status),
    unavailable +
      (["active", "on_hold"].includes(p.status)
        ? " Record measurements on the CI Project page."
        : ""),
  );
}
function duplicate(metrics: Metric[], name: string) {
  return metrics.some(
    (m) =>
      m.archived_at === null &&
      m.display_name.trim().toLowerCase() === name.trim().toLowerCase(),
  );
}
const snapshot = (project: Project, metrics: Metric[]) =>
  hash({ project, metrics });
function showValue(v: string | null) {
  return v === null ? "(not set)" : visible(v);
}
function projectQuestion(catalogue: Catalogue) {
  return question(
    "project_metric_target",
    "Which CI Project should I add the success measure to?",
    choices(catalogue),
  );
}
type MetricPrepareResult =
  | { ok: false; message: string; questionCard?: WorkspaceQuestionCard }
  | {
      ok: true;
      ciProjectMetricPlan: CiProjectMetricPlan;
      preview: {
        title: string;
        target: string;
        changes: { label: string; value: string }[];
        note: string;
      };
    };
export async function prepareWorkspaceCiProjectMetric(
  c: Context & { userTexts: readonly string[]; awaiting?: string | null },
): Promise<MetricPrepareResult> {
  try {
    const { site, unitIds } = await scope(c, true);
    const catalogue = await loadCiProjectCatalogue(c, unitIds);
    const r = requestFrom(c.userTexts, catalogue, c.awaiting);
    if (!r)
      return fail(
        ciProjectMetricWithdrawalRequest(c.userTexts.at(-1) ?? "")
          ? "OK, I won't make that change."
          : "Make one explicit CI Project success measure request.",
      );
    if (r.unsupported)
      return fail(
        "Record measurements, or edit or remove success measures on the CI Project page.",
      );
    if (r.declinedName) return fail("Add one success measure per request.");
    if (r.multiple) return fail("Add only one success measure per request.");
    if (r.refused)
      return fail("Make an unconditional CI Project success measure request.");
    const found =
      !r.ambiguous &&
      resolve(r.target, c.proposal.project_metric.target, catalogue);
    if (!found) {
      if (
        r.target &&
        blocked.test(lifecycleRequestCandidates(r.target).at(-1) ?? r.target)
      )
        return fail(
          "Make an unconditional CI Project success measure request.",
        );
      return projectQuestion(catalogue);
    }
    await permitted(c, found.project, unitIds, true);
    gate(found.project);
    const prompt =
      "What should the success measure on " +
      label(found.project) +
      " be called?";
    if (r.nameOrField) {
      const field = fieldLabel(r.nameOrField.field);
      return question(
        "project_metric_confirmation",
        "Is “" +
          visible(r.nameOrField.name) +
          "” the name of the success measure?",
        [
          {
            label: "Yes, use it as the name",
            value: "Yes, use it as the name",
          },
          { label: "No, set the " + field, value: "No, set the " + field },
        ],
      );
    }
    if (r.waitingField === "unit")
      return question("project_metric_unit", "What unit should I use?");
    if (r.waitingField || invalidNumber(r))
      return question("project_metric_number", numberPrompt);
    if (!r.name?.trim()) return question("project_metric_name", prompt);
    const name = r.name.trim();
    if (name.length > 160)
      return question(
        "project_metric_name",
        "Enter a success measure name of 1–160 characters.",
      );
    if (r.confirmName)
      return question(
        "project_metric_confirmation",
        "Should I add “" + visible(name) + "” as one success measure?",
        [
          { label: "Yes, one measure", value: "Yes, one measure" },
          {
            label: "No, add them one at a time",
            value: "No, add them one at a time",
          },
        ],
      );
    const metrics = await rows(c, "ci_project_metrics", {
      project_id: found.id,
    });
    if (duplicate(metrics, name))
      return fail(
        "A success measure with this name already exists on " +
          label(found.project) +
          ".",
      );
    const preparedAt = Date.now();
    const plan: CiProjectMetricPlan = {
      operation: "add_metric",
      projectId: found.id,
      unitId: found.project.unit_id,
      siteId: site.id,
      preparedAt,
      snapshotHash: snapshot(found.project, metrics),
      status: found.project.status,
      metricKey: "metric-" + preparedAt + "-" + randomBytes(3).toString("hex"),
      name,
      unit: r.unit ?? null,
      baseline: r.baseline ?? null,
      targetValue: r.targetValue ?? null,
    };
    requireValid(
      !metrics.some((m) => m.metric_key === plan.metricKey),
      "Please prepare a new success measure proposal.",
    );
    requireValid(
      Buffer.byteLength(JSON.stringify(plan)) <= 36000,
      "This success measure is too large to approve in chat. Open the CI Project page.",
    );
    return {
      ok: true as const,
      ciProjectMetricPlan: plan,
      preview: {
        title: "Add success measure",
        target: "CI Projects",
        changes: [
          { label: "CI Project", value: label(found.project) },
          { label: "Status", value: projectStatusLabel(found.project.status) },
          { label: "Name", value: showValue(plan.name) },
          { label: "Unit", value: showValue(plan.unit) },
          { label: "Baseline", value: showValue(plan.baseline) },
          { label: "Target", value: showValue(plan.targetValue) },
        ],
        note: "This adds one success measure. It can be removed on the CI Project page until the project starts.",
      },
    };
  } catch (e) {
    return exception(e);
  }
}
const attempts = new Map<
  string,
  { expires: number; invalid: boolean; id?: string }
>();
async function reread(c: Context, p: CiProjectMetricPlan) {
  requireValid(
    p.operation === "add_metric" &&
      allowedStatuses.includes(p.status) &&
      !!p.name.trim() &&
      p.name === p.name.trim() &&
      p.name.length <= 160 &&
      /^metric-\d+-[a-z0-9]{6}$/.test(p.metricKey) &&
      (p.unit === null || p.unit === p.unit.trim()) &&
      (p.baseline === null || decimal.test(p.baseline)) &&
      (p.targetValue === null || decimal.test(p.targetValue)),
    stale,
  );
  const { site, unitIds } = await scope(c, true);
  requireValid(site.id === p.siteId, stale);
  const projects = await rows(c, "ci_projects", { id: p.projectId });
  requireValid(projects.length === 1, stale);
  const project = projects[0]!;
  requireValid(
    project.site_unit_id === p.siteId && project.unit_id === p.unitId,
    stale,
  );
  await permitted(c, project, unitIds, true);
  const metrics = await rows(c, "ci_project_metrics", {
    project_id: p.projectId,
  });
  return { project, metrics };
}
function normalizeDecimal(value: string): string {
  // PostgREST may render numerics with exponents. Normalize only for comparing
  // the read-back; leave the signed/typed decimal text untouched at RPC time.
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!m) return "";
  const digits = (m[2] + (m[3] ?? "")).replace(/^0+/, "").replace(/0+$/, "");
  if (!digits) return "0";
  const mantissa = m[2] + (m[3] ?? "");
  const exponent =
    Number(m[4] ?? 0) +
    m[2]!.length -
    (mantissa.match(/^0*/)?.[0].length ?? 0) -
    1;
  return (m[1] === "-" ? "-" : "") + digits + "e" + exponent;
}
function equalNumber(value: unknown, signed: string | null) {
  return value === null
    ? signed === null
    : signed !== null &&
        (typeof value === "number" || typeof value === "string") &&
        normalizeDecimal(String(value)) !== "" &&
        normalizeDecimal(String(value)) === normalizeDecimal(signed);
}
function recovered(
  c: Context,
  p: CiProjectMetricPlan,
  x: Awaited<ReturnType<typeof reread>>,
  id?: string,
) {
  requireValid(x.project.status === p.status, uncertain);
  const matches = x.metrics.filter((m) => m.metric_key === p.metricKey);
  requireValid(matches.length === 1, uncertain);
  const m = matches[0]!;
  requireValid(
    uuid.test(m.id) &&
      (!id || id === m.id) &&
      m.created_by_membership_id === c.membershipId &&
      Date.parse(m.created_at) >= p.preparedAt &&
      m.archived_at === null &&
      m.display_name === p.name &&
      m.unit_label === p.unit &&
      equalNumber(m.baseline_value, p.baseline) &&
      equalNumber(m.target_value, p.targetValue),
    uncertain,
  );
  return m;
}
function result(p: CiProjectMetricPlan, project: Project, m: Metric) {
  return {
    ok: true as const,
    id: m.id,
    label: label(project),
    href: "/platform/projects/" + p.projectId,
  };
}
export async function validateCiProjectMetricReceipt(
  c: Context,
  p: CiProjectMetricPlan,
  id: string,
) {
  try {
    const x = await reread(c, p);
    const m = recovered(c, p, x, id);
    return result(p, x.project, m);
  } catch (e) {
    return exception(e);
  }
}
export async function applyWorkspaceCiProjectMetric(
  c: Context,
  p: CiProjectMetricPlan,
  token: string,
) {
  const lock = c.organisationId + ":" + p.projectId;
  if (locks.has(lock)) return fail("This CI Project is being saved.");
  locks.add(lock);
  try {
    for (const [k, a] of attempts)
      if (a.expires < Date.now()) attempts.delete(k);
    const key = hash(token),
      prior = attempts.get(key);
    let x = await reread(c, p);
    if (prior) {
      requireValid(!prior.invalid, uncertain);
      return {
        ...result(p, x.project, recovered(c, p, x, prior.id)),
        alreadyCreated: true as const,
      };
    }
    requireValid(snapshot(x.project, x.metrics) === p.snapshotHash, stale);
    gate(x.project);
    requireValid(
      !duplicate(x.metrics, p.name) &&
        !x.metrics.some((m) => m.metric_key === p.metricKey),
      stale,
    );
    const attempt: { expires: number; invalid: boolean; id?: string } = {
      expires: Date.now() + 31 * 60000,
      invalid: false,
    };
    attempts.set(key, attempt);
    try {
      const r = await c.supabase.rpc("create_ci_project_metric", {
        target_project_id: p.projectId,
        target_metric_key: p.metricKey,
        target_display_name: p.name,
        ...(p.unit !== null ? { target_unit_label: p.unit } : {}),
        // PostgreSQL numeric accepts decimal strings. The generated client type
        // says number, but coercion here would lose exact decimal precision.
        ...(p.baseline !== null
          ? { target_baseline_value: p.baseline as unknown as number }
          : {}),
        ...(p.targetValue !== null
          ? { target_target_value: p.targetValue as unknown as number }
          : {}),
      });
      if (r.error?.code === "23505") {
        // Another instance may have created the metric with the same signed
        // key. Only recover the unique, exact read-back owned by this caller.
        try {
          x = await reread(c, p);
          const metric = recovered(c, p, x);
          attempt.id = metric.id;
          return {
            ...result(p, x.project, metric),
            alreadyCreated: true as const,
          };
        } catch {
          attempt.invalid = true;
          return fail(
            "A success measure with this name already exists, or the measure key is already in use. Request a new proposal.",
          );
        }
      }
      if (
        r.error &&
        ["42501", "P0002", "22023", "23514", "55000"].includes(r.error.code)
      ) {
        attempt.invalid = true;
        return fail(
          r.error.code === "42501"
            ? "You do not have permission to add a success measure to this CI Project."
            : r.error.code === "P0002"
              ? "The CI Project could not be found."
              : r.error.code === "55000"
                ? unavailable
                : "The success measure was not accepted. Check the CI Project page.",
        );
      }
      if (!r.error) {
        if (typeof r.data !== "string" || !uuid.test(r.data)) {
          attempt.invalid = true;
          return fail(uncertain);
        }
        attempt.id = r.data;
      }
    } catch {
      /* Recover only by reading the signed key. */
    }
    x = await reread(c, p);
    return result(p, x.project, recovered(c, p, x, attempt.id));
  } catch (e) {
    return exception(e);
  } finally {
    locks.delete(lock);
  }
}
