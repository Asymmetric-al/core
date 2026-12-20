/** #2407 PR (a) criterion 17 (B): editor image purpose set. */
import { describe, expect, it } from "vitest";

import { isEditorImagePurpose } from "../../../../../packages/api/src/editor-images/key";

describe("#2407a editor image key (B)", () => {
  it.each(["care-thread", "care-note"])("accepts purpose %s", (p) => {
    expect(isEditorImagePurpose(p)).toBe(true);
  });

  it.each([
    null,
    undefined,
    "",
    "feed",
    "FEED",
    " feed",
    "editor",
    "avatars",
    "care",
    1,
  ])("rejects purpose %j", (p) => {
    expect(isEditorImagePurpose(p)).toBe(false);
  });
});
