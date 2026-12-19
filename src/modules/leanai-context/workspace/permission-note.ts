const STOP_WORDS = new Set(
  "a an and are am able be by can cannot could do for from have here i in is it live me my not of on or that the them this to was we will with you your".split(
    " ",
  ),
);

function words(text: string) {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[’']/gu, "")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

function meaningWords(text: string) {
  return new Set(
    words(text)
      .map((word) => {
        if (/^(attach|upload)(es|ing|ed|ments?)?$/u.test(word)) return "upload";
        if (/^(pictures?|photos?|images?)$/u.test(word)) return "photo";
        if (/^(modify|edit|change)(ing|s|d)?$/u.test(word)) return "edit";
        if (word === "suggestions") return "suggestion";
        if (word === "actions") return "action";
        return word;
      })
      .filter((word) => !STOP_WORDS.has(word) && word !== "cant"),
  );
}

/** Keep distinct access facts; avoid repeating a limitation already in the reply. */
export function distinctWorkspacePermissionNote(
  message: string,
  note: string | null | undefined,
): string | null {
  const candidate = note?.trim();
  if (!candidate) return null;
  const compactNote = words(candidate).join("");
  if (!compactNote || words(message).join("").includes(compactNote))
    return null;

  const noteWords = meaningWords(candidate);
  if (noteWords.size === 0) return candidate;
  const duplicate = message.split(/[.!?;\n]+/u).some((sentence) => {
    const sentenceWords = meaningWords(sentence);
    const shared = [...noteWords].filter((word) =>
      sentenceWords.has(word),
    ).length;
    return shared >= 2 && shared / noteWords.size >= 0.6;
  });
  return duplicate ? null : candidate;
}
