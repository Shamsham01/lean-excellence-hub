"use client";

import { useTransition } from "react";

import { applyActiveSiteContext } from "@/lib/navigation/apply-active-site-context";
import { Button } from "@/components/ui/button";
import { ALL_SITES_COOKIE_VALUE } from "@/modules/organisation/site-context";

export function PortfolioShowAllSitesButton({ testId }: { testId?: string }) {
  const [switching, startSwitch] = useTransition();

  return (
    <Button
      type="button"
      variant="ghost"
      className="underline"
      disabled={switching}
      onClick={() =>
        startSwitch(() => {
          void applyActiveSiteContext(ALL_SITES_COOKIE_VALUE);
        })
      }
      data-testid={testId}
    >
      Show All sites
    </Button>
  );
}
