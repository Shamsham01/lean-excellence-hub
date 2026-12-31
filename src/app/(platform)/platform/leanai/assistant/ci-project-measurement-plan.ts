import "server-only";
import type { Database } from "@/platform/supabase/database.types";
import type {
  WorkspaceProjectMeasurementProposal,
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
  question,
  choices,
} from "./ci-project-benefit-plan";
import { requireValid, ScheduleRefusal } from "./schedule-create-plan";
import {
  lifecycleRequestCandidates,
  LIFECYCLE_REQUEST_ENDINGS,
  resolveRequestName,
  stripLifecycleRequestOpening,
  cardAnswerValues,
  normalizeStrictName,
  normalizeLiteralName,
  strictNameOptions,
  requestPolitenessCandidates,
} from "./strict-name-match";
import { ciProjectMetricWithdrawalRequest } from "./ci-project-metric-plan";
import {
  type CiProjectMeasurementPlan,
  measurementSnapshot,
  canonicalDecimal,
} from "./ci-project-measurement-apply";

export {
  type CiProjectMeasurementPlan,
  applyWorkspaceCiProjectMeasurement,
  validateCiProjectMeasurementReceipt,
} from "./ci-project-measurement-apply";
type Context = CiProjectAccessContext & {
  proposal: WorkspaceProjectMeasurementProposal;
  pendingApproval?: boolean;
};
type Catalogue = Awaited<ReturnType<typeof loadCiProjectCatalogue>>;
type Metric = Database["public"]["Tables"]["ci_project_metrics"]["Row"];
type Request = {
  target?: string | undefined;
  measure?: string | undefined;
  value?: string | undefined;
  date?: string;
  refused?: boolean;
  notes?: boolean;
  multiple?: boolean;
  ambiguous?: boolean;
};
const statuses = ["active", "on_hold", "completed"];
const unavailable =
  "Measurements can be recorded only on an Active, On hold or Completed CI Project.";
const numberPrompt = "Enter the measured value as a number, such as 7 or 4.5.";
const datePrompt = "Enter a date such as 2026-12-30, not in the future.";
const unsupportedNote =
  "Notes on measurements are added on the CI Project page.";
const fail = (message: string) => ({ ok: false as const, message });
const decimal = /^-?\d+(?:\.\d+)?$/;
const blocked =
  /\b(?:don't|do not|shouldn't|should not|never|unless|if|when|suppose|imagine)\b/i;
const measurePrefix =
  /^(?:the\s+)?(?:success\s+measure|measure|metric|kpi)\s+/i;
const projectAlternate = (slot: string) =>
  slot
    .replace(/^(?:the\s+)?(?:ci\s+)?project\s+/i, "")
    .replace(/^the\s+(.+)\s+project$/is, "$1");
const variants = (t: string) => [
  t.trim(),
  ...lifecycleRequestCandidates(t.trim()),
];
const resolveProject = (
  t: string | undefined,
  p: string | null,
  catalogue: Catalogue,
) =>
  t &&
  [t, ...lifecycleRequestCandidates(t)].some((candidate) =>
    /^(?:BEN-|P?PS-)\d[\d-]*$/i.test(
      normalizeStrictName(projectAlternate(candidate)),
    ),
  )
    ? null
    : resolveRequestName(
        t,
        p,
        catalogue,
        t ? projectAlternate(t) : undefined,
        lifecycleRequestCandidates,
      );
