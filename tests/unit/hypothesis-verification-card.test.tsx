import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { completeTest, updateStatus, refresh, cancelTest, voidTest } =
  vi.hoisted(() => ({
    completeTest: vi.fn(),
    updateStatus: vi.fn(),
    refresh: vi.fn(),
    cancelTest: vi.fn(),
    voidTest: vi.fn(),
  }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));

vi.mock("@/app/(platform)/platform/problem-solving/actions", () => ({
  completeHypothesisTest: completeTest,
  updateHypothesisStatus: updateStatus,
  createHypothesisTest: vi.fn(),
  cancelHypothesisTest: cancelTest,
  voidHypothesisTest: voidTest,
  discardHypothesis: vi.fn(),
  verifyCauseHypothesis: vi.fn(),
  rejectCauseHypothesis: vi.fn(),
}));

import { HypothesisVerificationCard } from "@/components/problem-solving/guided/hypothesis-verification-card";
import type { ProblemSolvingHypothesisTest } from "@/lib/problem-solving/types";

const hypothesis = {
  id: "hyp-1",
  statement: "Seal misalignment",
  category: "Machine",
  status: "testing",
  rationale: null,
  verification_rationale: null,
  verified_by_membership_id: null,
  verified_at: null,
  rejection_rationale: null,
  rejected_by_membership_id: null,
  rejected_at: null,
  parent_hypothesis_id: null,
  created_by_membership_id: "m1",
  created_at: "2026-01-01T00:00:00Z",
  evidence_links: [],
};

const pendingTest: ProblemSolvingHypothesisTest = {
  id: "test-1",
  hypothesis_id: hypothesis.id,
  test_question: "Does the seal move?",
  expected_result: "The seal moves under load",
  method: "Direct observation",
  completed_by_membership_id: null,
  completed_date: null,
  cancelled_at: null,
  cancelled_by_membership_id: null,
  cancelled_reason: null,
  voided_at: null,
  voided_by_membership_id: null,
  voided_reason: null,
  actual_result: null,
  conclusion: null,
  created_at: "2026-01-02T00:00:00Z",
  created_by_membership_id: "m1",
};

function card(
  status: string,
  tests: ProblemSolvingHypothesisTest[] = [pendingTest],
  severity: string | null = null,
) {
  return (
    <HypothesisVerificationCard
      caseId="case-1"
      severity={severity}
      currentMembershipId="m1"
      hypothesis={{ ...hypothesis, status }}
      tests={tests}
      canContribute
      canManage
      canVerifyCause
      canEditCaseDefinition
      membershipNameById={{ m1: "Sam" }}
    />
  );
}

