import "server-only";
import { z } from "zod";
import type { Database } from "@/platform/supabase/database.types";
import type {
  WorkspaceTrainingParticipantProposal,
  WorkspaceQuestionCard,
} from "@/platform/ai/workspace-interactive";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import { currentMemberHasOrganisationScopedPermission } from "@/modules/platform-shell/permissions";
import {
  type CiProjectAccessContext,
  type Person,
  workspaceWriteSite,
  rows,
  people,
  visible,
  choices,
  question,
  hash,
  locks,
} from "./ci-project-benefit-plan";
import { requireValid, ScheduleRefusal } from "./schedule-create-plan";
import {
  cardAnswerValues,
  lifecycleRequestCandidates,
  normalizeStrictName,
  resolveRequestName,
  strictNameOptions,
  stripLifecycleRequestOpening,
  type StrictNameEntry,
} from "./strict-name-match";
import { isWithdrawn } from "./withdrawal";
import {
  ciProjectMetricIntent,
  ciProjectMetricOutOfScope,
} from "./ci-project-metric-plan";

type Session = Database["public"]["Tables"]["training_sessions"]["Row"];
type Participant =
  Database["public"]["Tables"]["training_session_participants"]["Row"];
type Context = CiProjectAccessContext & {
  proposal: WorkspaceTrainingParticipantProposal;
};
type SessionEntry = StrictNameEntry & {
  session: Session;
  course: string;
  version: number;
};
type PersonEntry = StrictNameEntry & { person: Person };
type Slots = {
  session?: string | undefined;
  person?: string | undefined;
  personReply?: boolean;
  refused?: boolean;
  multiple?: boolean;
};
export type TrainingParticipantOperation =
  "add_session_participant" | "remove_session_participant";
type CommonTrainingParticipantPlan = {
  siteId: string;
  sessionId: string;
  personId: string;
  preparedAt: number;
  snapshotHash: string;
};
type RemovableParticipantStatus = "invited" | "attended" | "absent";
export type TrainingParticipantPlan = CommonTrainingParticipantPlan &
  (
    | { operation: "add_session_participant" }
    | {
        operation: "remove_session_participant";
        participantId: string;
        participantStatus: RemovableParticipantStatus;
      }
  );
const removing = (c: Context) =>
  c.proposal.type === "training.remove_session_participant";
const removable = (status: string): status is RemovableParticipantStatus =>
  status === "invited" || status === "attended" || status === "absent";
const allowed = (s: Session) => ["scheduled", "in_progress"].includes(s.status);
const denied =
  "You do not have organisation-wide permission to manage training sessions.";
const unavailable =
  "The training session or person could not be verified safely.";
const stale =
  "This training session or person changed. Request a new proposal before approving.";
const uncertain =
  "I couldn't verify the participant. Check the training session before trying again.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : unavailable);
const uuid = z.string().uuid();
const dateLabel = (v: string | null, year = true) =>
  v && Number.isFinite(Date.parse(v))
    ? new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        ...(year ? { year: "numeric" } : {}),
        timeZone: "Europe/London",
      }).format(new Date(v))
    : "No date set";
