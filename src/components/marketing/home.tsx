import { MarketingShell } from "./shell";
import { V6Landing } from "./v6/landing";

export function MarketingHome() {
  return (
    <MarketingShell landingDesignProposal>
      <V6Landing demoHref="/demo" />
    </MarketingShell>
  );
}
