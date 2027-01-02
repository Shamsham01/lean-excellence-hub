import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  emptyTrainingParticipantProposal,
  emptyProjectMetricProposal,
  parseWorkspaceRecordProposal,
} from "@/platform/ai/workspace-interactive";
import {
  LIFECYCLE_REQUEST_OPENINGS,
  LIFECYCLE_REQUEST_ENDINGS,
} from "@/app/(platform)/platform/leanai/assistant/strict-name-match";
import {
  prepareWorkspaceTrainingParticipant,
  trainingParticipantRoutingIntent,
  trainingParticipantRoute,
} from "@/app/(platform)/platform/leanai/assistant/training-session-participant-plan";
import {
  signWorkspaceApproval,
  applyValidatedWorkspaceProposal,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
import { decisionApprovalLabel } from "@/components/leanai/leanai-workspace-cards";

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
const request = "Add " + personName + " to " + sessionTitle;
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
  const participants: Row[] = [];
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
  const mode = {
    lost: false,
    duplicate: false,
    wrongStatus: false,
    old: false,
    noWrite: false,
  };
  const write = vi.fn(async (name: string, args: Row) => {
    if (name !== "add_training_session_participant")
      throw Error("Forbidden RPC " + name);
    const row = {
      id: randomUUID(),
      organisation_id: organisationId,
      session_id: args.target_session_id,
      membership_id: args.target_membership_id,
      status: mode.wrongStatus ? "attended" : "invited",
      created_at: mode.old
        ? "2020-01-01T00:00:00Z"
        : new Date(Date.now() + 10).toISOString(),
      updated_at: new Date().toISOString(),
    };
    if (!mode.noWrite) participants.push(row);
    if (mode.lost) throw Error("lost");
    if (mode.duplicate)
      return { data: null, error: { code: "23505", message: "raw" } };
    return { data: row.id, error: null };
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
    return write(name, args);
  });
  const proposal = emptyTrainingParticipantProposal();
  if (!proposal || proposal.type !== "training.add_session_participant")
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
    mode,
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
async function approval(f: ReturnType<typeof fixture>) {
  const r = await f.prepare(request);
  if (!r.ok) throw Error(r.message);
  const b = {
    ...f.c,
    siteMode: "site",
    siteUnitId: f.siteId,
    sessionId: randomUUID(),
    turnId: randomUUID(),
    proposalKey: randomUUID(),
  };
  const token = signWorkspaceApproval(b, {
    trainingParticipantPlan: r.trainingParticipantPlan,
  });
  expect(token).toBeTruthy();
  const input = { ...b, approvalToken: token! };
  return {
    input,
    plan: r.trainingParticipantPlan,
    apply: () => applyValidatedWorkspaceProposal({ ...f.c, input }),
  };
}
describe("Step 43 training participant", () => {
  it("strict payload and approval label", () => {
    const base = emptyTrainingParticipantProposal()!;
    expect(
      parseWorkspaceRecordProposal({
        ...base,
        training_participant: { session: sessionTitle, person: personName },
      })?.type,
    ).toBe("training.add_session_participant");
    for (const payload of [
      { session: sessionTitle },
      { session: randomUUID(), person: personName },
      { session: sessionTitle, person: "<b>Sam</b>" },
      { session: sessionTitle, person: personName, extra: "x" },
    ])
      expect(
        parseWorkspaceRecordProposal({
          ...base,
          training_participant: payload,
        }),
      ).toBeUndefined();
    expect(decisionApprovalLabel("training.add_session_participant")).toBe(
      "Approve & Add Participant",
    );
  });
  it("generated exact name and valid wording matrix", async () => {
    const f = fixture();
    let count = 0;
    const forms = [
      (p: string, s: string) => "Add " + p + " to the session " + s,
      (p: string, s: string) => "Add " + p + " to the training session " + s,
      (p: string, s: string) =>
        "Add " + p + " to the " + s + " training session",
      (p: string, s: string) => "Add " + p + " as a participant to " + s,
      (p: string, s: string) => "Add " + p + " as a participant in " + s,
      (p: string, s: string) => "Add " + p + " as a participant of " + s,
      (p: string, s: string) => "Invite " + p + " to " + s,
    ];
    const seps = [" ", ", ", ". ", "; ", " - ", "... ", "… ", "\n"];
    for (const form of forms) {
      for (const [p, s] of [
        [personName, sessionTitle],
        [personName.toUpperCase(), sessionTitle.toUpperCase()],
        ["Sam   Jones", "Fire   safety refresher"],
        ["Me", sessionTitle],
        [personName, sessionTitle + " on 12 Jan"],
      ]) {
        const req = form(p!, s!);
        const r = await f.prepare(req);
        expect(r.ok, req).toBe(true);
        if (r.ok)
          expect(r.trainingParticipantPlan.personId).toBe(
            p === "Me" ? f.c.membershipId : f.personId,
          );
        count++;
      }
      for (const [i, opening] of LIFECYCLE_REQUEST_OPENINGS.entries()) {
        const req =
          opening + seps[i % seps.length] + form(personName, sessionTitle);
        expect((await f.prepare(req)).ok, req).toBe(true);
        count++;
      }
      for (const [i, ending] of LIFECYCLE_REQUEST_ENDINGS.entries()) {
        const req =
          form(personName, sessionTitle) + seps[i % seps.length] + ending + "?";
        expect((await f.prepare(req)).ok, req).toBe(true);
        count++;
      }
    }
    for (const suffix of [
      " Phase Two",
      " (night)",
      " + North",
      " and more",
      " / East",
    ]) {
      expect(
        (await f.prepare("Add " + personName + " to " + sessionTitle + suffix))
          .ok,
      ).toBe(false);
      expect(
        (await f.prepare("Add " + personName + suffix + " to " + sessionTitle))
          .ok,
      ).toBe(false);
      count += 2;
    }
    for (const token of [" to ", " in ", ": ", " - "]) {
      f.session.title = "Safety" + token + "Quality";
      f.directory[0]!.display_name = "Sam" + token + "Jones";
      expect(
        (
          await f.prepare(
            "Add " + f.directory[0]!.display_name + " to " + f.session.title,
          )
        ).ok,
      ).toBe(true);
      count++;
    }
    // A literal full title containing the grammar's session suffix wins.
    f.session.title = sessionTitle;
    f.directory[0]!.display_name = personName;
    const literal = {
      ...f.session,
      id: randomUUID(),
      title: sessionTitle + " training session",
    };
    f.tables.training_sessions!.push(literal);
    const literalResult = await f.prepare(
      "Add Sam Jones to the " + literal.title,
    );
    expect(literalResult.ok).toBe(true);
    if (literalResult.ok)
      expect(literalResult.trainingParticipantPlan.sessionId).toBe(literal.id);
    f.tables.training_sessions!.pop();
    count++;
    f.session.title = "Operator’s safety";
    f.directory[0]!.display_name = "Sam O’Neil";
    expect((await f.prepare("Add Sam O'Neil to Operator's safety")).ok).toBe(
      true,
    );
    count++;
    expect(f.write).not.toHaveBeenCalled();
    console.info("Step 43 name/wording rows:", count);
  }, 30000);
  it("guided flow, ambiguous names, correction and withdrawal matrix", async () => {
    const f = fixture();
    let count = 0;
    const q = "Which training session?",
      p = "Who should I add to " + sessionTitle + "?";
    expect(prompt(await f.prepare("Add a training participant"))).toBe(q);
    expect(prompt(await f.prepare("Add someone to " + sessionTitle))).toBe(p);
    for (const s of [sessionTitle, card(q, sessionTitle)])
      for (const person of [personName, card(p, personName)]) {
        const result = await f.prepare(
          ["Add a training participant", s, person],
          "training_participant_person",
        );
        expect(result.ok).toBe(true);
        count++;
      }
    for (const cancel of [
      "Cancel that",
      "Never mind",
      "Not now",
      "No",
      "Cancel that, thanks",
    ]) {
      for (const a of [cancel, card(q, cancel), card(p, cancel)]) {
        expect(
          (
            await f.prepare(
              ["Add someone to " + sessionTitle, a],
              "training_participant_person",
            )
          ).ok,
        ).toBe(false);
        count++;
      }
    }
    for (const name of ["Sam", "Sam Jone", "Sam Jones Phase Two"]) {
      const r = await f.prepare("Add " + name + " to " + sessionTitle);
      expect(prompt(r)).toBe(p);
      count++;
    }
    const second = {
      membership_id: randomUUID(),
      display_name: personName,
      status: "active",
      primary_unit_name: "Line 2",
    };
    f.directory.push(second);
    const duplicate = await f.prepare(request);
    expect(prompt(duplicate)).toBe(p);
    if (!duplicate.ok)
      expect(duplicate.questionCard?.questions[0]?.options).toHaveLength(2);
    count++;
    f.directory.pop();
    for (const text of [
      "Change the person to Alex Owner",
      "Could you change the person to Alex Owner?",
    ]) {
      const r = await f.prepare([request, text]);
      expect(r.ok).toBe(true);
      if (r.ok)
        expect(r.trainingParticipantPlan.personId).toBe(f.c.membershipId);
      count++;
    }
    expect((await f.prepare([request, "Use Unknown course instead"])).ok).toBe(
      false,
    );
    count++;
    const duplicateSession = {
      ...f.session,
      id: randomUUID(),
      scheduled_start: "2027-01-13T12:00:00Z",
    };
    f.tables.training_sessions!.push(duplicateSession);
    const sessions = await f.prepare(request);
    expect(prompt(sessions)).toBe(q);
    if (!sessions.ok) {
      const options = sessions.questionCard?.questions[0]?.options ?? [];
      expect(options).toHaveLength(2);
      expect(new Set(options.map((x) => x.label)).size).toBe(2);
      const chosen = options.find((x) => x.label.includes("13 Jan"))!;
      expect(chosen).toBeTruthy();
      const selected = await f.prepare(
        [request, card(q, chosen.value!)],
        "training_participant_session",
      );
      expect(selected.ok).toBe(true);
      if (selected.ok)
        expect(selected.trainingParticipantPlan.sessionId).toBe(
          duplicateSession.id,
        );
      count += 2;
    }
    f.tables.training_sessions!.pop();
    for (const invalid of [
      "Add Sam and Jo to " + sessionTitle,
      "Add " + personName + " to " + sessionTitle + " if ready",
      "Don't add " + personName + " to " + sessionTitle,
      "Remove " + personName + " from " + sessionTitle,
    ]) {
      expect((await f.prepare(invalid)).ok).toBe(false);
      count++;
    }
    const named = await f.prepare(
      ["Add Sam Jones as a participant", sessionTitle],
      "training_participant_session",
    );
    expect(named.ok).toBe(true);
    count++;
    const personMissing = await f.prepare(
      ["Add to " + sessionTitle, personName],
      "training_participant_person",
    );
    expect(personMissing.ok).toBe(true);
    count++;
    expect(
      (
        await f.prepare([
          request,
          "Could you use Unknown course instead, thanks?",
        ])
      ).ok,
    ).toBe(false);
    count++;
    expect((await f.prepare(request + ". Not now")).ok).toBe(false);
    count++;
    expect(f.write).not.toHaveBeenCalled();
    console.info("Step 43 guided/correction rows:", count);
  });
  it("status, capacity, site, entitlement and permission matrix", async () => {
    let count = 0;
    for (const status of [
      "scheduled",
      "in_progress",
      "completed",
      "cancelled",
    ]) {
      const f = fixture();
      f.session.status = status;
      expect((await f.prepare(request)).ok).toBe(
        ["scheduled", "in_progress"].includes(status),
      );
      count++;
    }
    for (const status of ["invited", "cancelled"]) {
      const f = fixture();
      f.participants.push({
        id: randomUUID(),
        organisation_id: f.c.organisationId,
        session_id: f.sessionId,
        membership_id: f.personId,
        status,
      });
      expect((await f.prepare(request)).ok).toBe(false);
      count++;
    }
    for (const [capacity, status, ok] of [
      [1, "invited", false],
      [1, "cancelled", true],
      [null, "invited", true],
    ] as const) {
      const f = fixture();
      f.session.capacity = capacity;
      f.participants.push({
        id: randomUUID(),
        organisation_id: f.c.organisationId,
        session_id: f.sessionId,
        membership_id: randomUUID(),
        status,
      });
      expect((await f.prepare(request)).ok).toBe(ok);
      count++;
    }
    for (const placement of ["other", "global", "foreign"]) {
      const f = fixture();
      if (placement === "foreign") f.session.organisation_id = randomUUID();
      else f.session.site_unit_id = placement === "other" ? f.otherSite : null;
      expect((await f.prepare(request)).ok).toBe(placement === "global");
      count++;
    }
    const f = fixture();
    f.directory[0]!.status = "inactive";
    expect((await f.prepare(request)).ok).toBe(false);
    count++;
    permission.mockResolvedValue(false);
    expect((await fixture().prepare(request)).ok).toBe(false);
    count++;
    permission.mockResolvedValue(true);
    entitlement.mockResolvedValue({
      ok: false,
      error: "No training entitlement",
    });
    expect((await fixture().prepare(request)).ok).toBe(false);
    count++;
    entitlement.mockResolvedValue({ ok: true });
    trial.mockResolvedValue({
      active: true,
      readOnly: true,
      status: "provisioned",
      expiresAt: "2099-01-01",
    });
    expect((await fixture().prepare(request)).ok).toBe(false);
    count++;
    trial.mockResolvedValue({ active: false });
    const unsubscribed = fixture();
    unsubscribed.billing.plan_code = "";
    expect((await unsubscribed.prepare(request)).ok).toBe(false);
    count++;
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
    console.info("Step 43 status/access rows:", count);
  });
  it("routing leaves other modules alone", async () => {
    const f = fixture();
    let count = 0;
    for (const t of [
      request,
      "Invite " + personName + " to " + sessionTitle,
      "Add " + personName + " to the " + sessionTitle + " training session",
      "Remove " + personName + " from " + sessionTitle,
    ]) {
      expect(await trainingParticipantRoutingIntent(f.c, t), t).toBe(true);
      count++;
    }
    for (const t of [
      "Show training sessions",
      "Record training completion for Sam",
      "Validate Sam's skill",
      "Add Sam to PROJ-2026-0007 as member",
      "Add containment to PS-0007",
      "Start a training course",
      "Invite Sam to the organisation",
    ]) {
      expect(await trainingParticipantRoutingIntent(f.c, t), t).toBe(false);
      count++;
    }
    console.info("Step 43 routing rows:", count);
  });
});
describe("Step 43 routing review", () => {
  it("does not steal project team wording, including literal session words", async () => {
    const f = fixture();
    f.tables.ci_projects!.push(
      ...["Session redesign", "Training session rollout"].map((title, i) => ({
        id: randomUUID(),
        organisation_id: f.c.organisationId,
        site_unit_id: f.siteId,
        title,
        project_number: i === 0 ? "PROJ-2026-0007" : "PROJ-2026-0008",
      })),
    );
    for (const request of [
      "Add Ada Smith to the team of Session redesign as member",
      "Add Ada Smith to Session redesign project team",
      "Add Ada Smith as contributor on PROJ-2026-0007",
      "Remove Ada Smith from the team of Training session rollout",
      "Add Ada Smith to Training session rollout as owner",
      "Add Ada Smith to Session redesign",
      "Add Ada Smith to Training session rollout",
    ]) {
      const r = await trainingParticipantRoute(f.c, request);
      expect(r.kind, request).toBe("project");
      expect(await trainingParticipantRoutingIntent(f.c, request)).toBe(false);
    }
    for (const names of [
      "Scrap rate and Defects",
      "Scrap rate, Defects",
      "Scrap rate AND Defects",
    ]) {
      expect(
        await trainingParticipantRoute(
          f.c,
          "Add success measures " + names + " to Session redesign",
        ),
      ).toEqual({ kind: "none" });
    }
    expect(
      await trainingParticipantRoutingIntent(
        f.c,
        "Add Ada Smith to Session redesign advanced",
      ),
    ).toBe(false);
  });
  it("routes and prepares the full participant/attendee connector matrix", async () => {
    const f = fixture();
    let rows = 0;
    const forms = [
      ...["a participant", "participant", "an attendee"].flatMap((noun) =>
        ["in", "of", "to", "on"].flatMap((conn) =>
          ["", "the "].map(
            (article) =>
              "as " + noun + " " + conn + " " + article + sessionTitle,
          ),
        ),
      ),
      ...["", "the "].flatMap((article) =>
        ["", " session", " training session", " course session"].map(
          (suffix) => "to " + article + sessionTitle + suffix,
        ),
      ),
    ];
    for (const form of forms)
      for (const opening of ["", "Please ", "Can you "])
        for (const ending of ["", " thanks", ", cheers"]) {
          const request = opening + "Add " + personName + " " + form + ending;
          expect(
            await trainingParticipantRoutingIntent(f.c, request),
            request,
          ).toBe(true);
          const result = await f.prepare(request);
          expect(result.ok, request).toBe(true);
          if (result.ok)
            expect(result.trainingParticipantPlan.sessionId).toBe(f.sessionId);
          rows++;
        }
    console.info("Step 43 review training phrasing rows:", rows);
    const unknown =
      "Add Sam Jones as a participant in Fire safety refresher advanced";
    expect(await trainingParticipantRoutingIntent(f.c, unknown)).toBe(true);
    expect((await f.prepare(unknown)).ok).toBe(false);
    expect(
      await trainingParticipantRoutingIntent(
        f.c,
        "Add Sam Jones to Fire safety refresher advanced",
      ),
    ).toBe(false);
    expect(
      await trainingParticipantRoutingIntent(
        f.c,
        "Add Sam Jones to Session redesign",
      ),
    ).toBe(false);
    expect(
      await trainingParticipantRoutingIntent(
        f.c,
        "Add Sam Jones to Unknown session",
      ),
    ).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });
  it("requires a module choice when exact titles collide", async () => {
    const f = fixture();
    f.tables.ci_projects!.push({
      id: randomUUID(),
      organisation_id: f.c.organisationId,
      site_unit_id: f.siteId,
      title: sessionTitle,
      project_number: "PROJ-2026-0007",
    });
    for (const request of [
      "Add Sam Jones to " + sessionTitle,
      "Add Sam Jones as a participant in " + sessionTitle,
    ]) {
      const route = await trainingParticipantRoute(f.c, request);
      expect(route).toEqual({
        kind: "ambiguous",
        projectRequest: 'Add Sam Jones to the team of "' + sessionTitle + '"',
      });
      expect(await trainingParticipantRoutingIntent(f.c, request)).toBe(false);
    }
    expect(
      await trainingParticipantRoute(
        f.c,
        "Add Sam Jones to the team of " + sessionTitle + " as member",
      ),
    ).toEqual({ kind: "project" });
    expect(
      await trainingParticipantRoute(
        f.c,
        "Remove Sam Jones from " + sessionTitle,
      ),
    ).toEqual({
      kind: "ambiguous",
      projectRequest: null,
      operation: "remove_session_participant",
    });
    expect(f.write).not.toHaveBeenCalled();
  });
});
describe("Step 43 signed approvals", () => {
  it("writes once and replays a verified receipt", async () => {
    const f = fixture(),
      a = await approval(f);
    expect(f.write).not.toHaveBeenCalled();
    const result = await a.apply();
    expect(result.ok).toBe(true);
    expect(f.write).toHaveBeenCalledExactlyOnceWith(
      "add_training_session_participant",
      { target_session_id: f.sessionId, target_membership_id: f.personId },
    );
    expect((await a.apply()).ok).toBe(true);
    expect(f.write).toHaveBeenCalledTimes(1);
    permission.mockResolvedValue(false);
    expect((await a.apply()).ok).toBe(false);
  });
  it.each(["lost", "duplicate", "wrongStatus", "old", "noWrite"] as const)(
    "uncertain recovery %s",
    async (mode) => {
      const f = fixture(),
        a = await approval(f);
      f.mode[mode] = true;
      const r = await a.apply();
      expect(r.ok).toBe(["lost", "duplicate"].includes(mode));
      expect(f.write).toHaveBeenCalledTimes(1);
      await a.apply();
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );
  it("locks simultaneous approval and rejects cross-purpose, cross-user, expired, and switched-site tokens", async () => {
    const f = fixture(),
      a = await approval(f);
    const metric = emptyProjectMetricProposal("project.add_metric")!;
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          input: { ...a.input, proposal: metric },
        })
      ).ok,
    ).toBe(false);
    const wrong = fixture();
    expect(
      (await applyValidatedWorkspaceProposal({ ...wrong.c, input: a.input }))
        .ok,
    ).toBe(false);
    const otherSite = { ...f.c.site, activeSiteId: f.otherSite };
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          site: otherSite,
          input: a.input,
        })
      ).ok,
    ).toBe(false);
    const expired = vi
      .spyOn(Date, "now")
      .mockReturnValue(a.plan.preparedAt + 31 * 60 * 1000);
    try {
      expect((await a.apply()).ok).toBe(false);
    } finally {
      expired.mockRestore();
    }
    expect(
      signWorkspaceApproval(a.input, {
        trainingParticipantPlan: { ...a.plan, snapshotHash: "x".repeat(36001) },
      }),
    ).toBeNull();
    const [one, two] = await Promise.all([a.apply(), a.apply()]);
    expect([one.ok, two.ok].filter(Boolean)).toHaveLength(1);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect((await a.apply()).ok).toBe(true);
  });
  it("recovers a concurrent 23505 from separate process-local maps without adding a second participant", async () => {
    const f = fixture(),
      a = await approval(f);
    // Reimport the apply pipeline to emulate a second instance sharing only the DB.
    vi.resetModules();
    const second = (
      await import("@/app/(platform)/platform/leanai/assistant/apply-proposal")
    ).applyValidatedWorkspaceProposal;
    let entered = 0,
      release!: () => void;
    const both = new Promise<void>((r) => {
      release = r;
    });
    f.write.mockImplementation(async (name, args) => {
      expect(name).toBe("add_training_session_participant");
      entered++;
      if (entered === 2) release();
      await both;
      if (f.participants.length)
        return { data: null, error: { code: "23505", message: "duplicate" } };
      const row = {
        id: randomUUID(),
        organisation_id: f.c.organisationId,
        session_id: args.target_session_id,
        membership_id: args.target_membership_id,
        status: "invited",
        created_at: new Date(Date.now() + 10).toISOString(),
        updated_at: new Date().toISOString(),
      };
      f.participants.push(row);
      return { data: row.id, error: null };
    });
    const results = await Promise.all([
      a.apply(),
      second({ ...f.c, input: a.input }),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(f.participants).toHaveLength(1);
    expect(f.write).toHaveBeenCalledTimes(2);
  });
  it.each(["permission", "entitlement", "trial", "subscription"] as const)(
    "rechecks access before apply and replay: %s",
    async (gate) => {
      const deny = () => {
        if (gate === "permission") permission.mockResolvedValue(false);
        else if (gate === "entitlement")
          entitlement.mockResolvedValue({ ok: false, error: "Denied" });
        else if (gate === "trial")
          trial.mockResolvedValue({
            active: true,
            readOnly: true,
            status: "provisioned",
            expiresAt: "2099-01-01",
          });
        else trial.mockResolvedValue({ active: false });
      };
      const f = fixture(),
        a = await approval(f);
      if (gate === "subscription") f.billing.plan_code = "";
      deny();
      expect((await a.apply()).ok).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
    },
  );
  it("rejects stale state, invalid tokens and withdrawals before any write", async () => {
    const f = fixture(),
      a = await approval(f);
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          input: { ...a.input, approvalToken: a.input.approvalToken + "x" },
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          input: a.input,
          sessionDetail: {
            messages: [
              { id: a.input.turnId, role: "assistant", content: "" },
              { id: randomUUID(), role: "user", content: "Cancel that" },
            ],
          },
        })
      ).ok,
    ).toBe(false);
    f.session.updated_at = new Date().toISOString();
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });
});

