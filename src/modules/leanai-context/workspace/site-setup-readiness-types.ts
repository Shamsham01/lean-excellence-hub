export type SiteSetupStep = {
  key: string;
  order: number;
  scope: "site" | "organisation";
  label: string;
  status: "ready" | "missing" | "restricted" | "unavailable";
  count?: number;
  why: string;
  route: string;
  routeLabel: string;
  canApplyInChat: boolean;
  /** Explicit denial when the read and setup-page permissions differ. */
  canOpenRoute?: boolean;
};

export type SiteSetupReadiness =
  | {
      mode: "site";
      siteName: string;
      steps: SiteSetupStep[];
      nextPrerequisite: SiteSetupStep | null;
      readyCount: number;
      checkedCount: number;
    }
  | { mode: "all"; explanation: string }
  | { unavailable: true };
