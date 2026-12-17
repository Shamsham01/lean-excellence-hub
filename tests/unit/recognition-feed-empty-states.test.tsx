import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  canAward: false,
  canManage: false,
  typeCount: 0,
  awards: [] as unknown[],
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/platform/recognition",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/modules/workplace/access", () => ({
  loadWorkplaceModuleView: vi.fn(async () => null),
}));

vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn(async (permission: string) =>
    permission === "recognition.award" ? state.canAward : state.canManage,
  ),
}));

vi.mock("@/lib/organisation/selector-options", () => ({
  loadSiteScopedSelectorOptions: vi.fn(async () => ({
    units: [],
    people: [],
    requiresSiteSelection: false,
  })),
}));

vi.mock("@/components/recognition/award-recognition-dialog", () => ({
  AwardRecognitionDialog: () => <button type="button">Award</button>,
}));

vi.mock("@/components/recognition/recognition-history", () => ({
  RecognitionHistory: () => null,
}));

vi.mock("@/components/workplace/workplace-shared-records", () => ({
  WorkplaceSharedRecords: () => null,
}));

vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    from: (table: string) => {
      const builder: Record<string, unknown> = {
        select: (_columns: string, options?: { head?: boolean }) => {
          if (table === "recognition_types" && options?.head) {
            return Promise.resolve({ count: state.typeCount, error: null });
          }
          return builder;
        },
        eq: () => Promise.resolve({ data: [], error: null }),
        order: () => builder,
        limit: () =>
          Promise.resolve({
            data: table === "recognition_awards" ? state.awards : [],
            error: null,
          }),
      };
      return builder;
    },
  })),
}));

import RecognitionPage from "@/app/(platform)/platform/recognition/page";

describe("Recognition feed empty states", () => {
  beforeEach(() => {
    state.canAward = false;
    state.canManage = false;
    state.typeCount = 0;
    state.awards = [];
  });

  afterEach(() => cleanup());

  it("shows readers the shared empty state without a call to action", async () => {
    render(await RecognitionPage());
    const empty = screen.getByTestId("recognition-feed-empty");
    expect(empty).toHaveTextContent("No recognition awards yet");
    expect(empty).toHaveTextContent(
      "Awards shared with your site or organisation will appear here.",
    );
    expect(empty.querySelector("a")).toBeNull();
  });

  it("points managers on a brand-new site to recognition types first", async () => {
    state.canManage = true;
    render(await RecognitionPage());
    const empty = screen.getByTestId("recognition-feed-empty");
    expect(empty).toHaveTextContent("Create a recognition type first");
    expect(
      screen.getByRole("link", { name: "Set up recognition types" }),
    ).toHaveAttribute("href", "/platform/recognition/types");
  });

  it("invites awarders to give the first award once types exist", async () => {
    state.canAward = true;
    state.typeCount = 2;
    render(await RecognitionPage());
    expect(screen.getByTestId("recognition-feed-empty")).toHaveTextContent(
      "No awards yet",
    );
    expect(
      screen.getByRole("link", { name: "Award recognition" }),
    ).toHaveAttribute("href", "/platform/recognition/new");
  });

  it("hides the empty state when the feed has awards", async () => {
    state.awards = [
      {
        id: "award-1",
        title: "Great 5S audit",
        message: "Thanks for leading the audit.",
        recognition_type_name_snapshot: "Kaizen star",
        awarded_at: "2026-12-01T09:00:00Z",
        status: "active",
      },
    ];
    render(await RecognitionPage());
    expect(screen.queryByTestId("recognition-feed-empty")).toBeNull();
    expect(screen.getByText("Great 5S audit")).toBeInTheDocument();
  });
});
