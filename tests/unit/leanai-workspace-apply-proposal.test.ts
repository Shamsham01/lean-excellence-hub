import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
  prepareWorkspaceUnitProposal,
  type ApplyWorkspaceProposalInput,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
import type { SetupPlan } from "@/app/(platform)/platform/leanai/assistant/setup-proposal";
import { readWorkspaceRecordLinkToken } from "@/modules/leanai-context/workspace/workspace-record-link-token";
import type { WorkspaceFormOptions } from "@/modules/leanai-context/workspace/form-options";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { WorkspaceRecordProposal } from "@/platform/ai/workspace-interactive";
import type { Database } from "@/platform/supabase/database.types";

const {
  draftOptions,
  loadOptions,
  revalidate,
  hasScopedPermission,
  prepareSetup,
  dispatchInvitation,
} = vi.hoisted(() => ({
  draftOptions: vi.fn(),
  loadOptions: vi.fn(),
  dispatchInvitation: vi.fn(),
  prepareSetup: vi.fn(),
  revalidate: vi.fn(),
  hasScopedPermission: vi.fn(),
}));
vi.mock("@/app/(platform)/platform/leanai/assistant/setup-proposal", () => ({
  prepareWorkspaceSetupProposal: prepareSetup,
}));
vi.mock("@/modules/leanai-context/workspace/record-draft-options", () => ({
  loadRecordDraftOptions: draftOptions,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/identity/schedule-invitation-email", () => ({
  scheduleAndDispatchOrganisationInvitationEmail: dispatchInvitation,
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasScopedPermission: hasScopedPermission,
}));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
vi.mock("@/modules/leanai-context/workspace/form-options", () => ({
  loadWorkspaceFormOptions: loadOptions,
}));

const organisationId = randomUUID();
const membershipId = randomUUID();
const siteUnitId = randomUUID();
const other = randomUUID();
const programme = randomUUID();
const category = randomUUID();
const site: ActiveSiteContext = {
  mode: "site",
  activeSiteId: siteUnitId,
  locked: false,
  sites: [{ id: siteUnitId, name: "Bodmin", code: "bodmin" }],
};

const suggestion: WorkspaceRecordProposal = {
  type: "suggestion.create",
  suggestion: {
    programme_version_id: programme,
    category_id: category,
    title: "Improve handoffs",
    problem_or_opportunity: "Lost handoff notes",
    proposed_idea: "Put a checklist at the handoff point",
    expected_benefit_summary: null,
  },
  action: null,
  unit: null,
  why: "Improve consistency",
};
const action: WorkspaceRecordProposal = {
  type: "action.create",
  action: {
    title: "Follow up",
    description: null,
    priority: "high",
    due_date: "2027-01-05",
    assignee_membership_id: other,
  },
  suggestion: null,
  unit: null,
  why: "Follow through",
};

function runner(
  proposal: WorkspaceRecordProposal,
  {
    activeSite = site,
    unitCodes,
    setupPlan,
  }: {
    activeSite?: ActiveSiteContext;
    unitCodes?: string[];
    setupPlan?: SetupPlan;
  } = {},
) {
  const scope = {
    organisationId,
    membershipId,
    siteUnitId: activeSite.activeSiteId,
    siteMode: activeSite.mode,
  };
  const proposalKey = randomUUID();
  const turnId = randomUUID();
  const sessionId = randomUUID();
  const approvalToken = signWorkspaceApproval(
    {
      ...scope,
      proposal,
      proposalKey,
      turnId,
      sessionId,
    },
    {
      ...(unitCodes ? { unitCodes } : {}),
      ...(setupPlan ? { setupPlan } : {}),
    },
  );
  expect(approvalToken).toBeTruthy();
  const rpc = vi.fn();
  const siblings: {
    id: string;
    code: string;
    name: string;
    unit_type: string;
  }[] = [];
  const takenCodes = [{ code: "packing" }];
  const from = vi.fn().mockImplementation(() => ({
    select: vi.fn().mockImplementation((columns: string) => {
      const query = {
        eq: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        range: vi.fn().mockImplementation(async () => ({
          data: columns === "code" ? takenCodes : siblings,
          error: null,
        })),
      };
      return query;
    }),
  }));
  const supabase = { rpc, from } as unknown as SupabaseClient<Database>;
  const args = (
    overrides: Partial<ApplyWorkspaceProposalInput> = {},
    siteForApply = activeSite,
  ) => ({
    supabase,
    site: siteForApply,
    organisationId,
    membershipId,
    input: {
      proposal,
      proposalKey,
      turnId,
      sessionId,
      approvalToken: approvalToken!,
      ...overrides,
    },
  });
  const run = (...params: Parameters<typeof args>) =>
    applyValidatedWorkspaceProposal(args(...params));
  return {
    run,
    args,
    rpc,
    proposalKey,
    from,
    siblings,
    supabase,
    approvalToken,
  };
}

beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "test-token-signing-key");
  const options = {
    suggestions: {
      canSubmit: true,
      programmes: [{ id: programme, name: "Ideas" }],
      categories: [{ id: category, name: "Safety" }],
    },
    actions: {
      site: "Bodmin",
      priorities: ["low", "normal", "high", "urgent"],
      assignees: [{ membershipId: other, displayName: "Alex" }],
    },
  } satisfies WorkspaceFormOptions;
  loadOptions.mockReset().mockResolvedValue(options);
  revalidate.mockClear();
  hasScopedPermission.mockReset().mockResolvedValue(true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("applying a workspace proposal", () => {
  it("rejects changed proposal, turn, site and expired approval before any read or RPC", async () => {
    vi.useFakeTimers();
    const { run, rpc } = runner(action);
    await expect(
      run({ proposal: { ...action, why: "Changed" } }),
    ).resolves.toMatchObject({ ok: false });
    await expect(run({ turnId: randomUUID() })).resolves.toMatchObject({
      ok: false,
    });
    await expect(
      run({}, { ...site, activeSiteId: randomUUID() }),
    ).resolves.toMatchObject({ ok: false });
    vi.advanceTimersByTime(31 * 60 * 1000);
    await expect(run()).resolves.toMatchObject({ ok: false });
    expect(loadOptions).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rechecks permission and current options before writing", async () => {
    const a = runner(action);
    const s = runner(suggestion);
    loadOptions.mockResolvedValueOnce({});
    await expect(a.run()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    loadOptions.mockResolvedValueOnce({
      actions: { site: "Bodmin", priorities: ["high"], assignees: [] },
    });
    await expect(a.run()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("assignee"),
    });
    loadOptions.mockResolvedValueOnce({
      suggestions: { canSubmit: true, programmes: [], categories: [] },
    });
    await expect(s.run()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("programme"),
    });
    loadOptions.mockResolvedValueOnce({
      suggestions: {
        canSubmit: true,
        programmes: [{ id: programme, name: "Ideas" }],
        categories: [],
      },
    });
    await expect(s.run()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("category"),
    });
    expect(a.rpc).not.toHaveBeenCalled();
    expect(s.rpc).not.toHaveBeenCalled();
  });

  it("resumes the signed draft after submit failure, never a substituted draft", async () => {
    const draftId = randomUUID();
    const { run, rpc } = runner(suggestion);
    rpc
      .mockResolvedValueOnce({ data: draftId, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "unknown" } })
      .mockResolvedValueOnce({ data: null, error: null });
    const failed = await run();
    expect(failed).toMatchObject({
      ok: false,
      draftSuggestionId: draftId,
      draftRetryToken: expect.any(String),
    });
    if (failed.ok || !failed.draftRetryToken)
      throw new Error("expected signed retry");
    const retry = {
      draftSuggestionId: draftId,
      draftRetryToken: failed.draftRetryToken,
    };
    await expect(
      run({ ...retry, draftSuggestionId: randomUUID() }),
    ).resolves.toMatchObject({ ok: false });
    await expect(run(retry)).resolves.toMatchObject({
      ok: true,
      id: draftId,
      href: `/platform/suggestions/${draftId}`,
    });
    await expect(run(retry)).resolves.toMatchObject({
      ok: true,
      id: draftId,
      alreadyCreated: true,
    });
    expect(rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "create_suggestion_draft",
      "submit_suggestion",
      "submit_suggestion",
    ]);
  });

  it("does not create two drafts when approvals arrive concurrently", async () => {
    const id = randomUUID();
    const { run, rpc } = runner(suggestion);
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    rpc
      .mockImplementationOnce(async () => {
        await waiting;
        return { data: id, error: null };
      })
      .mockResolvedValueOnce({ data: null, error: null });
    const first = run();
    await expect(run()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("still being saved"),
    });
    release();
    await expect(first).resolves.toMatchObject({ ok: true, id });
    expect(rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "create_suggestion_draft",
      "submit_suggestion",
    ]);
  });

  it("issues a read-link receipt only after a successful approval, bound to this workspace session", async () => {
    const id = randomUUID();
    const { run, rpc, args } = runner(suggestion);
    rpc
      .mockResolvedValueOnce({ data: id, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "unknown" } })
      .mockResolvedValueOnce({ data: null, error: null });
    const first = await run();
    expect(first).not.toHaveProperty("workspaceRecordLinkToken");
    if (first.ok || !first.draftRetryToken || !first.draftSuggestionId)
      throw new Error("expected a signed draft retry");
    const applied = await run({
      draftSuggestionId: first.draftSuggestionId,
      draftRetryToken: first.draftRetryToken,
    });
    if (!applied.ok) throw new Error("expected successful submit");
    const binding = {
      organisationId,
      membershipId,
      siteUnitId,
      siteMode: site.mode,
      sessionId: args().input.sessionId,
    };
    expect(
      readWorkspaceRecordLinkToken(binding, applied.workspaceRecordLinkToken),
    ).toEqual({
      kind: "suggestion",
      id,
    });
    expect(
      readWorkspaceRecordLinkToken(
        {
          ...binding,
          sessionId: randomUUID(),
        },
        applied.workspaceRecordLinkToken,
      ),
    ).toBeNull();
  });

  it("sets site, due date and a stable Action idempotency key, then reports partial assignment success", async () => {
    const id = randomUUID();
    const { run, rpc, proposalKey } = runner(action);
    rpc
      .mockResolvedValueOnce({ data: id, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "42501" } });
    await expect(run()).resolves.toMatchObject({
      ok: true,
      id,
      warning: expect.stringContaining("Assignee"),
    });
    await expect(run()).resolves.toMatchObject({
      ok: true,
      id,
      alreadyCreated: true,
    });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(1, "create_action", {
      target_unit_id: siteUnitId,
      target_title: "Follow up",
      target_priority: "high",
      target_due_at: "2027-01-05T00:00:00.000Z",
      target_idempotency_key: `leanai-${proposalKey}`,
    });
    expect(rpc).toHaveBeenNthCalledWith(2, "set_action_assignee", {
      target_action_id: id,
      target_membership_id: other,
    });
    expect(revalidate).toHaveBeenCalledWith(`/platform/actions/${id}`);
  });
});

