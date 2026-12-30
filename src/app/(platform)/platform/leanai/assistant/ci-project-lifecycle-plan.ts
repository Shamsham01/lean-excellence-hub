import "server-only";
import type { Database } from "@/platform/supabase/database.types";
import {
  projectCharterRequirements,
  hasExactlyOneActiveOwner,
} from "@/lib/projects/charter";
import { projectStatusLabel } from "@/lib/projects/status";
import type { WorkspaceProjectLifecycleProposal } from "@/platform/ai/workspace-interactive";
import { requireValid, ScheduleRefusal } from "./schedule-create-plan";
import {
  cardAnswerValues,
  lifecycleRequestCandidates,
  LIFECYCLE_REQUEST_ENDINGS,
  matchStrictSlots,
  normalizeStrictName,
  requestPolitenessCandidates,
  resolveRequestName,
  stripLifecycleRequestOpening,
  strictNameOptions,
  type StrictNameEntry,
} from "./strict-name-match";
import { isWithdrawn } from "./withdrawal";
import {
  type CiProjectAccessContext,
  scope,
  rows,
  permitted,
  loadCiProjectCatalogue,
  visible,
  label,
  hash,
  question,
  choices,
  locks,
} from "./ci-project-benefit-plan";

type Context = CiProjectAccessContext & {
  proposal: WorkspaceProjectLifecycleProposal;
};
type Project = Database["public"]["Tables"]["ci_projects"]["Row"];
type Operation = NonNullable<
  WorkspaceProjectLifecycleProposal["project_lifecycle"]["action"]
>;
const ops = [
  "submit_charter",
  "approve",
  "start",
  "return_to_draft",
  "hold",
  "resume",
  "complete",
  "cancel",
] as const;
const outcomes = {
  submit_charter: "submitted",
  approve: "approved",
  start: "active",
  return_to_draft: "draft",
  hold: "on_hold",
  resume: "active",
  complete: "completed",
  cancel: "cancelled",
} as const;
const actionNames = {
  submit_charter: "Submit charter",
  approve: "Approve project",
  start: "Start project",
  return_to_draft: "Return to draft",
  hold: "Put on hold",
  resume: "Resume project",
  complete: "Complete project",
  cancel: "Cancel project",
} as const;
const root = "/platform/projects";
const stale =
  "This CI Project changed. Request a new proposal before approving.";
const uncertain =
  "I couldn't verify the change. Check the CI Project before trying again.";
const denied = "You do not have permission to manage this CI Project.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (error: unknown) =>
  fail(
    error instanceof ScheduleRefusal
      ? error.message
      : "The CI Project could not be verified safely. Open the CI Project to check.",
  );
const opFor = (c: Context) => c.proposal.type.slice(8) as Operation;
type CompletionText = {
  outcome_summary: string;
  lessons_learned: string | null;
  sustainment_summary: string | null;
};
type Request = {
  operation: Operation | null;
  target?: string | undefined;
  literalTarget?: boolean;
  multiple?: boolean;
  outOfScope?: boolean;
  reasonProvided?: boolean;
  reasonTarget?: string;
  completion?: CompletionText;
};
const quoteMask = (text: string) =>
  text.replace(/"[^"]*"|“[^”]*”|‘[^’]*’|(?<!\w)'[^']*'(?!\w)/gu, " ");
// A spaced hyphen can be a name boundary as well as an outcome delimiter.
// Require a recognisable outcome clause for the implicit delimiter; otherwise
// leave the entire reference intact and ask, or use an explicit outcome marker.
function dashOutcome(value: string, numbered: boolean) {
  const firstClause = value
    .split(
      /(?:[,;]\s*|\n\s*|\s+)(?:lessons learned|sustainment(?: summary)?)\s*:/i,
    )[0]!
    .trim();
  // A second separator before optional labelled fields could instead belong
  // to a longer unknown project reference. An explicit marker after a literal
  // full title is handled by the outer catalogue matcher.
  if (
    /\s+-\s+|\s+with outcome\b|[,.]?\s+outcome\s*:|:/i.test(
      quoteMask(firstClause),
    )
  )
    return false;
  if (!firstClause) return false;
  if (
    [firstClause, ...lifecycleRequestCandidates(firstClause)].some(
      (candidate) =>
        LIFECYCLE_REQUEST_ENDINGS.some(
          (ending) => normalizeStrictName(candidate) === ending,
        ),
    )
  )
    return false;
  // A complete project number identifies the target without interpreting a
  // title prefix. The caller has already preferred longer catalogue matches.
  if (numbered) return true;
  // A noun phrase (such as "Phase Two", "Line 2", or "Phase Two: ...")
  // is not sufficient evidence of an authored outcome.
  return (
    /\S+\s+\p{L}+ed\b/iu.test(firstClause) ||
    /\d+(?:[.,]\d+)?\s*%/.test(firstClause) ||
    /^(?:zero|no|none)\s+\S/i.test(firstClause) ||
    /\b(?:is|are|was|were|has|have|had|met|fell|rose|grew|cut|saved|achieved)\b/i.test(
      firstClause,
    )
  );
}
function completionParts(text: string, catalogue?: readonly StrictNameEntry[]) {
  const original = text.trim();
  const r = stripLifecycleRequestOpening(original);
  // Prefer the complete literal noun slot before interpreting a separator.
  const whole = /^(?:complete|finish|close)\s+(.+)$/is.exec(r)?.[1];
  if (
    whole &&
    catalogue &&
    catalogue.some((entry) =>
      [entry.name, ...(entry.aliases ?? [])].some((name) =>
        [whole, ...lifecycleRequestCandidates(whole)].some(
          (candidate) =>
            normalizeStrictName(name) === normalizeStrictName(candidate),
        ),
      ),
    )
  )
    return null;
  const first = matchStrictSlots(
    /^(complete|finish|close)\s+(.+?)(?:\s+with outcome\s*(?::\s*|\s+)|[,.]?\s+outcome\s*:\s*|\s+-\s+|\s*:\s*)(.*)$/is,
    r,
  );
  // Multiple delimiters can occur in a literal project title or in the
  // summary. Find the longest catalogue-backed project slot, not merely
  // the first or last delimiter. Ambiguous exact names remain ambiguous.
  const command = /^(complete|finish|close)\s+(.+)$/is.exec(r);
  let selected: { target: string; value: string; dash: boolean } | undefined;
  if (catalogue && command) {
    const rest = command[2]!;
    const masked = rest.replace(
      /"[^"]*"|“[^”]*”|‘[^’]*’|(?<![\p{L}\p{N}])'(?:[^']|'(?=[\p{L}\p{N}]))*'(?![\p{L}\p{N}])/gu,
      (quoted) => "�".repeat(quoted.length),
    );
    const names = new Set(
      catalogue.flatMap((entry) =>
        [entry.name, entry.label ?? "", ...(entry.aliases ?? [])].map(
          normalizeStrictName,
        ),
      ),
    );
    const boundaries =
      /(?:\s+with outcome\s*(?::\s*|\s+)|[,.]?\s+outcome\s*:\s*|\s+-\s+|\s*:\s*)/gi;
    for (const boundary of masked.matchAll(boundaries)) {
      const target = rest.slice(0, boundary.index);
      if (
        [target, ...lifecycleRequestCandidates(target)].some((candidate) =>
          names.has(normalizeStrictName(candidate)),
        )
      ) {
        selected = {
          target,
          value: rest.slice(boundary.index + boundary[0].length),
          dash: /^\s+-\s+$/.test(boundary[0]),
        };
      }
    }
  }
  const m =
    selected && command
      ? [r, command[1], selected.target, selected.value]
      : first;
  if (!m) return null;
  const boundary = r.slice(
    m[1]!.length + 1 + m[2]!.length,
    r.length - m[3]!.length,
  );
  const numbered = /^proj-\d+-\d+$/i.test(
    normalizeStrictName(
      m[2]!.replace(/^(?:the\s+)?(?:ci\s+)?project\s+|^the\s+/i, ""),
    ),
  );
  if (
    (selected?.dash ?? /^\s+-\s+$/.test(boundary)) &&
    !dashOutcome(m[3]!, numbered)
  )
    return null;
  // The opening matcher normalises apostrophes for grammar only, not authored text.
  let value = original.slice(original.length - m[3]!.length);
  const opening = original.slice(0, original.length - r.length);
  if (/\b(?:can|could|would|shall)\s+(?:we|you)\b/i.test(opening))
    value = value.replace(/\?$/, "");
  return { command: m[1] + " " + m[2], value };
}
function completionText(value: string): CompletionText {
  // Labelled optional fields only; keep the user's wording, including courtesy.
  const fields: CompletionText = {
    outcome_summary: value,
    lessons_learned: null,
    sustainment_summary: null,
  };
  const re =
    /(?:[,;]\s*|\n\s*|\s+)(lessons learned|sustainment(?: summary)?)\s*:\s*/gi;
  let last = 0;
  let field: keyof CompletionText = "outcome_summary";
  const masked = value.replace(
    /"[^"]*"|“[^”]*”|‘[^’]*’|(?<!\w)'[^']*'(?!\w)/gu,
    (q) => "�".repeat(q.length),
  );
  // Use indices from the original string; quoted labels are content.
  for (const m of masked.matchAll(re)) {
    fields[field] = value.slice(last, m.index).trim();
    field = m[1]!.toLowerCase().startsWith("lessons")
      ? "lessons_learned"
      : "sustainment_summary";
    last = m.index + m[0].length;
  }
  fields[field] = value.slice(last).trim();
  return fields;
}
const lifecycleWithdrawalClause = (value: string) =>
  [
    value,
    ...lifecycleRequestCandidates(value),
    ...requestPolitenessCandidates(value),
  ].some((candidate) => {
    const clause = stripLifecycleRequestOpening(candidate);
    return (
      isWithdrawn(clause) ||
      /^(?:cancel (?:the|this) request(?: for .+)?|hold off|not now)[.!?]*$/i.test(
        clause,
      )
    );
  });
