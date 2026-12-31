import "server-only";
import type { Database } from "@/platform/supabase/database.types";
import type { WorkspaceProjectCharterProposal } from "@/platform/ai/workspace-interactive";
import { projectStatusLabel } from "@/lib/projects/status";
import {
  type CiProjectAccessContext,
  scope,
  rows,
  permitted,
  loadCiProjectCatalogue,
  label,
  hash,
  question,
  choices,
  locks,
} from "./ci-project-benefit-plan";
import { requireValid, ScheduleRefusal } from "./schedule-create-plan";
import {
  cardAnswerValues,
  lifecycleRequestCandidates,
  resolveRequestName,
  matchStrictSlots,
  normalizeLiteralName,
  normalizeStrictName,
  stripLifecycleRequestOpening,
} from "./strict-name-match";
import { isWithdrawn } from "./withdrawal";

type Project = Database["public"]["Tables"]["ci_projects"]["Row"];
type Context = CiProjectAccessContext & {
  proposal: WorkspaceProjectCharterProposal;
};
type Catalogue = Awaited<ReturnType<typeof loadCiProjectCatalogue>>;
const aliases = {
  title: ["title", "name"],
  problem_statement: ["problem statement", "problem"],
  objective: ["objective"],
  expected_impact_summary: ["expected impact summary", "expected impact"],
  scope_in: ["scope in", "in scope"],
  scope_out: ["scope out", "out of scope"],
  baseline_summary: ["baseline summary", "baseline"],
  target_summary: ["target summary", "target"],
  constraints_risks: [
    "constraints and risks",
    "constraints & risks",
    "constraints",
    "risks",
  ],
  sustainment_expectation: ["sustainment expectation", "sustainment"],
  priority: ["priority"],
} as const;
type Field = keyof typeof aliases;
const fields = Object.keys(aliases) as Field[];
const fieldPattern = Object.values(aliases)
  .flat()
  .sort((a, b) => b.length - a.length)
  .join("|");
const fieldLabel = (f: Field) => aliases[f][0];
const fieldOf = (s: string): Field | undefined =>
  fields.find((f) => aliases[f].some((a) => normalizeStrictName(s) === a));
const unavailable = "Only a Draft CI Project can be edited.";
const stale =
  "This CI Project changed. Request a new proposal before approving.";
const uncertain =
  "I couldn't verify the charter change. Check the CI Project before trying again.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : uncertain);
const prefix = /^(?:(?:no|actually|sorry|rather|instead)[,:\s]+)+/i;
const correction =
  /^(?:use|make it|switch(?: to)?|change(?: (?:it )?to)?|i meant|i mean|choose|select)\s+/i;
function corrected(text: string) {
  const opening = stripLifecycleRequestOpening(text);
  const withoutMarker = stripLifecycleRequestOpening(
    opening.replace(prefix, ""),
  );
  const rest = withoutMarker.replace(correction, "");
  return {
    explicit: opening !== withoutMarker || rest !== withoutMarker,
    slot: rest.replace(/[, ]+instead[.!?]?$/i, "").trim(),
  };
}
export function ciProjectCharterCorrection(text: string) {
  if (
    /^(?:show|tell me|what|how|why|when|is|are|has|have|did)\b/i.test(
      stripLifecycleRequestOpening(text),
    )
  )
    return false;
  return (
    corrected(text).explicit || /^PROJ-\d+[-\d]*[.!?]?$/i.test(text.trim())
  );
}
export function ciProjectCharterStandaloneWithdrawal(text: string): boolean {
  return [text, ...lifecycleRequestCandidates(text)].some((t) => {
    const s = stripLifecycleRequestOpening(t)
      .trim()
      .replace(/[.!?;]+$/, "");
    // No arbitrary suffix matching for the value card: preserve prose.
    return /^(?:(?:actually|no)[,\s]+)*(?:cancel(?: (?:that|it|the request|this request))?|withdraw (?:that|the request)|dismiss(?: (?:that|it))?|scratch that|never mind|forget it|don't bother|do not bother|stop|leave it|hold off|not now|no)$/i.test(
      s,
    );
  });
}
export function ciProjectCharterWithdrawalRequest(text: string): boolean {
  return /^my answers:/i.test(text)
    ? cardAnswerValues(text).some(ciProjectCharterStandaloneWithdrawal)
    : ciProjectCharterStandaloneWithdrawal(text) ||
        isWithdrawn(text) ||
        text
          .replace(
            /"[^"]*"|“[^”]*”|‘[^’]*’|(?<!\w)'[^']*'(?!\w)/gu,
            " [quoted] ",
          )
          .split(/[.!?;\n]+/)
          .slice(1)
          .some(ciProjectCharterStandaloneWithdrawal);
}
export function ciProjectCharterCancelledSince(detail: unknown, turn: string) {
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
          (ciProjectCharterWithdrawalRequest(m.content) ||
            ciProjectCharterIntent(m.content) ||
            ciProjectCharterCorrection(m.content) ||
            /^my answers:/i.test(m.content)),
      )
  );
}
function resolve(
  slot: string | undefined,
  proposed: string | null,
  catalogue: Catalogue,
) {
  if (!slot) return null;
  return resolveRequestName(
    slot,
    proposed,
    catalogue,
    slot.replace(/^(?:the\s+)?(?:ci\s+)?project\s+/i, ""),
    lifecycleRequestCandidates,
  );
}
type Request = {
  field?: Field | undefined;
  target?: string;
  value?: string | undefined;
  ambiguous?: boolean;
  unsupported?: boolean;
  catalogueRequired?: boolean;
  clear?: boolean;
  multiple?: boolean;
  refused?: boolean;
};
const blocked =
  /\b(?:don't|do not|shouldn't|should not|never|unless|if|when|suppose|imagine)\b/i;