const unitProposal = {
  type: "unit.create",
  suggestion: null,
  action: null,
  unit: {
    parent: "active_site",
    units: [
      { name: "Packing", unit_type: "area" },
      { name: "Oven", unit_type: "department" },
    ],
  },
  why: "Set up the site structure",
} satisfies WorkspaceRecordProposal;

const unitCodes = ["packing", "oven"];

function commitUnit(test: ReturnType<typeof runner>, index: number) {
  const unit = unitProposal.unit.units[index]!;
  const row = {
    id: randomUUID(),
    name: unit.name,
    code: unitCodes[index]!,
    unit_type: unit.unit_type,
  };
  test.siblings.push(row);
  return { data: row.id, error: null };
}

describe("applying a site structure proposal", () => {
  it("previews the exact names, types and safe codes, without writing", async () => {
    const test = runner(unitProposal, { unitCodes });
    await expect(
      prepareWorkspaceUnitProposal({
        supabase: test.supabase,
        site,
        organisationId,
        proposal: unitProposal,
      }),
    ).resolves.toMatchObject({
      ok: true,
      codes: ["packing-2", "oven"],
      preview: {
        title: "Review new areas for Bodmin",
        target: "Organisation structure",
        changes: [
          { label: "Site", value: "Bodmin" },
          { label: "New units", value: "Packing (Area), Oven (Department)" },
          { label: "Code", value: "packing-2, oven" },
        ],
      },
    });
    expect(hasScopedPermission).toHaveBeenCalledWith(
      "hierarchy.manage",
      siteUnitId,
    );
    expect(test.rpc).not.toHaveBeenCalled();
  });

  it("rejects all-sites, denied permission, unsigned parent changes, and sibling duplicates", async () => {
    const all = runner(unitProposal, {
      activeSite: { ...site, mode: "all", activeSiteId: null },
      unitCodes,
    });
    await expect(all.run()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("specific site"),
    });
    expect(all.rpc).not.toHaveBeenCalled();

    const test = runner(unitProposal, { unitCodes });
    hasScopedPermission.mockResolvedValueOnce(false);
    await expect(test.run()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    hasScopedPermission
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await expect(test.run()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("verify existing areas"),
    });
    expect(test.from).not.toHaveBeenCalled();
    await expect(
      test.run({
        proposal: {
          ...unitProposal,
          unit: { ...unitProposal.unit, parent: randomUUID() },
        },
      }),
    ).resolves.toMatchObject({ ok: false });
    test.siblings.push({
      id: randomUUID(),
      name: "PACKING",
      code: "another-code",
      unit_type: "team",
    });
    await expect(test.run()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("already exists"),
    });
    expect(test.rpc).not.toHaveBeenCalled();
  });

  it("rejects changed codes and expired tokens before any reads or writes", async () => {
    vi.useFakeTimers();
    const test = runner(unitProposal, { unitCodes });
    const [expires, , signature] = test.approvalToken!.split(".");
    const changedCodes = Buffer.from(
      JSON.stringify(["foreign-code", "oven"]),
    ).toString("base64url");
    await expect(
      test.run({ approvalToken: `${expires}.${changedCodes}.${signature}` }),
    ).resolves.toMatchObject({ ok: false });
    vi.advanceTimersByTime(31 * 60 * 1000);
    await expect(test.run()).resolves.toMatchObject({ ok: false });
    expect(test.from).not.toHaveBeenCalled();
    expect(test.rpc).not.toHaveBeenCalled();
  });

  it("uses only the active parent and approved codes, then returns the same receipt on a repeat approval", async () => {
    const test = runner(unitProposal, { unitCodes });
    test.rpc
      .mockImplementationOnce(async () => commitUnit(test, 0))
      .mockImplementationOnce(async () => commitUnit(test, 1));
    await expect(test.run()).resolves.toMatchObject({
      ok: true,
      recordType: "unit",
      label: "Packing, Oven",
      href: "/platform/settings/structure",
    });
    expect(test.rpc.mock.calls).toEqual([
      [
        "create_organisation_unit",
        {
          target_organisation_id: organisationId,
          target_parent_unit_id: siteUnitId,
          unit_code: "packing",
          unit_name: "Packing",
          unit_type: "area",
        },
      ],
      [
        "create_organisation_unit",
        {
          target_organisation_id: organisationId,
          target_parent_unit_id: siteUnitId,
          unit_code: "oven",
          unit_name: "Oven",
          unit_type: "department",
        },
      ],
    ]);
    await expect(test.run()).resolves.toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(test.rpc).toHaveBeenCalledTimes(2);
    expect(revalidate.mock.calls.flat()).toEqual([
      "/platform/settings/structure",
      "/platform/setup",
      "/platform",
      "/platform/leanai",
    ]);
  });

  it("reports partial failure and retries only the missing suffix", async () => {
    const test = runner(unitProposal, { unitCodes });
    test.rpc
      .mockImplementationOnce(async () => commitUnit(test, 0))
      .mockResolvedValueOnce({ data: null, error: { code: "23505" } })
      .mockImplementationOnce(async () => commitUnit(test, 1));
    const failed = await test.run();
    expect(failed).toMatchObject({
      ok: false,
      message: expect.stringMatching(
        /Created: Packing.*Could not create “Oven”.*code already exists/,
      ),
      unitRetryToken: expect.any(String),
    });
    if (failed.ok || !failed.unitRetryToken)
      throw new Error("expected signed retry");
    await expect(
      test.run({ unitRetryToken: `${failed.unitRetryToken}a` }),
    ).resolves.toMatchObject({ ok: false });
    // A fresh module has an empty process-local receipt map.
    vi.resetModules();
    const fresh =
      await import("@/app/(platform)/platform/leanai/assistant/apply-proposal");
    await expect(
      fresh.applyValidatedWorkspaceProposal(
        test.args({ unitRetryToken: failed.unitRetryToken }),
      ),
    ).resolves.toMatchObject({ ok: true, label: "Packing, Oven" });
    expect(test.rpc.mock.calls.map(([, args]) => args.unit_name)).toEqual([
      "Packing",
      "Oven",
      "Oven",
    ]);
  });
});

