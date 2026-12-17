import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  canManage: false,
  rows: [] as unknown[],
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/platform/training",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/modules/workplace/access", () => ({
  loadWorkplaceModuleView: vi.fn(async () => null),
}));

vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn(async () => state.canManage),
}));

vi.mock("@/modules/organisation/site-context-server", () => ({
  loadActiveSiteContext: vi.fn(async () => ({
    units: [],
    context: {
      mode: "site",
      locked: false,
      activeSiteId: "site-1",
      sites: [{ id: "site-1", name: "Exeter" }],
    },
  })),
}));

vi.mock("@/components/training/course-create-dialog", () => ({
  CourseCreateDialog: () => <button type="button">New course</button>,
}));

vi.mock("@/components/training/training-catalogue-scope-note", () => ({
  TrainingCatalogueScopeNote: () => <p>Scope note</p>,
}));

vi.mock("@/components/training/curriculum-create-form", () => ({
  CurriculumCreateForm: () => (
    <form data-testid="training-curriculum-create-form" />
  ),
}));

vi.mock("@/components/training/curriculum-scope-note", () => ({
  TrainingCurriculumScopeNote: () => <p>Scope note</p>,
}));

vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    from: (table: string) => {
      const rows =
        table === "training_courses" || table === "training_curricula"
          ? state.rows
          : [];
      const result = Promise.resolve({ data: rows, error: null });
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        in: () => result,
        order: () => result,
      };
      return builder;
    },
  })),
}));

import TrainingCoursesPage from "@/app/(platform)/platform/training/courses/page";
import TrainingCurriculaPage from "@/app/(platform)/platform/training/curriculum/page";

const noParams = { searchParams: Promise.resolve({}) };

describe("training catalogue empty states", () => {
  beforeEach(() => {
    state.canManage = false;
    state.rows = [];
  });
  afterEach(cleanup);

  it("shows the shared empty state on an empty course catalogue for readers", async () => {
    render(await TrainingCoursesPage(noParams));
    const empty = screen.getByTestId("training-courses-empty");
    expect(empty).toHaveTextContent("No training courses yet");
    expect(empty).toHaveTextContent(
      "Courses will appear here once the organisation adds them to the training catalogue.",
    );
  });

  it("tells catalogue managers to create the first course", async () => {
    state.canManage = true;
    render(await TrainingCoursesPage(noParams));
    expect(screen.getByTestId("training-courses-empty")).toHaveTextContent(
      "Create the first course to start the training catalogue.",
    );
  });

  it("lists courses without the empty state", async () => {
    state.rows = [
      {
        id: "c1",
        name: "Lean basics",
        code: "LB-1",
        category: null,
        status: "active",
      },
    ];
    render(await TrainingCoursesPage(noParams));
    expect(screen.queryByTestId("training-courses-empty")).toBeNull();
    expect(screen.getByTestId("training-course-link-c1")).toHaveTextContent(
      "Lean basics",
    );
  });

  it("shows the shared empty state on empty curricula for readers", async () => {
    render(await TrainingCurriculaPage(noParams));
    const empty = screen.getByTestId("training-curricula-empty");
    expect(empty).toHaveTextContent("No training curricula yet");
    expect(empty).toHaveTextContent(
      "Curricula will appear here once the organisation adds one.",
    );
    expect(screen.queryByTestId("training-curriculum-create-form")).toBeNull();
  });

  it("keeps the create form and hint for curriculum managers", async () => {
    state.canManage = true;
    render(await TrainingCurriculaPage(noParams));
    expect(
      screen.getByTestId("training-curriculum-create-form"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("training-curricula-empty")).toHaveTextContent(
      "Create the first curriculum",
    );
  });
});