describe("Step 44 fixes for Step 43 participant routing", () => {
  it("routes the three remaining grounded add cases without widening unrelated add intent", async () => {
    const f = fixture();
    let count = 0;
    f.directory.push({
      membership_id: randomUUID(),
      display_name: "Ada Smith",
      status: "active",
      primary_unit_name: "Packing",
    });
    for (const [opening, closing] of [
      ["", ""],
      ["Please ", ", thanks"],
      ["Can you ", "?"],
    ]) {
      const multiple =
        opening + "Add Sam Jones and Ada Smith to " + sessionTitle + closing;
      expect(
        (await trainingParticipantRoute(f.c, multiple)).kind,
        multiple,
      ).toBe("training");
      const multi = await f.prepare(multiple);
      expect(multi.ok, multiple).toBe(false);
      if (!multi.ok)
        expect(multi.message).toContain("Add one person per request");
      const unknown =
        opening +
        "Add Unknown Person to the " +
        sessionTitle +
        " training session" +
        closing;
      expect((await trainingParticipantRoute(f.c, unknown)).kind, unknown).toBe(
        "training",
      );
      expect(prompt(await f.prepare(unknown))).toBe(
        "Who should I add to " + sessionTitle + "?",
      );
      count += 2;
      for (const control of [
        "Add project action called Book a training session to Guard retrofit",
        "Add details about missing training",
        "Add project to improve training",
      ]) {
        const t = opening + control + closing;
        expect(await trainingParticipantRoutingIntent(f.c, t), t).toBe(false);
        count++;
      }
    }
    f.tables.ci_projects!.push({
      id: randomUUID(),
      organisation_id: f.c.organisationId,
      site_unit_id: f.siteId,
      title: sessionTitle,
      project_number: "PROJ-2026-0007",
    });
    for (const req of [
      "Add Sam to " + sessionTitle,
      "Please add Sam to " + sessionTitle + ", cheers",
      "Could you add Sam to " + sessionTitle + "?",
    ]) {
      expect((await trainingParticipantRoute(f.c, req)).kind, req).toBe(
        "ambiguous",
      );
      expect(prompt(await f.prepare(req)), req).toBe(
        "Who should I add to " + sessionTitle + "?",
      );
      count++;
    }
    f.session.title = "Training session rollout";
    f.tables.ci_projects = [];
    for (const request of [
      "Add a comment to Training session rollout",
      "Add a comment to Training session rollout, thanks",
    ]) {
      expect(
        await trainingParticipantRoutingIntent(f.c, request),
        request,
      ).toBe(false);
      count++;
    }
    expect(f.write).not.toHaveBeenCalled();
    expect(count).toBe(20);
    process.stdout.write(`Step 44 Step 43 leftover rows: ${count}\n`);
  });
});