function splitPositions(s: string) {
  // Delimiters inside quoted names are literal.
  const mask = s.replace(
    /"[^"]*"|“[^”]*”|‘[^’]*’|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])/gu,
    (q) => "�".repeat(q.length),
  );
  return [...mask.matchAll(/\s+to\s+|\s*:\s*|\s+-\s+/gi)];
}
function parse(text: string, catalogue?: Catalogue): Request | null {
  const original = text.trimStart();
  const trimmed = stripLifecycleRequestOpening(original);
  // Shared opener normalises apostrophes; recover original casing and punctuation.
  const command = original.slice(original.trimEnd().length - trimmed.length);
  const polite = original.slice(0, original.trimEnd().length - trimmed.length);
  const read =
    /^(?:how|what|why|when|is|are|has|have|did|show|tell me|can we see)\b/i;
  if (read.test(command)) return null;
  const clearing = matchStrictSlots(
    new RegExp(
      "^(?:clear|remove|blank|delete)\\s+(?:the\\s+)?(?:" +
        fieldPattern +
        ")\\s+(?:of|for|on|in)\\s+(.+)$",
      "is",
    ),
    command,
  );
  if (clearing) return { clear: true, target: clearing[1]! };
  // Preserve explicit project-field requests without a named target, while
  // never treating a team member or success measure as a charter field.
  if (
    new RegExp(
      "^(?:clear|remove|blank|delete)\\s+(?:the\\s+)?(?:(?:ci\\s+)?project|PROJ-\\d[\\d-]*)\\s+(?:" +
        fieldPattern +
        ")$",
      "i",
    ).test(command)
  )
    return { clear: true };
  const deferred = matchStrictSlots(
    /^(?:set|change|update|edit)\s+(?:the\s+)?(methodology|planned dates?|(?:planned\s+)?(?:start|end) date)\s+(?:of|for|on|in)\s+(.+)$/is,
    command,
  );
  if (deferred) {
    const rest = deferred[2]!;
    // A title can contain a value delimiter. Try the complete title first,
    // then every complete project slot before a delimiter, never a prefix.
    const slots = [
      rest,
      ...splitPositions(rest)
        .filter((s) => !/^\s+-\s+$/.test(s[0]))
        .map((s) => rest.slice(0, s.index)),
    ];
    const matches = catalogue
      ? slots.flatMap((slot) => {
          const found = resolve(slot, null, catalogue);
          return found ? [{ slot, id: found.id }] : [];
        })
      : [];
    const distinct = new Set(matches.map((m) => m.id));
    return {
      unsupported: true,
      // A newly recognised planned endpoint can also describe training or an
      // audit. Only claim it if the full project slot resolves at this site.
      catalogueRequired: /^planned\s+(?:start|end) date$/i.test(deferred[1]!),
      target: matches[0]?.slot ?? slots[1] ?? rest,
      ambiguous: distinct.size > 1 && matches[0]?.slot !== rest,
    };
  }
  const m = matchStrictSlots(
    new RegExp(
      "^(?:(?:set|change|update|edit)\\s+)?(?:the\\s+)?(" +
        fieldPattern +
        ")\\s+(?:of|for|on|in)\\s+(.*)$",
      "is",
    ),
    command,
  );
  const rename = matchStrictSlots(/^rename\s+(.*)$/is, command);
  const priority = matchStrictSlots(
    /^set\s+(.+)\s+priority\s+to\s+(.*)$/is,
    command,
  );
  const generic = matchStrictSlots(
    /^(?:set|change|update|edit)\s+(?:the\s+)?(?:project\s+)?charter\s+(?:of|for|on|in)\s+(.*)$/is,
    command,
  );
  if (!m && !rename && !priority && !generic) {
    if (
      /^(?:set|change|update|edit)\s+(?:the\s+)?(?:project\s+)?charter$/i.test(
        command,
      )
    )
      return {};
    if (
      /^(?:set|change|update|edit)\s+(?:the\s+)?(?:project\s+)?charter\b/i.test(
        command,
      )
    )
      return null;
    const missing = matchStrictSlots(
      new RegExp(
        "^(?:set|change|update|edit)\\s+(?:the\\s+)?(" + fieldPattern + ")$",
        "i",
      ),
      command,
    );
    if (missing) return { field: fieldOf(missing[1]!) };
    if (
      blocked.test(command) &&
      /\b(?:set|change|update|edit|rename)\b/i.test(command) &&
      new RegExp("\\b(?:" + fieldPattern + ")\\b", "i").test(command)
    )
      return { refused: true };
    return null;
  }
  const field = m
    ? fieldOf(m[1]!)
    : rename
      ? "title"
      : priority
        ? "priority"
        : undefined;
  const make = (target: string, value?: string): Request => {
    if (
      value !== undefined &&
      /\b(?:can|could|would|shall)\s+(?:you|we)\b/i.test(polite)
    )
      value = value.replace(/\?$/, "");
    // Match a labelled second field, not conjunctions in ordinary prose.
    const multiple =
      value !== undefined &&
      new RegExp(
        "(?:\\band\\s+|;\\s*)(?:(?:set|change|update|edit)\\s+)?(?:the\\s+)?(?:" +
          fieldPattern +
          ")(?:\\s+(?:to\\s+|of\\s+|for\\s+)|\\s*:)",
        "i",
      ).test(value);
    const clear =
      value !== undefined &&
      /^(?:clear|remove|blank|empty|null)$/i.test(value.trim());
    return { field, target, value, multiple, clear };
  };
  // The explicit field-of-project grammar takes precedence: an objective
  // may itself contain the words "priority to".
  if (!m && priority) return make(priority[1]!, priority[2]!);
  const rest = (m?.[2] ?? rename?.[1] ?? generic?.[1])!;
  if (catalogue && resolve(rest, null, catalogue)) return make(rest);
  const splits = splitPositions(rest);
  const valueAfter = (s: RegExpMatchArray & { index?: number }) => {
    const separator = s[0];
    const end =
      field === "title"
        ? separator.replace(/(\S\s)\s+$/, "$1").length
        : separator.length;
    return rest.slice(s.index! + end);
  };
  if (catalogue) {
    // Disambiguate all delimiter candidates against the complete catalogue.
    const matches = splits.flatMap((s) => {
      const slot = rest.slice(0, s.index);
      const found = resolve(slot, null, catalogue);
      return found ? [{ found, target: slot, value: valueAfter(s) }] : [];
    });
    const ids = new Set(matches.map((m) => m.found.id));
    if (ids.size > 1) return { field, ambiguous: true };
    if (matches.length) {
      const first = matches[0]!;
      const match = /^\s+-\s+/.test(rest.slice(first.target.length))
        ? (matches.find(
            (m) =>
              m.target.length > first.target.length &&
              lifecycleRequestCandidates(m.target).some(
                (candidate) =>
                  normalizeStrictName(candidate) ===
                  normalizeStrictName(first.target),
              ),
          ) ?? first)
        : first;
      if (
        /^\s+-\s+/.test(rest.slice(match.target.length)) &&
        (!/^PROJ-\d[\d-]*$/i.test(normalizeStrictName(match.target)) ||
          splits.some(
            (s) => s.index > match.target.length && !/^\s+-\s+$/.test(s[0]),
          ))
      )
        return { field, ambiguous: true };
      return make(match.target, match.value);
    }
  }
  if (splits.length) {
    const s = splits[0]!;
    return make(rest.slice(0, s.index), valueAfter(s));
  }
  return make(rest);
}

