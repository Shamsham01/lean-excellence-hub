"use client";

import { useState } from "react";

import { applyActiveSiteContext } from "@/lib/navigation/apply-active-site-context";
import { Button } from "@/components/ui/button";
import { ALL_SITES_COOKIE_VALUE } from "@/modules/organisation/site-context";

export function PortfolioShowAllSitesButton({ testId }: { testId?: string }) {
  const [isApplying, setIsApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button
        type="button"
        variant="ghost"
        className="underline"
        disabled={isApplying}
        aria-busy={isApplying}
        onClick={() => {
          if (isApplying) {
            return;
          }
          setError(null);
          setIsApplying(true);
          void applyActiveSiteContext(ALL_SITES_COOKIE_VALUE).then((result) => {
            if (!result.ok) {
              setIsApplying(false);
              setError(result.error);
            }
          });
        }}
        data-testid={testId}
      >
        Show All sites
      </Button>
      {error ? (
        <span
          className="text-xs text-destructive"
          data-testid="portfolio-show-all-sites-error"
          role="alert"
        >
          {error}
        </span>
      ) : null}
    </span>
  );
}
