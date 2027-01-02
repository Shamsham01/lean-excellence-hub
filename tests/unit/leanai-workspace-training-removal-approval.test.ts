import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  emptyTrainingParticipantProposal,
  parseWorkspaceRecordProposal,
} from "@/platform/ai/workspace-interactive";
import { prepareWorkspaceTrainingParticipant } from "@/app/(platform)/platform/leanai/assistant/training-session-participant-plan";
import {
  signWorkspaceApproval,
  applyValidatedWorkspaceProposal,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";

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
    sessionId = randomUUID(),
    participantId = randomUUID();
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
  const mode = {
    lost: false,
    noWrite: false,
    returnedFalse: false,
    error: "",
  };
  const write = vi.fn(async (name: string, args: Row) => {
    expect(name).toBe("remove_training_session_participant");
    expect(args).toEqual({
      target_session_id: sessionId,
      target_participant_id: participantId,
    });
    if (mode.error)
      return {
        data: null,
        error: { code: mode.error, message: "RAW_DB_SECRET" },
      };
    if (!mode.noWrite && !mode.returnedFalse) {
      participants[0]!.status = "cancelled";
      participants[0]!.updated_at = new Date(Date.now() + 10).toISOString();
    }
    if (mode.lost) throw Error("lost");
    return { data: !mode.returnedFalse, error: null };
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
  const proposal = parseWorkspaceRecordProposal({
    ...emptyTrainingParticipantProposal(),
    type: "training.remove_session_participant",
  });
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
    participantId,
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
describe("Step 44 removal approval integration", () => {
  it("prepares without writes, calls the exact removal RPC once, replays its signed receipt", async () => {
    const f = fixture(),
      a = await approval(f);
    expect(f.write).not.toHaveBeenCalled();
    expect(a.plan.operation).toBe("remove_session_participant");
    const result = await a.apply();
    expect(result).toMatchObject({
      ok: true,
      id: f.participantId,
      href: "/platform/training/sessions/" + f.sessionId,
      recordType: "training_participant_removed",
    });
    expect(f.participants[0]!.status).toBe("cancelled");
    expect(f.write).toHaveBeenCalledExactlyOnceWith(
      "remove_training_session_participant",
      {
        target_session_id: f.sessionId,
        target_participant_id: f.participantId,
      },
    );
    expect(await a.apply()).toMatchObject({
      ok: true,
      id: f.participantId,
      alreadyCreated: true,
    });
    expect(f.write).toHaveBeenCalledTimes(1);
    const { revalidatePath } = await import("next/cache");
    for (const p of [
      "/platform/training",
      "/platform/leanai",
      "/platform/training/sessions/" + f.sessionId,
    ])
      expect(revalidatePath).toHaveBeenCalledWith(p);
  });

  it("simultaneous approvals share the same lock and write once", async () => {
    const f = fixture(),
      a = await approval(f);
    const results = await Promise.all([a.apply(), a.apply()]);
    expect(results.some((r) => r.ok)).toBe(true);
    expect((await a.apply()).ok).toBe(true);
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it.each(["lost", "noWrite", "returnedFalse"] as const)(
    "recovers only a cancelled row after %s",
    async (mode) => {
      const f = fixture(),
        a = await approval(f);
      f.mode[mode] = true;
      expect((await a.apply()).ok).toBe(mode === "lost");
      expect((await a.apply()).ok).toBe(mode === "lost");
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );

  it("fails closed if a previously removed participant is restored", async () => {
    const f = fixture(),
      a = await approval(f);
    expect((await a.apply()).ok).toBe(true);
    f.participants[0]!.status = "attended";
    f.participants[0]!.updated_at = new Date(Date.now() + 20).toISOString();
    expect((await a.apply()).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it("replays a cancelled row from a fresh process and never removes a restored row", async () => {
    const f = fixture(),
      a = await approval(f);
    expect((await a.apply()).ok).toBe(true);
    vi.resetModules();
    const second = (
      await import("@/app/(platform)/platform/leanai/assistant/apply-proposal")
    ).applyValidatedWorkspaceProposal;
    expect((await second({ ...f.c, input: a.input })).ok).toBe(true);
    expect(f.write).toHaveBeenCalledTimes(1);
    f.participants[0]!.status = "invited";
    f.participants[0]!.updated_at = new Date(Date.now() + 20).toISOString();
    vi.resetModules();
    const third = (
      await import("@/app/(platform)/platform/leanai/assistant/apply-proposal")
    ).applyValidatedWorkspaceProposal;
    expect((await third({ ...f.c, input: a.input })).ok).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it.each(["42501", "P0002"])(
    "maps RPC error %s without leaking raw errors",
    async (code) => {
      const f = fixture(),
        a = await approval(f);
      f.mode.error = code;
      const result = await a.apply();
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain("RAW_DB_SECRET");
      expect(await a.apply()).toMatchObject({ ok: false });
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects wrong purpose, tampering, expiry, other members, sites and the oversized plan", async () => {
    const f = fixture(),
      a = await approval(f);
    const addProposal = emptyTrainingParticipantProposal()!;
    expect(
      signWorkspaceApproval(
        { ...a.input, proposal: addProposal },
        { trainingParticipantPlan: a.plan },
      ),
    ).toBeNull();
    expect(
      signWorkspaceApproval(a.input, {
        trainingParticipantPlan: {
          ...a.plan,
          operation: "add_session_participant",
        },
      }),
    ).toBeNull();
    const addToken = signWorkspaceApproval(
      { ...a.input, proposal: addProposal },
      {
        trainingParticipantPlan: {
          ...a.plan,
          operation: "add_session_participant",
        },
      },
    );
    expect(addToken).toBeTruthy();
    for (const input of [
      { ...a.input, proposal: addProposal },
      { ...a.input, approvalToken: addToken! },
      { ...a.input, approvalToken: a.input.approvalToken + "x" },
      { ...a.input, sessionId: randomUUID() },
      { ...a.input, turnId: randomUUID() },
    ])
      expect(
        (await applyValidatedWorkspaceProposal({ ...f.c, input })).ok,
      ).toBe(false);
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          membershipId: randomUUID(),
          input: a.input,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          organisationId: randomUUID(),
          input: a.input,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          site: { ...f.c.site, activeSiteId: f.otherSite },
          input: a.input,
        })
      ).ok,
    ).toBe(false);
    const expire = vi
      .spyOn(Date, "now")
      .mockReturnValue(a.plan.preparedAt + 31 * 60 * 1000);
    try {
      expect((await a.apply()).ok).toBe(false);
    } finally {
      expire.mockRestore();
    }
    expect(
      signWorkspaceApproval(a.input, {
        trainingParticipantPlan: { ...a.plan, snapshotHash: "x".repeat(36001) },
      }),
    ).toBeNull();
    expect(f.write).not.toHaveBeenCalled();
  });

  it.each(["session", "participant", "withdrawal", "restored_status"] as const)(
    "rejects stale or withdrawn approval: %s",
    async (mode) => {
      const f = fixture(),
        a = await approval(f);
      if (mode === "session") f.session.updated_at = new Date().toISOString();
      if (mode === "participant")
        f.participants[0]!.updated_at = new Date().toISOString();
      if (mode === "restored_status") f.participants[0]!.status = "completed";
      const r = await applyValidatedWorkspaceProposal({
        ...f.c,
        input: a.input,
        ...(mode === "withdrawal"
          ? {
              sessionDetail: {
                messages: [
                  { id: a.input.turnId, role: "assistant", content: "" },
                  { id: randomUUID(), role: "user", content: "Cancel that" },
                ],
              },
            }
          : {}),
      });
      expect(r.ok).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
    },
  );

  it.each(["permission", "entitlement", "trial", "subscription"] as const)(
    "rechecks access on approval and receipt replay: %s",
    async (gate) => {
      const deny = (f: ReturnType<typeof fixture>) => {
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
        else {
          f.billing.plan_code = "";
          trial.mockResolvedValue({ active: false });
        }
      };
      const a1 = fixture(),
        a = await approval(a1),
        a2 = fixture(),
        b = await approval(a2);
      expect((await b.apply()).ok).toBe(true);
      deny(a1);
      deny(a2);
      expect((await a.apply()).ok).toBe(false);
      expect((await b.apply()).ok).toBe(false);
      expect(a1.write).not.toHaveBeenCalled();
      expect(a2.write).toHaveBeenCalledTimes(1);
    },
  );
});
