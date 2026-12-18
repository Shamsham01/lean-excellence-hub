"use client";

import { useState } from "react";

import { applyActiveSiteContext } from "@/lib/navigation/apply-active-site-context";
import {
  ALL_SITES_COOKIE_VALUE,
  type ActiveSiteContext,
} from "@/modules/organisation/site-context";

type SiteContextSwitcherProps = {
  context: ActiveSiteContext;
};

export function SiteContextSwitcher({ context }: SiteContextSwitcherProps) {
  const [isApplying, setIsApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (context.mode === "legacy" || context.sites.length === 0) {
    return null;
  }

  if (context.locked && context.sites.length === 1) {
    return (
      <p
        className="truncate text-xs text-muted-foreground"
        data-testid="site-context-label"
      >
        {context.sites[0]?.name}
      </p>
    );
  }

  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="sr-only">Active site</span>
      <select
        data-testid="site-context-switcher"
        className="border-input max-w-full truncate rounded-md border bg-background px-2 py-1 text-xs"
        value={context.activeSiteId ?? ALL_SITES_COOKIE_VALUE}
        disabled={isApplying}
        aria-busy={isApplying}
        onChange={(event) => {
          if (isApplying) {
            return;
          }
          const nextValue = event.target.value;
          setError(null);
          setIsApplying(true);
          void applyActiveSiteContext(nextValue).then((result) => {
            if (!result.ok) {
              setIsApplying(false);
              setError(result.error);
            }
          });
        }}
      >
        <option value={ALL_SITES_COOKIE_VALUE}>All sites</option>
        {context.sites.map((site) => (
          <option key={site.id} value={site.id}>
            {site.name}
          </option>
        ))}
      </select>
      {error ? (
        <span
          className="text-xs text-destructive"
          data-testid="site-context-switcher-error"
          role="alert"
        >
          {error}
        </span>
      ) : null}
    </label>
  );
}