function measureCatalogue(metrics: Metric[]) {
  const entries = metrics.map((metric) => ({
    id: metric.id,
    name: metric.display_name,
    metric,
    disambiguator: [
      metric.archived_at === null ? "Active" : "Archived",
      metric.unit_label,
      metric.created_at ?? metric.updated_at,
    ]
      .filter(Boolean)
      .join(" · "),
  }));
  // A stable option number keeps even otherwise identical active rows
  // distinguishable without exposing database identifiers.
  const groups = new Map<string, typeof entries>();
  for (const entry of entries) {
    const groupKey = JSON.stringify([
      normalizeStrictName(entry.name),
      entry.disambiguator,
    ]);
    const group = groups.get(groupKey) ?? [];
    group.push(entry);
    groups.set(groupKey, group);
  }
  for (const group of groups.values()) {
    if (group.length > 1) {
      group.sort((a, b) => a.id.localeCompare(b.id));
      group.forEach((entry, index) => {
        entry.disambiguator =
          "Option " + (index + 1) + " · " + entry.disambiguator;
      });
    }
  }
  return entries;
}
function measureMatches(t: string | undefined, metrics: Metric[]) {
  if (!t || !normalizeStrictName(t)) return [];
  const catalogue = measureCatalogue(metrics);
  const labels = new Map(
    strictNameOptions(catalogue).map((entry) => [entry.id, entry.label]),
  );
  function matches(slot: string) {
    // Match the whole slot against the whole catalogue before considering
    // archived status. This protects longer literal archived names from
    // being shortened to a different active name via courtesy removal.
    for (const candidate of [slot, ...lifecycleRequestCandidates(slot)]) {
      for (const normalize of [normalizeLiteralName, normalizeStrictName]) {
        const key = normalize(candidate);
        if (!key) continue;
        const found = catalogue.filter((entry) =>
          [entry.name, labels.get(entry.id) ?? ""].some(
            (name) => normalize(name) === key,
          ),
        );
        if (found.length) return found;
      }
    }
    return [];
  }
  const exact = matches(t);
  return exact.length ? exact : matches(t.replace(measurePrefix, ""));
}
function resolveMeasure(
  t: string | undefined,
  proposed: string | null,
  metrics: Metric[],
) {
  const found = measureMatches(t, metrics);
  const active = found.filter((entry) => entry.metric.archived_at === null);
  const preferred = active.length ? active : found;
  if (preferred.length !== 1) return null;
  const entry = preferred[0]!;
  const proposedMatches = proposed ? measureMatches(proposed, metrics) : [];
  return !proposed || proposedMatches.some((match) => match.id === entry.id)
    ? entry
    : null;
}
function ambiguousLiteral(
  slot: string | undefined,
  entries: readonly { name: string; aliases?: string[] }[],
  alternate?: string,
) {
  if (!slot) return false;
  const keys = [
    slot,
    ...lifecycleRequestCandidates(slot),
    ...(alternate ? [alternate] : []),
  ];
  return keys.some(
    (key) =>
      entries.filter((entry) =>
        [entry.name, ...(entry.aliases ?? [])].some(
          (n) => normalizeStrictName(n) === normalizeStrictName(key),
        ),
      ).length > 1,
  );
}
function mask(text: string) {
  return text.replace(
    /"[^"]*"|“[^”]*”|‘[^’]*’|(?<![\p{L}\p{N}])'(?:[^']|'(?=[\p{L}\p{N}]))*'(?![\p{L}\p{N}])/gu,
    (q) => "�".repeat(q.length),
  );
}
function split(text: string, re: RegExp) {
  return [...mask(text).matchAll(re)].map(
    (m) =>
      [
        text.slice(0, m.index).trim(),
        text.slice(m.index + m[0].length).trim(),
      ] as const,
  );
}
function numeric(t: string) {
  // An incomplete decimal is not the same as a whole number.
  if (/^-?\d+\.(?:\s*[?!])*$/.test(t.trim())) return t.trim();
  return variants(t).find((x) => decimal.test(x)) ?? t.trim();
}
function dateValue(t: string) {
  for (const v of variants(t)) {
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    const uk = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v);
    const day = iso
      ? iso[1] + "-" + iso[2] + "-" + iso[3]
      : uk
        ? uk[3] + "-" + uk[2] + "-" + uk[1]
        : null;
    if (
      !day ||
      day < "2000-01-01" ||
      day > new Date().toISOString().slice(0, 10)
    )
      continue;
    const at = new Date(day + "T12:00:00.000Z");
    if (Number.isFinite(at.valueOf()) && at.toISOString().slice(0, 10) === day)
      return at.toISOString();
  }
  return null;
}
const correctionMarker = /^(?:(?:no|actually|sorry|rather|instead)[,:\s]+)+/i;
function correction(
  text: string,
): { field: string; slot: string; fullSlot?: string } | null {
  const body = stripLifecycleRequestOpening(
    stripLifecycleRequestOpening(text).replace(correctionMarker, ""),
  );
  const field =
    /^(?:change|set|update|make)\s+(?:the\s+)?(?:new\s+)?(measure|metric|kpi|value|date|project)\s+to\s+(.+)$/is.exec(
      body,
    );
  if (field)
    return {
      field: /^(?:metric|kpi)$/i.test(field[1]!)
        ? "measure"
        : field[1]!.toLowerCase(),
      slot: field[2]!,
    };
  const paired =
    /^(?:use|(?:make|change) it(?: to)?|switch(?: to)?|change to|i mean(?:t)?|choose|select)\s+(.+)$/is.exec(
      body,
    );
  if (paired) {
    const t = paired[1]!;
    const instead = variants(t).find((v) => /[,\s]+instead[.!?]?$/i.test(v));
    return {
      field: "project",
      fullSlot: t,
      slot: (instead ?? t).replace(/[,\s]+instead[.!?]?$/i, "").trim(),
    };
  }
  return null;
}
function measurementFollowup(
  text: string,
):
  | { kind: "note" }
  | { kind: "date" | "value"; slot: string }
  | { kind: "correction" }
  | null {
  const answers = cardAnswerValues(text);
  const content = answers.length === 1 ? answers[0]! : text;
  const change = correction(content);
  if (change?.field === "date" || change?.field === "value")
    return { kind: change.field, slot: change.slot };
  if (change) return { kind: "correction" };
  const body = stripLifecycleRequestOpening(content);
  if (
    /^(?:(?:add|include|record|save|set|change|update)\s+(?:a\s+|the\s+)?)?notes?\b/i.test(
      body,
    )
  )
    return { kind: "note" };
  const date = /^(?:dated|date)(?:\s*[:=]\s*|\s+)(.*)$/is.exec(body);
  if (date) return { kind: "date", slot: date[1]! };
  const onDate = /^on\s+(.+)$/is.exec(body);
  if (
    onDate &&
    /^(?:\d|today\b|tomorrow\b|yesterday\b|(?:next|last|this)\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|(?:mon|tues|wednes|thurs|fri|satur|sun)day\b)/i.test(
      onDate[1]!,
    )
  )
    return { kind: "date", slot: onDate[1]! };
  if (/^\d{1,4}[-/]\d{1,2}[-/]\d{1,4}/.test(body))
    return { kind: "date", slot: body };
  const value =
    /^(?:measured\s+)?value(?:\s*[:=]\s*|\s+)(?:to\s+)?(.*)$/is.exec(body);
  if (value) return { kind: "value", slot: value[1]! };
  if (
    (/^[+-]?(?:\d|\.\d)/.test(body) && !/^5s\b/i.test(body)) ||
    variants(body).some((variant) =>
      /^(?:zero|one|two|three|four|five|six|seven|eight|nine|ten)$/i.test(
        variant,
      ),
    ) ||
    (answers.length === 1 &&
      /What value|Enter the measured value/i.test(text.split(" → ")[0]!))
  )
    return { kind: "value", slot: body };
  return null;
}