function outcomeCardValue(text: string) {
  return /^my answers:\s*1\)\s*what outcome summary should i record for .+? → ([\s\S]*)$/i.exec(
    text,
  )?.[1];
}
export function ciProjectLifecycleStandaloneWithdrawal(text: string) {
  const value = outcomeCardValue(text) ?? text;
  // Free-text outcome answers may contain cancel words; only a cancellation
  // clause at the start of the answer can withdraw it.
  const first =
    stripLifecycleRequestOpening(value)
      .replace(/^(?:actually|no)[, ]+/i, "")
      .split(/[.!?;\n]+|,\s*/)[0] ?? "";
  return lifecycleWithdrawalClause(value) && lifecycleWithdrawalClause(first);
}
export function ciProjectLifecycleHasOutcome(text: string): boolean {
  const parts = completionParts(text);
  return (
    (!!parts && parseRequest(parts.command)?.operation === "complete") ||
    /^change the outcome to\s+/i.test(stripLifecycleRequestOpening(text)) ||
    outcomeCardValue(text) !== undefined
  );
}
export function ciProjectLifecycleWithdrawn(text: string): boolean {
  if (outcomeCardValue(text) !== undefined)
    return ciProjectLifecycleStandaloneWithdrawal(text);
  if (
    ciProjectLifecycleHasOutcome(text) ||
    /^change the outcome to\s+/i.test(stripLifecycleRequestOpening(text))
  )
    return false;
  if (
    /^\s*(?:(?:actually|no)[, ]+)?cancel (?:the|this) request for\s+.+$/i.test(
      stripLifecycleRequestOpening(text),
    )
  )
    return true;
  if (/^my answers:/i.test(text))
    return cardAnswerValues(text).some(ciProjectLifecycleWithdrawn);
  if (lifecycleWithdrawalClause(text)) return true;
  // A later standalone cancellation sentence withdraws even if followed by
  // another explanatory sentence. Quoted project names remain protected.
  return quoteMask(text)
    .split(/[.!?;\n]+/)
    .slice(1)
    .some((clause) => lifecycleWithdrawalClause(clause));
}
function courtesyCancellationSlot(text: string) {
  const slot = /^cancel\s+(.+)$/is.exec(
    stripLifecycleRequestOpening(text),
  )?.[1];
  if (!slot || !lifecycleWithdrawalClause(text)) return null;
  return LIFECYCLE_REQUEST_ENDINGS.some((ending) =>
    [slot, ...lifecycleRequestCandidates(slot)].some(
      (candidate) => normalizeStrictName(candidate) === ending,
    ),
  )
    ? slot
    : null;
}
function namedCourtesyCancellation(
  text: string,
  catalogue: readonly StrictNameEntry[],
) {
  const slot = courtesyCancellationSlot(text);
  return (
    !!slot &&
    catalogue.some((entry) =>
      [entry.name, ...(entry.aliases ?? [])].some(
        (name) =>
          normalizeStrictName(name) === normalizeStrictName(slot) ||
          lifecycleRequestCandidates(slot).some(
            (candidate) =>
              normalizeStrictName(candidate) === normalizeStrictName(name),
          ),
      ),
    )
  );
}
const correctionPrefix =
  /^(?:(?:no|actually|sorry|rather|instead)[,:\s]+)*(?:use|make it|switch(?: to)?|change(?: (?:it )?to)?|i meant|i mean|choose|select)\s+|^(?:actually|no|sorry|rather|instead)[,:\s]+/i;

// An explicit retargeting instruction is only a correction when a lifecycle
// request is pending. Do not confuse it with editing the project's charter.
function changeTarget(text: string) {
  return matchStrictSlots(
    /^(?:(?:no|actually|sorry|rather|instead)[,:\s]+)*change\s+(?:it\s+)?to\s+(.+)$/is,
    stripLifecycleRequestOpening(text),
  )?.[1];
}

