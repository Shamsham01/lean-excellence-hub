import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
  type ApplyWorkspaceProposalInput,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
import { applyWorkspaceSetup } from "@/app/(platform)/platform/leanai/assistant/apply-setup";
import { prepareWorkspaceSetupProposal } from "@/app/(platform)/platform/leanai/assistant/setup-proposal";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { WorkspaceSetupProposal } from "@/platform/ai/workspace-interactive";
import type { Database } from "@/platform/supabase/database.types";

const { gate, permission, revalidate } = vi.hoisted(() => ({
  gate: vi.fn(),
  permission: vi.fn(),
  revalidate: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: gate,
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn().mockResolvedValue(true),
  currentMemberHasScopedPermission: permission,
}));
vi.mock("@/modules/identity/schedule-invitation-email", () => ({
  scheduleAndDispatchOrganisationInvitationEmail: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));

const organisationId = randomUUID();
const membershipId = randomUUID();
const siteId = randomUUID();
const site: ActiveSiteContext = {
  mode: "site",
  activeSiteId: siteId,
  locked: false,
  sites: [{ id: siteId, name: "Packing", code: "packing" }],
};
const methodologyId = randomUUID();
const versionId = randomUUID();
const proposal: WorkspaceSetupProposal = {
  type: "ci_methodology_starter.publish",
  suggestion: null,
  action: null,
  unit: null,
  why: "Set up improvement",
  setup: {
    names: null,
    name: "dmaic",
    review_target_days: null,
    threshold_percent: null,
    areas: null,
  },
};
const row = {
  id: methodologyId,
  organisation_id: organisationId,
  name: "DMAIC",
  code: "dmaic",
  status: "active",
};
const version = {
  id: versionId,
  methodology_id: methodologyId,
  organisation_id: organisationId,
  version_number: 1,
  status: "draft",
  published_at: null as string | null,
};
const phase = (index: number, title: string) => ({
  id: randomUUID(),
  methodology_version_id: versionId,
  organisation_id: organisationId,
  phase_key: `dmaic-${index}`,
  title,
  display_order: index,
});

function fixture() {
  type Row = Record<string, string | number | null>;
  const tables: Record<string, Row[]> = {
    ci_project_methodologies: [],
    ci_project_methodology_versions: [],
    ci_project_methodology_phases: [],
  };
  const from = vi.fn((table: string) => {
    const filters: Record<string, unknown> = {};
    const query = {
      select: () => query,
      eq: (key: string, value: unknown) => {
        filters[key] = value;
        return query;
      },
      order: () => query,
      range: async () => ({
        data:
          tables[table]?.filter((row) =>
            Object.entries(filters).every(([key, value]) => row[key] === value),
          ) ?? [],
        error: null,
      }),
    };
    return query;
  });
  let failOn: string | undefined;
  let publishAndLoseResponse = false;
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (
      name === failOn ||
      (args.target_phase_key === failOn && failOn !== undefined)
    )
      return { data: null, error: { message: "failure" } };
    if (name === "create_ci_project_methodology_draft") {
      tables.ci_project_methodologies!.push({ ...row });
      tables.ci_project_methodology_versions!.push({ ...version });
      return { data: methodologyId, error: null };
    }
    if (name === "add_ci_project_methodology_phase") {
      tables.ci_project_methodology_phases!.push(
        phase(Number(args.target_display_order), String(args.target_title)),
      );
      return { data: randomUUID(), error: null };
    }
    if (name === "publish_ci_project_methodology_version") {
      tables.ci_project_methodology_versions![0]!.status = "published";
      tables.ci_project_methodology_versions![0]!.published_at =
        new Date().toISOString();
      return publishAndLoseResponse
        ? { data: null, error: { message: "lost" } }
        : { data: true, error: null };
    }
    throw new Error(`Unexpected RPC ${name}`);
  });
  const supabase = { from, rpc } as unknown as SupabaseClient<Database>;
  const base = { supabase, organisationId, site, proposal };
  const prepare = (
    overrides: Partial<
      Parameters<typeof prepareWorkspaceSetupProposal>[0]
    > = {},
  ) => prepareWorkspaceSetupProposal({ ...base, ...overrides });
  const sign = async () => {
    const prepared = await prepare();
    if (!prepared.ok || prepared.plan.type !== proposal.type)
      throw new Error("Preparation failed");
    const binding = {
      organisationId,
      membershipId,
      proposal,
      siteMode: site.mode,
      siteUnitId: siteId,
      sessionId: randomUUID(),
      turnId: randomUUID(),
      proposalKey: randomUUID(),
    };
    const approvalToken = signWorkspaceApproval(binding, {
      setupPlan: prepared.plan,
    });
    expect(approvalToken).toBeTruthy();
    const apply = (overrides: Partial<ApplyWorkspaceProposalInput> = {}) =>
      applyValidatedWorkspaceProposal({
        supabase,
        site,
        organisationId,
        membershipId,
        input: { ...binding, approvalToken: approvalToken!, ...overrides },
      });
    return { apply, plan: prepared.plan };
  };
  return {
    tables,
    from,
    rpc,
    base,
    prepare,
    sign,
    failOn: (value: string | undefined) => {
      failOn = value;
    },
    losePublishResponse: () => {
      publishAndLoseResponse = true;
    },
  };
}

beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "test-methodology-signing");
  gate.mockReset().mockResolvedValue({ ok: true });
  permission.mockReset().mockResolvedValue(true);
  revalidate.mockClear();
});

afterEach(() => vi.unstubAllEnvs());

describe("workspace CI methodology setup", () => {
  it("requires concrete site, Projects entitlement and organisation-wide permission before reads", async () => {
    const f = fixture();
    await expect(
      f.prepare({ site: { ...site, mode: "all" } }),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("specific site"),
      href: "/platform/projects/methodologies",
    });
    gate.mockResolvedValueOnce({ ok: false, error: "Upgrade plan" });
    await expect(f.prepare()).resolves.toMatchObject({
      ok: false,
      message: "Upgrade plan",
    });
    permission.mockResolvedValueOnce(false);
    await expect(f.prepare()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("Organisation-wide"),
    });
    expect(gate).toHaveBeenCalledWith("projects");
    expect(permission).toHaveBeenCalledWith("projects.manage", null);
    expect(f.from).not.toHaveBeenCalled();
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it("refuses any published methodology, deactivated matching code, different never-published draft and conflicting phases", async () => {
    const f = fixture();
    f.tables.ci_project_methodologies!.push({ ...row });
    f.tables.ci_project_methodology_versions!.push({
      ...version,
      status: "published",
      published_at: "2026-12-01",
    });
    await expect(f.prepare()).resolves.toMatchObject({
      ok: false,
      message: "A published CI methodology already exists.",
    });
    f.tables.ci_project_methodology_versions![0] = { ...version };
    f.tables.ci_project_methodologies![0]!.status = "deactivated";
    await expect(f.prepare()).resolves.toMatchObject({
      ok: false,
      href: `/platform/projects/methodologies/${methodologyId}`,
    });
    f.tables.ci_project_methodologies![0] = {
      ...row,
      code: "pdca",
      name: "PDCA",
    };
    await expect(f.prepare()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("Another unpublished"),
    });
    f.tables.ci_project_methodologies![0] = { ...row };
    f.tables.ci_project_methodology_phases!.push(phase(1, "Wrong phase"));
    await expect(f.prepare()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("conflict"),
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it("creates, adds canonical phases in order, publishes only after approval and deduplicates repeats", async () => {
    const f = fixture();
    const signed = await f.sign();
    expect(signed.plan).toMatchObject({
      code: "dmaic",
      name: "DMAIC",
      methodologyId: null,
      existingPhaseKeys: [],
    });
    expect(f.rpc).not.toHaveBeenCalled();
    await expect(signed.apply()).resolves.toMatchObject({
      ok: true,
      recordType: "ci_project_methodology",
      href: `/platform/projects/methodologies/${methodologyId}`,
    });
    expect(f.rpc.mock.calls.map(([name]) => name)).toEqual([
      "create_ci_project_methodology_draft",
      ...Array(5).fill("add_ci_project_methodology_phase"),
      "publish_ci_project_methodology_version",
    ]);
    expect(
      f.rpc.mock.calls
        .slice(1, 6)
        .map(([, args]) => [
          args.target_phase_key,
          args.target_title,
          args.target_display_order,
        ]),
    ).toEqual(
      ["Define", "Measure", "Analyze", "Improve", "Control"].map(
        (title, index) => [`dmaic-${index + 1}`, title, index + 1],
      ),
    );
    await expect(signed.apply()).resolves.toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.rpc).toHaveBeenCalledTimes(7);
    expect(revalidate).toHaveBeenCalledWith("/platform/projects/new");
    expect(revalidate).toHaveBeenCalledWith("/platform/leanai");
  });

  it("resumes a compatible draft but rejects a stale plan before writes", async () => {
    const f = fixture();
    f.tables.ci_project_methodologies!.push({ ...row });
    f.tables.ci_project_methodology_versions!.push({ ...version });
    f.tables.ci_project_methodology_phases!.push(phase(1, "Define"));
    const signed = await f.sign();
    expect(signed.plan).toMatchObject({
      methodologyId,
      versionId,
      existingPhaseKeys: ["dmaic-1"],
    });
    f.tables.ci_project_methodology_phases!.push(phase(2, "Measure"));
    await expect(signed.apply()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("changed"),
    });
    expect(f.rpc).not.toHaveBeenCalled();
    const fresh = await f.sign();
    await expect(fresh.apply()).resolves.toMatchObject({ ok: true });
    expect(f.rpc.mock.calls.map(([name]) => name)).toEqual([
      ...Array(3).fill("add_ci_project_methodology_phase"),
      "publish_ci_project_methodology_version",
    ]);
  });

  it("signs a retry after partial phase failure and rejects tampering; finishes same draft", async () => {
    const f = fixture();
    const signed = await f.sign();
    f.failOn("dmaic-3");
    const stopped = await signed.apply();
    expect(stopped).toMatchObject({
      ok: false,
      setupRetryToken: expect.any(String),
    });
    if (stopped.ok || !stopped.setupRetryToken)
      throw new Error("Expected partial failure with signed retry");
    f.failOn(undefined);
    const count = f.rpc.mock.calls.length;
    await expect(
      signed.apply({ setupRetryToken: stopped.setupRetryToken + "a" }),
    ).resolves.toMatchObject({ ok: false });
    expect(f.rpc).toHaveBeenCalledTimes(count);
    await expect(
      signed.apply({ setupRetryToken: stopped.setupRetryToken }),
    ).resolves.toMatchObject({ ok: true });
    expect(
      f.rpc.mock.calls.filter(
        ([name]) => name === "create_ci_project_methodology_draft",
      ),
    ).toHaveLength(1);
    expect(f.tables.ci_project_methodology_phases).toHaveLength(5);
  });

  it("recognises a published retry after a lost response without publishing again", async () => {
    const f = fixture();
    const signed = await f.sign();
    f.losePublishResponse();
    const stopped = await signed.apply();
    if (stopped.ok || !stopped.setupRetryToken)
      throw new Error("Expected lost response with signed retry");
    expect(stopped.setupRetryToken).toBeTruthy();
    await expect(
      signed.apply({ setupRetryToken: stopped.setupRetryToken }),
    ).resolves.toMatchObject({ ok: true, alreadyCreated: true });
    expect(
      f.rpc.mock.calls.filter(
        ([name]) => name === "publish_ci_project_methodology_version",
      ),
    ).toHaveLength(1);
    // A supplied, verified retry id also works independently of process-local receipts.
    await expect(
      applyWorkspaceSetup({
        ...f.base,
        approvedPlan: signed.plan,
        retryRecordId: methodologyId,
        rememberDraft: vi.fn(),
        signRetry: vi.fn(),
      }),
    ).resolves.toMatchObject({ ok: true, alreadyCreated: true });
    expect(f.rpc).toHaveBeenCalledTimes(7);
  });

  it("rechecks entitlement/permission during approval", async () => {
    const f = fixture();
    const signed = await f.sign();
    permission.mockResolvedValue(false);
    await expect(signed.apply()).resolves.toMatchObject({ ok: false });
    expect(f.rpc).not.toHaveBeenCalled();
  });
});