describe("approval-only workspace setup", () => {
  const area = randomUUID();
  const record = randomUUID();
  const version = randomUUID();
  const draft = {
    names: null,
    name: null,
    review_target_days: null,
    threshold_percent: null,
    areas: null,
  };
  const cases = [
    {
      plan: {
        type: "suggestion_categories.create",
        entries: [{ name: "Safety", code: "safety" }],
      },
      setup: { ...draft, names: ["Safety"] },
      create: "create_suggestion_category",
      result: "suggestion_categories",
    },
    {
      plan: {
        type: "suggestion_programme.publish",
        name: "Ideas",
        code: "ideas",
        reviewTargetDays: 7,
      },
      setup: { ...draft, name: "Ideas", review_target_days: 7 },
      create: "create_suggestion_programme_draft",
      publish: "publish_suggestion_programme_version",
      publishArg: "target_programme_version_id",
      result: "suggestion_programme",
    },
    {
      plan: {
        type: "five_s_quick_start.publish",
        unitIds: [area],
        threshold: 80,
      },
      setup: { ...draft, areas: "all_site_areas" },
      create: "create_five_s_standard_draft_from_definition",
      publish: "publish_five_s_standard_version",
      publishArg: "target_standard_version_id",
      result: "five_s_standard",
    },
    {
      plan: {
        type: "gemba_quick_start.publish",
        unitIds: [area],
        threshold: null,
      },
      setup: { ...draft, areas: "all_site_areas" },
      create: "create_gemba_definition_draft_from_definition",
      publish: "publish_gemba_definition_version",
      publishArg: "target_definition_version_id",
      result: "gemba_definition",
    },
  ] satisfies {
    plan: SetupPlan;
    setup: Extract<
      WorkspaceRecordProposal,
      { type: SetupPlan["type"] }
    >["setup"];
    create: string;
    publish?: string;
    publishArg?: string;
    result: string;
  }[];
  function setupRunner(testCase: (typeof cases)[number]) {
    const proposal = {
      type: testCase.plan.type,
      setup: testCase.setup,
      action: null,
      suggestion: null,
      unit: null,
      why: "Setup foundations",
    } satisfies WorkspaceRecordProposal;
    const r = runner(proposal, { setupPlan: testCase.plan });
    prepareSetup
      .mockReset()
      .mockResolvedValue({ ok: true, plan: testCase.plan });
    r.from.mockImplementation((table: string) => {
      const output = {
        data: table.endsWith("_applicable_units")
          ? [{ unit_id: area }]
          : {
              id: version,
              applicable_unit_id: null,
              target_threshold_percent: 80,
            },
        error: null,
      };
      const q = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        update: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue(output),
        then: (resolve: (value: typeof output) => unknown) =>
          Promise.resolve(output).then(resolve),
      };
      return q;
    });
    return r;
  }

  it.each(cases)(
    "creates $result using signed inputs, then replays without writes",
    async (testCase) => {
      const r = setupRunner(testCase);
      r.rpc.mockResolvedValue({ data: record, error: null });
      await expect(r.run()).resolves.toMatchObject({
        ok: true,
        recordType: testCase.result,
        id: record,
      });
      expect(prepareSetup).toHaveBeenCalledWith(
        expect.objectContaining({ approvedPlan: testCase.plan }),
      );
      expect(r.rpc).toHaveBeenCalledWith(
        testCase.create,
        "unitIds" in testCase.plan
          ? expect.objectContaining({ target_unit_ids: [area] })
          : expect.any(Object),
      );
      if (testCase.publish && testCase.publishArg)
        expect(r.rpc).toHaveBeenCalledWith(testCase.publish, {
          [testCase.publishArg]: version,
        });
      const writeCount = r.rpc.mock.calls.length;
      await expect(r.run()).resolves.toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      expect(r.rpc).toHaveBeenCalledTimes(writeCount);
    },
  );

  it("rejects tampered or expired setup approvals before any reads or writes", async () => {
    vi.useFakeTimers();
    const r = setupRunner(cases[2]!);
    const [expiry, payload, sig] = r.args().input.approvalToken.split(".");
    await expect(
      r.run({ approvalToken: `${expiry}.${payload}x.${sig}` }),
    ).resolves.toMatchObject({ ok: false });
    vi.setSystemTime(Number(expiry) + 1);
    await expect(r.run()).resolves.toMatchObject({ ok: false });
    expect(prepareSetup).not.toHaveBeenCalled();
    expect(r.rpc).not.toHaveBeenCalled();
  });

  it("retries the same saved draft after a publish failure and rejects modified tokens", async () => {
    const r = setupRunner(cases[1]!);
    r.rpc
      .mockResolvedValueOnce({ data: record, error: null })
      .mockResolvedValueOnce({
        data: null,
        error: { message: "Publish interrupted" },
      });
    const failure = await r.run();
    expect(failure).toMatchObject({
      ok: false,
      message: expect.stringMatching(/draft was created/),
      setupRetryToken: expect.any(String),
    });
    if (failure.ok || !failure.setupRetryToken)
      throw new Error("Expected a signed retry");
    const [expiry, payload, sig] = failure.setupRetryToken.split(".");
    await expect(
      r.run({ setupRetryToken: `${expiry}.${payload}x.${sig}` }),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/does not match/),
    });
    r.rpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(
      r.run({ setupRetryToken: failure.setupRetryToken }),
    ).resolves.toMatchObject({ ok: true, id: record });
    expect(prepareSetup).toHaveBeenLastCalledWith(
      expect.objectContaining({ retryRecordId: record }),
    );
    expect(
      r.rpc.mock.calls.filter(
        ([name]) => name === "create_suggestion_programme_draft",
      ),
    ).toHaveLength(1);
  });
});