describe("Step 44 wrapper routing review", () => {
  it("asks for an unresolved person across names, wrappers and courtesy without guessing", async () => {
    const f = fixture();
    let count = 0;
    for (const collision of [false, true]) {
      if (collision)
        f.tables.ci_projects!.push({
          id: randomUUID(),
          organisation_id: f.c.organisationId,
          site_unit_id: f.siteId,
          title: sessionTitle,
          project_number: "PROJ-2026-0007",
        });
      for (const person of [
        "Unknown Person",
        "Zofia Kowalska",
        "li wei",
        '"Léa O’Connor"',
        "Jean-Pierre van der Meer",
      ]) {
        for (const wrapper of [
          "the " + sessionTitle + " training session",
          "the training session " + sessionTitle,
          "the " + sessionTitle + " course session",
          "the course session " + sessionTitle,
        ]) {
          for (const [opening, verb, ending] of [
            ["", "Add", ""],
            ["Please ", "add", ", thanks"],
            ["Could you ", "invite", " cheers?"],
          ] as const) {
            const request =
              opening + verb + " " + person + " to " + wrapper + ending;
            expect(
              (await trainingParticipantRoute(f.c, request)).kind,
              request,
            ).toBe("training");
            expect(prompt(await f.prepare(request)), request).toBe(
              "Who should I add to " + sessionTitle + "?",
            );
            count++;
          }
        }
      }
    }
    expect(count).toBe(120);
    expect(f.write).not.toHaveBeenCalled();
    process.stdout.write(
      `Step 44 unresolved person wrapper controls: ${count}\n`,
    );
  });

  it("does not take non-person wrapper requests in All sites mode", async () => {
    const f = fixture();
    const c = {
      ...f.c,
      site: { ...f.c.site, mode: "all" as const, activeSiteId: null },
    };
    for (const text of [
      "Add project action to install guard to the training session",
      "Please add savings of 500 to the training session Fire safety refresher, thanks",
      "Invite recognition for Sam Jones to the Fire safety refresher course session",
      "Add a comment to the training session Fire safety refresher",
    ])
      expect((await trainingParticipantRoute(c, text)).kind, text).toBe("none");
    expect(
      (
        await trainingParticipantRoute(
          c,
          "Add Unknown Person to the training session Fire safety refresher",
        )
      ).kind,
    ).toBe("training");
    expect(f.write).not.toHaveBeenCalled();
  });
});
