// Opt-in diagnostic matrix for already shipped planners. These tests deliberately
// do not gate CI: run with LEANAI_REPORT_NAME_MATRIX=1 when reviewing regressions.
const suffixes = [
  " Phase Two",
  " Team B",
  " Project X",
  " Member Drive",
  " and more",
  " then before",
  " after",
  " owner",
  " sponsor",
  " facilitator",
  " role",
  " completed",
  " submitted",
  " in progress",
  " draft",
  " 5S",
  " Gemba",
  " maturity",
  " skill",
  "? North",
  ". North",
  "! North",
  ": North",
  "; North",
  ", North",
  " (night)",
  " [North]",
  "” North",
  " + North",
  " → North",
  " = North",
  " | North",
  " ~ North",
  "/North",
  "—North",
];
const prefixes = ["North/", "North, ", "North — ", "North. ", 'North "'];

export const nameVariants = (name: string) => [
  ...suffixes.map((suffix) => ({ value: name + suffix, ok: false })),
  ...prefixes.map((prefix) => ({ value: prefix + name, ok: false })),
  ...[name, name.toUpperCase(), name.toLowerCase(), name + "."].map(
    (value) => ({ value, ok: true }),
  ),
];

export const nameModes = ["request", "quoted", "card"] as const;
export const cancelPhrases = [
  "Actually, leave it",
  "Actually, cancel that",
  "Cancel that",
  "Scratch that",
  "No, cancel",
  "Never mind",
  "Forget it",
  "Don't bother",
  "Stop",
  "Leave it",
];
export const cancelModes = ["same message", "card", "next turn"] as const;

export function nameMessages(
  request: string,
  name: string,
  value: string,
  mode: (typeof nameModes)[number],
  prompt: string,
): string[] {
  if (mode === "card") {
    return [
      request.replace(name, ""),
      "My answers: 1) " + prompt + " → " + value,
    ];
  }
  return [request.replace(name, mode === "quoted" ? '"' + value + '"' : value)];
}

export function cancelMessages(
  request: string,
  phrase: string,
  mode: (typeof cancelModes)[number],
): string[] {
  if (mode === "same message") return [request + ". " + phrase];
  return [
    request,
    mode === "card" ? "My answers: 1) Confirm? → " + phrase : phrase,
  ];
}

export function expectUniqueReportCard(result: unknown): void {
  if (!result || typeof result !== "object" || !("questionCard" in result))
    return;
  const card = result.questionCard as
    { questions?: { options?: { label: string }[] }[] } | undefined;
  for (const q of card?.questions ?? []) {
    const labels = (q.options ?? []).map((o) => o.label.toLowerCase().trim());
    if (labels.length !== new Set(labels).size) {
      throw new Error("Duplicate Question Card labels: " + labels.join("; "));
    }
  }
}
