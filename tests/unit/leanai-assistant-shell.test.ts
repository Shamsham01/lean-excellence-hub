import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

function read(path: string) {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

describe("LeanAI assistant platform shell integration", () => {
  it("mounts the assistant in PlatformShell rather than duplicating Coach cards", () => {
    const shell = read("src/components/platform/platform-shell.tsx");
    expect(shell).toContain("LeanAiAssistantShell");
    expect(shell).toContain("organisationId");
    expect(shell).toContain("platform-main-viewport");
    expect(shell).toContain("overflow-y-hidden");
    expect(shell).toContain(
      "platform-scroll flex min-h-0 min-w-0 flex-1 flex-col",
    );

    const chrome = read("src/components/leanai/leanai-assistant-chrome.tsx");
    expect(chrome).toContain("leanai-assistant-open");
    expect(chrome).toContain("w-[min(100%,24rem)]");
    expect(chrome).toContain("w-11");
    expect(chrome).toContain("min-h-0");
    expect(chrome).toContain("overflow-hidden");
    expect(chrome).toContain("SheetContent");
    expect(chrome).toContain('aria-label="Open LeanAI assistant"');
    expect(chrome).toContain('title="Open LeanAI"');
    expect(chrome).toContain("leanai-assistant-rail-guidance");
    expect(chrome).toContain("view?.recommendation");
    expect(chrome).toContain("isDedicatedLeanAiRoute");
    expect(
      read("src/components/leanai/dedicated-assistant-routes.ts"),
    ).toContain("MATURITY_BUILDER_ROUTE");
    expect(read("src/modules/maturity/ai-builder/types.ts")).toContain(
      'export const MATURITY_BUILDER_ROUTE = "/platform/maturity/builder"',
    );

    const assistantShell = read(
      "src/components/leanai/leanai-assistant-shell.tsx",
    );
    expect(assistantShell).toContain("fallback={null}");
    expect(assistantShell).toContain(
      "h-full max-h-full min-h-0 min-w-0 flex-1 overflow-hidden",
    );
    expect(assistantShell).toContain('data-testid="leanai-assistant-shell"');
    expect(assistantShell.indexOf("{children}")).toBe(
      assistantShell.lastIndexOf("{children}"),
    );
    expect(assistantShell).not.toMatch(/fallback=\{[^}]*children/);

    const panel = read("src/components/leanai/leanai-assistant-panel.tsx");
    expect(panel).toContain('aria-label="LeanAI assistant"');
    expect(panel).toContain("LeanAiComposer");
    expect(panel).not.toContain("Message LeanAI");
    expect(panel).toContain("aria-live");
    const composer = read("src/components/leanai/leanai-composer.tsx");
    expect(composer).toContain("Ask LeanAI");
    expect(composer).toContain("leanai-assistant-input");
    expect(panel).toContain("overscroll-y-contain");
    expect(panel).toContain("overflow-hidden");
    expect(panel).toContain("platform-scroll");
    expect(panel).toContain("LeanAiCoachCard");

    expect(read("src/app/globals.css")).toContain(".platform-scroll");

    const home = read("src/app/(platform)/platform/page.tsx");
    const setup = read("src/app/(platform)/platform/setup/page.tsx");
    const suggestions = read(
      "src/app/(platform)/platform/suggestions/page.tsx",
    );
    const maturity = read("src/app/(platform)/platform/maturity/page.tsx");
    const onboarding = read("src/app/onboarding/setup/page.tsx");

    expect(home).not.toContain("LeanAiCoach");
    expect(setup).not.toContain("LeanAiCoach");
    expect(suggestions).not.toContain("LeanAiCoach");
    expect(maturity).not.toContain("LeanAiCoachCard");
    expect(onboarding).toContain("LeanAiCoach");
  });

  it("does not invoke a provider when resolving page context", () => {
    const load = read("src/modules/leanai-context/assistant/load.ts");
    expect(load).not.toContain("runCoachAiTurn");
    expect(load).not.toContain("resolveAIProvider");
    expect(load).toContain("selectAssistantIntervention");
    expect(load).toContain("loadCurrentOrganisationIdentity");
    expect(load).toContain("organisationName");
    expect(load).toContain("webSearchEnabled: snapshot.webSearchEnabled");
  });

  it("keeps organisation and site switching on a server-owned session key", () => {
    const actions = read(
      "src/app/(platform)/platform/leanai/assistant/assistant-service.ts",
    );
    expect(actions).toContain("LEANAI_ASSISTANT_MODULE_KEY");
    expect(actions).toContain("LEANAI_ASSISTANT_INTERVENTION_KEY");
    expect(actions).toContain("create_ai_coach_session");
    expect(actions).toContain("setup_conversation");
    expect(actions).toContain("different organisation or site");
    expect(actions).toContain("loadActiveAssistantSiteUnitId");
    expect(actions).toContain("target_site_unit_id: siteUnitId");
    expect(actions).not.toContain("previous_response_id");
    expect(actions).toContain("conversationStartedAt");
    expect(actions).toContain("failClosedConversationStartedAt");
    expect(actions).toContain("assessCoachAiEligibility");
    expect(actions).toContain("siteUnitId");
    expect(actions).toContain(
      "webSearchEnabled: view.capabilities.webSearchEnabled",
    );
    expect(actions).not.toContain("webSearchEnabled: input");
    expect(actions).not.toContain("ai_usage_events");
    expect(read("src/modules/leanai-context/assistant/constants.ts")).toContain(
      "workspace_assistant",
    );
    expect(read("src/modules/leanai-context/assistant/constants.ts")).toContain(
      "assistantStorageScope",
    );
    expect(read("src/components/leanai/leanai-assistant-panel.tsx")).toContain(
      "disabled={sending}",
    );

    const problemSolving = read("src/platform/ai/orchestrator.ts");
    expect(problemSolving).toContain(
      "buildProblemSolvingFacilitatorProviderTools",
    );
    expect(problemSolving).not.toContain("workspaceAssistantTools");
    expect(problemSolving).not.toContain("web_search");

    const coachActions = read(
      "src/app/(platform)/platform/leanai/coach/actions.ts",
    );
    expect(coachActions).not.toContain("conversationStartedAt");
    expect(coachActions).toContain("readTrustedCoachConversation");
  });
});
