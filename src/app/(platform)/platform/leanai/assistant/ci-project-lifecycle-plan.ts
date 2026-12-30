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
const ops = ["submit_charter", "approve", "start", "return_to_draft"] as const;
const outcomes = {
  submit_charter: "submitted",
  approve: "approved",
  start: "active",
  return_to_draft: "draft",
} as const;
const actionNames = {
  submit_charter: "Submit charter",
  approve: "Approve project",
  start: "Start project",
  return_to_draft: "Return to draft",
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
type Request = {
  operation: Operation | null;
  target?: string | undefined;
  literalTarget?: boolean;
  multiple?: boolean;
  outOfScope?: boolean;
};
const quoteMask = (text: string) =>
  text.replace(/"[^"]*"|“[^”]*”|‘[^’]*’|(?<!\w)'[^']*'(?!\w)/gu, " ");
export function ciProjectLifecycleWithdrawn(text: string): boolean {
  if (/^my answers:/i.test(text))
    return cardAnswerValues(text).some(ciProjectLifecycleWithdrawn);
  const check = (value: string) =>
    [
      value,
      ...lifecycleRequestCandidates(value),
      ...requestPolitenessCandidates(value),
    ].some((candidate) => {
      const clause = stripLifecycleRequestOpening(candidate);
      return (
        isWithdrawn(clause) ||
        /^(?:cancel (?:the|this) request|hold off|not now)[.!?]*$/i.test(clause)
      );
    });
  if (check(text)) return true;
  // A later standalone cancellation sentence withdraws even if followed by
  // another explanatory sentence. Quoted project names remain protected.
  return quoteMask(text)
    .split(/[.!?;\n]+/)
    .slice(1)
    .some((clause) => check(clause));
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
function parseRequest(text: string): Request | null {
  const r = stripLifecycleRequestOpening(text).replace(
    /^(submit|approve|start|return|send|move|put)\s*:\s*/i,
    "$1 ",
  );
  const masked = quoteMask(r);
  if (
    /^(?:cancel|complete|finish|close|edit|change|update)\s+(?:the\s+)?(?:action|suggestion|benefit|finding|gemba walk|5s audit|maturity assessment)\b/i.test(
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
    /\b(?:submit|approve|start|return|send)\b[\s\S]*\b(?:and|then)\s+(?:submit|approve|start|return|send)\b/i.test(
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
    /^(?:hold|put .+ on hold|resume|cancel|complete|finish|close|skip|remove|edit|change|update)\b/i.test(
      masked,
    ) &&
    /\b(?:PROJ-\d[\d-]*|project|charter)\b/i.test(masked) &&
    (!/\b(?:phase|team member|(?:linked |project )?action|benefit)\b/i.test(
      masked,
    ) ||
      /^(?:skip|remove|edit|hold|resume|cancel)\b/i.test(masked))
  )
    return { operation: null, outOfScope: true };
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
  return /^(?:approve|submit|start)\s+(?:the\s+|an?\s+)?(?:benefit|forecast|suggestion|action|new (?:ci )?project|5\s*s audit|five s audit|gemba walk|genba walk|(?:self |formal )?maturity assessment|skills? assessment)\b/i.test(
    r,
  );
}
function explicitModule(text: string) {
  if (otherModule(text)) return false;
  const r = stripLifecycleRequestOpening(quoteMask(text));
  return /\b(?:PROJ-\d[\d-]*|ci project|project|charter)\b/i.test(r);
}
function unnamedReturn(request: Request | null) {
  return request?.operation === "return_to_draft" && !request.target;
}
// Narrow deterministic routing before the model: title-only requests are
// handled by the planner's actual catalogue, not by a guessed module.
export function ciProjectLifecycleIntent(text: string): Operation | null {
  if (ciProjectLifecycleWithdrawn(text)) return null;
  const r = parseRequest(text);
  return explicitModule(text) || unnamedReturn(r)
    ? (r?.operation ?? null)
    : null;
}
export async function ciProjectLifecycleRoutingIntent(
  c: CiProjectAccessContext,
  text: string,
): Promise<Operation | null> {
  if (ciProjectLifecycleWithdrawn(text) || otherModule(text)) return null;
  const direct = parseRequest(text);
  if (
    direct &&
    (explicitModule(text) || unnamedReturn(direct)) &&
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
      resolveProject(parsed.target, null, catalogue, parsed.operation)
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
    (Boolean(changeTarget(text)) ||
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
  const direct = parseRequest(text);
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
  return parseRequest(match[2]!);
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
    if (ciProjectLifecycleWithdrawn(text)) {
      request = null;
      continue;
    }
    if (/^my answers:/i.test(text)) {
      if (!request) continue;
      const parts = text.split(/;\s*\d+\)\s*/);
      for (const part of parts) {
        const arrow = part.indexOf(" → ");
        if (arrow < 0) continue;
        const value = part.slice(arrow + 3).trim();
        if (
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
    const cancelTarget = /^cancel\s+(.+)$/is.exec(
      stripLifecycleRequestOpening(text),
    )?.[1];
    if (cancelTarget && resolveProject(cancelTarget, null, catalogue)) {
      request = { operation: null, outOfScope: true };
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
      (explicitModule(text) ||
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
    }
  }
  return request;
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
  return {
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
    ? ["submit_charter"]
    : status === "submitted"
      ? ["approve", "return_to_draft"]
      : status === "approved"
        ? ["start", "return_to_draft"]
        : [];
}
function gate(x: State, operation: Operation) {
  const status = x.project.status;
  const name = projectStatusLabel(status);
  requireValid(
    available(status).includes(operation),
    operation === "submit_charter"
      ? "This project is " + name + ". Only a Draft project can be submitted."
      : operation === "approve" && status === "draft"
        ? "The charter must be submitted first."
        : operation === "start" && ["draft", "submitted"].includes(status)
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
};
export async function prepareWorkspaceCiProjectLifecycle(
  c: Context & { userTexts: readonly string[] },
) {
  try {
    if (ciProjectLifecycleWithdrawn(c.userTexts.at(-1) ?? ""))
      return fail("OK, I won't make that change.");
    const { site, unitIds } = await scope(c);
    const catalogue = await loadCiProjectCatalogue(c, unitIds);
    const request = userRequest(catalogue, c.userTexts);
    requireValid(request, "Make one explicit CI Project lifecycle request.");
    requireValid(
      !request.outOfScope,
      "Use the CI Project page for this lifecycle change.",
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
    const original = snapshot(x, operation);
    const plan: CiProjectLifecyclePlan = {
      operation,
      siteId: site.id,
      projectId: x.project.id,
      unitId: x.project.unit_id,
      preparedAt: Date.now(),
      snapshotHash: hash(original),
      original,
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
              : "return_project_to_draft";
      const r = await c.supabase.rpc(rpc, args);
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