async function access(c: CiProjectAccessContext, removal = false) {
  const site = await workspaceWriteSite(
    c,
    removal
      ? "Choose a specific site before removing a training participant in chat."
      : "Choose a specific site before adding a training participant in chat.",
    "This trial is read-only. Training sessions cannot be changed.",
  );
  const e = await assertPlanModuleWrite("training");
  requireValid(e.ok, e.ok ? "" : e.error);
  requireValid(
    await currentMemberHasOrganisationScopedPermission(
      "training.sessions.manage",
    ),
    denied,
  );
  return site;
}
// The service uses the same access gate before displaying a removal-specific
// module-disambiguation card. The planner still repeats it on every turn.
export async function checkTrainingRemovalAccess(c: CiProjectAccessContext) {
  try {
    await access(c, true);
    return { ok: true as const };
  } catch (e) {
    return exception(e);
  }
}
async function sessionRows(c: CiProjectAccessContext) {
  const site = c.site.mode === "site" ? c.site.activeSiteId : null;
  if (!site) return [];
  return (await rows(c, "training_sessions", {})).filter(
    (s) => s.site_unit_id === null || s.site_unit_id === site,
  );
}
async function sessions(c: CiProjectAccessContext): Promise<SessionEntry[]> {
  const list = await sessionRows(c);
  if (!list.length) return [];
  const versions = await rows(c, "training_course_versions", {
    id: [...new Set(list.map((s) => s.course_version_id))],
  });
  const courses = versions.length
    ? await rows(c, "training_courses", {
        id: [...new Set(versions.map((v) => v.course_id))],
      })
    : [];
  return list.map((s) => {
    const version = versions.find((v) => v.id === s.course_version_id);
    const course = courses.find((v) => v.id === version?.course_id);
    requireValid(version && course, unavailable);
    return {
      id: s.id,
      name: s.title,
      aliases: s.scheduled_start
        ? [
            s.title + " on " + dateLabel(s.scheduled_start, false),
            s.title + " on " + dateLabel(s.scheduled_start),
          ]
        : [],
      label: visible(
        s.title + " · " + course.name + " · " + dateLabel(s.scheduled_start),
      ),
      disambiguator: visible(
        s.status + " · " + (s.scheduled_start ?? "No date set"),
      ),
      session: s,
      course: course.name,
      version: version.version_number,
    };
  });
}
async function directory(c: CiProjectAccessContext): Promise<PersonEntry[]> {
  return (await people(c, true)).map((p) => ({
    id: p.membership_id,
    name: p.display_name!,
    aliases: p.membership_id === c.membershipId ? ["me"] : [],
    person: p,
    label: visible(
      [p.display_name, p.job_title, p.primary_unit_name]
        .filter(Boolean)
        .join(" · "),
    ),
    ...(p.joined_at ? { disambiguator: dateLabel(p.joined_at) } : {}),
  }));
}
function resolve<T extends StrictNameEntry>(
  slot: string | undefined,
  list: readonly T[],
  proposed?: string | null,
  exterior = false,
) {
  return resolveRequestName(
    slot,
    proposed,
    list,
    undefined,
    exterior ? lifecycleRequestCandidates : () => [],
  );
}
function findSession<T extends StrictNameEntry>(
  slot: string | undefined,
  list: readonly T[],
  proposed?: string | null,
) {
  if (!slot || !normalizeStrictName(slot)) return null;
  const labels = new Map(strictNameOptions(list).map((o) => [o.id, o.label]));
  const named = (value: string) =>
    [value, ...lifecycleRequestCandidates(value)].some((v) => {
      const key = normalizeStrictName(v);
      return (
        !!key &&
        list.some((e) =>
          [e.name, ...(e.aliases ?? []), labels.get(e.id) ?? ""].some(
            (n) => normalizeStrictName(n) === key,
          ),
        )
      );
    });
  // First try the literal slot, then just the exterior article. A real
  // title (including a duplicate) cannot be shortened to a different session.
  if (named(slot))
    return resolveRequestName(
      slot,
      proposed,
      list,
      undefined,
      lifecycleRequestCandidates,
    );
  const withoutArticle = slot.replace(/^the\s+/i, "");
  if (named(withoutArticle))
    return resolveRequestName(
      withoutArticle,
      proposed,
      list,
      undefined,
      lifecycleRequestCandidates,
    );
  const unwrap = (value: string) =>
    value
      .replace(/^(?:(?:training|course)\s+)?session\s+/i, "")
      .replace(/\s+(?:(?:training|course)\s+)?session$/i, "");
  const alternate =
    [withoutArticle, ...lifecycleRequestCandidates(withoutArticle)].find((v) =>
      /\s+(?:(?:training|course)\s+)?session$/i.test(v),
    ) ?? withoutArticle;
  return resolveRequestName(
    slot,
    proposed,
    list,
    unwrap(alternate),
    lifecycleRequestCandidates,
  );
}
function mask(text: string) {
  return text.replace(
    /"[^"]*"|“[^”]*”|‘[^’]*’|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])/gu,
    (q) => "�".repeat(q.length),
  );
}
const blocked =
  /\b(?:don't|do not|shouldn't|should not|never|unless|if|when|suppose|imagine)\b/i;
const emptySession = /^(?:(?:the\s+)?(?:training\s+)?session|training)$/i;
const emptyPerson =
  /^(?:someone|somebody|a person|(?:an? )?(?:participant|attendee)|person)$/i;
// Shared by routing and preparation: the complete slot follows the connector.
const participantConnector =
  /\s+(?:as\s+(?:an?\s+)?(?:participant|attendee)\s+(?:to|in|of|on)|to)\s+/gi;
const removalConnector =
  /\s+(?:as\s+(?:an?\s+)?(?:participant|attendee)\s+(?:from|of|in)|from)\s+/gi;
