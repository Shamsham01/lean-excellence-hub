import "server-only";
import type { Database } from "@/platform/supabase/database.types";
import type { WorkspaceBenefitLifecycleProposal } from "@/platform/ai/workspace-interactive";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import { benefitStatusLabel } from "@/lib/benefits/status";
import {
  realisationPatternLabel,
  forecastLifecycleLabel,
} from "@/lib/benefits/forecast";
import { requireValid, ScheduleRefusal } from "./schedule-create-plan";
import {
  cardAnswerValues,
  lifecycleRequestCandidates,
  matchStrictSlots,
  normalizeStrictName,
  requestPolitenessCandidates,
  resolveRequestName,
  stripLifecycleRequestOpening,
} from "./strict-name-match";
import { isWithdrawn } from "./withdrawal";
import {
  readProjectBenefitScope,
  loadBenefitCatalogue,
  ReadRefusal,
  ciProjectBenefitReadIntent,
} from "./ci-project-benefit-read";
import { mayManageBenefitInUnit } from "./standalone-benefit-plan";
import {
  type CiProjectAccessContext,
  rows,
  hash,
  visible,
  question,
  choices,
  loadCiProjectCatalogue,
} from "./ci-project-benefit-plan";

type Context = CiProjectAccessContext & {
  proposal: WorkspaceBenefitLifecycleProposal;
};
type Benefit = Database["public"]["Tables"]["improvement_benefits"]["Row"];
type Version = Database["public"]["Tables"]["benefit_forecast_versions"]["Row"];
type Period = Database["public"]["Tables"]["benefit_forecast_periods"]["Row"];
type History = Database["public"]["Tables"]["benefit_status_history"]["Row"];
export type BenefitLifecycleOperation =
  | "submit_forecast"
  | "start_realisation"
  | "mark_realised"
  | "return_to_draft"
  | "withdraw"
  | "cancel";
const ops = [
  "submit_forecast",
  "start_realisation",
  "mark_realised",
  "return_to_draft",
  "withdraw",
  "cancel",
] as const;
const closing = (op: BenefitLifecycleOperation | null) =>
  op === "return_to_draft" || op === "withdraw" || op === "cancel";
const ownerAllowed = (op: BenefitLifecycleOperation | null) =>
  op === "return_to_draft" || op === "withdraw";
const actionNames = {
  submit_forecast: "Submit forecast",
  start_realisation: "Start realisation",
  mark_realised: "Mark realised",
  return_to_draft: "Return Benefit to Draft",
  withdraw: "Withdraw Benefit",
  cancel: "Cancel Benefit",
} as const;
const root = "/platform/benefits";
const uncertain =
  "I couldn't verify the change. Open the Benefit to check before trying again.";
const stale = "This Benefit changed. Request a new proposal before approving.";
const denied = "You do not have permission to manage this Benefit.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(
    e instanceof ScheduleRefusal || e instanceof ReadRefusal
      ? e.message
      : uncertain,
  );
const opFor = (c: Context) =>
  c.proposal.type.slice(8) as BenefitLifecycleOperation;
// Approval previews preserve signed numeric amounts without rounding.
const currencyAmount = (v: number | null, currency: string | null) =>
  v === null ? "Not set" : (currency ?? "GBP") + " " + String(v);
const label = (b: Benefit) =>
  visible([b.benefit_number, b.title].filter(Boolean).join(" · "));
type Catalogue = Awaited<ReturnType<typeof loadBenefitCatalogue>>;
type Request = {
  operation: BenefitLifecycleOperation | null;
  target?: string;
  multiple?: boolean;
  reason?: boolean;
  literal?: boolean;
  conditional?: boolean;
  reasonTarget?: string;
};
const mask = (s: string) =>
  s.replace(/"[^"]*"|“[^”]*”|‘[^’]*’|(?<!\w)'[^']*'(?!\w)/gu, " ");
const correctionPrefix =
  /^(?:(?:no|actually|sorry|rather|instead)[,:\s]+)*(?:use|make it|switch(?: to)?|change(?: (?:it )?to)?|i meant|i mean|choose|select)\s+|^(?:actually|no|sorry|rather|instead)[,:\s]+/i;
// A separated terminal dash is an exterior request delimiter, not a reason.
function benefitRequestCandidates(value: string): string[] {
  const candidates = lifecycleRequestCandidates(value);
  const last = candidates.at(-1) ?? value.trim();
  const withoutDash = last.replace(/\s+[-—–]$/, "").trimEnd();
  return withoutDash === last
    ? candidates
    : [...candidates, withoutDash, ...lifecycleRequestCandidates(withoutDash)];
}

