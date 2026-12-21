// @vitest-environment node

import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  loadWorkspaceReplyRoutes,
  polishWorkspaceReplyLink,
} from "@/modules/leanai-context/workspace/workspace-reply-links";
import {
  issueWorkspaceRecordLinkToken,
  readWorkspaceRecordLinkToken,
} from "@/modules/leanai-context/workspace/workspace-record-link-token";
import type { CoachEnvelope } from "@/platform/ai/types";
import type { Database } from "@/platform/supabase/database.types";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  hasGrant: vi.fn<(key: string) => Promise<boolean>>(async () => false),
  hasPermission: vi.fn<(key: string) => Promise<boolean>>(async () => false),
  scoped: vi.fn<(key: string, unit: string | null) => Promise<boolean>>(
    async () => false,
  ),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasGrantPermission: mocks.hasGrant,
  currentMemberHasPermission: mocks.hasPermission,
  currentMemberHasScopedPermission: mocks.scoped,
  prefetchMemberGrantPermissions: vi.fn(),
  prefetchMemberPermissions: vi.fn(),
}));
vi.mock("@/modules/billing/load-current-entitlements", () => ({
  loadCurrentOrganisationEntitlements: vi.fn(async () => ({
    modules: {
      actions: true,
      suggestions: true,
      projects: false,
      skills: true,
      training: true,
    },
  })),
}));

const suggestionId = "10000000-1000-4000-8000-000000000001";
const actionId = "10000000-1000-4000-8000-000000000002";
const binding = {
  sessionId: "conversation",
  organisationId: "org",
  membershipId: "member",
  siteMode: "site",
  siteUnitId: "site",
};

const routes = [
  { route: "/platform/suggestions", label: "Open Suggestions" },
  { route: "/platform/actions", label: "Open Actions" },
  { route: "/platform/actions?due=overdue", label: "Open overdue actions" },
];
const envelope: CoachEnvelope = {
  message: "Scope: Bodmin Bakery. I cannot upload photos in chat.",
  permission_note: "I cannot upload photos in chat.",
  suggested_next_step: null,
  follow_up_prompts: [],
};

function prepare() {
  const rpc = vi.fn();
  const suggestion = issueWorkspaceRecordLinkToken(binding, {
    kind: "suggestion",
    id: suggestionId,
  })!;
  const action = issueWorkspaceRecordLinkToken(binding, {
    kind: "action",
    id: actionId,
  })!;
  const polish = (
    args: Partial<Parameters<typeof polishWorkspaceReplyLink>[0]> = {},
  ) =>
    polishWorkspaceReplyLink({
      supabase: { rpc } as unknown as SupabaseClient<Database>,
      envelope,
      userMessage: "I want to upload a picture",
      binding,
      scopeName: "Bodmin Bakery",
      routes,
      recordLinkTokens: [suggestion],
      ...args,
    });
  return { rpc, suggestion, action, polish };
}

beforeEach(() =>
  vi.stubEnv("SUPABASE_SECRET_KEY", "link-signing-key-test-fixture"),
);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  mocks.hasGrant.mockReset();
  mocks.hasPermission.mockReset();
  mocks.scoped.mockReset();
});

