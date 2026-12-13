import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, revalidatePath } = vi.hoisted(() => ({
  rpc: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn(async () => true),
}));
vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: async () => ({ rpc }),
}));

import { createCapabilityPlannerAction } from "@/app/(platform)/platform/actions/actions";

describe("createCapabilityPlannerAction", () => {
  beforeEach(() => {
    rpc.mockReset();
    revalidatePath.mockReset();
    rpc.mockResolvedValue({ data: "action-new", error: null });
  });

  it("creates through the capability RPC with the gap context only", async () => {
    await expect(
      createCapabilityPlannerAction({
        gapType: "training_gap",
        membershipId: "member-1",
        courseId: "course-1",
        title: "  Complete forklift refresher ",
        description: " Book the next session ",
        dueAt: "2027-01-15T12:00:00.000Z",
      }),
    ).resolves.toEqual({ ok: true, id: "action-new" });

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("create_capability_action", {
      target_title: "Complete forklift refresher",
      target_gap_type: "training_gap",
      target_membership_id: "member-1",
      target_course_id: "course-1",
      target_description: "Book the next session",
      target_due_at: "2027-01-15T12:00:00.000Z",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/platform/actions");
  });

  it("omits empty optional fields and sends the skill for skill gaps", async () => {
    await createCapabilityPlannerAction({
      gapType: "skill_gap",
      membershipId: "member-2",
      skillId: "skill-1",
      title: "Close skill gap",
      description: "   ",
      dueAt: null,
    });
    expect(rpc).toHaveBeenCalledWith("create_capability_action", {
      target_title: "Close skill gap",
      target_gap_type: "skill_gap",
      target_membership_id: "member-2",
      target_skill_id: "skill-1",
    });
  });

  it("rejects a blank title without calling the RPC", async () => {
    await expect(
      createCapabilityPlannerAction({
        gapType: "training_gap",
        membershipId: "member-1",
        title: "   ",
        description: "",
        dueAt: null,
      }),
    ).resolves.toEqual({ error: "Title is required." });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("returns the RPC refusal", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: "capability action creation is not authorised" },
    });
    await expect(
      createCapabilityPlannerAction({
        gapType: "training_gap",
        membershipId: "member-1",
        title: "Refresher",
        description: "",
        dueAt: null,
      }),
    ).resolves.toEqual({
      error: "capability action creation is not authorised",
    });
  });
});