describe("Step 6B write approvals", () => {
  const setup = {
    names: null,
    name: null,
    review_target_days: null,
    threshold_percent: null,
    areas: null,
    email: null,
    display_name: null,
    access: null,
    pack: null,
  };

  it.each([true, false])(
    "dispatches a site invitation once and exposes no secret (delivery %s)",
    async (sent) => {
      const email = "operator@example.test";
      const plan = {
        type: "people_invitation.send",
        email,
        displayName: "Test Operator",
        grants: [
          {
            roleVersionId: randomUUID(),
            scopeType: "unit_subtree",
            scopeUnitId: siteUnitId,
          },
        ],
        accessLabel: "Operator access at this site",
      } as const;
      const r = runner(
        {
          type: plan.type,
          why: "Set up the site",
          suggestion: null,
          action: null,
          unit: null,
          setup: {
            ...setup,
            email,
            display_name: plan.displayName,
            access: "operator",
          },
        },
        { setupPlan: { ...plan, grants: [...plan.grants] } },
      );
      prepareSetup.mockResolvedValueOnce({ ok: true, plan });
      const id = randomUUID();
      r.rpc.mockResolvedValueOnce({ data: id, error: null });
      dispatchInvitation.mockReset().mockResolvedValueOnce({
        ok: true,
        emailDispatched: sent,
        deliveryError: "/invitations/do-not-expose",
      });
      const created = await r.run();
      expect(created).toMatchObject({
        ok: true,
        recordType: "people_invitation",
        id,
        href: "/platform/settings/people",
        ...(sent
          ? {}
          : {
              warning: expect.stringContaining("the email could not be sent"),
            }),
      });
      expect(r.rpc).toHaveBeenCalledWith(
        "issue_organisation_member_invitation_grants",
        expect.objectContaining({
          invitation_canonical_recipient: email,
          offered_grants: [
            {
              role_version_id: plan.grants[0].roleVersionId,
              scope_type: "unit_subtree",
              scope_unit_id: siteUnitId,
            },
          ],
        }),
      );
      const rawToken = dispatchInvitation.mock.calls[0]?.[0]?.invitationToken;
      const digest = r.rpc.mock.calls[0]?.[1]?.invitation_token_digest;
      expect(rawToken).toBeTruthy();
      expect(digest).toBeTruthy();
      const replay = await r.run();
      expect(replay).toMatchObject({ ok: true, alreadyCreated: true });
      for (const result of [created, replay]) {
        expect(JSON.stringify(result)).not.toContain(rawToken);
        expect(JSON.stringify(result)).not.toContain(digest);
        expect(JSON.stringify(result)).not.toContain("/invitations/");
      }
      expect(dispatchInvitation).toHaveBeenCalledTimes(1);
      expect(r.rpc).toHaveBeenCalledTimes(1);
    },
  );

  it("saves Skills as a draft once without calling publish", async () => {
    const plan = {
      type: "skills_quick_start.draft" as const,
      packKey: "leh-general-manufacturing-skills",
      idempotencyKey: randomUUID(),
    };
    const r = runner(
      {
        type: plan.type,
        suggestion: null,
        action: null,
        unit: null,
        setup: { ...setup, pack: plan.packKey },
        why: "Set up Skills",
      },
      { setupPlan: plan },
    );
    const id = randomUUID();
    const definition = { title: "Starter", requirements: [] };
    prepareSetup.mockResolvedValue({ ok: true, plan, definition });
    r.rpc.mockResolvedValueOnce({ data: id, error: null });
    const created = await r.run();
    expect(created).toMatchObject({
      ok: true,
      id,
      recordType: "skills_bundle",
      href: `/platform/skills/setup/drafts/${id}`,
      warning: expect.stringContaining(
        "Publishing requires at least one role requirement",
      ),
    });
    expect(await r.run()).toMatchObject({ ok: true, alreadyCreated: true });
    expect(r.rpc.mock.calls).toEqual([
      [
        "create_skill_setup_draft",
        {
          target_definition: definition,
          target_idempotency_key: plan.idempotencyKey,
        },
      ],
    ]);
  });

  it.each([
    [
      "training_quick_start.publish",
      "leh-manufacturing-training-starter",
      "create_training_setup_draft",
      "publish_training_setup_bundle",
      "training_bundle",
    ],
  ] as const)(
    "publishes and retries the same bundle for %s",
    async (type, packKey, create, publish, recordType) => {
      const plan = { type, packKey, idempotencyKey: randomUUID() };
      const r = runner(
        {
          type,
          suggestion: null,
          action: null,
          unit: null,
          setup: { ...setup, pack: packKey },
          why: "Set up catalogues",
        },
        { setupPlan: plan },
      );
      const id = randomUUID();
      prepareSetup.mockResolvedValue({
        ok: true,
        plan,
        definition: { title: "Starter" },
      });
      r.rpc
        .mockResolvedValueOnce({ data: id, error: null })
        .mockResolvedValueOnce({
          data: null,
          error: { message: "interrupted" },
        })
        .mockResolvedValueOnce({ data: true, error: null });
      const failure = await r.run();
      if (failure.ok || !failure.setupRetryToken)
        throw Error("Expected retry token");
      await expect(
        r.run({ setupRetryToken: failure.setupRetryToken }),
      ).resolves.toMatchObject({ ok: true, id, recordType });
      expect(r.rpc.mock.calls).toEqual([
        [
          create,
          {
            target_definition: { title: "Starter" },
            target_idempotency_key: plan.idempotencyKey,
          },
        ],
        [publish, { target_bundle_id: id }],
        [publish, { target_bundle_id: id }],
      ]);
    },
  );

  it("creates and publishes only the canonical maturity starter on approval", async () => {
    const plan = { type: "maturity_quick_start.publish" } as const;
    const r = runner(
      {
        type: plan.type,
        suggestion: null,
        action: null,
        unit: null,
        setup,
        why: "Set up maturity",
      },
      { setupPlan: plan },
    );
    const id = randomUUID();
    const version = randomUUID();
    prepareSetup.mockResolvedValueOnce({ ok: true, plan });
    r.from.mockImplementation(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: { id: version }, error: null }),
    }));
    r.rpc
      .mockResolvedValueOnce({ data: id, error: null })
      .mockResolvedValueOnce({ data: true, error: null });
    await expect(r.run()).resolves.toMatchObject({
      ok: true,
      id,
      recordType: "maturity_framework",
    });
    expect(r.rpc).toHaveBeenNthCalledWith(
      1,
      "create_maturity_model_draft_from_definition",
      expect.objectContaining({
        target_declared_template_key: "leh-operational-excellence-standard",
      }),
    );
    expect(r.rpc).toHaveBeenNthCalledWith(2, "publish_maturity_model_version", {
      target_model_version_id: version,
    });
  });
});