export function ciProjectMeasurementFollowup(text: string) {
  return measurementFollowup(text)?.kind ?? null;
}

export function ciProjectMeasurementCorrection(text: string) {
  return !!correction(text) || /^PROJ-\d[\d-]*[.!?]?$/i.test(text.trim());
}
export function ciProjectMeasurementWithdrawalRequest(text: string): boolean {
  if (ciProjectMetricWithdrawalRequest(text)) return true;
  const answers = cardAnswerValues(text);
  if (answers.length)
    return answers.some(ciProjectMeasurementWithdrawalRequest);
  const masked = mask(text);
  return [
    masked,
    ...split(masked, /[.!?;\n]+|,\s*|\s+(?:and|but)\s+/gi).map((x) => x[1]),
  ].some((clause) =>
    [
      clause,
      ...requestPolitenessCandidates(clause),
      ...lifecycleRequestCandidates(clause),
    ].some((candidate) =>
      /^(?:(?:actually|no)[,\s]+)*(?:not now|hold off|cancel (?:the|this) request|withdraw (?:that|the request))$/i.test(
        stripLifecycleRequestOpening(candidate)
          .trim()
          .replace(/[.!?;]+$/, ""),
      ),
    ),
  );
}
export function ciProjectMeasurementCancelledSince(
  detail: unknown,
  turn: string,
) {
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
        (m) => m.role === "user" && measurementApprovalReplacedBy(m.content),
      )
  );
}
function measurementApprovalReplacedBy(text: string) {
  if (ciProjectMeasurementWithdrawalRequest(text)) return true;
  const followup = measurementFollowup(text);
  // Unsupported notes and invalid date/value changes must keep the original
  // signed card usable. A valid replacement invalidates its old signature.
  if (followup?.kind === "note") return false;
  if (followup?.kind === "date") return dateValue(followup.slot) !== null;
  if (followup?.kind === "value") return decimal.test(numeric(followup.slot));
  return (
    ciProjectMeasurementIntent(text) ||
    ciProjectMeasurementCorrection(text) ||
    /^my answers:/i.test(text)
  );
}
function command(text: string) {
  return stripLifecycleRequestOpening(text);
}
export function ciProjectMeasurementIntent(text: string) {
  const t = command(text);
  if (
    /^(?:show|tell me|what|how|why|when|is|are|has|have|did|can we see)\b/i.test(
      t,
    )
  )
    return false;
  return (
    /^(?:record\s+(?:(?:an?|the|several|multiple|two|three)\s+)?(?:measurements?|readings?|values?)\b|record\s+.+\s+(?:on|for)\s+.+\s+as(?:\s|$)|.+\s+on\s+.+\s+measured(?:\s|$))/is.test(
      t,
    ) ||
    (/\brecord\b.*\b(?:measurement|reading|value)\b/i.test(t) &&
      blocked.test(t))
  );
}
export async function ciProjectMeasurementRoutingIntent(
  _c: CiProjectAccessContext,
  text: string,
) {
  if (!ciProjectMeasurementIntent(text)) return false;
  return (
    !/\b(?:BEN-\d[\d-]*|P?PS-\d[\d-]*|benefit|problem solving case|5s audit|gemba walk|maturity assessment|action)\b/i.test(
      mask(text),
    ) || /\b(?:PROJ-\d[\d-]*|CI Project)\b/i.test(mask(text))
  );
}