// Captures the complete target, without deleting potential name suffixes.
function parseRequest(
  text: string,
  catalogue?: readonly StrictNameEntry[],
): Request | null {
  const parts = completionParts(text, catalogue);
  const r = stripLifecycleRequestOpening(parts?.command ?? text).replace(
    /^(submit|approve|start|return|send|move|put|place|hold|resume|take|complete|finish|close|cancel)\s*:\s*/i,
    "$1 ",
  );
  const masked = quoteMask(r);
  if (
    /^(?:cancel|complete|finish|close|edit|change|update)\s+(?:the\s+)?(?:action|suggestion|benefit|finding|gemba walk|5s audit|maturity assessment|hypothesis test|case|phase|project phase)\b/i.test(
      masked,
    )
  )
    return null;
  if (
    /^(?:how|what|why|when|is|are|has|have|did|should|would it|could we|suppose|imagine)\b/i.test(
      masked,
    )
  )
    return null;
  if (
    /\b(?:submit|approve|start|return|send|hold|resume|complete|finish|close|cancel)\b[\s\S]*\b(?:and|then)\s+(?:submit|approve|start|return|send|hold|resume|complete|finish|close|cancel)\b/i.test(
      masked,
    )
  )
    return {
      operation: null,
      multiple: true,
      target: matchStrictSlots(
        /(?:and|then)\s+(?:approve|start|submit)\s+(.+)$/is,
        r,
      )?.[1],
    };
  const other = matchStrictSlots(
    /^(?:change|update|manage)\s+(?:the\s+)?(?:status|lifecycle)\s+(?:of|for)\s+(.+)$/is,
    r,
  );
  if (other) return { operation: null, target: other[1] };
  if (
    /^(?:skip|remove|edit|change|update)\b/i.test(masked) &&
    /\b(?:PROJ-\d[\d-]*|project|charter)\b/i.test(masked) &&
    (!/\b(?:phase|team member|(?:linked |project )?action|benefit)\b/i.test(
      masked,
    ) ||
      /^(?:skip|remove|edit|hold|resume|cancel)\b/i.test(masked))
  )
    return { operation: null, outOfScope: true };
  if (
    !otherModule(r) &&
    !/^(?:complete|finish|close)\s+(?:(?:the )?phase\b|.+?\s+phase\s+(?:of|on|in|for)\b)/i.test(
      masked,
    )
  ) {
    for (const candidate of [r, ...lifecycleRequestCandidates(r)]) {
      const held = matchStrictSlots(
        /^(?:put|place)\s+(.+?)\s+on hold$/is,
        candidate,
      );
      const resumed = matchStrictSlots(
        /^take\s+(.+?)\s+off hold$/is,
        candidate,
      );
      if (held) return { operation: "hold", target: held[1] };
      if (resumed) return { operation: "resume", target: resumed[1] };
      if (/^(?:put|place) on hold$/i.test(candidate))
        return { operation: "hold" };
    }
    const direct = matchStrictSlots(
      /^(hold|resume|complete|finish|close|cancel)(?:\s+(.+))?$/is,
      r,
    );
    if (direct) {
      const verb = direct[1]!.toLowerCase();
      const operation = /^(finish|close)$/.test(verb)
        ? "complete"
        : (verb as Operation);
      const target = direct[2];
      const reasonTarget =
        target && (operation === "hold" || operation === "cancel")
          ? matchStrictSlots(
              /^(.+?)(?:\s+(?:because|due to|with reason|reason)\b|\s*:\s*|[,;]\s*(?=(?:it(?:['’]s| is)|because|due to)\b))\s*.+$/is,
              target,
            )?.[1]
          : undefined;
      const reason = !!reasonTarget;
      return {
        operation,
        target: /^(?:the )?(?:ci )?project$/i.test(target ?? "")
          ? undefined
          : target,
        reasonProvided: reason,
        ...(reasonTarget ? { reasonTarget } : {}),
        ...(operation === "complete" && parts
          ? { completion: completionText(parts.value) }
          : {}),
      };
    }
    const reason = matchStrictSlots(
      /^(?:put|place)\s+(.+?)\s+on hold(?:\s+(?:because|due to|with reason)\b|\s*:).*$/is,
      r,
    );
    if (reason)
      return {
        operation: "hold",
        target:
          reason[1]! +
          " " +
          r.slice(r.toLowerCase().lastIndexOf("on hold") + 7),
        reasonProvided: true,
        reasonTarget: reason[1]!,
      };
  }
  const submit =
    matchStrictSlots(
      /^submit\s+(?:the\s+)?(?:project\s+)?charter\s+(?:for|of|on)\s+(.+)$/is,
      r,
    ) ?? matchStrictSlots(/^submit\s+(.+)$/is, r);
  if (submit) return { operation: "submit_charter", target: submit[1] };
  const approval =
    matchStrictSlots(
      /^approve\s+(?:the\s+)?charter\s+(?:for|of|on)\s+(.+)$/is,
      r,
    ) ?? matchStrictSlots(/^approve\s+(.+)$/is, r);
  if (approval) return { operation: "approve", target: approval[1] };
  const start = matchStrictSlots(/^start\s+(.+)$/is, r);
  if (start) return { operation: "start", target: start[1] };
  // Courtesy can follow the destination phrase; preserve it for other slots.
  for (const candidate of [r, ...lifecycleRequestCandidates(r)]) {
    const back =
      matchStrictSlots(
        /^(?:return|send|move|put)\s+(.+?)\s+back\s+to\s+draft$/is,
        candidate,
      ) ??
      matchStrictSlots(
        /^(?:return|send|move|put)\s+(.+?)\s+to\s+draft$/is,
        candidate,
      );
    if (back) return { operation: "return_to_draft", target: back[1] };
    if (/^return(?:\s+back)?\s+to\s+draft$/i.test(candidate))
      return { operation: "return_to_draft" };
  }
  if (/^submit(?:\s+(?:the\s+)?charter)?$/i.test(r))
    return { operation: "submit_charter" };
  if (/^approve$/i.test(r)) return { operation: "approve" };
  if (/^start(?:\s+(?:the\s+)?project)?$/i.test(r))
    return { operation: "start" };
  return null;
}
function resolveProject<T extends StrictNameEntry>(
  slot: string | undefined,
  proposed: string | null,
  catalogue: T[],
  operation: Operation | null = null,
  allowRequestGrammar = true,
) {
  if (!slot) return null;
  const grammar = slot
    .replace(/^(?:the\s+)?(?:ci\s+)?project\s+/i, "")
    .replace(/^(?:the\s+)/i, "");
  return resolveRequestName(
    slot,
    proposed,
    catalogue,
    allowRequestGrammar ? grammar : undefined,
    (value) => {
      const candidates = lifecycleRequestCandidates(value);
      if (!allowRequestGrammar) return candidates;
      // Only consider exterior charter syntax after trying the literal slot.
      // Captures inside quotes are never shortened.
      return [
        ...candidates,
        ...[value, ...candidates].flatMap((candidate) => {
          const alternatives: string[] = [];
          // A separated terminal dash supplies no outcome. Try the literal
          // target first (including titles ending in a hyphen).
          if (operation === "complete" && /\s+-$/.test(candidate)) {
            alternatives.push(candidate.replace(/\s+-$/, ""));
          }
          if (operation === "submit_charter" || operation === "approve") {
            const suffix = matchStrictSlots(
              /^(.+)\s+charter$/is,
              candidate,
            )?.[1];
            const prefix = matchStrictSlots(
              /^(?:the\s+)?(?:project\s+)?charter\s+(.+)$/is,
              candidate,
            )?.[1];
            // Each construction removes just its own grammar boundary, never
            // both ends of a potentially longer name.
            if (suffix) {
              alternatives.push(suffix);
              const withoutArticle = suffix.replace(/^the\s+/i, "");
              if (withoutArticle !== suffix) alternatives.push(withoutArticle);
            }
            if (prefix) alternatives.push(prefix);
          }
          if (
            operation &&
            ["hold", "resume", "complete", "cancel"].includes(operation)
          ) {
            const suffix = matchStrictSlots(
              /^(.+)\s+project$/is,
              candidate,
            )?.[1];
            if (suffix)
              alternatives.push(suffix, suffix.replace(/^the\s+/i, ""));
          }
          if (operation === "submit_charter") {
            const stripped = candidate.replace(/\s+for approval[.!?]*$/i, "");
            if (stripped !== candidate) alternatives.push(stripped);
          }
          return alternatives;
        }),
      ];
    },
  );
}
function otherModule(text: string) {
  const r = stripLifecycleRequestOpening(quoteMask(text));
  return (
    /^(?:approve|submit|start)\s+(?:the\s+|an?\s+)?(?:benefit|forecast|realisation|realization|realising|realizing|suggestion|action|new (?:ci )?project|5\s*s audit|five s audit|gemba walk|genba walk|(?:self |formal )?maturity assessment|skills? assessment)\b/i.test(
      r,
    ) ||
    /^(?:hold|resume|complete|finish|close|cancel)\s+(?:the\s+|an?\s+)?(?:benefit|forecast|suggestion|action|project action|5\s*s audit|five s audit|gemba walk|genba walk|(?:self |formal )?maturity assessment|skills? assessment|hypothesis test|problem solving case|case|phase|project phase)\b/i.test(
      r,
    )
  );
}
export function ciProjectLifecycleOtherModule(text: string) {
  return (
    otherModule(text) ||
    /^(?:complete|finish|close|cancel)\s+.+?\b(?:5\s*s audit|five s audit|gemba walk|genba walk|maturity assessment|hypothesis test|problem solving case|action)\b/i.test(
      stripLifecycleRequestOpening(quoteMask(text)),
    )
  );
}
function explicitModule(text: string) {
  if (otherModule(text)) return false;
  const r = stripLifecycleRequestOpening(
    quoteMask(completionParts(text)?.command ?? text),
  );
  return /\b(?:PROJ-\d[\d-]*|ci project|project|charter)\b/i.test(r);
}
function unnamedReturn(request: Request | null) {
  return (
    !!request?.operation &&
    ["return_to_draft", "hold"].includes(request.operation) &&
    !request.target
  );
}
function explicitRequestModule(text: string, request: Request | null) {
  if (
    !request ||
    !request.operation ||
    !["hold", "resume", "complete", "cancel"].includes(request.operation)
  )
    return explicitModule(text);
  const target = request.target;
  if (!target) return explicitModule(completionParts(text)?.command ?? text);
  const slot = quoteMask(target).trim();
  return /^(?:(?:the|a)\s+)?(?:(?:ci\s+)?project\b|PROJ-\d)|\bproject[.!?]*$/i.test(
    slot,
  );
}
// Narrow deterministic routing before the model: title-only requests are
// handled by the planner's actual catalogue, not by a guessed module.
export function ciProjectLifecycleIntent(text: string): Operation | null {
  if (ciProjectLifecycleWithdrawn(text)) return null;
  const r = parseRequest(text);
  return explicitRequestModule(text, r) || unnamedReturn(r)
    ? (r?.operation ?? null)
    : null;
}
export async function ciProjectLifecycleRoutingIntent(
  c: CiProjectAccessContext,
  text: string,
): Promise<Operation | null> {
  if (otherModule(text)) return null;
  if (ciProjectLifecycleWithdrawn(text)) {
    if (!courtesyCancellationSlot(text)) return null;
    try {
      const { unitIds } = await scope(c);
      const catalogue = await loadCiProjectCatalogue(c, unitIds);
      return namedCourtesyCancellation(text, catalogue) ? "cancel" : null;
    } catch {
      return null;
    }
  }
  const direct = parseRequest(text);
  if (
    direct &&
    (explicitRequestModule(text, direct) || unnamedReturn(direct)) &&
    !direct.outOfScope
  )
    return direct.operation ?? "submit_charter";
  if (
    !direct &&
    !/^[^.!?]{1,80}[,:;.!\n]\s+(?:submit|approve|start|return|send)\b/i.test(
      text,
    )
  )
    return null;
  try {
    const { unitIds } = await scope(c);
    const catalogue = await loadCiProjectCatalogue(c, unitIds);
    const parsed = parseWithPreamble(text, catalogue);
    return parsed &&
      !parsed.outOfScope &&
      parsed.target &&
      (resolveProject(parsed.target, null, catalogue, parsed.operation) ||
        (parsed.reasonTarget &&
          resolveProject(
            parsed.reasonTarget,
            null,
            catalogue,
            parsed.operation,
          )))
      ? (parsed.operation ?? "submit_charter")
      : null;
  } catch {
    return null;
  }
}
export function ciProjectLifecycleCorrection(text: string) {
  const request = stripLifecycleRequestOpening(text);
  return (
    !otherModule(text) &&
    (/^change the outcome to\s+/i.test(request) ||
      Boolean(changeTarget(text)) ||
      (!parseRequest(text) &&
        (correctionPrefix.test(request) ||
          /\bPROJ-\d[\d-]*\b/i.test(quoteMask(request)))))
  );
}
export function ciProjectLifecycleSelectedAction(
  text: string,
): Operation | null {
  if (!/^my answers:/i.test(text)) return null;
  for (const part of text.split(/;\s*\d+\)\s*/)) {
    const arrow = part.indexOf(" → ");
    if (
      arrow < 0 ||
      !/what should i do|which (?:single )?action/i.test(part.slice(0, arrow))
    )
      continue;
    const value = part.slice(arrow + 3).trim();
    return (
      ops.find(
        (a) =>
          normalizeStrictName(actionNames[a]) === normalizeStrictName(value),
      ) ?? null
    );
  }
  return null;
}
export function ciProjectLifecycleWithdrawalRequest(text: string) {
  if (!ciProjectLifecycleWithdrawn(text)) return false;
  const clauses = text.split(
    /[.!?;\n]+\s*|,\s*(?=(?:actually|no\b|cancel\b|scratch\b|never mind\b|forget\b|don't bother\b|stop\b|leave it\b))/i,
  );
  return clauses
    .slice(0, -1)
    .some((part) => ciProjectLifecycleIntent(part) !== null);
}
export async function ciProjectLifecycleWithdrawalForContext(
  c: CiProjectAccessContext,
  text: string,
) {
  if (ciProjectLifecycleWithdrawalRequest(text)) return true;
  if (!ciProjectLifecycleWithdrawn(text)) return false;
  const clauses = text.split(
    /[.!?;\n]+\s*|,\s*(?=(?:actually|no\b|cancel\b|scratch\b|never mind\b|forget\b|don't bother\b|stop\b|leave it\b))/i,
  );
  for (const clause of clauses.slice(0, -1)) {
    if (await ciProjectLifecycleRoutingIntent(c, clause)) return true;
  }
  return false;
}
export function ciProjectLifecycleCancelledSince(
  detail: unknown,
  turn: string,
) {
  const messages = (
    detail as { messages?: { id: string; role: string; content: string }[] }
  )?.messages;
  if (!Array.isArray(messages)) return false;
  const index = messages.findIndex((m) => m.id === turn);
  return (
    index >= 0 &&
    messages
      .slice(index + 1)
      .some((m) => m.role === "user" && ciProjectLifecycleWithdrawn(m.content))
  );
}
export function ciProjectLifecycleOutOfScope(text: string) {
  return !!parseRequest(text)?.outOfScope;
}
function parseWithPreamble(text: string, catalogue: StrictNameEntry[]) {
  const direct = parseRequest(text, catalogue);
  if (direct) return direct;
  const match = /^(.{1,80}?)[,:;.!\n]\s+(.+)$/s.exec(text.trim());
  if (!match) return null;
  const preamble = quoteMask(match[1]!);
  if (
    /\b(?:PROJ-\d[\d-]*|project|charter|submit|approve|start|return|cancel|don't|do not|never|if|when|unless|suppose|imagine|how|what|why|should)\b/i.test(
      preamble,
    ) ||
    catalogue.some((entry) =>
      [entry.name, ...(entry.aliases ?? [])].some(
        (name) =>
          name &&
          normalizeStrictName(match[1]!).includes(normalizeStrictName(name)),
      ),
    )
  )
    return null;
  return parseRequest(match[2]!, catalogue);
}
function correctionSlot(value: string, catalogue: StrictNameEntry[]) {
  // Preserve literal and ambiguous matches before considering correction grammar.
  const names = new Set(
    [
      ...catalogue.flatMap((entry) => [entry.name, ...(entry.aliases ?? [])]),
      ...strictNameOptions(catalogue).map((option) => option.label),
    ]
      .map(normalizeStrictName)
      .filter(Boolean),
  );
  const matches = (slot: string) =>
    [slot, ...lifecycleRequestCandidates(slot)].some((candidate) =>
      names.has(normalizeStrictName(candidate)),
    );
  if (matches(value)) return value;
  const candidate = stripLifecycleRequestOpening(value).replace(
    correctionPrefix,
    "",
  );
  if (matches(candidate)) return candidate;
  const withoutCourtesy =
    lifecycleRequestCandidates(candidate).at(-1) ?? candidate;
  return /[, ]+instead$/i.test(withoutCourtesy)
    ? withoutCourtesy.replace(/[, ]+instead$/i, "").trim()
    : candidate;
}
function userRequest(
  catalogue: Awaited<ReturnType<typeof loadCiProjectCatalogue>>,
  texts: readonly string[],
) {
  let request: Request | null = null;
  for (const text of texts) {
    if (text.includes("\n\n[Attached:")) {
      request = null;
      continue;
    }
    if (
      ciProjectLifecycleWithdrawn(text) &&
      !namedCourtesyCancellation(text, catalogue) &&
      !(
        request?.operation === "complete" &&
        !request.completion &&
        !ciProjectLifecycleStandaloneWithdrawal(text) &&
        !parseRequest(text) &&
        !/^my answers:/i.test(text)
      )
    ) {
      request = null;
      continue;
    }
    if (/^my answers:/i.test(text)) {
      if (!request) continue;
      const outcome = outcomeCardValue(text);
      if (request.operation === "complete" && outcome !== undefined) {
        request.completion = completionText(outcome);
        continue;
      }
      const parts = text.split(/;\s*\d+\)\s*/);
      for (const part of parts) {
        const arrow = part.indexOf(" → ");
        if (arrow < 0) continue;
        const value = part.slice(arrow + 3).trim();
        if (
          request.operation === "complete" &&
          /what outcome summary/i.test(part.slice(0, arrow))
        ) {
          request.completion = completionText(value);
        } else if (
          /what should i do|which (?:single )?action/i.test(
            part.slice(0, arrow),
          )
        ) {
          const action = ops.find(
            (a) =>
              normalizeStrictName(actionNames[a]) ===
              normalizeStrictName(value),
          );
          if (action) {
            request.operation = action;
            request.multiple = false;
          } else request.multiple = true;
        } else if (!/^yes[.!]?$/i.test(value)) {
          request.target = correctionSlot(value, catalogue);
          request.literalTarget = true;
        }
      }
      continue;
    }
    if (otherModule(text)) {
      request = null;
      continue;
    }
    const outcomeCorrection = /^change the outcome to\s+(.*)$/is.exec(
      stripLifecycleRequestOpening(text),
    );
    if (request?.operation === "complete" && outcomeCorrection) {
      const corrected = completionText(outcomeCorrection[1]!);
      request.completion = {
        outcome_summary: corrected.outcome_summary,
        lessons_learned:
          corrected.lessons_learned ??
          request.completion?.lessons_learned ??
          null,
        sustainment_summary:
          corrected.sustainment_summary ??
          request.completion?.sustainment_summary ??
          null,
      };
      continue;
    }
    const retarget = request && !request.outOfScope && changeTarget(text);
    if (retarget && request) {
      request.target = correctionSlot(text, catalogue);
      request.literalTarget = true;
      continue;
    }
    const parsed = parseWithPreamble(text, catalogue);
    if (
      parsed &&
      (explicitRequestModule(text, parsed) ||
        unnamedReturn(parsed) ||
        (parsed.target &&
          (resolveProject(parsed.target, null, catalogue, parsed.operation) ||
            catalogue.some((entry) =>
              [entry.name, ...entry.aliases].some(
                (name) =>
                  normalizeStrictName(name) &&
                  normalizeStrictName(parsed.target!).includes(
                    normalizeStrictName(name),
                  ),
              ),
            ))) ||
        request)
    ) {
      request = parsed;
      continue;
    }
    if (!request) continue;
    if (
      /^(?:how|what|why|when|is|are|has|have|did|should|would it|could we|suppose|imagine|show|tell me)\b/i.test(
        stripLifecycleRequestOpening(quoteMask(text)),
      ) &&
      /\b(?:project|charter|PROJ-\d[\d-]*|submit|approve|start|return)\b/i.test(
        quoteMask(text),
      )
    ) {
      // A read is not a cancellation of a pending Step 36 operation.
      if (
        !request.operation ||
        !["hold", "resume", "complete", "cancel"].includes(request.operation)
      )
        request = null;
      continue;
    }
    if (
      /\b(?:don't|do not|shouldn't|never|unless|if|when|suppose|imagine)\b/i.test(
        quoteMask(text),
      ) &&
      /\b(?:submit|approve|start|return|cancel)\b/i.test(quoteMask(text))
    ) {
      request = null;
      continue;
    }
    const correction = stripLifecycleRequestOpening(text).replace(
      correctionPrefix,
      "",
    );
    const hasCorrection = correction !== stripLifecycleRequestOpening(text);
    const corrected = correctionSlot(text, catalogue);
    const known = resolveProject(corrected, null, catalogue);
    if (
      request.operation === "complete" &&
      !request.completion &&
      request.target &&
      !hasCorrection &&
      !known &&
      !/^\s*PROJ-\d[\d-]*[.!?]?\s*$/i.test(text)
    ) {
      request.completion = completionText(text);
      continue;
    }
    if (
      (hasCorrection &&
        (known ||
          /^PROJ-\d[\d-]*|^(?:the\s+)?(?:ci\s+)?project\b/i.test(corrected) ||
          /^(?:no|actually|sorry|instead|rather|make it|i mean|i meant|switch to|change to)\b/i.test(
            stripLifecycleRequestOpening(text),
          ))) ||
      (!hasCorrection && known) ||
      /\bPROJ-\d/i.test(quoteMask(text))
    ) {
      request.target = corrected;
      request.literalTarget = true;
    } else if (
      request.operation === "complete" &&
      !request.completion &&
      request.target &&
      !hasCorrection
    ) {
      request.completion = completionText(text);
    }
  }
  return request;
}
export async function ciProjectLifecyclePendingReadTarget(
  c: CiProjectAccessContext,
  texts: readonly string[],
) {
  try {
    const { unitIds } = await scope(c);
    const catalogue = await loadCiProjectCatalogue(c, unitIds);
    const request = userRequest(catalogue, texts);
    const found =
      request &&
      resolveProject(request.target, null, catalogue, request.operation);
    return found?.project.project_number ?? found?.name ?? null;
  } catch {
    return null;
  }
}
async function data(c: Context, project: Project) {
  const [team, history, phases, versions] = await Promise.all([
    rows(c, "ci_project_team_assignments", { project_id: project.id }),
    rows(c, "ci_project_status_history", { project_id: project.id }),
    rows(c, "ci_project_phases", { project_id: project.id }),
    project.methodology_version_id
      ? rows(c, "ci_project_methodology_versions", {
          id: project.methodology_version_id,
        })
      : Promise.resolve([]),
  ]);
  requireValid(versions.length <= 1, stale);
  const version = versions[0] ?? null;
  const methodPhases = version
    ? await rows(c, "ci_project_methodology_phases", {
        methodology_version_id: version.id,
      })
    : [];
  const ownerIds = team
    .filter((t) => t.team_role === "owner" && t.valid_to === null)
    .map((t) => t.id);
  const metrics =
    opFor(c) === "start"
      ? await rows(c, "ci_project_metrics", { project_id: project.id })
      : [];
  const completionSnapshots =
    opFor(c) === "complete"
      ? await rows(c, "ci_project_completion_snapshots", {
          project_id: project.id,
        })
      : [];
  return {
    completionSnapshots,
    project,
    version,
    team,
    history,
    phases,
    methodPhases,
    ownerIds,
    metrics,
  };
}
type State = Awaited<ReturnType<typeof data>>;
function readiness(x: State) {
  return projectCharterRequirements({
    title: x.project.title,
    problemStatement: x.project.problem_statement,
    objective: x.project.objective,
    methodologyVersionId:
      x.version?.status === "published" ? x.version.id : null,
    hasActiveOwner: hasExactlyOneActiveOwner(x.team),
  });
}
function available(status: string): Operation[] {
  return status === "draft"
    ? ["submit_charter", "cancel"]
    : status === "submitted"
      ? ["approve", "return_to_draft", "cancel"]
      : status === "approved"
        ? ["start", "return_to_draft", "cancel"]
        : status === "active"
          ? ["hold", "complete", "cancel"]
          : status === "on_hold"
            ? ["resume", "complete", "cancel"]
            : [];
}
function gate(x: State, operation: Operation) {
  const status = x.project.status;
  const name = projectStatusLabel(status);
  requireValid(
    available(status).includes(operation),
    operation === "hold"
      ? status === "on_hold"
        ? "The project is already on hold."
        : "Only an Active project can be put on hold."
      : operation === "resume"
        ? status === "active"
          ? "The project is not on hold."
          : "This project is " + name + "."
        : operation === "complete"
          ? ["draft", "submitted", "approved"].includes(status)
            ? "The project must be started first."
            : "This project is " + name + "."
          : operation === "cancel"
            ? status === "completed"
              ? "Completed projects cannot be cancelled."
              : "The project is already cancelled."
            : operation === "submit_charter"
              ? "This project is " +
                name +
                ". Only a Draft project can be submitted."
              : operation === "approve" && status === "draft"
                ? "The charter must be submitted first."
                : operation === "start" &&
                    ["draft", "submitted"].includes(status)
                  ? "The project must be approved first."
                  : operation === "start" && status === "active"
                    ? "This project has already started."
                    : operation === "return_to_draft" && status === "draft"
                      ? "This project is already Draft."
                      : operation === "return_to_draft"
                        ? "A started project cannot be returned to draft from chat."
                        : "This project is " + name + ".",
  );
  if (operation === "submit_charter") {
    const missing = readiness(x).filter((r) => !r.met);
    requireValid(
      !missing.length,
      "The project charter is incomplete: " +
        missing.map((r) => r.label).join(", ") +
        ". Open the CI Project page.",
    );
  }
  if (operation === "complete")
    requireValid(x.completionSnapshots.length === 0, stale);
  if (operation === "start")
    requireValid(
      x.methodPhases.length > 0,
      "The methodology version has no phases. Open the CI Project page.",
    );
}
function snapshot(x: State, operation: Operation) {
  return {
    project: x.project,
    version: x.version,
    ownerHash: hash(x.ownerIds),
    historyHash: hash(x.history.map((h) => h.id)),
    historyCount: x.history.length,
    ...(operation === "complete"
      ? {
          phaseHash: hash(x.phases),
          completionHash: hash(x.completionSnapshots),
        }
      : {}),
    ...(operation === "start"
      ? {
          methodologyPhaseHash: hash(x.methodPhases),
          phaseHash: hash(x.phases),
          phaseCount: x.phases.length,
          metricIdHash: hash(x.metrics.map((m) => m.id)),
          metricHash: hash(x.metrics),
        }
      : {}),
  };
}
export type CiProjectLifecyclePlan = {
  operation: Operation;
  siteId: string;
  projectId: string;
  unitId: string;
  preparedAt: number;
  snapshotHash: string;
  original: ReturnType<typeof snapshot>;
  completion?: CompletionText;
};
export async function prepareWorkspaceCiProjectLifecycle(
  c: Context & { userTexts: readonly string[] },
) {
  try {
    const last = c.userTexts.at(-1) ?? "";
    if (
      ciProjectLifecycleWithdrawn(last) &&
      !courtesyCancellationSlot(last) &&
      (opFor(c) !== "complete" ||
        ciProjectLifecycleStandaloneWithdrawal(last) ||
        parseRequest(last) ||
        /^my answers:/i.test(last))
    )
      return fail("OK, I won't make that change.");
    const { site, unitIds } = await scope(c);
    const catalogue = await loadCiProjectCatalogue(c, unitIds);
    const request = userRequest(catalogue, c.userTexts);
    if (!request && ciProjectLifecycleWithdrawn(last))
      return fail("OK, I won't make that change.");
    requireValid(request, "Make one explicit CI Project lifecycle request.");
    requireValid(
      !request.outOfScope,
      "Use the CI Project page for this lifecycle change.",
    );
    if (
      request.reasonProvided &&
      !resolveProject(request.target, null, catalogue, request.operation)
    )
      return fail(
        "Reasons for holding or cancelling a project are not recorded from chat yet.",
      );
    if (request.multiple)
      return question(
        "project_lifecycle_action",
        "Which single action should I prepare first?",
        ops.map((a) => ({ label: actionNames[a], value: actionNames[a] })),
      );
    const found = resolveProject(
      request.target,
      c.proposal.project_lifecycle.target,
      catalogue,
      request.operation,
      !request.literalTarget,
    );
    if (
      !found &&
      request.target &&
      /\b(?:don't|do not|shouldn't|should not|never|unless|if|when|suppose|imagine)\b/i.test(
        quoteMask(
          lifecycleRequestCandidates(request.target).at(-1) ?? request.target,
        ),
      )
    ) {
      return fail("Make an unconditional CI Project lifecycle request.");
    }
    if (!found)
      return question(
        "project_reference",
        "Which CI Project? The project name wasn't found exactly.",
        choices(catalogue),
      );
    await permitted(c, found.project, unitIds);
    const x = await data(c, found.project);
    if (!request.operation && !available(x.project.status).length)
      return fail(
        "This project is " +
          projectStatusLabel(x.project.status) +
          ". Its lifecycle cannot be changed here.",
      );
    if (!request.operation)
      return question(
        "project_lifecycle_action",
        "What should I do with " + label(x.project) + "?",
        available(x.project.status).map((a) => ({
          label: actionNames[a],
          value: actionNames[a],
        })),
      );
    const operation = opFor(c);
    requireValid(
      request.operation === operation &&
        (!c.proposal.project_lifecycle.action ||
          c.proposal.project_lifecycle.action === operation),
      "Choose the requested CI Project lifecycle action.",
    );
    gate(x, operation);
    if (operation === "complete" && !request.completion)
      return question(
        "project_outcome_summary",
        "What outcome summary should I record for " + label(x.project) + "?",
      );
    if (operation === "complete") {
      requireValid(
        request.completion?.outcome_summary.trim(),
        "Enter a non-blank outcome summary.",
      );
      requireValid(
        Object.values(request.completion!).every(
          (v) => v === null || (v.trim() && v.length <= 8000),
        ),
        "Completion text must be at most 8000 characters per field.",
      );
    }
    const changes: {
      label: string;
      value: string;
      before?: string;
      after?: string;
    }[] = [
      { label: "CI Project", value: label(x.project) },
      {
        label: "Status",
        value: "Changed",
        before: projectStatusLabel(x.project.status),
        after: projectStatusLabel(outcomes[operation]),
      },
    ];
    let note = "";
    if (operation === "submit_charter") {
      changes.push({
        label: "Charter readiness",
        value: readiness(x)
          .map((r) => r.label + ": Ready")
          .join("\n"),
      });
      const owner = x.team.find(
        (t) => t.team_role === "owner" && t.valid_to === null,
      )!;
      const people = await rows(c, "organisation_memberships", {
        id: owner.membership_id,
      });
      requireValid(
        people.length === 1 && people[0]?.display_name,
        "The active project owner could not be verified.",
      );
      changes.push({
        label: "Active owner",
        value: visible(people[0].display_name!),
      });
    }
    if (operation === "approve" && x.project.charter_submitted_at) {
      changes.push({
        label: "Charter submitted",
        value: visible(x.project.charter_submitted_at),
      });
      if (x.project.charter_submitted_by_membership_id) {
        const people = await rows(c, "organisation_memberships", {
          id: x.project.charter_submitted_by_membership_id,
        });
        if (people[0]?.display_name)
          changes.push({
            label: "Submitted by",
            value: visible(people[0].display_name),
          });
      }
    }
    if (operation === "start") {
      requireValid(x.version, stale);
      const methods = await rows(c, "ci_project_methodologies", {
        id: x.version.methodology_id,
      });
      requireValid(methods.length === 1, stale);
      changes.push({
        label: "Methodology",
        value: visible(methods[0]!.name) + " v" + x.version.version_number,
      });
      changes.push({
        label: "Phases",
        value: [...x.methodPhases]
          .sort((a, b) => a.display_order - b.display_order)
          .map(
            (p) =>
              p.display_order +
              ". " +
              visible(p.title) +
              (p.display_order === 1 ? " (starting)" : ""),
          )
          .join("\n"),
      });
      note =
        "Starting a project creates its phases and locks its metrics. It cannot be undone from chat.";
    }
    if (operation === "return_to_draft")
      note = "The charter can be edited again after it is returned to draft.";
    if (operation === "hold") note = "The project can be resumed later.";
    if (operation === "cancel")
      note =
        "Cancelling a project is final. It cannot be undone from chat or on the project page.";
    if (operation === "complete") {
      const completion = request.completion!;
      changes.push(
        {
          label: "Outcome summary",
          value: completion.outcome_summary.replace(
            /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi,
            "[redacted]",
          ),
        },
        {
          label: "Lessons learned",
          value:
            completion.lessons_learned === null
              ? "Not set"
              : visible(completion.lessons_learned),
        },
        {
          label: "Sustainment summary",
          value:
            completion.sustainment_summary === null
              ? "Not set"
              : visible(completion.sustainment_summary),
        },
      );
      const unfinished = x.phases.filter(
        (p) => !["completed", "skipped"].includes(p.status),
      );
      if (unfinished.length)
        changes.push({
          label: "Unfinished phases",
          value: unfinished.map((p) => visible(p.title_snapshot)).join("\n"),
        });
      note =
        "Completing a project is final. It cannot be undone from chat or on the project page.";
    }
    const original = snapshot(x, operation);
    const plan: CiProjectLifecyclePlan = {
      operation,
      siteId: site.id,
      projectId: x.project.id,
      unitId: x.project.unit_id,
      preparedAt: Date.now(),
      snapshotHash: hash(original),
      original,
      ...(operation === "complete" ? { completion: request.completion! } : {}),
    };
    requireValid(
      Buffer.byteLength(JSON.stringify(plan)) <= 36000,
      "This CI Project is too large to approve in chat. Open the Project page.",
    );
    return {
      ok: true as const,
      ciProjectLifecyclePlan: plan,
      preview: {
        title: actionNames[operation],
        target: "CI Projects",
        changes,
        ...(note ? { note } : {}),
      },
    };
  } catch (e) {
    return exception(e);
  }
}

const attempts = new Map<string, { expires: number; invalid: boolean }>();
async function reread(c: Context, p: CiProjectLifecyclePlan) {
  requireValid(p.operation === opFor(c), stale);
  const { site, unitIds } = await scope(c);
  requireValid(site.id === p.siteId, stale);
  const list = await rows(c, "ci_projects", {
    id: p.projectId,
    site_unit_id: unitIds,
  });
  requireValid(list.length === 1 && list[0]!.unit_id === p.unitId, stale);
  await permitted(c, list[0]!, unitIds);
  return data(c, list[0]!);
}
function recovered(c: Context, p: CiProjectLifecyclePlan, x: State) {
  const prior = p.original.project;
  requireValid(
    x.project.status === outcomes[p.operation] &&
      Date.parse(x.project.updated_at) >= p.preparedAt &&
      x.project.updated_at !== prior.updated_at &&
      hash(x.version) === hash(p.original.version) &&
      hash(x.ownerIds) === p.original.ownerHash,
    uncertain,
  );
  const fresh = x.history.filter(
    (event) =>
      event.from_status === prior.status &&
      event.to_status === outcomes[p.operation] &&
      event.changed_by_membership_id === c.membershipId &&
      Date.parse(event.changed_at) >= p.preparedAt &&
      event.reason === null &&
      hash(x.history.filter((h) => h.id !== event.id).map((h) => h.id)) ===
        p.original.historyHash,
  );
  requireValid(
    x.history.length === p.original.historyCount + 1 &&
      fresh.length === 1 &&
      x.history.every(
        (h) =>
          h.id === fresh[0]!.id ||
          Date.parse(h.changed_at) <= Date.parse(fresh[0]!.changed_at),
      ),
    uncertain,
  );
  const projected = {
    ...prior,
    status: outcomes[p.operation],
    updated_at: x.project.updated_at,
  };
  if (p.operation === "submit_charter") {
    requireValid(
      x.project.charter_submitted_at &&
        Date.parse(x.project.charter_submitted_at) >= p.preparedAt &&
        x.project.charter_submitted_by_membership_id === c.membershipId,
      uncertain,
    );
    projected.charter_submitted_at = x.project.charter_submitted_at;
    projected.charter_submitted_by_membership_id = c.membershipId;
  }
  if (p.operation === "start") {
    requireValid(
      x.project.actual_start_at &&
        Date.parse(x.project.actual_start_at) >= p.preparedAt,
      uncertain,
    );
    projected.actual_start_at = x.project.actual_start_at;
    requireValid(
      hash(x.methodPhases) === p.original.methodologyPhaseHash &&
        hash(x.metrics.map((m) => m.id)) === p.original.metricIdHash &&
        x.metrics.every((m) => m.is_locked),
      uncertain,
    );
    if (p.original.phaseCount)
      requireValid(hash(x.phases) === p.original.phaseHash, uncertain);
    else {
      requireValid(
        x.phases.length === x.methodPhases.length &&
          x.methodPhases.every((m) =>
            x.phases.some(
              (q) =>
                q.methodology_phase_id === m.id &&
                q.display_order === m.display_order &&
                q.title_snapshot === m.title &&
                q.phase_key_snapshot === m.phase_key &&
                q.status ===
                  (m.display_order === 1 ? "in_progress" : "not_started") &&
                (m.display_order === 1
                  ? q.started_at && Date.parse(q.started_at) >= p.preparedAt
                  : q.started_at === null) &&
                q.completed_at === null &&
                Date.parse(q.created_at) >= p.preparedAt,
            ),
          ),
        uncertain,
      );
    }
  }
  if (p.operation === "complete" || p.operation === "cancel") {
    requireValid(
      x.project.actual_end_at &&
        (p.operation === "cancel" && prior.actual_end_at
          ? x.project.actual_end_at === prior.actual_end_at
          : Date.parse(x.project.actual_end_at) >= p.preparedAt),
      uncertain,
    );
    projected.actual_end_at = x.project.actual_end_at;
  }
  if (p.operation === "complete") {
    requireValid(
      p.completion &&
        hash(x.phases) === p.original.phaseHash &&
        p.original.completionHash === hash([]) &&
        x.completionSnapshots.length === 1,
      uncertain,
    );
    const saved = x.completionSnapshots[0]!;
    requireValid(
      saved.captured_by_membership_id === c.membershipId &&
        Date.parse(saved.captured_at) >= p.preparedAt &&
        saved.outcome_summary === p.completion.outcome_summary &&
        saved.lessons_learned === p.completion.lessons_learned &&
        saved.sustainment_summary === p.completion.sustainment_summary,
      uncertain,
    );
  }
  requireValid(hash(x.project) === hash(projected), uncertain);
}
function result(p: CiProjectLifecyclePlan, x: State) {
  return {
    ok: true as const,
    id: p.projectId,
    label: label(x.project),
    href: root + "/" + p.projectId,
  };
}
export async function validateCiProjectLifecycleReceipt(
  c: Context,
  p: CiProjectLifecyclePlan,
  id: string,
) {
  try {
    requireValid(id === p.projectId, stale);
    const x = await reread(c, p);
    recovered(c, p, x);
    return result(p, x);
  } catch (e) {
    return exception(e);
  }
}
function errorMessage(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  if (code === "42501") return denied;
  if (code === "P0002")
    return "The CI Project could not be found. Open the project list.";
  if (code === "22023") {
    const detail = String((error as { message?: string })?.message ?? "");
    if (/outcome summary/i.test(detail))
      return "A non-blank outcome summary is required.";
    if (/exactly one active owner/i.test(detail))
      return "The project requires exactly one active owner. Open the CI Project page.";
    if (/methodology.*not published/i.test(detail))
      return "The project's methodology must be published. Open the CI Project page.";
    if (/no phases/i.test(detail))
      return "The methodology version has no phases. Open the CI Project page.";
    return "The project charter is incomplete. Check Title, Problem statement, Objective, Published methodology and Exactly one active owner on the CI Project page.";
  }
  if (code === "55000")
    return "The project is no longer in the required status. Open the CI Project and request a new proposal.";
  if (["23503", "23505", "23514"].includes(code ?? "")) return stale;
  return uncertain;
}
export async function applyWorkspaceCiProjectLifecycle(
  c: Context,
  p: CiProjectLifecyclePlan,
  token: string,
) {
  const lock = c.organisationId + ":" + p.projectId;
  if (locks.has(lock)) return fail("This CI Project is being saved.");
  locks.add(lock);
  try {
    for (const [key, attempt] of attempts)
      if (attempt.expires < Date.now()) attempts.delete(key);
    const key = hash(token),
      prior = attempts.get(key);
    let x = await reread(c, p);
    if (prior) {
      requireValid(!prior.invalid, uncertain);
      recovered(c, p, x);
      return { ...result(p, x), alreadyCreated: true as const };
    }
    requireValid(hash(snapshot(x, p.operation)) === p.snapshotHash, stale);
    gate(x, p.operation);
    const attempt = { expires: Date.now() + 31 * 60000, invalid: false };
    attempts.set(key, attempt);
    let error: unknown;
    try {
      const args = { target_project_id: p.projectId };
      const rpc =
        p.operation === "submit_charter"
          ? "submit_project"
          : p.operation === "approve"
            ? "approve_project"
            : p.operation === "start"
              ? "start_project"
              : p.operation === "return_to_draft"
                ? "return_project_to_draft"
                : p.operation === "hold"
                  ? "hold_project"
                  : p.operation === "resume"
                    ? "resume_project"
                    : "cancel_project";
      const r =
        p.operation === "complete"
          ? await c.supabase.rpc("complete_project", {
              ...args,
              target_outcome_summary: p.completion!.outcome_summary,
              target_lessons_learned: p.completion!.lessons_learned,
              target_sustainment_summary: p.completion!.sustainment_summary,
            } as unknown as Database["public"]["Functions"]["complete_project"]["Args"])
          : await c.supabase.rpc(rpc, args);
      error = r.error;
      // A definitive Postgres refusal is not a lost response. Do not recover
      // a later unrelated transition as success for this approval.
      if (
        r.error &&
        [
          "42501",
          "P0002",
          "22023",
          "23503",
          "23505",
          "23514",
          "55000",
        ].includes(r.error.code)
      ) {
        attempt.invalid = true;
        return fail(errorMessage(r.error));
      }
      if (!error && r.data !== true) {
        attempt.invalid = true;
        return fail(uncertain);
      }
    } catch (e) {
      error = e;
    }
    try {
      x = await reread(c, p);
      recovered(c, p, x);
      return result(p, x);
    } catch {
      return fail(error ? errorMessage(error) : uncertain);
    }
  } catch (e) {
    return exception(e);
  } finally {
    locks.delete(lock);
  }
}
