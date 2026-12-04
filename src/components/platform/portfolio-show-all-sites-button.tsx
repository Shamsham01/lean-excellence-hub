"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { setActiveSiteContext } from "@/app/(platform)/site-context/actions";
import { Button } from "@/components/ui/button";
import { ALL_SITES_COOKIE_VALUE } from "@/modules/organisation/site-context";

export function PortfolioShowAllSitesButton({ testId }: { testId?: string }) {
  const router = useRouter();
  const [switching, startSwitch] = useTransition();

  return (
    <Button
      type="button"
      variant="ghost"
      className="underline"
      disabled={switching}
      onClick={() =>
        startSwitch(async () => {
          const result = await setActiveSiteContext(ALL_SITES_COOKIE_VALUE);
          if (result.ok) router.refresh();
        })
      }
      data-testid={testId}
    >
      Show All sites
    </Button>
  );
}
