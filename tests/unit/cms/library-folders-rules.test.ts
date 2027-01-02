import { describe, expect, it } from "vitest";

import {
  MAX_FOLDER_DEPTH,
  buildRemovalPlan,
  canPlaceFolderUnder,
  folderDepth,
  formatFolderPath,
  normalizeFolderName,
  subtreeHeight,
  validateFolderName,
} from "../../../apps/admin/src/cms/folders/rules";

import type { FolderNode } from "../../../apps/admin/src/cms/folders/rules";

function node(
  id: string,
  name: string,
  parentId: string | null = null,
  revision = 1,
): FolderNode {
  return {
    id,
    name,
    normalizedName: normalizeFolderName(name),
    parentId,
    revision,
  };
}

describe("Content Library folder name normalization and validation", () => {
  it("folds Straße and STRASSE, NFC and NFD accents, and collapsed spaces to the same key", () => {
    expect(normalizeFolderName("Straße")).toBe(normalizeFolderName("STRASSE"));
    expect(normalizeFolderName("Café")).toBe(normalizeFolderName("Cafe\u0301"));
    expect(normalizeFolderName("  Spring   Appeal  ")).toBe(
      normalizeFolderName("spring appeal"),
    );
    expect(normalizeFolderName("\uFB01le")).toBe(normalizeFolderName("FILE"));
  });

  it("rejects blank names, control characters, path separators, dot segments, markup and overly long names", () => {
    expect(validateFolderName("   ").ok).toBe(false);
    expect(validateFolderName("a/b").ok).toBe(false);
    expect(validateFolderName("a\\b").ok).toBe(false);
    expect(validateFolderName(".").ok).toBe(false);
    expect(validateFolderName("..").ok).toBe(false);
    expect(validateFolderName("News <script>").ok).toBe(false);
    expect(validateFolderName("Line\nbreak").ok).toBe(false);
    expect(validateFolderName("Tab\there").ok).toBe(false);
    expect(validateFolderName("a".repeat(101)).ok).toBe(false);

    const valid = validateFolderName("  Christmas   2027  ");
    expect(valid).toEqual({
      ok: true,
      displayName: "Christmas 2027",
      normalizedName: "christmas 2027",
    });
  });

  it.each([
    ["a zero-width space", "\u200B"],
    ["a word joiner between spaces", " \u2060 "],
    ["a soft hyphen", "\u00AD"],
    ["a byte order mark", "\uFEFF"],
    ["a right-to-left mark", "\u200F"],
    ["a Hangul filler", "\u3164"],
    ["an empty Braille cell", "\u2800"],
  ])("asks for a name when it holds only %s", (_title, name) => {
    expect(validateFolderName(name)).toEqual({
      ok: false,
      error: "Enter a folder name.",
    });
  });

  it("compares names without their invisible characters and keeps what was typed", () => {
    expect(validateFolderName("Cam\u200Bpaign")).toEqual({
      ok: true,
      displayName: "Cam\u200Bpaign",
      normalizedName: "campaign",
    });
    expect(normalizeFolderName("\uFEFFSpring \u2060 Appeal\u00AD")).toBe(
      normalizeFolderName("Spring Appeal"),
    );
    expect(validateFolderName(".\u200B.").ok).toBe(false);
  });
});

