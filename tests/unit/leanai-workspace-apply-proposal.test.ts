import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
  type ApplyWorkspaceProposalInput,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
import type { WorkspaceFormOptions } from "@/modules/leanai-context/workspace/form-options";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { WorkspaceRecordProposal } from "@/platform/ai/workspace-interactive";
import type { Database } from "@/platform/supabase/database.types";

const { loadOptions, revalidate } = vi.hoisted(() => ({
  loadOptions: vi.fn(),
  revalidate: vi.fn(),
}));
vi.mock("server-only", () => ({}));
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
const site = { mode: "site", activeSiteId: siteUnitId } as ActiveSiteContext;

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
  why: "Follow through",
};

function runner(proposal: WorkspaceRecordProposal) {
  const scope = {
    organisationId,
    membershipId,
    siteUnitId,
    siteMode: site.mode,
  };
  const proposalKey = randomUUID();
  const turnId = randomUUID();
  const sessionId = randomUUID();
  const approvalToken = signWorkspaceApproval({
    ...scope,
    proposal,
    proposalKey,
    turnId,
    sessionId,
  });
  expect(approvalToken).toBeTruthy();
  const rpc = vi.fn();
  const supabase = { rpc } as unknown as SupabaseClient<Database>;
  const run = (
    overrides: Partial<ApplyWorkspaceProposalInput> = {},
    activeSite = site,
  ) =>
    applyValidatedWorkspaceProposal({
      supabase,
      site: activeSite,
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
  return { run, rpc, proposalKey };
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