function requestCandidates(text: string): Request[] {
  const t = command(text);
  if (!ciProjectMeasurementIntent(text)) return [];
  if (
    /^(?:record\s+(?:two|three|several|multiple|\d+)\s+measurements?\b)|(?:\band\s+|;\s*)(?:record\b|another\s+(?:measurement|reading|value)\b)/i.test(
      mask(t),
    )
  )
    return [{ multiple: true }];
  const head =
    /^record\s+(?:(?:an?|the)\s+)?(?:measurement|reading|value)\b\s*(?:of\s+)?/i.exec(
      t,
    );
  const list: Request[] = [];
  if (head) {
    const rest = t.slice(head[0].length);
    const bare = rest.trim().replace(/^[\s,.!?;…—–-]+|[\s,.!?;…—–-]+$/g, "");
    if (
      !bare ||
      LIFECYCLE_REQUEST_ENDINGS.some(
        (ending) => normalizeStrictName(bare) === normalizeStrictName(ending),
      )
    )
      return [{}];
    for (const [value, remainder] of split(
      rest,
      /(?:^|\s+)(?:for|on|against)\s+/gi,
    )) {
      // Both project and measure slots may be missing.
      for (const [measure, target] of split(
        remainder,
        /(?:^|\s+)(?:on|for|in)\s+/gi,
      ))
        list.push({
          value: value || undefined,
          measure: measure || undefined,
          target: target || undefined,
        });
      list.push({ value: value || undefined, target: remainder });
      list.push({ value: value || undefined, measure: remainder });
    }
    if (!list.length) list.push({ value: rest });
  }
  const record = /^record\s+(.+)$/is.exec(t);
  if (record) {
    for (const [measure, rest] of split(record[1]!, /\s+(?:on|for)\s+/gi)) {
      for (const [target, value] of split(rest, /\s+as\s+/gi))
        list.push({ measure, target, value });
      if (!head && /\bas\s*$/i.test(rest))
        list.push({ measure, target: rest.replace(/\s+as\s*$/i, "") });
    }
  }
  for (const [measure, rest] of split(t, /\s+on\s+/gi))
    for (const [target, value] of split(rest, /\s+measured\s+/gi))
      list.push({ measure, target, value });
  if (!list.length) return [{ refused: true }];
  // Date suffixes are optional and labelled; full catalogue slots are tried first.
  const expanded: Request[] = [];
  for (const r of list) {
    expanded.push(r);
    for (const f of ["target", "value"] as const) {
      if (!r[f]) continue;
      for (const [slot, date] of split(r[f]!, /\s+(?:on|dated)\s+/gi))
        expanded.push({ ...r, [f]: slot, date });
    }
  }
  return expanded;
}
async function requestFrom(
  c: Context,
  texts: readonly string[],
  catalogue: Catalogue,
  units: string[],
  awaiting?: string | null,
) {
  const cache = new Map<string, Metric[]>();
  const metrics = async (project: Catalogue[number]) => {
    const old = cache.get(project.id);
    if (old) return old;
    await permitted(c, project.project, units);
    const found = await rows(c, "ci_project_metrics", {
      project_id: project.id,
    });
    cache.set(project.id, found);
    return found;
  };
  let r: Request | null = null;
  for (const [index, raw] of texts.entries()) {
    if (raw.includes("\n\n[Attached:")) {
      r = null;
      continue;
    }
    const answers = cardAnswerValues(raw);
    const text = answers.length === 1 ? answers[0]! : raw;
    if (ciProjectMeasurementWithdrawalRequest(raw)) {
      r = null;
      continue;
    }
    const directProject = resolveProject(text, null, catalogue);
    const pendingProject = r && resolveProject(r.target, null, catalogue);
    const directMetric =
      pendingProject &&
      resolveMeasure(text, null, await metrics(pendingProject));
    const followup = measurementFollowup(raw);
    const selectorCard =
      answers.length === 1 &&
      /Which CI Project|Which success measure/i.test(raw.split(" → ")[0]!);
    const existingMeasure =
      pendingProject && r
        ? resolveMeasure(r.measure, null, await metrics(pendingProject))
        : null;
    const explicitValueEdit =
      c.pendingApproval &&
      existingMeasure &&
      !selectorCard &&
      (followup?.kind === "date" || followup?.kind === "value");
    const change =
      (directProject || directMetric) && !explicitValueEdit
        ? null
        : correction(text);
    if (r && change) {
      if (change.field === "project") {
        r.target =
          change.fullSlot &&
          (resolveProject(change.fullSlot, null, catalogue) ||
            ambiguousLiteral(
              change.fullSlot,
              catalogue,
              projectAlternate(change.fullSlot),
            ))
            ? change.fullSlot
            : change.slot;
        delete r.ambiguous;
      } else if (change.field === "measure") r.measure = change.slot;
      else if (change.field === "value") {
        if (
          !c.pendingApproval ||
          index === texts.length - 1 ||
          decimal.test(numeric(change.slot))
        )
          r.value = change.slot;
      } else if (change.field === "date") {
        if (
          !c.pendingApproval ||
          index === texts.length - 1 ||
          dateValue(change.slot)
        )
          r.date = change.slot;
      }
      continue;
    }
    if (
      r &&
      pendingProject &&
      ((directMetric === null && !directProject) || explicitValueEdit)
    ) {
      if (followup?.kind === "note") {
        if (index === texts.length - 1) r.notes = true;
        continue;
      }
      if (
        existingMeasure &&
        (followup?.kind === "date" || followup?.kind === "value")
      ) {
        if (followup.kind === "date") {
          if (
            !c.pendingApproval ||
            index === texts.length - 1 ||
            dateValue(followup.slot)
          )
            r.date = followup.slot;
        } else if (
          !c.pendingApproval ||
          index === texts.length - 1 ||
          decimal.test(numeric(followup.slot))
        )
          r.value = followup.slot;
        continue;
      }
    }
    const candidates = requestCandidates(text);
    if (candidates.length) {
      const full: Request[] = [];
      let ambiguous = false;
      for (const item of candidates) {
        const field = item.target;
        const project = resolveProject(field, null, catalogue);
        if (
          !project &&
          ambiguousLiteral(
            field,
            catalogue,
            field ? projectAlternate(field) : undefined,
          )
        )
          ambiguous = true;
        if (project) {
          // Keep the longest literal project or metric slot; date handling is lower priority.
          full.push(item);
        }
      }
      const pairs = [] as { item: Request; p: string; m: string }[];
      for (const item of full) {
        const p = resolveProject(item.target, null, catalogue)!;
        const m = resolveMeasure(item.measure, null, await metrics(p));
        if (m) pairs.push({ item, p: p.id, m: m.id });
      }
      const valid = pairs.filter(
        (x) => x.item.value != null && decimal.test(numeric(x.item.value)),
      );
      const literal = valid.filter((x) => !x.item.date);
      const preferred = literal.length ? literal : valid.length ? valid : pairs;
      const distinct = new Set(preferred.map((x) => x.p + ":" + x.m));
      if (ambiguous || distinct.size > 1) r = { ambiguous: true };
      else if (preferred.length)
        r = preferred.sort(
          (a, b) =>
            (b.item.target?.length ?? 0) +
            (b.item.measure?.length ?? 0) -
            (a.item.target?.length ?? 0) -
            (a.item.measure?.length ?? 0),
        )[0]!.item;
      else if (full.length)
        r = full.sort(
          (a, b) => (b.target?.length ?? 0) - (a.target?.length ?? 0),
        )[0]!;
      else
        r =
          candidates.find((x) => x.measure && x.target) ??
          candidates.find((x) => x.measure) ??
          candidates[0]!;
      if (
        (r.value && /\b(?:note|notes|with note)\s*[: ]/i.test(r.value)) ||
        (r.date && /\b(?:note|notes|with note)\s*[: ]/i.test(r.date))
      )
        r.notes = true;
      if (
        r.target &&
        !resolveProject(r.target, null, catalogue) &&
        /\b(?:note|notes|with note)\s*[: ]/i.test(r.target)
      )
        r.notes = true;
      if (!r.target && blocked.test(command(text))) r.refused = true;
      continue;
    }
    if (!r) continue;
    const p = resolveProject(r.target, null, catalogue);
    const direct = resolveProject(text, null, catalogue);
    const currentMeasure = p
      ? resolveMeasure(r.measure, null, await metrics(p))
      : null;
    const card = answers.length === 1;
    const isTarget = card && /Which CI Project/i.test(raw.split(" → ")[0]!);
    const isMeasure =
      card && /Which success measure/i.test(raw.split(" → ")[0]!);
    const isValue =
      card && /What value|Enter the measured value/i.test(raw.split(" → ")[0]!);
    if (
      isTarget ||
      (!isValue && !isMeasure && (direct || /^PROJ-\d/i.test(text) || !p))
    ) {
      r.target = text;
      delete r.ambiguous;
      continue;
    }
    if (isMeasure || !currentMeasure) {
      r.measure = text;
      continue;
    }
    if (isValue || !r.value || !decimal.test(numeric(r.value))) {
      r.value = text;
      continue;
    }
    if (card || awaiting === "project_measurement_value") r.value = text;
  }
  return { request: r, metrics };
}
type PrepareResult =
  | { ok: false; message: string; questionCard?: WorkspaceQuestionCard }
  | {
      ok: true;
      ciProjectMeasurementPlan: CiProjectMeasurementPlan;
      preview: {
        title: string;
        target: string;
        changes: { label: string; value: string }[];
        note: string;
      };
    };