function removeIntent(text: string) {
  return /^remove\s+.+\s+from\s+.+/i.test(stripLifecycleRequestOpening(text));
}
function grammar(
  text: string,
  list: readonly SessionEntry[],
  persons: readonly PersonEntry[],
  removal = false,
): Slots | null {
  const command = stripLifecycleRequestOpening(text);
  const verb = removal ? /^remove\b/i : /^(?:add|invite)\b/i;
  if (!verb.test(command)) return null;
  const body = command.replace(/^(?:add|invite|remove)(?:\s*:\s*|\s+|$)/i, "");
  if (!body || emptyPerson.test(body)) return {};
  const missingSession = (
    removal
      ? /^(.+?)\s+(?:as\s+(?:an?\s+)?(?:participant|attendee)(?:\s+(?:from|of|in))?|from)\s*$/i
      : /^(.+?)\s+(?:as\s+(?:an?\s+)?(?:participant|attendee)(?:\s+(?:to|in|of|on))?|to)\s*$/i
  ).exec(body);
  if (missingSession)
    return {
      person: emptyPerson.test(missingSession[1]!)
        ? undefined
        : missingSession[1]!,
    };
  const missingPerson = (removal ? /^from\s+(.+)$/i : /^to\s+(.+)$/i).exec(
    body,
  );
  if (missingPerson)
    return {
      session: emptySession.test(missingPerson[1]!)
        ? undefined
        : missingPerson[1]!,
    };

  const masked = mask(body);
  const candidates: Slots[] = [];
  for (const m of masked.matchAll(
    removal ? removalConnector : participantConnector,
  )) {
    const p = body.slice(0, m.index).trim(),
      s = body.slice(m.index + m[0].length).trim();
    candidates.push({
      person: emptyPerson.test(p) ? undefined : p,
      session: emptySession.test(s) ? undefined : s,
    });
  }
  // Exact titles/display names win before splitting on words contained in names.
  const exact = candidates.filter(
    (v) => findSession(v.session, list) && resolve(v.person, persons),
  );
  const pairs = new Set(
    exact.map(
      (v) =>
        findSession(v.session, list)!.id + ":" + resolve(v.person, persons)!.id,
    ),
  );
  if (pairs.size === 1) return exact[0]!;
  if (pairs.size > 1) return {};
  const known = candidates.filter((v) => findSession(v.session, list));
  const selected: Slots =
    known.length === 1
      ? known[0]!
      : (candidates[0] ?? {
          person: emptyPerson.test(body) ? undefined : body,
        });
  if (
    selected.person &&
    !resolve(selected.person, persons) &&
    /\band\b|,/i.test(mask(selected.person))
  )
    selected.multiple = true;
  // Conditions may be part of a legitimate exact session or person name.
  if (
    blocked.test(mask(command)) &&
    !(
      findSession(selected.session, list) &&
      (!selected.person || resolve(selected.person, persons))
    )
  )
    selected.refused = true;
  return selected;
}
function withdrawn(text: string) {
  if (isWithdrawn(text)) return true;
  const extra =
    /^(?:cancel (?:the|this) request|hold off|not now|no|leave it)$/i;
  return (cardAnswerValues(text).length ? cardAnswerValues(text) : [text]).some(
    (value) => {
      const masked = mask(value);
      const candidates = [
        masked,
        ...[...masked.matchAll(/[.!?;\n]+|,\s*|\s+(?:and|but)\s+/gi)].map((m) =>
          masked.slice(m.index + m[0].length),
        ),
      ];
      return candidates.some((v) =>
        [v, ...lifecycleRequestCandidates(v)].some((x) =>
          extra.test(
            stripLifecycleRequestOpening(x)
              .trim()
              .replace(/[.!?;]+$/, ""),
          ),
        ),
      );
    },
  );
}

function correction(text: string) {
  const command = stripLifecycleRequestOpening(
    stripLifecycleRequestOpening(text).replace(
      /^(?:actually|no|sorry)[,\s]+/i,
      "",
    ),
  );
  const m =
    /^(?:change|set|switch)\s+(?:the\s+)?(person|session)\s+to\s+([^]*)$/i.exec(
      command,
    );
  if (m)
    return { field: m[1]!.toLowerCase() as "session" | "person", value: m[2]! };
  const use = [command, ...lifecycleRequestCandidates(command)]
    .map((v) => /^use\s+([^]+?)\s+instead[.!?]?$/i.exec(v))
    .find(Boolean);
  return use ? { field: "session" as const, value: use[1]! } : null;
}
export function trainingParticipantFollowup(text: string) {
  return !/^(?:show|list|tell me|what|how|who is|who are|record|validate|complete|start|create|approve|submit|remove|add|invite)\b/i.test(
    stripLifecycleRequestOpening(text),
  );
}
export function trainingParticipantCorrection(text: string) {
  return !!correction(text);
}
export function trainingParticipantWithdrawal(text: string) {
  return withdrawn(text);
}
export const trainingProjectPrompt =
  "Did you mean the CI Project or the training session?";
export type TrainingParticipantRoute =
  | { kind: "none" }
  | { kind: "training"; operation?: TrainingParticipantOperation }
  | { kind: "project"; projectRequest?: string }
  | {
      kind: "ambiguous";
      projectRequest: string | null;
      operation?: TrainingParticipantOperation;
    };

