import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMaturityAction } from "@/app/(platform)/platform/maturity/actions";
import { ActionCreateDialog } from "@/components/actions/action-create-form";

vi.mock("@/app/(platform)/platform/maturity/actions", () => ({
  createMaturityAction: vi.fn(),
}));

vi.mock("@/app/(platform)/platform/actions/actions", () => ({
  loadActionCreateContext: vi.fn(),
  createPlannerAction: vi.fn(),
  createFiveSPlannerAction: vi.fn(),
  createGembaPlannerAction: vi.fn(),
  initiateActionEvidenceUpload: vi.fn(),
  confirmActionEvidenceUpload: vi.fn(),
}));

const createAction = vi.mocked(createMaturityAction);

describe("ActionCreateDialog maturity context", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    createAction.mockReset();
    createAction.mockResolvedValue({ actionId: "action-99" });
  });

  it("submits the dialog's own assessment criterion and selected question", async () => {
    const onCreated = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <ActionCreateDialog
        open
        onOpenChange={onOpenChange}
        onCreated={onCreated}
        maturityContext={{
          assessmentId: "assess-1",
          pillarId: "pillar-ops",
          criterionId: "criterion-kpi",
          questions: [
            { id: "question-kpi", prompt: "How are losses controlled?" },
          ],
        }}
      />,
    );

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Stabilise KPI board" },
    });
    fireEvent.change(screen.getByLabelText("Related question"), {
      target: { value: "question-kpi" },
    });
    fireEvent.click(screen.getByTestId("assessment-action-submit"));

    await waitFor(() => {
      expect(createAction).toHaveBeenCalledTimes(1);
    });

    const formData = createAction.mock.calls[0]?.[0] as FormData;
    expect(formData.get("assessmentId")).toBe("assess-1");
    expect(formData.get("pillarId")).toBe("pillar-ops");
    expect(formData.get("criterionId")).toBe("criterion-kpi");
    expect(formData.get("questionId")).toBe("question-kpi");
    expect(formData.get("title")).toBe("Stabilise KPI board");
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("action-99");
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
