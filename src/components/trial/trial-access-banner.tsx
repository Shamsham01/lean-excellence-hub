import { formatLeanAiAllowanceGbp } from "@/modules/billing/leanai-credit-policy";
import { Alert } from "@/components/ui/alert";
import { AppLink } from "@/components/ui/app-link";
import { liveStripeCheckoutEnabled } from "@/modules/billing/provider-ids";
import { trialContactHref } from "@/modules/trial/contact";
import type { ActiveOrganisationTrial } from "@/modules/trial/schema";

export function TrialAccessBanner({
  trial,
}: {
  trial: ActiveOrganisationTrial;
}) {
  const days =
    trial.daysLeft === 1 ? "1 day left" : `${trial.daysLeft} days left`;

  if (trial.readOnly) {
    return (
      <Alert
        data-testid="trial-access-banner"
        role="status"
        title="Trial ended. The organisation is read-only."
        variant="destructive"
      >
        <p>
          You can still sign in and view data. Invites, uploads, LeanAI and
          other changes stay blocked until a subscription is paid.{" "}
          {liveStripeCheckoutEnabled() ? (
            <AppLink href="/platform/settings/billing">
              Subscribe to continue
            </AppLink>
          ) : (
            <AppLink href={trialContactHref()}>Contact us to continue</AppLink>
          )}
          .
        </p>
      </Alert>
    );
  }

  return (
    <Alert
      data-testid="trial-access-banner"
      role="status"
      title={`Professional trial. ${days}.`}
      variant="warning"
    >
      <p>
        Full Professional access for one site. No card is required. LeanAI is
        capped at {formatLeanAiAllowanceGbp(trial.leanAiCreditCap)}.
      </p>
    </Alert>
  );
}