// An explicit training-session wrapper identifies the destination, not
// the thing being added. For an unresolved person, require a complete,
// name-shaped noun slot rather than arbitrary authored prose. Existing
// directory matches and explicit participant/attendee grammar take priority.
// This is only routing evidence: the planner still requires an exact person
// match or asks for a person; it never guesses from this shape.
function unresolvedPersonReference(slot: string) {
  const name = normalizeStrictName(slot);
  if (!name) return false;
  const quoted = /^["“‘'].*["”’']$/u.test(slot.trim());
  // Operation objects remain with their original handlers. Check both the
  // namespace/prefix ("project action ...") and the noun head of a modified
  // object ("cost savings", "financial benefit", "skill requirement").
  // A genuine directory match or explicit participant role still wins.
  if (
    /^(?:an?|the|new|project|case|problem solving|suggestion|action|benefits?|savings?|recognition|standalone|items?|details?|comments?|completion|root cause|phase|question|criterion|criteria|notes?|measures?|metrics?|kpis?|containments?|hypothes(?:is|es)|countermeasures?|findings?|observations?|lessons?|evidence|current condition|sustain plan|training|skills?|gemba|maturity|target condition|effectiveness)\b/i.test(
      name,
    ) ||
    (!quoted &&
      /\b(?:actions?|benefits?|savings?|recognition|requirements?|assessments?|measures?|metrics?|measurements?|kpis?|comments?|notes?|observations?|findings?|walks?|audits?|courses?|completion|checks?)$/i.test(
        name,
      )) ||
    /\b(?:to|from|for|of|about|with|called|named|as|and|or|in|on)\b/i.test(name)
  )
    return false;
  const words = name.split(/\s+/u);
  return (
    (words.length >= 2 || quoted) &&
    words.length <= 8 &&
    words.every((word) =>
      /^\p{L}[\p{L}\p{M}]*(?:[-'’]\p{L}[\p{L}\p{M}]*)*\.?$/u.test(word),
    )
  );
}

export async function trainingParticipantRoute(
  c: CiProjectAccessContext,
  text: string,
): Promise<TrainingParticipantRoute> {
  const none = { kind: "none" } as const;
  if (/^my answers:/i.test(text)) return none;
  const command = stripLifecycleRequestOpening(text);
  if (!/^(?:add|invite|remove)\b/i.test(command)) return none;
  const unquoted = mask(command);
  // Existing team-role grammar and project references always have priority.
  // Do not invent unsupported roles/removals: let the existing handler decide.
  if (
    /\b(?:project team|team (?:of|for|on)|PROJ-\d[\d-]*|as\s+(?:an?\s+|the\s+)?(?:member|owner|lead|contributor|sponsor|facilitator))\b/i.test(
      unquoted,
    )
  )
    return { kind: "project" };
  if (ciProjectMetricIntent(text) || ciProjectMetricOutOfScope(text))
    return none;
  // Preserve the existing explicit non-person operation grammar. The
  // positive person evidence below is the gate for all other content.
  if (
    /^add\s+(?:(?:an?|the)\s+)?(?:new\s+)?(?:actions?|success measures?|measures?|metrics?|kpis?|containments?|hypothesis|hypotheses|countermeasures?|team members?|findings?|observations?|notes?|criterion|criteria|lessons?|current condition|sustain plan|benefits?|evidence|training sessions?|training courses?|training requirements?|training curricula|training curriculum|training completions?)\b/i.test(
      unquoted,
    )
  )
    return none;
  // A mention of training is not an operation. Only participant grammar
  // and complete, grounded person/session slots may claim this route.
  const body = command.replace(/^(?:add|invite|remove)(?:\s*:\s*|\s+|$)/i, "");
  const guided = /^(?:an?\s+)?(?:training\s+)?(?:participant|attendee)[.!?]?$/i;
  const participantRole =
    /\s+as\s+(?:an?\s+)?(?:participant|attendee)(?:\s+(?:to|in|of|on))?\s*$/i;
  const outside = [body, ...lifecycleRequestCandidates(body)];
  const isRemoval = /^remove\b/i.test(command);
  if (
    !isRemoval &&
    outside.some((v) => guided.test(v) || participantRole.test(mask(v)))
  )
    return { kind: "training" };

  const removalOperation = isRemoval
    ? { operation: "remove_session_participant" as const }
    : {};
  const training = { kind: "training" as const, ...removalOperation };
  // Only explicit guided participant wording can start a removal without a
  // session connector. Do not consume generic remove requests.
  if (isRemoval && outside.some((v) => guided.test(v))) return training;
  const slots = [
    ...mask(body).matchAll(isRemoval ? removalConnector : participantConnector),
  ].map((m) => ({
    person: body.slice(0, m.index).trim(),
    session: body.slice(m.index + m[0].length).trim(),
    role: /^\s+as\s+/i.test(m[0]),
  }));
  const leadingConnector = isRemoval ? /^from\s+/i : /^to\s+/i;
  if (leadingConnector.test(body))
    slots.push({
      person: "",
      session: body.replace(leadingConnector, ""),
      role: false,
    });
  if (!slots.length) return none;

  // Only an explicit session wrapper, not a keyword somewhere inside a
  // supplied title, note, action or other content, identifies training.
  const sessionWrapper = (slot: string) =>
    [slot, ...lifecycleRequestCandidates(slot)].some(
      (v) =>
        /^(?:(?:an?|the)\s+)?(?:training|course)\s+session(?:\s|$)/i.test(v) ||
        /\s+(?:training|course)\s+session$/i.test(v),
    );
  const guidedPerson = (slot: string) =>
    !slot ||
    emptyPerson.test(slot) ||
    /^(?:me|myself|(?:an?\s+)?training\s+(?:participant|attendee))$/i.test(
      normalizeStrictName(slot),
    );
  const site = c.site.mode === "site" ? c.site.activeSiteId : null;
  // Explicit participant role requests can ask for a real session without
  // catalogues, but an incidental occurrence of training cannot.
  if (!site)
    return slots.some((s) =>
      isRemoval
        ? sessionWrapper(s.session)
        : s.role ||
          (sessionWrapper(s.session) &&
            (guidedPerson(s.person) || unresolvedPersonReference(s.person))),
    )
      ? training
      : none;

  const [trainingRows, projectRows] = await Promise.all([
    sessionRows(c).catch(() => []),
    rows(c, "ci_projects", { site_unit_id: site }).catch(() => []),
  ]);
  const sessions = trainingRows.map((s) => ({
    id: s.id,
    name: s.title,
    aliases: s.scheduled_start
      ? [
          s.title + " on " + dateLabel(s.scheduled_start, false),
          s.title + " on " + dateLabel(s.scheduled_start),
        ]
      : [],
  }));
  const projects = projectRows.map((p) => ({
    id: p.id,
    name: p.title,
    aliases: p.project_number ? [p.project_number] : [],
  }));
  const sessionMatches = slots.filter((s) =>
    sessions.some((e) => !!findSession(s.session, [e])),
  );
  // A title that happens to begin or end with "training session" isn't
  // an exterior wrapper. Only an actual wrapper can support the unresolved
  // person-name fallback for Step 43's explicit-session wording.
  const explicitWrapper = (slot: string) =>
    sessionWrapper(slot) &&
    !sessions.some((entry) =>
      resolveRequestName(
        slot,
        null,
        [entry],
        slot.replace(/^the\s+/i, ""),
        lifecycleRequestCandidates,
      ),
    );
  const projectMatches = slots.flatMap((s) =>
    projects
      .filter(
        (e) =>
          !!resolveRequestName(
            s.session,
            null,
            [e],
            s.session.replace(/^the\s+/i, ""),
            lifecycleRequestCandidates,
          ),
      )
      .map((p) => ({ slot: s, project: p })),
  );

  // Explicit project/team grammar was handled above. A bare project title
  // alone does not grant license to rewrite the original action or history.
  if (projectMatches.length && !sessionMatches.length)
    return { kind: "project" };

  const candidates = slots.filter(
    (s) =>
      s.role ||
      sessionWrapper(s.session) ||
      sessionMatches.includes(s) ||
      guided.test(s.person),
  );
  if (!candidates.length) return none;
  // Read the caller's actual active-site directory only for person-like
  // requests, not arbitrary "add <content> to project" operations.
  const persons = await directory(c).catch(() => []);
  const exactPerson = (slot: string) =>
    guidedPerson(slot) || persons.some((p) => !!resolve(slot, [p]));
  const similarPerson = (slot: string) =>
    exactPerson(slot) || personOptions(slot, persons).length > 0;
  const pluralOrConditional = blocked.test(unquoted) || withdrawn(command);
  const severalPeople = (slot: string) => {
    if (exactPerson(slot) || !/\band\b|,/i.test(mask(slot))) return false;
    const parts = slot.split(/\s+and\s+|,\s*/i).map((part) => part.trim());
    // At least one grounded person, and (for add/invite) every component
    // must be a person reference. Recognition for Sam Jones and Ada Smith
    // is authored recognition content, not two participant names.
    return (
      parts.some(similarPerson) &&
      (isRemoval ||
        parts.every(
          (part) =>
            part && (similarPerson(part) || unresolvedPersonReference(part)),
        ))
    );
  };

  // Step 44: a plural person request for a real session, or explicit session
  // wrapper, must reach the planner's one-person refusal rather than chat.
  if (
    candidates.some(
      (s) =>
        (sessionMatches.includes(s) || sessionWrapper(s.session)) &&
        severalPeople(s.person),
    )
  )
    return training;

  if (projectMatches.length && sessionMatches.length) {
    // A module question is meaningful only when the request could actually
    // add/remove a person. Never turn conditional or multiple-person text
    // into an unconditional synthetic team assignment.
    const matches = projectMatches.filter(
      (m) =>
        sessionMatches.includes(m.slot) &&
        similarPerson(m.slot.person) &&
        !/\band\b|,/i.test(mask(m.slot.person)),
    );
    if (!matches.length || pluralOrConditional) return { kind: "project" };
    const unique = new Set(matches.map((m) => m.project.id));
    const distinctSlots = new Set(matches.map((m) => JSON.stringify(m.slot)));
    const match = matches[0]!;
    const projectRequest = isRemoval
      ? null
      : distinctSlots.size !== 1
        ? "Add a member to the CI Project team"
        : "Add " +
          (match.slot.person || "someone") +
          " to the team of " +
          (unique.size === 1 && !/["“”]/.test(match.project.name)
            ? '"' + match.project.name + '"'
            : match.slot.session);
    return { kind: "ambiguous", projectRequest, ...removalOperation };
  }

  // An explicit participant/attendee clause is itself person grammar.
  // Otherwise require an active/similar directory person or guided subject:
  // a session title is not evidence that "a metric", "savings" or a note
  // refers to a participant. An explicit wrapper only admits an unresolved
  // name-shaped person slot. The planner still strictly resolves both slots.
  const personRequest = candidates.some((s) =>
    isRemoval
      ? (sessionWrapper(s.session) || sessionMatches.includes(s)) &&
        similarPerson(s.person)
      : s.role ||
        similarPerson(s.person) ||
        (explicitWrapper(s.session) && unresolvedPersonReference(s.person)),
  );
  return personRequest ? training : none;
}

export async function trainingParticipantRoutingIntent(
  c: CiProjectAccessContext,
  text: string,
) {
  return (await trainingParticipantRoute(c, text)).kind === "training";
}

function requestFrom(
  texts: readonly string[],
  list: SessionEntry[],
  persons: PersonEntry[],
  awaiting?: string | null,
  removal = false,
): Slots | null {
  let r: Slots | null = null;
  for (const [i, text] of texts.entries()) {
    if (text.includes("\n\n[Attached:") || withdrawn(text)) {
      r = null;
      continue;
    }
    const card = cardAnswerValues(text);
    if (card.length) {
      if (!r) continue;
      for (const v of card) {
        const selected = correction(v);
        if (selected) {
          r[selected.field] = selected.value;
          if (selected.field === "person") r.personReply = true;
        } else if (/Which training session/i.test(text)) r.session = v;
        else if (/Who should I (?:add|remove)/i.test(text)) {
          r.person = v;
          r.personReply = true;
        }
      }
      continue;
    }
    if (r) {
      const change = correction(text);
      if (change) {
        r[change.field] = change.value;
        if (change.field === "person") r.personReply = true;
        continue;
      }
    }
    const command = grammar(text, list, persons, removal);
    if (command) {
      r = command;
      continue;
    }
    if (!r) continue;
    if (
      removal &&
      /^(?:add|invite)\b/i.test(stripLifecycleRequestOpening(text))
    ) {
      r = null;
      continue;
    }
    if (i === texts.length - 1 && awaiting === "training_participant_session") {
      r.session = text;
      continue;
    }
    if (i === texts.length - 1 && awaiting === "training_participant_person") {
      r.person = text;
      r.personReply = true;
      continue;
    }
    if (!findSession(r.session, list)) r.session = text;
    else if (!resolve(r.person, persons, null, r.personReply)) {
      r.person = text;
      r.personReply = true;
    }
  }
  return r;
}
function distance(a: string, b: string) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        row[j]! + 1,
        next[j - 1]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return row[b.length]!;
}
function similarPeople(slot: string | undefined, list: PersonEntry[]) {
  if (!slot) return [];
  const key = normalizeStrictName(slot);
  if (!key) return [];
  return list.filter((p) => {
    const n = normalizeStrictName(p.name);
    return n.includes(key) || distance(n, key) <= 2;
  });
}
function personOptions(slot: string | undefined, list: PersonEntry[]) {
  return choices(similarPeople(slot, list));
}
function removalPersonOptions(
  slot: string | undefined,
  persons: PersonEntry[],
  participants: Participant[],
) {
  const current = persons.filter((person) =>
    participants.some(
      (row) => row.membership_id === person.id && row.status !== "cancelled",
    ),
  );
  const similar = similarPeople(slot, current);
  const ids = new Set((similar.length ? similar : current).map((p) => p.id));
  // Match offered labels against the full directory, even if only one of
  // two namesakes participates. Never create a label that cannot be resolved
  // uniquely when the user picks it.
  return strictNameOptions(persons)
    .filter((option) => ids.has(option.id))
    .slice(0, 6)
    .map(({ label }) => ({ label, value: label }));
}
function sessionGate(s: Session, removal = false) {
  requireValid(
    allowed(s),
    removal
      ? "People can be removed only from a scheduled or in-progress training session."
      : "People can be added only to a scheduled or in-progress training session.",
  );
}
function eligibility(s: Session, p: Person, participants: Participant[]) {
  sessionGate(s);
  requireValid(p.status === "active", unavailable);
  const existing = participants.find(
    (x) => x.membership_id === p.membership_id,
  );
  if (existing)
    throw new ScheduleRefusal(
      existing.status === "cancelled"
        ? visible(p.display_name!) +
            " was removed from " +
            visible(s.title) +
            ". Add them again on the session page."
        : visible(p.display_name!) +
            " is already a participant in " +
            visible(s.title) +
            ".",
    );
  requireValid(
    s.capacity === null ||
      participants.filter((x) => x.status !== "cancelled").length < s.capacity,
    "This training session is full.",
  );
}
function removalEligibility(
  s: Session,
  p: Person,
  participants: Participant[],
) {
  sessionGate(s, true);
  requireValid(p.status === "active", unavailable);
  const matches = participants.filter(
    (x) => x.membership_id === p.membership_id,
  );
  const name = visible(p.display_name!);
  const title = visible(s.title);
  requireValid(matches.length <= 1, unavailable);
  const current = matches[0];
  requireValid(current, name + " is not a participant in " + title + ".");
  requireValid(
    current.status !== "cancelled",
    name + " is already removed from " + title + ".",
  );
  requireValid(
    current.status !== "completed",
    name +
      " is marked completed in " +
      title +
      ". Change this on the training session page.",
  );
  requireValid(
    removable(current.status) && uuid.safeParse(current.id).success,
    unavailable,
  );
  return { id: current.id, status: current.status };
}
function snapshot(
  s: SessionEntry,
  p: PersonEntry,
  participants: Participant[],
) {
  const a = s.session;
  return hash({
    session: {
      id: a.id,
      title: a.title,
      status: a.status,
      capacity: a.capacity,
      site_unit_id: a.site_unit_id,
      course_version_id: a.course_version_id,
      scheduled_start: a.scheduled_start,
      updated_at: a.updated_at,
      course: s.course,
      version: s.version,
    },
    person: p.person,
    participants: participants.map(
      ({ id, membership_id, status, updated_at }) => ({
        id,
        membership_id,
        status,
        updated_at,
      }),
    ),
  });
}
type Result =
  | (ReturnType<typeof fail> & { questionCard?: WorkspaceQuestionCard })
  | {
      ok: true;
      trainingParticipantPlan: TrainingParticipantPlan;
      preview: {
        title: string;
        target: string;
        changes: { label: string; value: string }[];
        note: string;
      };
    };
export async function prepareWorkspaceTrainingParticipant(
  c: Context & { userTexts: readonly string[]; awaiting?: string | null },
): Promise<Result> {
  try {
    const removal = removing(c);
    const site = await access(c, removal);
    const latest = c.userTexts.at(-1) ?? "";
    if (withdrawn(latest)) return fail("OK, I won't make that change.");
    if (!removal && removeIntent(latest))
      return fail("Remove participants on the training session page.");
    const [list, persons] = await Promise.all([sessions(c), directory(c)]);
    const r = requestFrom(c.userTexts, list, persons, c.awaiting, removal);
    if (!r)
      return fail("Make one explicit training session participant request.");
    if (r.multiple)
      return fail(
        removal
          ? "Remove one person per request."
          : "Add one person per request.",
      );
    if (r.refused)
      return fail("Make an unconditional training participant request.");
    const s = findSession(
      r.session,
      list,
      c.proposal.training_participant.session,
    );
    if (!s)
      return question(
        "training_participant_session",
        "Which training session?",
        strictNameOptions(list)
          .filter((o) => list.some((x) => x.id === o.id && allowed(x.session)))
          .slice(0, 6)
          .map((o) => ({ label: o.label, value: o.label })),
      );
    sessionGate(s.session, removal);
    const participants = await rows(c, "training_session_participants", {
      session_id: s.id,
    });
    const p = resolve(
      r.person,
      persons,
      c.proposal.training_participant.person,
      r.personReply,
    );
    if (!p && !removal)
      requireValid(
        s.session.capacity === null ||
          participants.filter((x) => x.status !== "cancelled").length <
            s.session.capacity,
        "This training session is full.",
      );
    if (!p)
      return question(
        "training_participant_person",
        removal
          ? "Who should I remove from " + visible(s.name) + "?"
          : "Who should I add to " + visible(s.name) + "?",
        removal
          ? removalPersonOptions(r.person, persons, participants)
          : personOptions(r.person, persons),
      );
    const common = {
      siteId: site.id,
      sessionId: s.id,
      personId: p.id,
      preparedAt: Date.now(),
      snapshotHash: snapshot(s, p, participants),
    };
    let plan: TrainingParticipantPlan;
    let priorStatus: RemovableParticipantStatus | undefined;
    if (removal) {
      const current = removalEligibility(s.session, p.person, participants);
      priorStatus = current.status;
      plan = {
        ...common,
        operation: "remove_session_participant",
        participantId: current.id,
        participantStatus: current.status,
      };
    } else {
      eligibility(s.session, p.person, participants);
      plan = { operation: "add_session_participant", ...common };
    }
    return {
      ok: true,
      trainingParticipantPlan: plan,
      preview: {
        title: removal
          ? "Remove training session participant"
          : "Add training session participant",
        target: "Training",
        changes: [
          { label: "Session", value: visible(s.name) },
          { label: "Course", value: visible(s.course) + " · v" + s.version },
          { label: "Date", value: dateLabel(s.session.scheduled_start) },
          {
            label: "Session status",
            value:
              s.session.status === "in_progress" ? "In progress" : "Scheduled",
          },
          { label: "Person", value: visible(p.name) },
          ...(removal && priorStatus
            ? [
                {
                  label: "Current participant status",
                  value: priorStatus[0]!.toUpperCase() + priorStatus.slice(1),
                },
                { label: "Status after removal", value: "Cancelled" },
              ]
            : [
                { label: "Status after adding", value: "Invited" },
                {
                  label: "Places used",
                  value:
                    String(
                      participants.filter((x) => x.status !== "cancelled")
                        .length,
                    ) +
                    (s.session.capacity === null
                      ? ""
                      : " / " + s.session.capacity),
                },
              ]),
        ],
        note: removal
          ? "The person can be restored with the status dropdown on the training session page."
          : "The person can be removed on the training session page.",
      },
    };
  } catch (e) {
    return exception(e);
  }
}
export function trainingParticipantCancelledSince(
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
        (m) =>
          m.role === "user" &&
          (withdrawn(m.content) ||
            !!correction(m.content) ||
            /^my answers:/i.test(m.content) ||
            /^(?:add|invite|remove)\b/i.test(
              stripLifecycleRequestOpening(m.content),
            )),
      )
  );
}
async function state(c: Context, p: TrainingParticipantPlan) {
  requireValid(
    p.operation ===
      (removing(c)
        ? "remove_session_participant"
        : "add_session_participant") &&
      (p.operation !== "remove_session_participant" ||
        (uuid.safeParse(p.participantId).success &&
          removable(p.participantStatus))) &&
      uuid.safeParse(p.sessionId).success &&
      uuid.safeParse(p.personId).success &&
      Number.isFinite(p.preparedAt),
    unavailable,
  );
  const site = await access(c, p.operation === "remove_session_participant");
  requireValid(site.id === p.siteId, unavailable);
  const [list, persons] = await Promise.all([sessions(c), directory(c)]);
  const s = list.find((x) => x.id === p.sessionId),
    person = persons.find((x) => x.id === p.personId);
  requireValid(s && person, unavailable);
  sessionGate(s.session, p.operation === "remove_session_participant");
  const participants = await rows(c, "training_session_participants", {
    session_id: s.id,
  });
  return { s, person, participants };
}
type State = Awaited<ReturnType<typeof state>>;
function matching(p: TrainingParticipantPlan, data: State, id?: string) {
  if (p.operation === "remove_session_participant") {
    const matches = data.participants.filter(
      (x) => x.membership_id === p.personId,
    );
    const row = matches[0];
    if (
      matches.length !== 1 ||
      !row ||
      row.id !== p.participantId ||
      (id && row.id !== id) ||
      row.status !== "cancelled" ||
      !Number.isFinite(Date.parse(row.updated_at)) ||
      Date.parse(row.updated_at) < p.preparedAt
    )
      return null;
    return row;
  }
  if (
    data.s.session.capacity !== null &&
    data.participants.filter((x) => x.status !== "cancelled").length >
      data.s.session.capacity
  )
    return null;
  const matches = data.participants.filter(
    (x) => x.membership_id === p.personId,
  );
  const m = matches[0];
  if (
    matches.length !== 1 ||
    !m ||
    m.status !== "invited" ||
    !uuid.safeParse(m.id).success ||
    Date.parse(m.created_at) < p.preparedAt ||
    !Number.isFinite(Date.parse(m.created_at)) ||
    (id && m.id !== id)
  )
    return null;
  return m;
}
function result(data: State, m: Participant) {
  return {
    ok: true as const,
    id: m.id,
    href: "/platform/training/sessions/" + data.s.id,
    label: visible(data.person.name + " · " + data.s.name),
  };
}
const attempts = new Map<string, number>();
export async function validateTrainingParticipantReceipt(
  c: Context,
  p: TrainingParticipantPlan,
  id: string,
) {
  try {
    const data = await state(c, p);
    const m = matching(p, data, id);
    return m ? result(data, m) : fail(uncertain);
  } catch (e) {
    return exception(e);
  }
}
export async function applyWorkspaceTrainingParticipant(
  c: Context,
  p: TrainingParticipantPlan,
  approval: string,
) {
  const key = "training:" + c.organisationId + ":" + p.sessionId;
  if (locks.has(key))
    return fail("This training session is still being updated.");
  locks.add(key);
  try {
    const data = await state(c, p);
    const attempt = hash([key, approval]);
    for (const [k, v] of attempts) if (v < Date.now()) attempts.delete(k);
    if (attempts.has(attempt)) {
      const m = matching(p, data);
      return m ? result(data, m) : fail(uncertain);
    }
    if (p.operation === "remove_session_participant") {
      // Cancellation is idempotent: an already-cancelled signed row can be
      // confirmed read-only even in a fresh worker. A restored/moved row,
      // different participant or stale snapshot must never call the RPC again.
      const recovered = matching(p, data);
      if (recovered) return result(data, recovered);
      requireValid(
        snapshot(data.s, data.person, data.participants) === p.snapshotHash,
        uncertain,
      );
      const current = removalEligibility(
        data.s.session,
        data.person.person,
        data.participants,
      );
      requireValid(
        current.id === p.participantId &&
          current.status === p.participantStatus,
        stale,
      );
      attempts.set(attempt, Date.now() + 30 * 60 * 1000);
      let response;
      try {
        response = await c.supabase.rpc("remove_training_session_participant", {
          target_session_id: p.sessionId,
          target_participant_id: p.participantId,
        });
      } catch {
        response = null;
      }
      if (response?.error) {
        if (response.error.code === "42501") return fail(denied);
        if (response.error.code === "P0002") return fail(unavailable);
        return fail(uncertain);
      }
      if (response && response.data !== true) return fail(uncertain);
      const after = await state(c, p);
      const row = matching(p, after);
      return row ? result(after, row) : fail(uncertain);
    }
    eligibility(data.s.session, data.person.person, data.participants);
    requireValid(
      snapshot(data.s, data.person, data.participants) === p.snapshotHash,
      stale,
    );
    attempts.set(attempt, Date.now() + 30 * 60 * 1000);
    let response;
    try {
      response = await c.supabase.rpc("add_training_session_participant", {
        target_session_id: p.sessionId,
        target_membership_id: p.personId,
      });
    } catch {
      response = null;
    }
    if (response?.error && response.error.code !== "23505") {
      if (response.error.code === "42501") return fail(denied);
      if (["23503", "P0002"].includes(response.error.code))
        return fail(unavailable);
      return fail(uncertain);
    }
    const id = uuid.safeParse(response?.data);
    if (response && !response.error && !id.success) return fail(uncertain);
    const after = await state(c, p);
    const m = matching(p, after, id.success ? id.data : undefined);
    // A lost or duplicate response is accepted only by matching the invited row.
    return m ? result(after, m) : fail(uncertain);
  } catch (e) {
    return exception(e);
  } finally {
    locks.delete(key);
  }
}
