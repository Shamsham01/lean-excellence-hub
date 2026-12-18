import { TrialAccessBanner } from "@/components/trial/trial-access-banner";
import { TrialSetupChecklist } from "@/components/trial/trial-setup-checklist";
import { loadCurrentOrganisationTrial } from "@/modules/trial/load";

export async function TrialAccessNotice({
  showChecklist = false,
}: {
  showChecklist?: boolean;
}) {
  const trial = await loadCurrentOrganisationTrial();
  if (!trial.active) return null;

  return (
    <div className="mb-6 flex flex-col gap-4">
      <TrialAccessBanner trial={trial} />
      {showChecklist && !trial.readOnly ? (
        <TrialSetupChecklist nextStep={trial.nextStep} steps={trial.setup} />
      ) : null}
    </div>
  );
}

export async function TrialSetupSection() {
  const trial = await loadCurrentOrganisationTrial();
  if (!trial.active || trial.readOnly) return null;
  return <TrialSetupChecklist nextStep={trial.nextStep} steps={trial.setup} />;
}
