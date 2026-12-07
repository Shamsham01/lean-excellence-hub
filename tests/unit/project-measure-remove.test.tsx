import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { removeProjectMetric } from "@/app/(platform)/platform/projects/actions";
import { ProjectMeasureRemoveButton } from "@/components/projects/project-measure-remove-button";
import type { ProjectMetric } from "@/lib/projects/types";

vi.mock("@/app/(platform)/platform/projects/actions", () => ({
  removeProjectMetric: vi.fn(),
}));

const metric: ProjectMetric = {
  id: "metric-1",
  metric_key: "metric-1",
  display_name: "Film Rejection Rate",
  unit_label: "Percentage",
  baseline_value: 5,
  target_value: 1,
  is_locked: false,
  has_measurements: false,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("confirms and removes a measure without readings", async () => {
  const onRemoved = vi.fn();
  vi.mocked(removeProjectMetric).mockResolvedValue({ ok: true });

  render(
    <ProjectMeasureRemoveButton
      projectId="project-1"
      metric={metric}
      onRemoved={onRemoved}
      onError={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByTestId("project-measure-remove-metric-1"));
  fireEvent.click(
    screen.getByTestId("project-measure-remove-confirm-metric-1"),
  );

  await waitFor(() => {
    expect(removeProjectMetric).toHaveBeenCalledWith({
      projectId: "project-1",
      metricId: "metric-1",
    });
    expect(onRemoved).toHaveBeenCalled();
  });
});

it("offers archive wording when the measure has readings", () => {
  render(
    <ProjectMeasureRemoveButton
      projectId="project-1"
      metric={{ ...metric, has_measurements: true }}
      onRemoved={vi.fn()}
      onError={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByTestId("project-measure-remove-metric-1"));
  expect(screen.getByText("Archive measure")).toBeInTheDocument();
  expect(screen.getByText(/has recorded results/i)).toBeInTheDocument();
});
