import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { view, permission } = vi.hoisted(() => ({
  view: {
    organisationId: "org-1",
    membershipId: "member-1",
  },
  permission: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not-found");
  },
}));
vi.mock("@/modules/leanai-context/assistant/load", () => ({
  loadLeanAiAssistantView: vi.fn(async () => view),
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
  LeanAiWorkspace: ({ siteUnitId }: { siteUnitId: string }) => (
    <div>{siteUnitId}</div>
  ),
}));

import LeanAiWorkspacePage from "@/app/(platform)/platform/leanai/page";

afterEach(cleanup);

describe("LeanAI Workspace route", () => {
  it("does not render the workspace without the existing conversation permission", async () => {
    permission.mockResolvedValue(false);
    await expect(LeanAiWorkspacePage()).rejects.toThrow("not-found");
    expect(permission).toHaveBeenLastCalledWith({}, "org-1", "member-1", false);
  });

  it("passes the active site resolved by the server to the workspace", async () => {
    permission.mockResolvedValue(true);
    render(await LeanAiWorkspacePage());
    expect(screen.getByText("scope-a")).toBeVisible();
  });
});