describe("LeanAI workspace next-step routes", () => {
  it("serves only entitled and permitted routes and separately gates the trusted setup next step", async () => {
    mocks.hasGrant.mockImplementation(async (key) =>
      ["actions.read", "projects.read"].includes(key),
    );
    mocks.hasPermission.mockImplementation(
      async (key) => key === "suggestions.submit",
    );
    const setup = {
      route: "/platform/settings/structure",
      routeLabel: "Open organisation structure",
    };
    expect(
      await loadWorkspaceReplyRoutes({ ...setup, canOpenRoute: false }),
    ).toEqual([...routes].sort((a, b) => a.route.localeCompare(b.route)));
    expect(await loadWorkspaceReplyRoutes(setup)).toContainEqual({
      label: setup.routeLabel,
      route: setup.route,
    });
  });

  it("offers structure independently from the next prerequisite when hierarchy read is granted", async () => {
    const site = {
      mode: "site" as const,
      activeSiteId: "site-a",
      sites: [],
      locked: false,
    };
    mocks.scoped.mockImplementation(async (key) => key === "hierarchy.read");
    expect(await loadWorkspaceReplyRoutes(null, site)).toContainEqual({
      route: "/platform/settings/structure",
      label: "Open organisation structure",
    });
    mocks.scoped.mockResolvedValue(false);
    expect(await loadWorkspaceReplyRoutes(null, site)).not.toContainEqual({
      route: "/platform/settings/structure",
      label: "Open organisation structure",
    });
  });

  it("requires organisation-wide project management for a methodology link", async () => {
    const { loadCurrentOrganisationEntitlements } =
      await import("@/modules/billing/load-current-entitlements");
    vi.mocked(loadCurrentOrganisationEntitlements).mockResolvedValue({
      modules: { projects: true },
    } as Awaited<ReturnType<typeof loadCurrentOrganisationEntitlements>>);
    mocks.hasPermission.mockResolvedValue(true);
    mocks.scoped.mockResolvedValue(false);
    expect(await loadWorkspaceReplyRoutes()).not.toContainEqual({
      route: "/platform/projects/methodologies",
      label: "Open CI methodologies",
    });
    mocks.scoped.mockResolvedValue(true);
    expect(await loadWorkspaceReplyRoutes()).toContainEqual({
      route: "/platform/projects/methodologies",
      label: "Open CI methodologies",
    });
    expect(mocks.scoped).toHaveBeenCalledWith("projects.manage", null);
    vi.mocked(loadCurrentOrganisationEntitlements).mockResolvedValue({
      modules: {
        actions: true,
        suggestions: true,
        projects: false,
        skills: true,
        training: true,
      },
    } as Awaited<ReturnType<typeof loadCurrentOrganisationEntitlements>>);
  });

  it("only links catalogue mapping setup when both manage permissions are present", async () => {
    mocks.hasPermission.mockImplementation(async (key) =>
      [
        "skills.catalog.manage",
        "skills.requirements.manage",
        "training.catalog.manage",
      ].includes(key),
    );
    const result = await loadWorkspaceReplyRoutes();
    expect(result).toContainEqual({
      route: "/platform/skills/setup",
      label: "Open Skills setup",
    });
    expect(
      result.some(({ route }) => route === "/platform/training/setup"),
    ).toBe(false);
  });

  it("rejects invented routes and normalizes the label on an exact route match", async () => {
    const { rpc, polish } = prepare();
    const result = (route: string) =>
      polish({
        userMessage: "How many overdue actions are there?",
        envelope: {
          ...envelope,
          suggested_next_step: { route, label: "Model label" },
        },
      });
    expect(
      (await result("/platform/settings/billing")).suggested_next_step,
    ).toBeNull();
    expect(
      (await result("/platform/actions?due=overdue&anything=1"))
        .suggested_next_step,
    ).toBeNull();
    expect(
      (await result("/platform/actions?due=overdue")).suggested_next_step,
    ).toEqual(routes[2]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    [
      "submitted",
      /After submitting it, you can’t add photos yourself as the author/,
    ],
    ["draft", /still a draft.*Evidence to attach a photo/],
  ])(
    "rechecks a %s suggestion with the caller's detail RPC and links it once",
    async (status, instruction) => {
      const { rpc, polish } = prepare();
      rpc.mockResolvedValue({
        data: {
          id: suggestionId,
          status,
          author_membership_id: binding.membershipId,
        },
        error: null,
      });
      const result = await polish({
        envelope: { ...envelope, suggested_next_step: routes[0]! },
      });
      expect(rpc).toHaveBeenCalledExactlyOnceWith("get_suggestion_detail", {
        target_suggestion_id: suggestionId,
      });
      expect(result.suggested_next_step).toEqual({
        label: "Open suggestion",
        route: `/platform/suggestions/${suggestionId}`,
      });
      expect(result.message).toMatch(instruction);
      expect(result.message).toContain("Scope: Bodmin Bakery.");
      expect(result.message).not.toContain(suggestionId);
      expect(result.permission_note).toBe(envelope.permission_note);
    },
  );

  it("keeps attachment analysis and the authorized suggestion link", async () => {
    const { rpc, polish } = prepare();
    rpc.mockResolvedValue({ data: { id: suggestionId }, error: null });
    const message = "The workbench photo shows a torn label.";
    const result = await polish({
      hasAttachments: true,
      envelope: { ...envelope, message },
    });
    expect(result.message).toBe(message);
    expect(result.suggested_next_step?.route).toBe(
      `/platform/suggestions/${suggestionId}`,
    );
  });

  it("uses the allowed list route if the record is unreadable or the caller only supplies an ID", async () => {
    const { rpc, polish } = prepare();
    rpc.mockResolvedValue({ error: { code: "42501" }, data: null });
    expect((await polish()).suggested_next_step).toEqual(routes[0]);
    rpc.mockClear();
    const forged = await polish({
      userMessage: "Upload a photo to my suggestion",
      envelope: {
        ...envelope,
        suggested_next_step: {
          route: `/platform/suggestions/${suggestionId}`,
          label: "Invented record link",
        },
      },
      recordLinkTokens: [suggestionId],
    });
    expect(forged.suggested_next_step).toEqual(routes[0]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not use an older suggestion for an unqualified edit after creating an action", async () => {
    const { rpc, polish, suggestion, action } = prepare();
    rpc.mockResolvedValue({ data: { id: actionId }, error: null });
    expect(
      (
        await polish({
          recordLinkTokens: [action, suggestion],
          userMessage: "Can I edit it?",
        })
      ).suggested_next_step?.route,
    ).toBe(`/platform/actions/${actionId}`);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("get_action_detail", {
      target_action_id: actionId,
    });
  });

  it("does not substitute a recent suggestion for a different explicitly referenced record", async () => {
    const { rpc, polish } = prepare();
    const result = await polish({
      userMessage: "I want to add a photo to another suggestion",
      envelope: { ...envelope, suggested_next_step: routes[0]! },
    });
    expect(result.suggested_next_step).toEqual(routes[0]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("preserves an allowed different next step instead of replacing it with an unrelated record", async () => {
    const { rpc, polish } = prepare();
    const result = await polish({
      userMessage: "Can I change it?",
      envelope: { ...envelope, suggested_next_step: routes[2]! },
    });
    expect(result.suggested_next_step).toEqual(routes[2]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not attach a recent record to an unrelated module or aggregate question", async () => {
    const { rpc, polish } = prepare();
    await polish({ userMessage: "Can I attach a photo to a 5S audit?" });
    await polish({ userMessage: "How many Suggestions are overdue?" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("LeanAI workspace record link receipt", () => {
  it("fails closed on scope, session, signature, and expired tokens", () => {
    vi.useFakeTimers();
    const { suggestion } = prepare();
    expect(readWorkspaceRecordLinkToken(binding, suggestion)).toEqual({
      kind: "suggestion",
      id: suggestionId,
    });
    for (const changed of [
      { sessionId: "other-session" },
      { organisationId: "other-org" },
      { membershipId: "other-member" },
      { siteUnitId: "other-site" },
      { siteMode: "all" },
    ]) {
      expect(
        readWorkspaceRecordLinkToken({ ...binding, ...changed }, suggestion),
      ).toBeNull();
    }
    expect(
      readWorkspaceRecordLinkToken(
        binding,
        suggestion.replace(suggestionId, actionId),
      ),
    ).toBeNull();
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    expect(readWorkspaceRecordLinkToken(binding, suggestion)).toBeNull();
  });
});
