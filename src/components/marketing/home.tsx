import { readDemoBooking } from "@/lib/marketing/demo-booking";

import { MarketingShell } from "./shell";
import { V6Landing } from "./v6/landing";

// Public 30-minute walkthrough documented in docs/sales/LEH-DEMO-BOOKING-SETUP.md.
const PUBLIC_WALKTHROUGH = "https://cal.com/lean-excellence-hub/demo";

export function MarketingHome() {
  const booking = readDemoBooking();
  const demoHref =
    booking.status === "ready" ? booking.pageUrl : PUBLIC_WALKTHROUGH;

  return (
    <MarketingShell demoHref={demoHref} landingDesignProposal>
      <V6Landing demoHref={demoHref} />
    </MarketingShell>
  );
}
