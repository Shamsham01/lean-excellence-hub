import { describe, expect, it } from "vitest";
import {
  normalizeStrictName,
  resolveStrictName,
  strictNameOptions,
  cardAnswerValues,
  type StrictNameEntry,
} from "@/app/(platform)/platform/leanai/assistant/strict-name-match";
import { isWithdrawn } from "@/app/(platform)/platform/leanai/assistant/withdrawal";

const catalogue: StrictNameEntry[] = [
  { id: "project1", name: "Guard retrofit", aliases: ["PROJ-2026-0007"] },
  { id: "project2", name: "Reduce defects", aliases: ["CI-123"] },
  { id: "person1", name: "Ada Smith" },
  { id: "person2", name: "Old Owner" },
  { id: "person3", name: "Alice" },
  { id: "phase1", name: "Define" },
  { id: "phase2", name: "Measure" },
  { id: "benefit1", name: "Less scrap", aliases: ["BEN-1"] },
  {
    id: "benefit2",
    name: "Packing Line 1 stoppages reduction",
    label: "Packing Line 1 stoppages reduction · Draft · Packing Line 1",
  },
];
const words = [
  "Phase Two",
  "Team B",
  "Project X",
  "Member Drive",
  "and more",
  "then before",
  "after",
  "owner",
  "sponsor",
  "facilitator",
  "role",
  "draft",
  "completed",
  "in progress",
  "withdrawn",
  "5S",
  "Gemba",
  "maturity",
  "skill",
  "Extended",
];
const punctuation = ["?", ".", "!", ":", ";", ","];
const symbols = ["+", "→", "=", "|", "~", "/", "—"];
const extensions = [
  ...words.map((word) => (name: string) => name + " " + word),
  ...punctuation.map((mark) => (name: string) => name + mark + " Extended"),
  ...symbols.map((mark) => (name: string) => name + " " + mark + " North"),
  ...symbols.map((mark) => (name: string) => "North" + mark + name),
  ...punctuation.map((mark) => (name: string) => "North" + mark + " " + name),
  (name: string) => name + " (night)",
  (name: string) => name + " [night]",
  (name: string) => name + " {night}",
  (name: string) => '"' + name + '" Extended',
  (name: string) => "North — " + name,
  (name: string) => 'North "' + name + '"',
];
const variants = catalogue.flatMap((entry) =>
  extensions.flatMap((extend) => {
    const value = extend(entry.name);
    return [
      { entry, value, mode: "typed" },
      { entry, value: '"' + value + '"', mode: "quoted" },
      {
        entry,
        value: cardAnswerValues("My answers: 1) Which name? → " + value)[0]!,
        mode: "card",
      },
    ];
  }),
);

describe("strict complete-slot name matching", () => {
  it.each(variants)("$entry.name rejects $mode $value", ({ entry, value }) => {
    expect(resolveStrictName(value, entry.name, catalogue)).toBeNull();
    expect(resolveStrictName(value, null, catalogue)).toBeNull();
  });
  it.each(
    catalogue.flatMap((entry) =>
      [
        entry.name,
        ...(entry.aliases ?? []),
        '"' + entry.name + '"',
        "“" + entry.name + "”",
        entry.name.toUpperCase(),
        "  " + entry.name.replace(/ /g, "  ") + "  ",
        entry.name + ".",
        '"' + entry.name + '".',
      ].map((value) => ({ entry, value })),
    ),
  )("$entry.name accepts exact control $value", ({ entry, value }) => {
    expect(resolveStrictName(value, entry.name, catalogue)).toEqual(entry);
  });
  it("does not accept a conflicting model value", () => {
    expect(
      resolveStrictName("Guard retrofit", "Reduce defects", catalogue),
    ).toBeNull();
  });
  it("handles curly punctuation inside a name", () => {
    expect(normalizeStrictName("“O’Brien Project”.")).toBe("o'brien project");
  });
  it("duplicate names require unique labels rather than a guess", () => {
    const duplicates = [
      {
        id: "b1",
        name: "Same benefit",
        label: "Same benefit · Draft · Packing",
        disambiguator: "2026-01-01",
      },
      {
        id: "b2",
        name: "Same benefit",
        label: "Same benefit · Withdrawn · Packing",
        disambiguator: "2026-02-01",
      },
      {
        id: "b3",
        name: "Same benefit",
        label: "Same benefit · Draft · Packing",
        disambiguator: "2026-03-01",
      },
    ];
    expect(
      resolveStrictName("Same benefit", "Same benefit", duplicates),
    ).toBeNull();
    const options = strictNameOptions(duplicates);
    expect(options).toHaveLength(3);
    expect(new Set(options.map((o) => normalizeStrictName(o.label))).size).toBe(
      3,
    );
    for (const option of options)
      expect(
        resolveStrictName(option.label, "Same benefit", duplicates)?.id,
      ).toBe(option.id);
    expect(
      strictNameOptions(
        duplicates.map((e) => ({
          ...e,
          label: "Same",
          disambiguator: "",
        })),
      ),
    ).toEqual([]);
  });
  it("never exposes UUIDs or truncates into identical options", () => {
    const entries = [
      { id: "a", name: "Very ".repeat(50) + " First" },
      { id: "b", name: "Very ".repeat(50) + " Second" },
      { id: "c", name: "Item 00000000-0000-4000-8000-000000000001" },
    ];
    expect(strictNameOptions(entries)).toEqual([
      { id: "c", label: "Item [redacted]" },
    ]);
  });
  it("only uses actual values from card messages", () => {
    expect(
      cardAnswerValues(
        "My answers: 1) Guard retrofit? → North; 2) Define? → Ada Smith",
      ),
    ).toEqual(["North", "Ada Smith"]);
    expect(cardAnswerValues("Which project? → Guard retrofit")).toEqual([]);
  });
});

const requests = [
  "Add Ada Smith to the team of Guard retrofit as member",
  "Complete Define phase of PROJ-2026-0007",
  "Show benefit Less scrap",
];
const endings = [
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
  "cancel",
  "no",
];
describe("withdrawal detector", () => {
  it.each(
    requests.flatMap((request) =>
      endings.map((ending) => ({ request, ending })),
    ),
  )("$request withdraws with $ending", ({ request, ending }) => {
    for (const separator of [". ", "; ", "\n", ", ", " and ", " but "])
      expect(isWithdrawn(request + separator + ending)).toBe(true);
    expect(isWithdrawn("My answers: 1) Continue? → " + ending)).toBe(true);
    expect(isWithdrawn(ending)).toBe(true);
    expect(isWithdrawn(request + ': "' + ending + '"')).toBe(false);
  });
  it("does not treat question text or embedded literal content as withdrawal", () => {
    expect(isWithdrawn("My answers: 1) Cancel that → Guard retrofit")).toBe(
      false,
    );
    expect(isWithdrawn("Complete the ‘Cancel that’ phase")).toBe(false);
    expect(isWithdrawn("Show project Leave it until Friday")).toBe(false);
  });
});