export function ciProjectCharterIntent(text: string): boolean {
  const p = parse(text);
  return (
    !!p &&
    !/\b(?:benefit|suggestion|action|phase|team member|maturity assessment|gemba walk|5s audit)\b/i.test(
      p.target ?? "",
    ) &&
    (!!p.target || /\b(?:project|charter)\b/i.test(text))
  );
}
export async function ciProjectCharterRoutingIntent(
  c: CiProjectAccessContext,
  text: string,
): Promise<boolean> {
  const p = parse(text);
  if (!p) return false;
  if (
    !p.catalogueRequired &&
    /\b(?:PROJ-\d[\d-]*|(?:ci )?project|charter)\b/i.test(p.target ?? text) &&
    ciProjectCharterIntent(text)
  )
    return true;
  if (!p.target) return false;
  try {
    const { unitIds } = await scope(c, true);
    const catalogue = await loadCiProjectCatalogue(c, unitIds);
    const parsed = parse(text, catalogue);
    return (
      !!parsed?.target &&
      !parsed.ambiguous &&
      !!resolve(parsed.target, null, catalogue)
    );
  } catch {
    return false;
  }
}
function requestFrom(texts: readonly string[], catalogue: Catalogue) {
  let r: Request | null = null;
  for (const text of texts) {
    if (text.includes("\n\n[Attached:")) {
      r = null;
      continue;
    }
    if (/^my answers:/i.test(text)) {
      if (!r) continue;
      // Charter questions ask one field at a time. A free-text value may
      // itself contain semicolons, enumerations and arrows.
      const valueAnswer =
        /^my answers:\s*\d+\)\s*(?:what should the |use low, normal, high or critical|enter a title of 1|enter non-blank text)[^]*? → ([^]*)$/i.exec(
          text,
        );
      if (valueAnswer) {
        if (ciProjectCharterStandaloneWithdrawal(valueAnswer[1]!)) r = null;
        else r.value = valueAnswer[1]!;
        continue;
      }
      for (const part of text.split(/;\s*\d+\)\s*/)) {
        const i = part.indexOf(" → ");
        if (i < 0) continue;
        const value = part.slice(i + 3);
        if (ciProjectCharterStandaloneWithdrawal(value)) {
          r = null;
          break;
        }
        const prompt = part.slice(0, i);
        if (
          /(?:what should the |use low, normal, high or critical|enter a title of 1|enter non-blank text)/i.test(
            prompt,
          )
        )
          r.value = value;
        else if (/which charter field/i.test(prompt)) r.field = fieldOf(value);
        else
          r.target = resolve(value, null, catalogue)
            ? value
            : corrected(value).slot;
      }
      continue;
    }
    if (ciProjectCharterStandaloneWithdrawal(text)) {
      r = null;
      continue;
    }
    const changeValue =
      /^change the (?:new )?(?:value|title|name|problem statement|objective|expected impact|scope in|scope out|baseline(?: summary)?|target(?: summary)?|constraints(?: and risks)?|sustainment(?: expectation)?|priority) to\s(.*)$/is.exec(
        stripLifecycleRequestOpening(text),
      );
    // Once both the project and field are known, the pending question is
    // for the value. Ordinary prose may begin with any verb or read-like
    // opening. Only an explicitly resolved project correction overrides it.
    if (
      r?.field &&
      r.value === undefined &&
      resolve(r.target, null, catalogue)
    ) {
      if (changeValue) {
        r.value = text
          .trimStart()
          .slice(text.trim().length - changeValue[1]!.length);
      } else {
        const c = corrected(text);
        if (c.explicit && resolve(c.slot, null, catalogue)) r.target = c.slot;
        else r.value = text;
      }
      continue;
    }
    const parsed = parse(text, catalogue);
    if (parsed) {
      // Explicit cancellation sentence after a request withdraws it; quoted
      // cancellations and embedded words do not count.
      if (ciProjectCharterWithdrawalRequest(text)) {
        r = null;
        continue;
      }
      r = parsed;
      continue;
    }
    if (!r) continue;
    if (
      /^(?:show|tell me|what|how|why|when|is|are|has|have|did)\b/i.test(
        stripLifecycleRequestOpening(text),
      )
    )
      continue;
    if (changeValue) {
      r.value = text
        .trimStart()
        .slice(text.trim().length - changeValue[1]!.length);
      continue;
    }
    const c = corrected(text);
    const known = resolve(text, null, catalogue);
    if (known) {
      r.target = text;
      continue;
    }
    if (c.explicit || /^PROJ-\d/i.test(text) || !r.target) {
      r.target = c.slot;
      continue;
    }
    if (!r.field) {
      r.field = fieldOf(text);
      continue;
    }
    if (
      r.value === undefined ||
      (r.field && validValue(r.field, r.value) === null)
    ) {
      r.value = text;
      continue;
    }
    if (isWithdrawn(text)) {
      r = null;
      continue;
    }
  }
  return r;
}
export type CiProjectCharterPlan = {
  operation: "edit_charter";
  siteId: string;
  projectId: string;
  unitId: string;
  preparedAt: number;
  snapshotHash: string;
  original: Project;
  field: Field;
  value: string;
};
const showValue = (v: unknown) =>
  v === null || v === undefined || v === ""
    ? "(empty)"
    : String(v).replace(
        /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi,
        "[redacted]",
      );