describe("Step 8 draft approval", () => {
  const common = {
    suggestion: null,
    action: null,
    unit: null,
    setup: null,
    why: "Improve flow",
  } as const;
  const caseProposal = {
    ...common,
    type: "problem_solving_case.create",
    project: null,
    problem_solving_case: {
      title: "Packing defect",
      organisation_unit_id: null,
      owner_membership_id: null,
      problem_statement: "Labels tear",
      priority: "medium",
      severity: "major",
      method_version_id: null,
    },
  } as const;
  const projectProposal = {
    ...common,
    type: "project.create",
    problem_solving_case: null,
    project: {
      title: "Reduce rework",
      unit_id: null,
      owner_membership_id: null,
      problem_statement: "Labels tear",
      objective: "Reduce rework",
      expected_impact_summary: null,
      priority: "high",
      methodology_version_id: null,
    },
  } as const;
  const options = {
    canCreate: true,
    units: [{ id: siteUnitId, name: "Bodmin" }],
    owners: [{ membershipId, displayName: "Me" }],
    methods: [],
    methodologies: [],
    priorities: ["high", "medium"],
    severities: ["major"],
  };
  beforeEach(() => draftOptions.mockReset().mockResolvedValue(options));
  it("creates a case once, with concrete site and acting owner; no activation", async () => {
    const { run, rpc } = runner(caseProposal);
    const id = randomUUID();
    rpc.mockResolvedValue({ data: id, error: null });
    expect(await run()).toMatchObject({
      ok: true,
      recordType: "problem_solving_case",
      href: "/platform/problem-solving/" + id,
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "create_problem_solving_case_draft",
      {
        target_title: "Packing defect",
        target_organisation_unit_id: siteUnitId,
        target_owner_membership_id: membershipId,
        target_problem_statement: "Labels tear",
        target_priority: "medium",
        target_severity: "major",
      },
    );
    expect(await run()).toMatchObject({ alreadyCreated: true, id });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("returns the created project and warning on failed charter update; repeated approval never creates again", async () => {
    const { run, rpc } = runner(projectProposal);
    const id = randomUUID();
    rpc
      .mockResolvedValueOnce({ data: id, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "failed" } })
      .mockResolvedValueOnce({ data: null, error: null });
    expect(await run()).toMatchObject({
      ok: true,
      id,
      recordType: "project",
      href: "/platform/projects/" + id,
      warning: expect.stringContaining("charter fields"),
    });
    expect(rpc.mock.calls).toEqual([
      [
        "create_improvement_project",
        {
          target_title: "Reduce rework",
          target_unit_id: siteUnitId,
          target_problem_statement: "Labels tear",
          target_objective: "Reduce rework",
        },
      ],
      [
        "update_ci_project_draft",
        { target_project_id: id, target_priority: "high" },
      ],
      [
        "assign_ci_project_team_member",
        {
          target_project_id: id,
          target_membership_id: membershipId,
          target_team_role: "owner",
        },
      ],
    ]);
    expect(await run()).toMatchObject({ alreadyCreated: true, id });
    expect(rpc).toHaveBeenCalledTimes(3);
  });
  it("rejects an unavailable, ungrounded or All sites draft before writing", async () => {
    const denied = runner(caseProposal);
    draftOptions.mockResolvedValueOnce({
      unavailable: true,
      reason: "No permission",
    });
    expect(await denied.run()).toMatchObject({
      ok: false,
      message: "No permission",
    });
    expect(denied.rpc).not.toHaveBeenCalled();
    const wrong = runner({
      ...projectProposal,
      project: { ...projectProposal.project, unit_id: other },
    });
    expect(await wrong.run()).toMatchObject({ ok: false });
    expect(wrong.rpc).not.toHaveBeenCalled();
    const all = runner(projectProposal, {
      activeSite: { ...site, mode: "all", activeSiteId: null },
    });
    expect(await all.run()).toMatchObject({
      ok: false,
      message: expect.stringContaining("specific site"),
    });
    expect(all.rpc).not.toHaveBeenCalled();
  });
});