describe("Content Library folder hierarchy depth and cycle checks", () => {
  it("allows up to five levels and rejects a sixth level on create or subtree move", () => {
    expect(MAX_FOLDER_DEPTH).toBe(5);

    const chain: FolderNode[] = [
      node("f1", "L1", null),
      node("f2", "L2", "f1"),
      node("f3", "L3", "f2"),
      node("f4", "L4", "f3"),
      node("f5", "L5", "f4"),
    ];

    expect(folderDepth("f1", chain)).toBe(1);
    expect(folderDepth("f5", chain)).toBe(5);
    expect(subtreeHeight("f1", chain)).toBe(5);
    expect(subtreeHeight("f4", chain)).toBe(2);
    expect(subtreeHeight("f5", chain)).toBe(1);

    expect(canPlaceFolderUnder(null, "f4", chain)).toEqual({ ok: true });
    expect(canPlaceFolderUnder(null, "f5", chain)).toEqual({
      ok: false,
      code: "max_depth",
    });

    const branch: FolderNode[] = [
      node("a1", "A1", null),
      node("a2", "A2", "a1"),
      node("a3", "A3", "a2"),
      node("b1", "B1", null),
      node("b2", "B2", "b1"),
      node("b3", "B3", "b2"),
    ];

    expect(canPlaceFolderUnder("b1", "a2", branch)).toEqual({ ok: true });
    expect(canPlaceFolderUnder("b1", "a3", branch)).toEqual({
      ok: false,
      code: "max_depth",
    });
  });

  it("rejects self-parenting and descendant cycles", () => {
    const tree: FolderNode[] = [
      node("a", "A", null),
      node("b", "B", "a"),
      node("c", "C", "b"),
    ];

    expect(canPlaceFolderUnder("a", "a", tree)).toEqual({
      ok: false,
      code: "cycle",
    });
    expect(canPlaceFolderUnder("a", "c", tree)).toEqual({
      ok: false,
      code: "cycle",
    });
    expect(canPlaceFolderUnder("c", "a", tree)).toEqual({ ok: true });
  });

  it("formats full ancestor paths cleanly", () => {
    const tree: FolderNode[] = [
      node("a", "2027", null),
      node("b", "Campaign", "a"),
      node("c", "Updates", "b"),
    ];

    expect(formatFolderPath("c", tree)).toBe("2027 / Campaign / Updates");
    expect(formatFolderPath("a", tree)).toBe("2027");
  });
});

describe("Content Library folder removal consequence planning", () => {
  it("computes exact destination, counts, collisions and a digest that changes when contents change", () => {
    const siteId = "00000000-0000-4000-8000-000000000010";

    const folders: FolderNode[] = [
      node("root", "2027", null, 2),
      node("campaign", "Campaign", "root", 3),
      node("sub1", "Updates", "campaign", 1),
      node("sub2", "Notes", "campaign", 1),
      node("existing", "UPDATES", "root", 4),
    ];

    const plan = buildRemovalPlan({
      siteId,
      folderId: "campaign",
      folders,
      directPageIds: ["p2", "p1"],
    });

    expect(plan).not.toBeNull();
    expect(plan?.destination).toEqual({ id: "root", name: "2027" });
    expect(plan?.itemCount).toBe(2);
    expect(plan?.childFolderCount).toBe(2);
    expect(plan?.canRemove).toBe(false);
    expect(plan?.collisions).toEqual([
      {
        childFolderId: "sub1",
        childName: "Updates",
        existingFolderId: "existing",
        existingName: "UPDATES",
      },
    ]);
    expect(plan?.consequenceDigest).toMatch(/^[0-9a-f]{64}$/);

    const renamedParent = buildRemovalPlan({
      siteId,
      folderId: "campaign",
      folders: [node("root", "2028", null, 3), ...folders.slice(1)],
      directPageIds: ["p1", "p2"],
    });

    expect(renamedParent?.consequenceDigest).not.toBe(plan?.consequenceDigest);

    const withoutCollision = buildRemovalPlan({
      siteId,
      folderId: "campaign",
      folders: folders.filter((entry) => entry.id !== "existing"),
      directPageIds: ["p1", "p2"],
    });

    expect(withoutCollision?.canRemove).toBe(true);
    expect(withoutCollision?.collisions).toEqual([]);
    expect(withoutCollision?.consequenceDigest).not.toBe(
      plan?.consequenceDigest,
    );

    const movedPage = buildRemovalPlan({
      siteId,
      folderId: "campaign",
      folders: folders.filter((entry) => entry.id !== "existing"),
      directPageIds: ["p1"],
    });

    expect(movedPage?.consequenceDigest).not.toBe(
      withoutCollision?.consequenceDigest,
    );
  });
});