function gate(p: Project) {
  requireValid(
    p.status === "draft",
    unavailable +
      (["submitted", "approved"].includes(p.status)
        ? " Return it to draft first."
        : ""),
  );
}
function validValue(field: Field, v: string) {
  if (field === "priority")
    return ["low", "normal", "high", "critical"].includes(v.toLowerCase())
      ? v.toLowerCase()
      : null;
  return v.trim() &&
    v.length <= (field === "title" ? 200 : 8000) &&
    (field !== "title" || v === v.trim())
    ? v
    : null;
}
export async function prepareWorkspaceCiProjectCharter(
  c: Context & { userTexts: readonly string[] },
) {
  try {
    const { site, unitIds } = await scope(c, true);
    const catalogue = await loadCiProjectCatalogue(c, unitIds);
    const r = requestFrom(c.userTexts, catalogue);
    if (!r)
      return fail(
        ciProjectCharterWithdrawalRequest(c.userTexts.at(-1) ?? "")
          ? "OK, I won't make that change."
          : "Make one explicit CI Project charter request.",
      );
    if (r.clear)
      return fail(
        "Fields cannot be cleared from chat. Open the CI Project page.",
      );
    if (r.unsupported)
      return fail(
        "Change methodology or planned dates on the CI Project page.",
      );
    if (r.multiple) return fail("Choose one charter field per request.");
    if (r.refused)
      return fail("Make an unconditional CI Project charter request.");
    const payload = c.proposal.project_charter;
    const found = !r.ambiguous && resolve(r.target, payload.target, catalogue);
    if (!found) {
      if (
        r.target &&
        blocked.test(lifecycleRequestCandidates(r.target).at(-1) ?? r.target)
      )
        return fail("Make an unconditional CI Project charter request.");
      return question(
        "project_reference",
        "Which CI Project? The project name wasn't found exactly.",
        choices(catalogue),
      );
    }
    await permitted(c, found.project, unitIds, true);
    gate(found.project);
    if (!r.field || (payload.field && payload.field !== r.field))
      return question(
        "project_charter_field",
        "Which charter field should I change on " + label(found.project) + "?",
        fields.map((f) => ({ label: fieldLabel(f), value: fieldLabel(f) })),
      );
    const valuePrompt =
      "What should the " +
      fieldLabel(r.field) +
      " of " +
      label(found.project) +
      " be?";
    if (r.value === undefined)
      return question("project_charter_value", valuePrompt);
    if (/^(?:clear|remove|blank|empty|null)$/i.test(r.value.trim()))
      return fail(
        "Fields cannot be cleared from chat. Open the CI Project page.",
      );
    const v = validValue(
      r.field,
      r.field === "title" ? r.value : r.value.trim(),
    );
    if (v === null)
      return question(
        "project_charter_value",
        r.field === "priority"
          ? "Use low, normal, high or critical."
          : r.field === "title"
            ? "Enter a title of 1–200 characters without leading or trailing spaces."
            : "Enter non-blank text of at most 8000 characters.",
      );
    // Never substitute a model-authored value; the explicit user grammar is
    // authoritative. A stale model value must not override corrections.
    if (found.project[r.field] === v)
      return fail("The charter field already has that value.");
    const plan: CiProjectCharterPlan = {
      operation: "edit_charter",
      siteId: site.id,
      projectId: found.id,
      unitId: found.project.unit_id,
      preparedAt: Date.now(),
      original: found.project,
      snapshotHash: hash(found.project),
      field: r.field,
      value: v,
    };
    requireValid(
      Buffer.byteLength(JSON.stringify(plan)) <= 36000,
      "This CI Project is too large to approve in chat. Open the Project page.",
    );
    const note = [
      "Only this field changes.",
      ...(r.field === "title"
        ? [
            "The project will be found by its new title afterwards.",
            ...(catalogue.some(
              (p) =>
                p.id !== found.id &&
                normalizeLiteralName(p.name) === normalizeLiteralName(v),
            )
              ? ["Another CI Project already has this title."]
              : []),
          ]
        : []),
    ].join(" ");
    return {
      ok: true as const,
      ciProjectCharterPlan: plan,
      preview: {
        title: "Update charter",
        target: "CI Projects",
        changes: [
          { label: "CI Project", value: label(found.project) },
          { label: "Status", value: projectStatusLabel(found.project.status) },
          {
            label: fieldLabel(r.field),
            value: "Changed",
            before: showValue(found.project[r.field]),
            after: showValue(v),
          },
        ],
        note,
      },
    };
  } catch (e) {
    return exception(e);
  }
}
const attempts = new Map<string, { expires: number; invalid: boolean }>();
async function reread(c: Context, p: CiProjectCharterPlan) {
  requireValid(
    p.operation === "edit_charter" &&
      fields.includes(p.field) &&
      validValue(p.field, p.value) === p.value,
    stale,
  );
  const { site, unitIds } = await scope(c, true);
  requireValid(site.id === p.siteId, stale);
  const matches = await rows(c, "ci_projects", { id: p.projectId });
  requireValid(matches.length === 1, stale);
  const x = matches[0]!;
  requireValid(x.site_unit_id === p.siteId && x.unit_id === p.unitId, stale);
  await permitted(c, x, unitIds, true);
  return x;
}
function recovered(p: CiProjectCharterPlan, x: Project) {
  requireValid(
    x.status === "draft" &&
      x[p.field] === p.value &&
      x.updated_at !== p.original.updated_at &&
      Date.parse(x.updated_at) >= p.preparedAt,
    uncertain,
  );
  requireValid(
    hash({
      ...x,
      [p.field]: p.original[p.field],
      updated_at: p.original.updated_at,
    }) === p.snapshotHash,
    uncertain,
  );
}
function result(p: CiProjectCharterPlan, x: Project) {
  return {
    ok: true as const,
    id: p.projectId,
    label: label(x),
    href: "/platform/projects/" + p.projectId,
  };
}
export async function validateCiProjectCharterReceipt(
  c: Context,
  p: CiProjectCharterPlan,
  id: string,
) {
  try {
    requireValid(id === p.projectId, stale);
    const x = await reread(c, p);
    recovered(p, x);
    return result(p, x);
  } catch (e) {
    return exception(e);
  }
}
export async function applyWorkspaceCiProjectCharter(
  c: Context,
  p: CiProjectCharterPlan,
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
      recovered(p, x);
      return { ...result(p, x), alreadyCreated: true as const };
    }
    requireValid(hash(x) === p.snapshotHash, stale);
    gate(x);
    const attempt = { expires: Date.now() + 31 * 60000, invalid: false };
    attempts.set(key, attempt);
    try {
      const r = await c.supabase.rpc("update_ci_project_draft", {
        target_project_id: p.projectId,
        ["target_" + p.field]: p.value,
      });
      if (
        r.error &&
        ["42501", "P0002", "22023", "23514", "55000"].includes(r.error.code)
      ) {
        attempt.invalid = true;
        return fail(
          r.error.code === "42501"
            ? "You do not have permission to edit this CI Project."
            : r.error.code === "P0002"
              ? "The CI Project could not be found."
              : r.error.code === "55000"
                ? unavailable
                : "The charter value was not accepted. Check the CI Project page.",
        );
      }
      if (!r.error && r.data !== true) {
        attempt.invalid = true;
        return fail(uncertain);
      }
    } catch {
      /* A lost response can be verified only by reading the signed result. */
    }
    x = await reread(c, p);
    recovered(p, x);
    return result(p, x);
  } catch (e) {
    return exception(e);
  } finally {
    locks.delete(lock);
  }
}
