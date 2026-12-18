"use client";

import { useState, useTransition } from "react";

import { removeProjectMetric } from "@/app/(platform)/platform/projects/actions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ProjectMetric } from "@/lib/projects/types";

type ProjectMeasureRemoveButtonProps = {
  projectId: string;
  metric: ProjectMetric;
  onRemoved: () => void;
  onError: (message: string) => void;
};

export function ProjectMeasureRemoveButton({
  projectId,
  metric,
  onRemoved,
  onError,
}: ProjectMeasureRemoveButtonProps) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  const hasMeasurements = Boolean(metric.has_measurements);

  function handleConfirm() {
    startTransition(async () => {
      const result = await removeProjectMetric({
        projectId,
        metricId: metric.id,
      });
      if (result.error) {
        onError(result.error);
        setOpen(false);
        return;
      }
      setOpen(false);
      onRemoved();
    });
  }

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="text-destructive hover:text-destructive"
        data-testid={`project-measure-remove-${metric.id}`}
        onClick={() => setOpen(true)}
      >
        Remove
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="w-[calc(100%-1.5rem)] sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Remove this success measure?</DialogTitle>
            <DialogDescription>
              {hasMeasurements
                ? `${metric.display_name} has recorded results. It will be archived and hidden from this project and portfolio analytics. Historical measurements are kept.`
                : `${metric.display_name} will be removed from this project.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={pending}
              data-testid={`project-measure-remove-confirm-${metric.id}`}
              onClick={() => handleConfirm()}
            >
              {hasMeasurements ? "Archive measure" : "Remove measure"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
