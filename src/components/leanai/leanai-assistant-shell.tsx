import { Suspense, type ReactNode } from "react";

import { LeanAiAssistantChrome } from "@/components/leanai/leanai-assistant-chrome";
import { LeanAiAssistantProvider } from "@/components/leanai/leanai-assistant-provider";
export function LeanAiAssistantShell({
  organisationId,
  membershipId,
  siteUnitId,
  children,
}: {
  organisationId: string;
  membershipId: string;
  siteUnitId: string | null;
  children: ReactNode;
}) {
  return (
    <div
      data-testid="leanai-assistant-shell"
      className="flex h-full max-h-full min-h-0 min-w-0 flex-1 overflow-hidden"
    >
      {children}
      <Suspense fallback={null}>
        <LeanAiAssistantProvider
          organisationId={organisationId}
          membershipId={membershipId}
          siteUnitId={siteUnitId}
        >
          <LeanAiAssistantChrome />
        </LeanAiAssistantProvider>
      </Suspense>
    </div>
  );
}