// Courtesy may occur on either side of a correction discourse marker.
function correctionText(value: string): string {
  const opened = stripLifecycleRequestOpening(value);
  const lead =
    opened.match(/^(?:(?:no|actually|sorry|rather|instead)[,:\s]+)+/i)?.[0] ??
    "";
  return lead + stripLifecycleRequestOpening(opened.slice(lead.length));
}
function parse(
  text: string,
  catalogue?: Catalogue,
  skipCondition = false,
): Request | null {
  const r = stripLifecycleRequestOpening(text);
  const masked = mask(r);
  const conditionText = benefitRequestCandidates(r).at(-1) ?? r;
  const condition = /\s+(?:if|when|unless)\s+/i.exec(
    conditionText.replace(
      /"[^"]*"|“[^”]*”|‘[^’]*’|(?<!\w)'[^']*'(?!\w)/gu,
      (quoted) => "_".repeat(quoted.length),
    ),
  );
  if (condition && !skipCondition) {
    if (catalogue) {
      const full = parse(text, catalogue, true);
      if (
        full?.target &&
        (resolve(full.target, null, catalogue) ||
          namedBenefit(full.target, catalogue))
      )
        return full;
    }
    const request = parse(conditionText.slice(0, condition.index), catalogue);
    if (request) return { ...request, conditional: true };
  }
  if (
    /^(?:how|what|why|when|is|are|has|have|did|should|would it|suppose|imagine)\b/i.test(
      masked,
    )
  )
    return null;
  if (
    /\b(?:and|then)\s+(?:submit|start|begin|mark|set|approve|assign|add|create|complete|finish|close|cancel|hold|resume|update|edit|record|validate)\b/i.test(
      masked,
    ) &&
    /^(?:submit\b.*\bforecast\b|(?:start|begin)\s+(?:the\s+)?reali[sz](?:ation|ing)\b|(?:mark|set)\b.*\breali[sz]ed\b|(?:return|send|move|put|withdraw|cancel)\b.*(?:BEN-|benefit))/i.test(
      masked,
    )
  )
    return { operation: null, multiple: true };
  for (const candidate of [r, ...benefitRequestCandidates(r)]) {
    const back = matchStrictSlots(
      /^(?:return|send|move|put)\s+(.+?)\s+(?:back\s+)?to draft$/is,
      candidate,
    );
    if (back) return { operation: "return_to_draft", target: back[1]! };
    if (/^(?:return|send|move|put)\s+(?:back\s+)?to draft$/i.test(candidate))
      return { operation: "return_to_draft" };
    const end = matchStrictSlots(/^(withdraw|cancel)\s+(.+)$/is, candidate);
    if (end) {
      const target = end[2]!;
      const operation = end[1]!.toLowerCase() as "withdraw" | "cancel";
      if (/^(?:the\s+)?benefit[.!?;]*$/i.test(target)) return { operation };
      const reasonTarget = matchStrictSlots(
        /^(.+?)(?:\s+(?:because|due to|with reason|reason)\b|\s*[,;:]\s*(?=(?:it(?:['’]s| is)|because|due to)\b))\s*.+$/is,
        target,
      )?.[1];
      return { operation, target, ...(reasonTarget ? { reasonTarget } : {}) };
    }
    if (/^withdraw$/i.test(candidate)) return { operation: "withdraw" };

    const m =
      matchStrictSlots(
        /^submit\s+(?:the\s+)?(?:benefits?\s+)?forecast(?:\s+for|\s+of)?\s*:?\s+(.+)$/is,
        candidate,
      ) ?? matchStrictSlots(/^submit\s+(.+)\s+forecast$/is, candidate);
    if (m) return { operation: "submit_forecast", target: m[1]! };
    const start =
      matchStrictSlots(
        /^(?:start|begin)\s+(?:the\s+)?reali[sz]ation(?:\s+(?:for|of))?\s*:?\s+(.+)$/is,
        candidate,
      ) ??
      matchStrictSlots(/^(?:start|begin)\s+reali[sz]ing\s+(.+)$/is, candidate);
    if (start) return { operation: "start_realisation", target: start[1]! };
    const mark =
      matchStrictSlots(/^mark\s+(.+?)\s+(?:as\s+)?reali[sz]ed$/is, candidate) ??
      matchStrictSlots(/^set\s+(.+?)\s+to\s+reali[sz]ed$/is, candidate);
    if (mark) return { operation: "mark_realised", target: mark[1]! };
    if (/^submit\s+(?:the\s+)?(?:benefits?\s+)?forecast$/i.test(candidate))
      return { operation: "submit_forecast" };
    if (/^(?:start|begin)\s+(?:the\s+)?reali[sz]ation$/i.test(candidate))
      return { operation: "start_realisation" };
    if (
      /^(?:change|update|manage)\s+(?:the\s+)?(?:status|lifecycle)\s+(?:of|for)\s+(?:(?:the\s+)?benefit\s+)?(.+)$/i.test(
        candidate,
      )
    )
      return {
        operation: null,
        target: candidate.replace(
          /^(?:change|update|manage)\s+(?:the\s+)?(?:status|lifecycle)\s+(?:of|for)\s+(?:(?:the\s+)?benefit\s+)?/i,
          "",
        ),
      };
  }
  const backReason = matchStrictSlots(
    /^(?:return|send|move|put)\s+(.+?)\s+(?:back\s+)?to draft(?:\s+(?:because|due to|with reason|reason)\b|\s*[,;:]\s*(?=(?:it(?:['’]s| is)|because|due to)\b))\s*.+$/is,
    r,
  );
  if (backReason)
    return {
      operation: "return_to_draft",
      target: backReason[1]!,
      reason: true,
    };
  const reason = matchStrictSlots(
    /^(?:mark\s+(.+?)\s+(?:as\s+)?reali[sz]ed|set\s+(.+?)\s+to\s+reali[sz]ed)(?:\s+because\b|\s+due to\b|\s+(?:with\s+)?reason\b|\s*[,;:]|\s+[-—])\s*.+$/is,
    r,
  );
  if (reason)
    return {
      operation: "mark_realised",
      target: (reason[1] ?? reason[2])!,
      reason: true,
    };
  return null;
}
function benefitSlot(value: string): string {
  return (
    [value, ...benefitRequestCandidates(value)].find((v) =>
      /\s+benefit$/i.test(v),
    ) ?? value
  )
    .replace(/^(?:the\s+)?(?:improvement\s+)?benefit\s+/i, "")
    .replace(/^the\s+/i, "")
    .replace(/\s+benefit$/i, "");
}
function resolve(
  slot: string | undefined,
  proposed: string | null,
  catalogue: Catalogue,
  literal = false,
) {
  if (
    !slot ||
    /^(?:the\s+)?(?:ci\s+)?project\b|^PROJ-\d/i.test(
      normalizeStrictName(slot) ?? "",
    )
  )
    return null;
  const alternate = literal ? undefined : benefitSlot(slot);
  const match = resolveRequestName(
    slot,
    proposed,
    catalogue,
    alternate,
    benefitRequestCandidates,
  );
  if (match || !proposed || benefitSlot(proposed) === proposed) return match;
  // A model may echo the decorated card answer instead of the bare title.
  // Do not interpret that as a shorter title if the complete name exists.
  const model = resolveRequestName(
    proposed,
    null,
    catalogue,
    benefitSlot(proposed),
    benefitRequestCandidates,
  );
  const user = resolveRequestName(
    slot,
    null,
    catalogue,
    alternate,
    benefitRequestCandidates,
  );
  return model && user && model.id === user.id ? user : null;
}
function namedBenefit(slot: string, catalogue: Catalogue) {
  const key = normalizeStrictName(slot);
  return (
    !!key &&
    catalogue.some((entry) =>
      [entry.name, ...entry.aliases].some(
        (v) => normalizeStrictName(v) === key,
      ),
    )
  );
}
export async function benefitLifecycleTargetSelection(
  c: CiProjectAccessContext,
  text: string,
) {
  if (benefitLifecycleWithdrawn(text) || ciProjectBenefitReadIntent(text))
    return false;
  try {
    const { units } = await scope(c);
    const catalogue = await loadBenefitCatalogue(c, units);
    return !!resolve(text, null, catalogue) || namedBenefit(text, catalogue);
  } catch {
    return false;
  }
}
function explicit(text: string, request: Request | null) {
  if (!request) return false;
  if (request.multiple || !request.target)
    return request.operation !== "return_to_draft" || /benefit/i.test(text);
  if (closing(request.operation))
    return (
      !/\bPROJ-\d/i.test(mask(request.target)) &&
      /\bBEN-\d|\bbenefit\b/i.test(mask(request.target))
    );
  if (request.operation === null)
    return /\bbenefit\b|\bBEN-\d/i.test(mask(text));
  if (/\bPROJ-\d/i.test(mask(request.target))) return false;
  // The operation grammar itself identifies forecast and realisation writes.
  // These operations are unique to Benefits, so unresolved names can ask.
  return true;
}
export function benefitLifecycleWithdrawn(text: string): boolean {
  if (/^my answers:/i.test(text))
    return cardAnswerValues(text).some(benefitLifecycleWithdrawn);
  return [
    text,
    ...lifecycleRequestCandidates(text),
    ...requestPolitenessCandidates(text),
  ].some((v) => {
    const clause = stripLifecycleRequestOpening(v);
    return (
      /^(?:no)[.!?;]*$/i.test(clause) ||
      isWithdrawn(clause) ||
      /^(?:actually\s*,?\s*)?(?:(?:cancel|withdraw) (?:the|this) request(?: for .+)?|withdraw that|hold off|not now)[.!?;]*$/i.test(
        clause,
      ) ||
      mask(clause)
        .split(
          /[.!?;\n]+|,\s*(?=(?:actually|cancel|withdraw|hold off|not now)\b)|\s+(?:and|but)\s+(?=(?:cancel|withdraw|hold off|not now)\b)/i,
        )
        .slice(1)
        .some((p) =>
          /^(?:actually\s*,?\s*)?(?:(?:cancel|withdraw) (?:the|this) request(?: for .+)?|withdraw that|hold off|not now)[.!?;]*$/i.test(
            p.trim(),
          ),
        )
    );
  });
}
// A bare courtesy cancellation is a chat withdrawal except when the caller
// has no pending proposal/card and exactly one site Benefit has that title.
// The service checks project-title precedence before opting into this rule.
function courtesyCancellationTitle(text: string): string | null {
  const opened = stripLifecycleRequestOpening(text);
  const target = /^cancel\s+(thanks|please|now|ok|cheers|today)[.!?;]*$/i.exec(
    opened.trim(),
  )?.[1];
  return target ?? null;
}
function uniqueCourtesyCancellation(text: string, catalogue: Catalogue) {
  const target = courtesyCancellationTitle(text);
  return (
    target !== null &&
    catalogue.filter(
      (entry) =>
        normalizeStrictName(entry.name) === normalizeStrictName(target),
    ).length === 1
  );
}
export async function benefitLifecycleCourtesyCancellation(
  c: CiProjectAccessContext,
  text: string,
): Promise<boolean> {
  if (!courtesyCancellationTitle(text)) return false;
  try {
    const { units } = await scope(c);
    if (!uniqueCourtesyCancellation(text, await loadBenefitCatalogue(c, units)))
      return false;
    return !(await loadCiProjectCatalogue(c, units)).some(
      (entry) =>
        normalizeStrictName(entry.name) ===
        normalizeStrictName(courtesyCancellationTitle(text)!),
    );
  } catch {
    return false;
  }
}
export function benefitLifecycleNamedAction(text: string): boolean {
  const request = parse(text);
  return Boolean(
    request?.operation &&
    request.target &&
    !/^(?:the|(?:the\s+)?benefit)[.!?;]*$/i.test(request.target),
  );
}
export function benefitLifecycleOutOfScope(text: string) {
  const r = stripLifecycleRequestOpening(mask(text));
  return (
    /^(?:approve|edit|update|create|add|validate|reject)\s+(?:the\s+)?(?:benefits?\s+)?forecast\b/i.test(
      r,
    ) ||
    (/^(?:withdraw|cancel|return|validate|reject|submit|approve)\s+(?:the\s+)?(?:benefit\b|BEN-\d)/i.test(
      r,
    ) &&
      !parse(text))
  );
}
export function benefitLifecycleReferencesProject(text: string): boolean {
  const request = parse(text);
  return (
    !!request?.operation &&
    !!request.target &&
    request.operation !== "cancel" &&
    request.operation !== "return_to_draft" &&
    /\bPROJ-\d/i.test(normalizeStrictName(request.target) ?? "")
  );
}
export function benefitLifecycleIntent(
  text: string,
): BenefitLifecycleOperation | null {
  const request = benefitLifecycleWithdrawn(text) ? null : parse(text);
  return explicit(text, request)
    ? (request?.operation ?? "submit_forecast")
    : null;
}
export async function benefitLifecycleRoutingIntent(
  c: CiProjectAccessContext,
  text: string,
): Promise<BenefitLifecycleOperation | null> {
  if (benefitLifecycleWithdrawn(text)) return null;
  const request = parse(text);
  if (!request) return null;
  if (explicit(text, request)) return request.operation ?? "submit_forecast";
  if (!request.target || /\bPROJ-\d/i.test(mask(request.target))) return null;
  try {
    const { units } = await scope(c);
    const catalogue = await loadBenefitCatalogue(c, units);
    const full = parse(text, catalogue) ?? request;
    return resolve(full.target, null, catalogue) ||
      resolve(full.reasonTarget, null, catalogue) ||
      (full.target && namedBenefit(full.target, catalogue))
      ? (request.operation ?? "submit_forecast")
      : null;
  } catch {
    return null;
  }
}
export function benefitLifecycleCorrection(text: string) {
  return (
    !parse(text) &&
    !benefitLifecycleOutOfScope(text) &&
    !ciProjectBenefitReadIntent(text) &&
    (correctionPrefix.test(correctionText(text)) ||
      /\bBEN-\d/i.test(mask(text)))
  );
}
export function benefitLifecycleSelectedAction(
  text: string,
): BenefitLifecycleOperation | null {
  if (!/^my answers:/i.test(text)) return null;
  for (const part of text.split(/;\s*\d+\)\s*/)) {
    const arrow = part.indexOf(" → ");
    if (
      arrow >= 0 &&
      /what should i do|which (?:single )?action/i.test(part.slice(0, arrow))
    ) {
      const value = part.slice(arrow + 3);
      return (
        ops.find(
          (op) =>
            normalizeStrictName(actionNames[op]) === normalizeStrictName(value),
        ) ?? null
      );
    }
  }
  return null;
}
export async function benefitLifecycleWithdrawalForContext(
  c: CiProjectAccessContext,
  text: string,
) {
  if (!benefitLifecycleWithdrawn(text)) return false;
  for (const clause of text
    .split(
      /[.!?;\n]+\s*|(?:,\s*|\s+(?:and|but)\s+)(?=(?:actually|no\b|cancel\b|withdraw\b|scratch\b|never mind\b|forget\b|don't bother\b|stop\b|leave it\b))/i,
    )
    .slice(0, -1)) {
    if (await benefitLifecycleRoutingIntent(c, clause)) return true;
  }
  return false;
}
export function benefitLifecycleCancelledSince(detail: unknown, turn: string) {
  const messages = (
    detail as { messages?: { id: string; role: string; content: string }[] }
  )?.messages;
  if (!Array.isArray(messages)) return false;
  const index = messages.findIndex((m) => m.id === turn);
  return (
    index >= 0 &&
    messages
      .slice(index + 1)
      .some((m) => m.role === "user" && benefitLifecycleWithdrawn(m.content))
  );
}
export async function benefitLifecycleReplacementSince(
  detail: unknown,
  turn: string,
  c: CiProjectAccessContext,
) {
  const messages = (
    detail as { messages?: { id: string; role: string; content: string }[] }
  )?.messages;
  if (!Array.isArray(messages)) return false;
  const index = messages.findIndex((m) => m.id === turn);
  if (index < 0) return false;
  for (const m of messages.slice(index + 1)) {
    if (m.role !== "user") continue;
    if (benefitLifecycleWithdrawn(m.content)) return true;
    const op = await benefitLifecycleRoutingIntent(c, m.content);
    if (
      op === "cancel" ||
      op === "withdraw" ||
      (op && benefitLifecycleNamedAction(m.content))
    )
      return true;
  }
  return false;
}
function correctionSlot(value: string, catalogue: Catalogue) {
  // Preserve literal titles, including those starting with correction wording.
  if (resolve(value, null, catalogue, true)) return value;
  const candidate = correctionText(value).replace(correctionPrefix, "");
  if (
    resolve(candidate, null, catalogue, true) ||
    namedBenefit(candidate, catalogue)
  )
    return candidate;
  const withoutCourtesy =
    benefitRequestCandidates(candidate).at(-1) ?? candidate;
  return withoutCourtesy.replace(/[, ]+instead$/i, "");
}
function userRequest(
  catalogue: Catalogue,
  texts: readonly string[],
  allowCourtesyCancellation: boolean,
): Request | null {
  let pending: Request | null = null;
  for (const text of texts) {
    const literalCancellation =
      allowCourtesyCancellation &&
      text === texts.at(-1) &&
      uniqueCourtesyCancellation(text, catalogue);
    if (literalCancellation) {
      pending = {
        operation: "cancel",
        target: courtesyCancellationTitle(text)!,
      };
      continue;
    }
    if (text.includes("\n\n[Attached:") || benefitLifecycleWithdrawn(text)) {
      pending = null;
      continue;
    }
    if (ciProjectBenefitReadIntent(text)) continue;
    if (/^my answers:/i.test(text)) {
      // The pending request may have been established in an earlier iteration.
      const current = pending as Request | null;
      if (!current) continue;
      const action = benefitLifecycleSelectedAction(text);
      if (action) {
        pending = { ...current, operation: action, multiple: false };
        continue;
      }
      for (const answer of cardAnswerValues(text))
        pending = {
          ...current,
          target: correctionSlot(answer, catalogue),
          literal: false,
        };
      continue;
    }
    const request = parse(text, catalogue);
    if (
      request &&
      (explicit(text, request) ||
        (!closing(request.operation) && pending) ||
        resolve(request.target, null, catalogue) ||
        resolve(request.reasonTarget, null, catalogue) ||
        (request.target && namedBenefit(request.target, catalogue)))
    ) {
      pending = request;
      continue;
    }
    if (!pending) continue;
    if (benefitLifecycleOutOfScope(text)) {
      pending = null;
      continue;
    }
    if (benefitLifecycleCorrection(text)) {
      const slot = correctionSlot(text, catalogue);
      const correction = correctionText(text);
      if (
        /^(?:the\s+)?benefit page[.!?;]*$/i.test(slot) &&
        !namedBenefit(slot, catalogue)
      )
        continue;
      // "Use gloves when handling the seal" is an unrelated instruction,
      // not a reference. Never ignore a correction naming a Benefit or a
      // longer phrase that contains a real Benefit name, though.
      const named = normalizeStrictName(slot) ?? "";
      const containsReference =
        /\bBEN-\d/i.test(mask(slot)) ||
        catalogue.some((entry) =>
          [entry.name, ...entry.aliases].some((value) => {
            const key = normalizeStrictName(value);
            return !!key && (named === key || named.startsWith(key + " "));
          }),
        );
      if (
        !/^use\s+/i.test(correction) ||
        correction !== text.trim() ||
        /\binstead[.!?]?$/i.test(correction) ||
        containsReference ||
        !/\s+(?:when|while)\s+\w+ing\b/i.test(correction)
      )
        pending = { ...pending, target: slot, literal: true };
      continue;
    }
    if (resolve(text, null, catalogue, true) || namedBenefit(text, catalogue)) {
      pending = { ...pending, target: text, literal: true };
      continue;
    }
    if (
      /^(?:submit|start|begin|mark|set|approve|cancel|withdraw|hold|resume|complete|finish|create|add|assign|record|don't|do not|never|if|when|unless|suppose|imagine)\b/i.test(
        stripLifecycleRequestOpening(text),
      )
    )
      pending = null;
  }
  return pending;
}

async function scope(c: CiProjectAccessContext) {
  const read = await readProjectBenefitScope(c, "benefit");
  const entitlement = await assertPlanModuleWrite("benefits");
  requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  return read;
}
async function permitted(
  c: Context,
  b: Benefit,
  units: string[],
  operation: BenefitLifecycleOperation | null = opFor(c),
) {
  requireValid(
    b.organisation_id === c.organisationId &&
      b.site_unit_id &&
      units.includes(b.site_unit_id) &&
      units.includes(b.organisational_unit_id),
    stale,
  );
  requireValid(
    ((operation === null || ownerAllowed(operation)) &&
      b.owner_membership_id === c.membershipId) ||
      (await mayManageBenefitInUnit(b.organisational_unit_id)),
    denied,
  );
}
type State = {
  benefit: Benefit;
  history: History[];
  version: Version | null;
  periods: Period[];
  activeAssignments?: string[];
};
async function data(c: Context, b: Benefit): Promise<State> {
  const history = await rows(c, "benefit_status_history", { benefit_id: b.id });
  let version: Version | null = null,
    periods: Period[] = [];
  if (
    (opFor(c) === "submit_forecast" || opFor(c) === "return_to_draft") &&
    b.current_forecast_version_id
  ) {
    const all = await rows(c, "benefit_forecast_versions", {
      benefit_id: b.id,
      id: b.current_forecast_version_id,
    });
    requireValid(all.length === 1, stale);
    version = all[0]!;
    if (opFor(c) === "submit_forecast")
      periods = await rows(c, "benefit_forecast_periods", {
        forecast_version_id: version.id,
      });
  }
  const activeAssignments = closing(opFor(c))
    ? (
        await rows(c, "benefit_validation_assignments", {
          benefit_id: b.id,
          status: "active",
        })
      )
        .map((a) => a.id)
        .sort()
    : undefined;
  return {
    benefit: b,
    history,
    version,
    periods,
    ...(activeAssignments ? { activeAssignments } : {}),
  };
}
function gate(x: State, op: BenefitLifecycleOperation) {
  const b = x.benefit;
  if (op === "return_to_draft") {
    requireValid(
      b.status === "submitted",
      b.status === "draft"
        ? "The Benefit is already draft."
        : "Only a Submitted Benefit can be returned to draft.",
    );
  } else if (op === "withdraw") {
    requireValid(
      ["draft", "submitted"].includes(b.status),
      b.status === "withdrawn"
        ? "The Benefit is already withdrawn."
        : "Only a Draft or Submitted Benefit can be withdrawn. An Approved or Realising Benefit can be cancelled instead if permitted.",
    );
  } else if (op === "cancel") {
    requireValid(
      ["draft", "submitted", "approved", "rejected", "realising"].includes(
        b.status,
      ),
      b.status === "realised"
        ? "A Realised Benefit cannot be cancelled."
        : "The Benefit is already " + benefitStatusLabel(b.status) + ".",
    );
  } else if (op === "submit_forecast") {
    requireValid(
      b.status === "draft",
      "A forecast can only be submitted while the Benefit is Draft.",
    );
    requireValid(x.version, "Add a forecast on the Benefit page first.");
    requireValid(
      x.version.lifecycle === "draft",
      "This forecast is " + forecastLifecycleLabel(x.version.lifecycle) + ".",
    );
    if (b.benefit_class === "financial") {
      const total = x.version.forecast_total_amount;
      const sum = x.periods.reduce((s, p) => s + p.forecast_amount, 0);
      requireValid(
        total !== null &&
          Number.isFinite(total) &&
          Math.abs(sum - total) <= 0.0100000001,
        "Fix the financial forecast total and period totals on the Benefit page first.",
      );
    }
  } else if (op === "start_realisation") {
    requireValid(
      b.status === "approved",
      b.status === "realising"
        ? "Realisation has already started."
        : b.status === "realised"
          ? "The Benefit is already realised."
          : "The Benefit must be approved first.",
    );
  } else
    requireValid(
      b.status === "realising",
      b.status === "approved"
        ? "Start Benefit realisation first."
        : b.status === "realised"
          ? "The Benefit is already realised."
          : "This Benefit is " + benefitStatusLabel(b.status) + ".",
    );
}
function snapshot(x: State) {
  return {
    benefit: x.benefit,
    historyHash: hash(x.history),
    historyCount: x.history.length,
    version: x.version,
    periodsHash: hash(x.periods),
    ...(x.activeAssignments ? { activeAssignments: x.activeAssignments } : {}),
  };
}
export type BenefitLifecyclePlan = {
  operation: BenefitLifecycleOperation;
  siteId: string;
  benefitId: string;
  unitId: string;
  preparedAt: number;
  snapshotHash: string;
  original: ReturnType<typeof snapshot>;
};
export async function prepareWorkspaceBenefitLifecycle(
  c: Context & {
    userTexts: readonly string[];
    allowCourtesyCancellation?: boolean;
  },
) {
  try {
    const last = c.userTexts.at(-1) ?? "";
    const allowCourtesyCancellation =
      c.allowCourtesyCancellation ?? c.userTexts.length === 1;
    if (
      benefitLifecycleWithdrawn(last) &&
      !(allowCourtesyCancellation && courtesyCancellationTitle(last))
    )
      return fail("OK, I won't make that change.");
    if (benefitLifecycleOutOfScope(last))
      return fail(
        "Use the Benefit page for this change. Forecast approval is not available from chat.",
      );
    const { siteId, units } = await scope(c);
    const catalogue = await loadBenefitCatalogue(c, units);
    if (
      benefitLifecycleWithdrawn(last) &&
      (!uniqueCourtesyCancellation(last, catalogue) ||
        (await loadCiProjectCatalogue(c, units)).some(
          (entry) =>
            normalizeStrictName(entry.name) ===
            normalizeStrictName(courtesyCancellationTitle(last)!),
        ))
    )
      return fail("OK, I won't make that change.");
    const request = userRequest(
      catalogue,
      c.userTexts,
      allowCourtesyCancellation,
    );
    requireValid(request, "Make one explicit Benefit lifecycle request.");
    if (request.multiple)
      return question(
        "benefit_lifecycle_action",
        "Which single action should I prepare first?",
        ops.map((op) => ({ label: actionNames[op], value: actionNames[op] })),
      );
    if (request.conditional)
      return fail("Make an unconditional Benefit lifecycle request.");
    if (request.reason) return fail("Reasons are not recorded from chat yet.");
    const found = resolve(
      request.target,
      c.proposal.benefit_lifecycle.target,
      catalogue,
      request.literal,
    );
    if (
      !found &&
      request.reasonTarget &&
      resolve(request.reasonTarget, null, catalogue)
    )
      return fail("Reasons are not recorded from chat yet.");
    if (!found)
      return question(
        "benefit_reference",
        "Which Benefit? The Benefit name wasn't found exactly.",
        choices(catalogue),
      );
    await permitted(c, found.benefit, units, request.operation);
    const op = opFor(c);
    if (!request.operation) {
      // Action selection must reflect the actual record and forecast, even if
      // the model selected a different operation for its incomplete proposal.
      const v = found.benefit.current_forecast_version_id
        ? await rows(c, "benefit_forecast_versions", {
            id: found.benefit.current_forecast_version_id,
            benefit_id: found.benefit.id,
          })
        : [];
      const available: BenefitLifecycleOperation[] = [];
      const manage = await mayManageBenefitInUnit(
        found.benefit.organisational_unit_id,
      );
      const owner = found.benefit.owner_membership_id === c.membershipId;
      if (
        manage &&
        found.status === "draft" &&
        v.length === 1 &&
        v[0]?.lifecycle === "draft"
      )
        available.push("submit_forecast");
      if (manage && found.status === "approved")
        available.push("start_realisation");
      if (manage && found.status === "realising")
        available.push("mark_realised");
      if ((manage || owner) && found.status === "submitted")
        available.push("return_to_draft");
      if ((manage || owner) && ["draft", "submitted"].includes(found.status))
        available.push("withdraw");
      if (
        manage &&
        ["draft", "submitted", "approved", "rejected", "realising"].includes(
          found.status,
        )
      )
        available.push("cancel");
      if (!available.length)
        return fail(
          "No Benefit lifecycle action is available in chat for this status.",
        );
      return question(
        "benefit_lifecycle_action",
        "What should I do with " + label(found.benefit) + "?",
        available.map((a) => ({
          label: actionNames[a],
          value: actionNames[a],
        })),
      );
    }
    requireValid(
      request.operation === op &&
        (!c.proposal.benefit_lifecycle.action ||
          c.proposal.benefit_lifecycle.action === op),
      "Choose the requested Benefit lifecycle action.",
    );
    const x = await data(c, found.benefit);
    gate(x, op);
    const changes: {
      label: string;
      value: string;
      before?: string;
      after?: string;
    }[] = [
      { label: "Benefit", value: label(x.benefit) },
      {
        label: op === "submit_forecast" ? "Forecast lifecycle" : "Status",
        value: "Changed",
        before:
          op === "submit_forecast"
            ? "Draft"
            : benefitStatusLabel(x.benefit.status),
        after:
          op === "submit_forecast"
            ? "Submitted"
            : op === "start_realisation"
              ? "Realising"
              : op === "return_to_draft"
                ? "Draft"
                : op === "withdraw"
                  ? "Withdrawn"
                  : op === "cancel"
                    ? "Cancelled"
                    : "Realised",
      },
    ];
    if (x.version && op === "submit_forecast") {
      const v = x.version;
      changes.push(
        { label: "Forecast version", value: String(v.version_number) },
        {
          label: "Pattern",
          value: visible(realisationPatternLabel(v.realisation_pattern)),
        },
        {
          label: "Dates",
          value: visible(v.forecast_start_date + " – " + v.forecast_end_date),
        },
        {
          label: x.benefit.benefit_class === "financial" ? "Total" : "Target",
          value:
            x.benefit.benefit_class === "financial"
              ? visible(
                  currencyAmount(
                    v.forecast_total_amount,
                    x.benefit.reporting_currency_snapshot,
                  ),
                )
              : visible(
                  String(v.target_measure_value ?? "Not set") +
                    " " +
                    (v.target_measure_unit ?? ""),
                ),
        },
        {
          label: "Periods",
          value: x.periods.length
            ? [...x.periods]
                .sort((a, b) => a.display_order - b.display_order)
                .map((p) =>
                  visible(
                    p.period_start +
                      " – " +
                      p.period_end +
                      " · " +
                      currencyAmount(
                        p.forecast_amount,
                        x.benefit.reporting_currency_snapshot,
                      ),
                  ),
                )
                .join("\n")
            : "None",
        },
      );
    }
    const original = snapshot(x);
    const plan: BenefitLifecyclePlan = {
      operation: op,
      siteId,
      benefitId: x.benefit.id,
      unitId: x.benefit.organisational_unit_id,
      preparedAt: Date.now(),
      snapshotHash: hash(original),
      original,
    };
    requireValid(
      Buffer.byteLength(JSON.stringify(plan)) <= 36000,
      "This Benefit is too large to approve in chat. Open the Benefit page.",
    );
    return {
      ok: true as const,
      benefitLifecyclePlan: plan,
      preview: {
        title: actionNames[op],
        target: "Benefits",
        changes,
        ...(op === "mark_realised"
          ? {
              note: "Marking a Benefit realised is final. It cannot be undone from chat or on the Benefit page.",
            }
          : op === "return_to_draft"
            ? {
                note: "Active validation assignments are closed, and a submitted forecast returns to draft.",
              }
            : op === "withdraw"
              ? {
                  note: "Withdrawing a Benefit is final. It cannot be undone from chat or on the Benefit page.",
                }
              : op === "cancel"
                ? {
                    note: "Cancelling a Benefit is final. It cannot be undone from chat or on the Benefit page.",
                  }
                : op === "submit_forecast"
                  ? {
                      note: "The forecast version records submission time, not the submitter. A receipt cannot prove who submitted it.",
                    }
                  : {}),
      },
    };
  } catch (e) {
    return exception(e);
  }
}
async function reread(c: Context, p: BenefitLifecyclePlan) {
  requireValid(p.operation === opFor(c), stale);
  const { siteId, units } = await scope(c);
  requireValid(siteId === p.siteId, stale);
  const list = await rows(c, "improvement_benefits", {
    id: p.benefitId,
    site_unit_id: units,
    organisational_unit_id: units,
  });
  requireValid(
    list.length === 1 && list[0]!.organisational_unit_id === p.unitId,
    stale,
  );
  await permitted(c, list[0]!, units);
  return data(c, list[0]!);
}
function recovered(c: Context, p: BenefitLifecyclePlan, x: State) {
  const { original: o } = p;
  const status =
    p.operation === "submit_forecast"
      ? "draft"
      : p.operation === "start_realisation"
        ? "realising"
        : p.operation === "return_to_draft"
          ? "draft"
          : p.operation === "withdraw"
            ? "withdrawn"
            : p.operation === "cancel"
              ? "cancelled"
              : "realised";
  requireValid(
    x.benefit.status === status &&
      Date.parse(x.benefit.updated_at) >= p.preparedAt &&
      x.benefit.updated_at !== o.benefit.updated_at,
    uncertain,
  );
  requireValid(
    hash(x.benefit) ===
      hash({ ...o.benefit, status, updated_at: x.benefit.updated_at }),
    uncertain,
  );
  if (p.operation === "submit_forecast") {
    requireValid(
      o.version &&
        x.version &&
        x.benefit.current_forecast_version_id === o.version.id &&
        x.version.id === o.version.id &&
        x.version.lifecycle === "submitted" &&
        x.version.submitted_at &&
        Date.parse(x.version.submitted_at) >= p.preparedAt &&
        hash(x.version) ===
          hash({
            ...o.version,
            lifecycle: "submitted",
            submitted_at: x.version.submitted_at,
          }) &&
        hash(x.periods) === o.periodsHash &&
        hash(x.history) === o.historyHash,
      uncertain,
    );
  } else {
    if (closing(p.operation)) {
      requireValid(
        o.activeAssignments &&
          x.activeAssignments &&
          hash(x.activeAssignments) ===
            hash(o.benefit.status === "submitted" ? [] : o.activeAssignments),
        uncertain,
      );
      if (p.operation === "return_to_draft")
        requireValid(
          hash(x.version) ===
            hash(
              o.version?.lifecycle === "submitted"
                ? { ...o.version, lifecycle: "draft", submitted_at: null }
                : o.version,
            ),
          uncertain,
        );
    }
    const fresh = x.history.filter(
      (h) =>
        h.from_status === o.benefit.status &&
        h.to_status === status &&
        h.changed_by_membership_id === c.membershipId &&
        h.reason === null &&
        Date.parse(h.changed_at) >= p.preparedAt &&
        hash(x.history.filter((q) => q.id !== h.id)) === o.historyHash,
    );
    requireValid(
      x.history.length === o.historyCount + 1 &&
        fresh.length === 1 &&
        x.history.every(
          (h) =>
            h.id === fresh[0]!.id ||
            Date.parse(h.changed_at) < Date.parse(fresh[0]!.changed_at),
        ),
      uncertain,
    );
  }
}
function result(p: BenefitLifecyclePlan, x: State) {
  return {
    ok: true as const,
    id: p.benefitId,
    label: label(x.benefit),
    href: root + "/" + p.benefitId,
    ...(p.operation === "submit_forecast"
      ? {
          warning:
            "Forecast submission time is recorded, but the receipt cannot prove who submitted it.",
        }
      : {}),
  };
}
export async function validateBenefitLifecycleReceipt(
  c: Context,
  p: BenefitLifecyclePlan,
  id: string,
) {
  try {
    requireValid(id === p.benefitId, stale);
    const x = await reread(c, p);
    recovered(c, p, x);
    return result(p, x);
  } catch (e) {
    return exception(e);
  }
}
const attempts = new Map<string, { expires: number; invalid: boolean }>();
const locks = new Set<string>();
function errorMessage(e: unknown) {
  const code = (e as { code?: string })?.code;
  return code === "42501"
    ? denied
    : code === "P0002"
      ? "The Benefit or forecast was not found."
      : code === "55000"
        ? stale
        : code === "22023"
          ? "Fix the forecast total and period totals on the Benefit page first."
          : uncertain;
}
export async function applyWorkspaceBenefitLifecycle(
  c: Context,
  p: BenefitLifecyclePlan,
  token: string,
) {
  const lock = c.organisationId + ":" + p.benefitId;
  if (locks.has(lock)) return fail("This Benefit is being saved.");
  locks.add(lock);
  try {
    for (const [key, a] of attempts)
      if (a.expires < Date.now()) attempts.delete(key);
    const key = hash(token),
      prior = attempts.get(key);
    let x = await reread(c, p);
    if (prior) {
      requireValid(!prior.invalid, uncertain);
      recovered(c, p, x);
      return { ...result(p, x), alreadyCreated: true as const };
    }
    requireValid(hash(snapshot(x)) === p.snapshotHash, stale);
    gate(x, p.operation);
    const attempt = { expires: Date.now() + 31 * 60000, invalid: false };
    attempts.set(key, attempt);
    let error: unknown;
    try {
      const response =
        p.operation === "submit_forecast"
          ? await c.supabase.rpc("submit_benefit_forecast", {
              target_forecast_version_id: p.original.version!.id,
            })
          : p.operation === "start_realisation"
            ? await c.supabase.rpc("start_benefit_realisation", {
                target_benefit_id: p.benefitId,
              })
            : p.operation === "return_to_draft"
              ? await c.supabase.rpc("return_benefit_to_draft", {
                  target_benefit_id: p.benefitId,
                })
              : p.operation === "withdraw"
                ? await c.supabase.rpc("withdraw_benefit", {
                    target_benefit_id: p.benefitId,
                  })
                : p.operation === "cancel"
                  ? await c.supabase.rpc("cancel_benefit", {
                      target_benefit_id: p.benefitId,
                    })
                  : await c.supabase.rpc("mark_benefit_realised", {
                      target_benefit_id: p.benefitId,
                    });
      error = response.error;
      if (
        response.error &&
        [
          "42501",
          "P0002",
          "55000",
          "22023",
          "23503",
          "23505",
          "23514",
        ].includes(response.error.code)
      ) {
        attempt.invalid = true;
        return fail(errorMessage(response.error));
      }
      if (!response.error && response.data !== true) {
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