export async function prepareWorkspaceCiProjectMeasurement(
  c: Context & {
    userTexts: readonly string[];
    awaiting?: string | null;
    pendingApproval?: boolean;
  },
): Promise<PrepareResult> {
  try {
    const { site, unitIds } = await scope(c);
    const catalogue = await loadCiProjectCatalogue(c, unitIds);
    const { request: r, metrics } = await requestFrom(
      c,
      c.userTexts,
      catalogue,
      unitIds,
      c.awaiting,
    );
    if (!r)
      return fail(
        ciProjectMeasurementWithdrawalRequest(c.userTexts.at(-1) ?? "")
          ? "OK, I won't make that change."
          : "Make one explicit CI Project measurement request.",
      );
    if (r.multiple) return fail("Record only one measurement per request.");
    if (r.notes)
      return fail(
        unsupportedNote +
          (c.pendingApproval ? " The pending measurement has no note." : ""),
      );
    if (r.refused)
      return fail("Make an unconditional CI Project measurement request.");
    const p =
      !r.ambiguous &&
      resolveProject(
        r.target,
        c.proposal.project_measurement.target,
        catalogue,
      );
    if (!p) {
      if (r.target && blocked.test(variants(r.target).at(-1) ?? r.target))
        return fail("Make an unconditional CI Project measurement request.");
      return question(
        "project_measurement_target",
        "Which CI Project is the measurement for?",
        choices(catalogue),
      );
    }
    await permitted(c, p.project, unitIds);
    requireValid(statuses.includes(p.project.status), unavailable);
    const ms = await metrics(p);
    const m = resolveMeasure(
      r.measure,
      c.proposal.project_measurement.measure,
      ms,
    );
    if (!m) {
      const matches = measureMatches(r.measure, ms);
      if (
        !matches.length &&
        r.measure &&
        blocked.test(variants(r.measure).at(-1) ?? r.measure)
      )
        return fail("Make an unconditional CI Project measurement request.");
      const activeMatches = matches.filter(
        (entry) => entry.metric.archived_at === null,
      );
      if (matches.length && !activeMatches.length)
        return fail(
          "That success measure is archived, so measurements cannot be recorded on it.",
        );
      return question(
        "project_measurement_measure",
        "Which success measure on " + label(p.project) + "?",
        strictNameOptions(measureCatalogue(ms))
          .filter(
            (option) =>
              ms.some((m) => m.id === option.id && m.archived_at === null) &&
              (activeMatches.length <= 1 ||
                activeMatches.some((entry) => entry.id === option.id)),
          )
          .slice(0, 6)
          .map(({ label }) => ({ label, value: label })),
      );
    }
    requireValid(
      m.metric.archived_at === null,
      "That success measure is archived, so measurements cannot be recorded on it.",
    );
    const value = r.value ? numeric(r.value) : "";
    if (!decimal.test(value) && blocked.test(variants(value).at(-1) ?? value))
      return fail("Make an unconditional CI Project measurement request.");
    if (!decimal.test(value))
      return question(
        "project_measurement_value",
        r.value
          ? numberPrompt
          : "What value should I record for " +
              visible(m.metric.display_name) +
              " on " +
              label(p.project) +
              "?",
      );
    const date = r.date !== undefined ? dateValue(r.date) : null;
    if (r.date !== undefined && !date) return fail(datePrompt);
    const measurements = await rows(c, "ci_project_metric_measurements", {
      metric_id: m.id,
    });
    const preparedAt = Date.now();
    const plan: CiProjectMeasurementPlan = {
      operation: "record_measurement",
      projectId: p.id,
      metricId: m.id,
      unitId: p.project.unit_id,
      siteId: site.id,
      preparedAt,
      snapshotHash: measurementSnapshot(p.project, m.metric),
      status: p.project.status,
      value,
      measuredAt: date,
      measurementIds: measurements.map((x) => x.id).sort(),
    };
    requireValid(
      Buffer.byteLength(JSON.stringify(plan)) <= 36000,
      "This measurement is too large to approve in chat. Open the CI Project page.",
    );
    const show = (x: unknown) => (x == null ? "(not set)" : visible(String(x)));
    const measurementTime = date ? Date.parse(date) : preparedAt;
    const utcDay = (timestamp: string) =>
      new Date(timestamp).toISOString().slice(0, 10);
    const latest = measurements
      .filter((m) => Date.parse(m.measured_at) < measurementTime)
      .sort((a, b) => Date.parse(b.measured_at) - Date.parse(a.measured_at))[0];
    const day = date?.slice(0, 10) ?? new Date().toISOString().slice(0, 10);
    const duplicate = measurements.some(
      (x) =>
        utcDay(x.measured_at) === day &&
        canonicalDecimal(String(x.measured_value)) === canonicalDecimal(value),
    );
    return {
      ok: true,
      ciProjectMeasurementPlan: plan,
      preview: {
        title: "Record measurement",
        target: "CI Projects",
        changes: [
          { label: "CI Project", value: label(p.project) },
          { label: "Status", value: projectStatusLabel(p.project.status) },
          { label: "Success measure", value: visible(m.metric.display_name) },
          { label: "Unit", value: show(m.metric.unit_label) },
          {
            label: "Baseline → target",
            value:
              show(m.metric.baseline_value) +
              " → " +
              show(m.metric.target_value),
          },
          { label: "Measured value", value },
          { label: "Date", value: date ? day : "Now, when approved" },
          ...(latest
            ? [
                {
                  label: "Latest measurement",
                  value:
                    show(latest.measured_value) +
                    " · " +
                    utcDay(latest.measured_at),
                },
              ]
            : []),
        ],
        note:
          "A recorded measurement cannot be edited or removed afterwards." +
          (duplicate
            ? " A measurement with this value already exists for this date."
            : ""),
      },
    };
  } catch (e) {
    return fail(
      e instanceof ScheduleRefusal
        ? e.message
        : "I couldn't verify the measurement. Check the CI Project before trying again.",
    );
  }
}
