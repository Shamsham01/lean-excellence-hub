/** Canonical, server-selected starter phases; no model-provided identifiers. */
export const CI_METHODOLOGY_STARTERS = [
  {
    code: "dmaic",
    name: "DMAIC",
    phases: ["Define", "Measure", "Analyze", "Improve", "Control"],
  },
  { code: "pdca", name: "PDCA", phases: ["Plan", "Do", "Check", "Act"] },
  {
    code: "kaizen-event",
    name: "Kaizen Event",
    phases: ["Prepare", "Discover", "Implement", "Close"],
  },
  {
    code: "basic-improvement",
    name: "Basic Improvement",
    phases: ["Identify", "Implement", "Verify"],
  },
] as const;

export function workspaceSetupCiMethodologyOptions() {
  return CI_METHODOLOGY_STARTERS.map(({ code, name, phases }) => ({
    id: code,
    name: `${name}: ${phases.join(", ")}`,
  }));
}

export type CiMethodologyStarterKey =
  (typeof CI_METHODOLOGY_STARTERS)[number]["code"];

export function getCiMethodologyStarter(key: string | null) {
  return CI_METHODOLOGY_STARTERS.find(({ code }) => code === key);
}
