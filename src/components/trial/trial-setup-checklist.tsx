import { AppLink } from "@/components/ui/app-link";
import type { TrialStep } from "@/modules/trial/schema";

function stepState(step: TrialStep) {
  if (step.progress === "started") return "Started";
  if (step.done || step.progress === "done") return "Done";
  return "Not done";
}

export function TrialSetupChecklist({
  nextStep,
  steps,
}: {
  nextStep: TrialStep | null;
  steps: TrialStep[];
}) {
  return (
    <section
      aria-labelledby="trial-setup-heading"
      className="rounded-xl border border-border bg-elevated px-4 py-4"
      data-testid="trial-setup-checklist"
    >
      <h2 id="trial-setup-heading" className="text-base font-semibold">
        First things first
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {nextStep
          ? `Next: ${nextStep.label}.`
          : "The first setup steps have a record."}
      </p>
      <ol className="mt-3 flex flex-col gap-2">
        {steps.map((step, index) => (
          <li key={step.key} className="flex items-start gap-3 text-sm">
            <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-border text-xs tabular-nums">
              {step.done ? "✓" : index + 1}
            </span>
            <span className="min-w-0">
              <AppLink href={step.route}>{step.label}</AppLink>
              {step.key === "first_win" ? (
                <>
                  {" "}
                  <AppLink href="/platform/gemba">Open Gemba</AppLink>
                </>
              ) : null}
              <span className="ml-2 text-muted-foreground">
                {stepState(step)}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