function recordSupport() {
  fireEvent.change(screen.getByRole("textbox", { name: "Actual result" }), {
    target: { value: "The seal moved by 2 mm" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Complete test" }));
}

describe("recording a hypothesis test result", () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  it("records another supporting result without updating a supported hypothesis", async () => {
    completeTest.mockResolvedValue({ ok: true });
    render(card("supported"));
    recordSupport();

    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(completeTest).toHaveBeenCalledWith({
      testId: "test-1",
      caseId: "case-1",
      actualResult: "The seal moved by 2 mm",
      conclusion: "supports",
    });
    expect(updateStatus).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("preserves the result and retries only the status after the saved test reloads", async () => {
    const message = "only proposed or testing hypotheses can move to supported";
    completeTest.mockResolvedValue({ ok: true });
    updateStatus
      .mockResolvedValueOnce({ error: message })
      .mockResolvedValueOnce({ ok: true });
    const { rerender } = render(card("testing"));
    recordSupport();

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    rerender(
      card("testing", [
        {
          ...pendingTest,
          completed_date: "2026-01-03T00:00:00Z",
          actual_result: "The seal moved by 2 mm",
          conclusion: "supports",
        },
      ]),
    );
    expect(screen.getByRole("textbox", { name: "Actual result" })).toHaveValue(
      "The seal moved by 2 mm",
    );
    expect(
      screen.getByRole("combobox", { name: "Test conclusion" }),
    ).toHaveValue("supports");
    expect(refresh).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Retry status update" }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(completeTest).toHaveBeenCalledOnce();
    expect(updateStatus).toHaveBeenCalledTimes(2);
  });

  it("preserves the editable result when completion fails", async () => {
    completeTest.mockResolvedValue({
      error: "case is closed; hypothesis cannot be changed",
    });
    render(card("testing"));
    recordSupport();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "case is closed; hypothesis cannot be changed",
    );
    expect(screen.getByRole("textbox", { name: "Actual result" })).toHaveValue(
      "The seal moved by 2 mm",
    );
    expect(updateStatus).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("test disposition", () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  it.each([
    { label: "Cancel test", tests: [pendingTest], action: cancelTest },
    {
      label: "Void result",
      tests: [
        {
          ...pendingTest,
          completed_date: "2026-01-03",
          actual_result: "The seal moved by 2 mm",
          conclusion: "supports",
        },
      ],
      action: voidTest,
    },
  ])(
    "requires a reason to $label and preserves it on failure",
    async ({ label, tests, action }) => {
      action
        .mockResolvedValueOnce({
          error: "case is closed; hypothesis cannot be changed",
        })
        .mockResolvedValueOnce({ ok: true });
      render(card("testing", tests));
      fireEvent.keyDown(
        screen.getByRole("button", { name: /actions for test/i }),
        { key: "Enter" },
      );
      fireEvent.click(await screen.findByRole("menuitem", { name: label }));

      const reason = screen.getByRole("textbox", {
        name: new RegExp(label + " reason", "i"),
      });
      const submit = screen.getByRole("button", { name: label });
      expect(submit).toBeDisabled();
      fireEvent.change(reason, {
        target: { value: "  It used the wrong procedure.  " },
      });
      fireEvent.click(submit);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "case is closed",
      );
      expect(reason).toHaveValue("  It used the wrong procedure.  ");
      expect(action).toHaveBeenCalledWith({
        testId: "test-1",
        caseId: "case-1",
        reason: "It used the wrong procedure.",
      });
      fireEvent.click(submit);
      await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    },
  );

  it.each(["verified", "rejected", "superseded", "discarded"])(
    "hides test disposition on a %s hypothesis",
    (status) => {
      render(
        card(status, [
          pendingTest,
          {
            ...pendingTest,
            id: "test-2",
            completed_date: "2026-01-03",
            actual_result: "The seal moved by 2 mm",
            conclusion: "supports",
          },
        ]),
      );
      expect(screen.getByTestId("hypothesis-test-test-2")).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /actions for test/i }),
      ).not.toBeInTheDocument();
    },
  );

  it("shows a locked checklist to the member who recorded support on a major case", () => {
    render(
      card(
        "supported",
        [
          {
            ...pendingTest,
            created_by_membership_id: "planner",
            completed_by_membership_id: "m1",
            completed_date: "2026-01-03",
            actual_result: "The seal moved by 2 mm",
            conclusion: "supports",
          },
        ],
        "major",
      ),
    );
    expect(
      screen.getByText("A different reviewer must verify this cause."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Verify cause" }),
    ).not.toBeInTheDocument();
  });

  it("keeps a cancelled test visible with its reason and actor", () => {
    render(
      card("testing", [
        {
          ...pendingTest,
          cancelled_at: "2026-01-03T10:00:00Z",
          cancelled_by_membership_id: "m1",
          cancelled_reason: "Used the wrong procedure.",
        },
      ]),
    );
    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    expect(screen.getByTestId("hypothesis-test-test-1")).not.toHaveTextContent(
      "Pending",
    );
    expect(
      screen.getByText(/Sam.*Used the wrong procedure/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Hypothesis actions" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Actual result" }),
    ).not.toBeInTheDocument();
  });
});
