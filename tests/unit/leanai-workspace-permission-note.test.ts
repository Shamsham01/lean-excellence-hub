import { describe, expect, it } from "vitest";

import { distinctWorkspacePermissionNote } from "@/modules/leanai-context/workspace/permission-note";

describe("LeanAI workspace permission note", () => {
  it("drops a contained repeat regardless of punctuation or casing", () => {
    expect(
      distinctWorkspacePermissionNote(
        "Scope: Bodmin. I can't upload photos in chat.",
        "I CAN’T upload photos in CHAT!",
      ),
    ).toBeNull();
  });

  it("drops a paraphrase of an existing sentence", () => {
    expect(
      distinctWorkspacePermissionNote(
        "I can't upload a photo in this conversation. Open the suggestion to review it.",
        "I cannot attach a picture in this chat.",
      ),
    ).toBeNull();
  });

  it("drops the reported photo and live-suggestion limitation repeat", () => {
    expect(
      distinctWorkspacePermissionNote(
        "I can’t upload a photo from chat. Authors can attach photos while a suggestion is a draft. After submitting it, you can’t add photos yourself as the author.",
        "I can't upload attachments or modify live suggestions.",
      ),
    ).toBeNull();
  });

  it("keeps a separate permission fact even if it mentions the same module", () => {
    const note = "Only suggestion reviewers can change the review decision.";
    expect(
      distinctWorkspacePermissionNote(
        "I can't upload a photo to your suggestion.",
        note,
      ),
    ).toBe(note);
  });
});
