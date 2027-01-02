import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { emptyTrainingParticipantProposal } from "@/platform/ai/workspace-interactive";
import {
  LIFECYCLE_REQUEST_OPENINGS,
  LIFECYCLE_REQUEST_ENDINGS,
} from "@/app/(platform)/platform/leanai/assistant/strict-name-match";
import {
  prepareWorkspaceTrainingParticipant,
  trainingParticipantRoutingIntent,
  trainingParticipantRoute,
} from "@/app/(platform)/platform/leanai/assistant/training-session-participant-plan";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { permission, entitlement, trial } = vi.hoisted(() => ({
  permission: vi.fn(),
  entitlement: vi.fn(),
  trial: vi.fn(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn(),
  currentMemberHasScopedPermission: vi.fn(),
  currentMemberHasOrganisationScopedPermission: permission,
  currentMemberHasGrantPermission: vi.fn(),
}));
vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: entitlement,
}));
vi.mock("@/modules/trial/load", () => ({
  loadCurrentOrganisationTrial: trial,
}));
type Row = Record<string, unknown>;
const sessionTitle = "Fire safety refresher",
  personName = "Sam Jones";
const request = "Remove " + personName + " from " + sessionTitle;
function fixture() {
  const organisationId = randomUUID(),
    membershipId = randomUUID(),
    siteId = randomUUID(),
    otherSite = randomUUID(),
    personId = randomUUID(),
    versionId = randomUUID(),
    courseId = randomUUID(),
    sessionId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [
      { id: siteId, name: "Packing", code: "PACK" },
      { id: otherSite, name: "Other", code: "OTHER" },
    ],
    locked: false,
  };
  const session: Row = {
    id: sessionId,
    organisation_id: organisationId,
    site_unit_id: siteId,
    title: sessionTitle,
    course_version_id: versionId,
    scheduled_start: "2027-01-12T12:00:00Z",
    status: "scheduled",
    capacity: 3,
    updated_at: "2027-01-01T00:00:00Z",
  };
  const participantId = randomUUID();
  const participants: Row[] = [
    {
      id: participantId,
      organisation_id: organisationId,
      session_id: sessionId,
      membership_id: personId,
      status: "invited",
      created_at: "2027-01-01T00:00:00Z",
      updated_at: "2027-01-01T00:00:00Z",
    },
    {
      id: randomUUID(),
      organisation_id: organisationId,
      session_id: sessionId,
      membership_id: membershipId,
      status: "attended",
      created_at: "2027-01-01T00:00:00Z",
      updated_at: "2027-01-01T00:00:00Z",
    },
  ];
  const directory = [
    {
      membership_id: personId,
      display_name: personName,
      status: "active",
      primary_unit_name: "Packing",
    },
    {
      membership_id: membershipId,
      display_name: "Alex Owner",
      status: "active",
      primary_unit_name: "Packing",
    },
  ];
  const tables: Record<string, Row[]> = {
    training_sessions: [session],
    ci_projects: [],
    training_course_versions: [
      {
        id: versionId,
        organisation_id: organisationId,
        course_id: courseId,
        version_number: 1,
      },
    ],
    training_courses: [
      { id: courseId, organisation_id: organisationId, name: "Fire safety" },
    ],
    training_session_participants: participants,
  };
  const from = vi.fn((table: string) => {
    if (!(table in tables)) throw Error("Unexpected table " + table);
    let found = tables[table]!;
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => {
        found = found.filter((x) => x[k] === v);
        return q;
      },
      in: (k: string, v: unknown[]) => {
        found = found.filter((x) => v.includes(x[k]));
        return q;
      },
      order: () => q,
      range: async (a: number, b: number) => ({
        data: structuredClone(found.slice(a, b + 1)),
        error: null,
      }),
    };
    return q;
  });
  const billing = {
    organisation_id: organisationId,
    organisation_status: "active",
    plan_code: "professional",
    billing_state: "active",
  };
  const write = vi.fn(async (name: string) => {
    throw Error("Preparation must not write: " + name);
  });
  const rpc = vi.fn(async (name: string, args: Row) => {
    if (name === "get_people_directory") {
      expect(args.target_site_unit_id).toBe(siteId);
      return {
        data: {
          people: directory,
          total_count: directory.length,
          page_size: 100,
        },
        error: null,
      };
    }
    if (name === "get_current_organisation_billing")
      return { data: [billing], error: null };
    return write(name);
  });
  const proposal = emptyTrainingParticipantProposal(
    "training.remove_session_participant",
  );
  if (!proposal || proposal.type !== "training.remove_session_participant")
    throw Error("Bad proposal");
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId,
    membershipId,
    proposal,
  };
  const prepare = (texts: string | string[], awaiting?: string) =>
    prepareWorkspaceTrainingParticipant({
      ...c,
      userTexts: Array.isArray(texts) ? texts : [texts],
      ...(awaiting ? { awaiting } : {}),
    });
  return {
    c,
    prepare,
    write,
    session,
    participants,
    directory,
    tables,
    personId,
    sessionId,
    siteId,
    otherSite,
    billing,
    participantId,
  };
}
beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
  vi.resetAllMocks();
  permission.mockResolvedValue(true);
  entitlement.mockResolvedValue({ ok: true });
  trial.mockResolvedValue({
    active: true,
    readOnly: false,
    status: "provisioned",
    expiresAt: "2099-01-01",
  });
});
afterEach(() => vi.unstubAllEnvs());
function prompt(r: Awaited<ReturnType<ReturnType<typeof fixture>["prepare"]>>) {
  return r.ok ? null : r.questionCard?.questions[0]?.prompt;
}
const card = (q: string, a: string) => "My answers: 1) " + q + " → " + a;
describe("Step 44 training removal", () => {
  it("generates exact names, all grammar, openings and endings, and negative longer-name controls", async () => {
    const f = fixture();
    let count = 0;
    const forms = [
      (p: string, s: string) => "Remove " + p + " from " + s,
      (p: string, s: string) => "Remove " + p + " from the session " + s,
      (p: string, s: string) =>
        "Remove " + p + " from the training session " + s,
      (p: string, s: string) =>
        "Remove " + p + " from the " + s + " training session",
      (p: string, s: string) =>
        "Remove " + p + " from " + s + " course session",
      ...["from", "of", "in"].map(
        (conn) => (p: string, s: string) =>
          "Remove " + p + " as a participant " + conn + " " + s,
      ),
    ];
    const seps = [" ", ", ", ". ", "; ", " - ", "... ", "… ", "\n"];
    const check = async (req: string, person = f.personId) => {
      expect(await trainingParticipantRoutingIntent(f.c, req), req).toBe(true);
      const r = await f.prepare(req);
      expect(r.ok, req).toBe(true);
      if (r.ok) {
        expect(r.trainingParticipantPlan.sessionId).toBe(f.sessionId);
        expect(r.trainingParticipantPlan.personId).toBe(person);
        expect(r.trainingParticipantPlan.operation).toBe(
          "remove_session_participant",
        );
        const preview = JSON.stringify(r.preview);
        expect(preview).toContain("Cancelled");
        expect(preview).toContain("status dropdown");
        expect(preview).not.toContain(f.sessionId);
        expect(preview).not.toContain(f.personId);
      }
      count++;
    };
    for (const form of forms) {
      for (const [p, s] of [
        [personName, sessionTitle],
        [personName.toUpperCase(), sessionTitle.toUpperCase()],
        ["Sam  Jones", "Fire  safety refresher"],
        ["Me", sessionTitle],
        [personName, sessionTitle + " on 12 Jan"],
        ['"Sam Jones"', '"Fire safety refresher"'],
      ])
        await check(form(p!, s!), p === "Me" ? f.c.membershipId : f.personId);
      for (const [i, opening] of LIFECYCLE_REQUEST_OPENINGS.entries())
        await check(
          opening + seps[i % seps.length] + form(personName, sessionTitle),
        );
      for (const [i, ending] of LIFECYCLE_REQUEST_ENDINGS.entries())
        await check(
          form(personName, sessionTitle) + seps[i % seps.length] + ending + "?",
        );
    }
    for (const suffix of [
      " Phase Two",
      " (night)",
      " + North",
      " and more",
      " / East",
    ]) {
      for (const req of [
        request + suffix,
        "Remove " + personName + suffix + " from " + sessionTitle,
      ]) {
        expect((await f.prepare(req)).ok, req).toBe(false);
        count++;
      }
    }
    for (const token of [" from ", " to ", ": ", " - "]) {
      f.session.title = "Safety" + token + "Quality";
      f.directory[0]!.display_name = "Sam" + token + "Jones";
      await check(
        "Remove " + f.directory[0]!.display_name + " from " + f.session.title,
      );
    }
    f.session.title = "Operator’s safety";
    f.directory[0]!.display_name = "Sam O’Neil";
    await check("Remove Sam O'Neil from Operator's safety");
    expect(f.write).not.toHaveBeenCalled();
    expect(count).toBe(439);
    process.stdout.write(`Step 44 removal name/grammar rows: ${count}\n`);
  }, 30000);

  it("guides missing, ambiguous, and corrected slots using only the selected session's participants", async () => {
    const f = fixture();
    let rows = 0;
    const q = "Which training session?";
    const p = "Who should I remove from " + sessionTitle + "?";
    const missing = await f.prepare("Remove a training participant");
    expect(prompt(missing)).toBe(q);
    const askPerson = await f.prepare("Remove someone from " + sessionTitle);
    expect(prompt(askPerson)).toBe(p);
    rows += 2;
    for (const reply of [sessionTitle, card(q, sessionTitle)]) {
      expect(
        (
          await f.prepare(
            ["Remove Sam Jones as a participant", reply],
            "training_participant_session",
          )
        ).ok,
      ).toBe(true);
      rows++;
    }
    for (const reply of [personName, card(p, personName)]) {
      expect(
        (
          await f.prepare(
            ["Remove from " + sessionTitle, reply],
            "training_participant_person",
          )
        ).ok,
      ).toBe(true);
      rows++;
    }
    for (const s of [sessionTitle, card(q, sessionTitle)])
      for (const a of [personName, card(p, personName)]) {
        expect(
          (
            await f.prepare(
              ["Remove a training participant", s, a],
              "training_participant_person",
            )
          ).ok,
        ).toBe(true);
        rows++;
      }
    f.directory.push({
      membership_id: randomUUID(),
      display_name: "Other Employee",
      status: "active",
      primary_unit_name: "Line 2",
    });
    const unknown = await f.prepare(
      "Remove Unknown Person from " + sessionTitle,
    );
    expect(prompt(unknown)).toBe(p);
    if (!unknown.ok) {
      const options = unknown.questionCard?.questions[0]?.options ?? [];
      expect(options.some((x) => x.label.includes(personName))).toBe(true);
      expect(options.some((x) => x.label.includes("Other Employee"))).toBe(
        false,
      );
    }
    rows++;
    // Cancelled people are not offered in the guided picker; a different session's
    // participant must not be selected as though they were on this register.
    f.participants.push({
      ...f.participants[0]!,
      id: randomUUID(),
      membership_id: f.directory[2]!.membership_id,
      status: "cancelled",
    });
    const cancelled = await f.prepare("Remove someone from " + sessionTitle);
    if (!cancelled.ok) {
      const options = cancelled.questionCard?.questions[0]?.options ?? [];
      expect(options.some((x) => x.label.includes("Other Employee"))).toBe(
        false,
      );
      expect(options.some((x) => x.label.includes(personName))).toBe(true);
    }
    f.participants.pop();
    rows++;
    for (const n of ["Sam", "Sam Jone", "Sam Jones Phase Two"]) {
      expect(
        prompt(await f.prepare("Remove " + n + " from " + sessionTitle)),
      ).toBe(p);
      rows++;
    }
    const dup = {
      ...f.directory[0]!,
      membership_id: randomUUID(),
      primary_unit_name: "Line 2",
    };
    f.directory.push(dup);
    f.participants.push({
      ...f.participants[0]!,
      id: randomUUID(),
      membership_id: dup.membership_id,
    });
    const duplicate = await f.prepare(request);
    expect(prompt(duplicate)).toBe(p);
    if (!duplicate.ok) {
      const options = duplicate.questionCard?.questions[0]?.options ?? [];
      expect(options).toHaveLength(2);
      expect(new Set(options.map((x) => x.label)).size).toBe(2);
      const choice = options.find((x) => x.label.includes("Line 2"))!;
      const selected = await f.prepare(
        [request, card(p, choice.value!)],
        "training_participant_person",
      );
      expect(selected.ok).toBe(true);
      if (selected.ok)
        expect(selected.trainingParticipantPlan.personId).toBe(
          dup.membership_id,
        );
      rows++;
    }
    rows++;
    f.participants.pop();
    f.directory.pop();
    for (const correction of [
      "Change the person to Alex Owner",
      "Could you change the person to Alex Owner?",
    ]) {
      const r = await f.prepare([request, correction]);
      expect(r.ok, correction).toBe(true);
      if (r.ok)
        expect(r.trainingParticipantPlan.personId).toBe(f.c.membershipId);
      rows++;
    }
    for (const correction of [
      "Use Unknown course instead",
      "Could you use Unknown course instead, thanks?",
      "Change the person to Unknown Person",
    ]) {
      expect((await f.prepare([request, correction])).ok, correction).toBe(
        false,
      );
      rows++;
    }
    for (const cancel of [
      "Cancel that",
      "Never mind",
      "Not now",
      "No",
      "Cancel that, thanks",
    ]) {
      for (const [initial, field, question] of [
        ["Remove a training participant", "training_participant_session", q],
        [
          "Remove someone from " + sessionTitle,
          "training_participant_person",
          p,
        ],
      ]) {
        for (const reply of [cancel, card(question!, cancel)]) {
          const r = await f.prepare([initial!, reply], field);
          expect(r.ok, reply).toBe(false);
          expect(prompt(r), reply).toBeUndefined();
          rows++;
        }
      }
    }
    const dupSession = {
      ...f.session,
      id: randomUUID(),
      scheduled_start: "2027-01-13T12:00:00Z",
    };
    f.tables.training_sessions!.push(dupSession);
    f.participants.push({
      ...f.participants[0]!,
      id: randomUUID(),
      session_id: dupSession.id,
    });
    const sessions = await f.prepare(request);
    expect(prompt(sessions)).toBe(q);
    if (!sessions.ok) {
      const options = sessions.questionCard?.questions[0]?.options ?? [];
      expect(options).toHaveLength(2);
      expect(new Set(options.map((x) => x.label)).size).toBe(2);
      const chosen = options.find((x) => x.label.includes("13 Jan"))!;
      const selected = await f.prepare(
        [request, card(q, chosen.value!)],
        "training_participant_session",
      );
      expect(selected.ok).toBe(true);
      if (selected.ok)
        expect(selected.trainingParticipantPlan.sessionId).toBe(dupSession.id);
      rows += 2;
    }
    f.participants.pop();
    f.tables.training_sessions!.pop();
    for (const invalid of [
      "Remove Sam and Jo from " + sessionTitle,
      request + " if ready",
      "Don't " + request.toLowerCase(),
      request + ". Not now",
      "Remove Sam Jones and Alex Owner from " + sessionTitle,
    ]) {
      expect((await f.prepare(invalid)).ok, invalid).toBe(false);
      rows++;
    }
    expect(f.write).not.toHaveBeenCalled();
    expect(rows).toBe(49);
    process.stdout.write(`Step 44 removal guidance/correction rows: ${rows}\n`);
  });

  it("enforces session and participant status, permission, entitlement and site gates with no writes", async () => {
    let count = 0;
    for (const status of [
      "scheduled",
      "in_progress",
      "completed",
      "cancelled",
    ]) {
      const f = fixture();
      f.session.status = status;
      expect((await f.prepare(request)).ok, status).toBe(
        ["scheduled", "in_progress"].includes(status),
      );
      expect(f.write).not.toHaveBeenCalled();
      count++;
    }
    for (const status of [
      "invited",
      "attended",
      "absent",
      "completed",
      "cancelled",
      "missing",
    ]) {
      const f = fixture();
      if (status === "missing") f.participants.shift();
      else f.participants[0]!.status = status;
      const r = await f.prepare(request);
      expect(r.ok, status).toBe(
        ["invited", "attended", "absent"].includes(status),
      );
      if (!r.ok)
        expect(r.message).toContain(
          status === "missing"
            ? "not a participant"
            : status === "completed"
              ? "marked completed"
              : "already removed",
        );
      expect(f.write).not.toHaveBeenCalled();
      count++;
    }
    const full = fixture();
    full.session.capacity = 1;
    expect((await full.prepare(request)).ok).toBe(true);
    count++;
    for (const placement of ["other", "global", "foreign"]) {
      const f = fixture();
      if (placement === "foreign") f.session.organisation_id = randomUUID();
      else f.session.site_unit_id = placement === "other" ? f.otherSite : null;
      expect((await f.prepare(request)).ok, placement).toBe(
        placement === "global",
      );
      expect(f.write).not.toHaveBeenCalled();
      count++;
    }
    const inactive = fixture();
    inactive.directory[0]!.status = "inactive";
    expect((await inactive.prepare(request)).ok).toBe(false);
    count++;
    for (const gate of [
      "permission",
      "entitlement",
      "readonly",
      "expired",
      "subscription",
    ]) {
      const f = fixture();
      permission.mockResolvedValue(gate !== "permission");
      entitlement.mockResolvedValue(
        gate === "entitlement" ? { ok: false, error: "Denied" } : { ok: true },
      );
      trial.mockResolvedValue(
        gate === "subscription"
          ? { active: false }
          : {
              active: true,
              readOnly: gate === "readonly",
              status: "provisioned",
              expiresAt: gate === "expired" ? "2020-01-01" : "2099-01-01",
            },
      );
      if (gate === "subscription") f.billing.plan_code = "";
      for (const req of [
        request,
        "Remove someone from " + sessionTitle,
        "Remove a training participant",
      ]) {
        const r = await f.prepare(req);
        expect(r.ok, gate).toBe(false);
        expect(prompt(r), gate).toBeUndefined();
        count++;
      }
      expect(f.write).not.toHaveBeenCalled();
    }
    permission.mockResolvedValue(true);
    entitlement.mockResolvedValue({ ok: true });
    trial.mockResolvedValue({
      active: true,
      readOnly: false,
      status: "provisioned",
      expiresAt: "2099-01-01",
    });
    const all = fixture();
    expect(
      (
        await prepareWorkspaceTrainingParticipant({
          ...all.c,
          site: {
            mode: "all",
            activeSiteId: null,
            sites: all.c.site.sites,
            locked: false,
          },
          userTexts: [request],
        })
      ).ok,
    ).toBe(false);
    count++;
    trial.mockResolvedValue({ active: false });
    const subscribed = fixture();
    expect((await subscribed.prepare(request)).ok).toBe(true);
    expect(subscribed.write).not.toHaveBeenCalled();
    count++;
    expect(count).toBe(32);
    process.stdout.write(`Step 44 removal status/access rows: ${count}\n`);
  });

  it("routes only explicit or grounded removal, and asks on collision", async () => {
    const f = fixture();
    expect((await trainingParticipantRoute(f.c, request)).kind).toBe(
      "training",
    );
    for (const req of [
      "Show training sessions",
      "Remove a metric from " + sessionTitle,
      "Remove Scrap from " + sessionTitle,
      "Remove Sam Jones from " + sessionTitle + " advanced",
      "Record training completion for Sam",
    ])
      expect(await trainingParticipantRoutingIntent(f.c, req), req).toBe(false);
    f.tables.ci_projects!.push({
      id: randomUUID(),
      organisation_id: f.c.organisationId,
      site_unit_id: f.siteId,
      title: sessionTitle,
      project_number: "PROJ-2026-0007",
    });
    expect(await trainingParticipantRoute(f.c, request)).toMatchObject({
      kind: "ambiguous",
      projectRequest: null,
    });
    expect(f.write).not.toHaveBeenCalled();
    process.stdout.write("Step 44 removal routing rows: 7\n");
  });
});
