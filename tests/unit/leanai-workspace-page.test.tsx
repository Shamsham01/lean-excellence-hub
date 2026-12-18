import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { view, permission, readiness } = vi.hoisted(() => ({
  view: {
    organisationId: "org-1",
    membershipId: "member-1",
  },
  permission: vi.fn(),
  readiness: vi.fn(async () => ({
    mode: "site",
    siteName: "Deserts Deluxe LTD",
  })),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not-found");
  },
}));
vi.mock("@/modules/leanai-context/assistant/load", () => ({
  loadLeanAiAssistantView: vi.fn(async () => view),
}));
vi.mock("@/modules/leanai-context/workspace/site-setup-readiness", () => ({
  loadLeanAiSiteSetupReadiness: readiness,
}));
vi.mock("@/modules/leanai-context/assistant/access", () => ({
  resolveLeanAiConversationPermission: permission,
}));
vi.mock("@/modules/organisation/site-context-server", () => ({
  loadActiveSiteContext: vi.fn(async () => ({
    context: { mode: "site", activeSiteId: "scope-a" },
  })),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn(async () => false),
}));
vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({})),
}));
vi.mock("@/components/leanai/leanai-workspace", () => ({
  LeanAiWorkspace: ({
    siteUnitId,
    siteSetupReadiness,
  }: {
    siteUnitId: string;
    siteSetupReadiness: { siteName: string };
  }) => (
    <div>
      {siteUnitId} · {siteSetupReadiness.siteName}
    </div>
  ),
}));

import LeanAiWorkspacePage from "@/app/(platform)/platform/leanai/page";

beforeEach(() => readiness.mockClear());
afterEach(cleanup);

describe("LeanAI Workspace route", () => {
  it("does not render the workspace without the existing conversation permission", async () => {
    permission.mockResolvedValue(false);
    await expect(LeanAiWorkspacePage()).rejects.toThrow("not-found");
    expect(permission).toHaveBeenLastCalledWith({}, "org-1", "member-1", false);
    expect(readiness).not.toHaveBeenCalled();
  });

  it("passes the active site resolved by the server to the workspace", async () => {
    permission.mockResolvedValue(true);
    render(await LeanAiWorkspacePage());
    expect(readiness).toHaveBeenCalledWith({
      supabase: {},
      site: { mode: "site", activeSiteId: "scope-a" },
      organisationId: "org-1",
      membershipId: "member-1",
    });
    expect(screen.getByText("scope-a · Deserts Deluxe LTD")).toBeVisible();
  });
});
