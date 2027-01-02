import { describe, expect, it } from "vitest";

import {
  buildFolderTree,
  eligibleParentOptions,
  filterFolderNodes,
} from "../../../../apps/admin/src/cms-ui/web-studio/pages/folders/folder-api";
import type { LibraryFolder } from "../../../../apps/admin/src/cms-ui/web-studio/pages/folders/folder-api";
import { buildNewPageHref } from "../../../../apps/admin/src/cms-ui/web-studio/pages/folders/folder-view";

const SITE_ID = "11111111-1111-4111-8111-111111111111";
const F1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const F2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const F3 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const F4 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
const F5 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5";
const F6 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6";

describe("Content Library folders UI", () => {
  it("builds 5-level tree metadata, disambiguates duplicate names with paths, and filters eligible parents", () => {
    const folders: LibraryFolder[] = [
      { id: F1, name: "2026", parentId: null, revision: 1 },
      { id: F2, name: "News", parentId: F1, revision: 1 },
      { id: F3, name: "Local", parentId: F2, revision: 1 },
      { id: F4, name: "Drafts", parentId: F3, revision: 1 },
      { id: F5, name: "Deep", parentId: F4, revision: 1 },
      { id: F6, name: "News", parentId: null, revision: 1 },
    ];

    const tree = buildFolderTree(folders);
    const nestedNews = tree.byId.get(F2);
    const rootNews = tree.byId.get(F6);
    const levelFive = tree.byId.get(F5);

    expect(nestedNews?.depth).toBe(2);
    expect(nestedNews?.subtreeHeight).toBe(4);
    expect(nestedNews?.hasDuplicateName).toBe(true);
    expect(nestedNews?.pathLabel).toBe("2026 / News");
    expect(rootNews?.hasDuplicateName).toBe(true);
    expect(rootNews?.pathLabel).toBe("News");
    expect(levelFive?.hasDuplicateName).toBe(false);
    expect(levelFive?.depth).toBe(5);

    const forCreate = eligibleParentOptions(tree.flat, null).map(
      (node) => node.id,
    );

    expect(forCreate).not.toContain(F5);
    expect(forCreate).toContain(F4);

    const forMovingF2 = eligibleParentOptions(tree.flat, nestedNews).map(
      (node) => node.id,
    );

    expect(forMovingF2).toEqual([F1, F6]);

    const filtered = filterFolderNodes(tree.roots, "deep");

    expect(filtered.nodes.map((node) => node.id)).toEqual([F1]);
    expect(filtered.matchedIds.has(F5)).toBe(true);

    expect(
      buildNewPageHref({ article: false, folderView: F2, siteId: SITE_ID }),
    ).toBe(`/web-studio/pages/new-from-template?folder=${F2}&site=${SITE_ID}`);

    expect(
      buildNewPageHref({ article: true, folderView: F2, siteId: SITE_ID }),
    ).toBe(
      `/web-studio/pages/new-from-template?template=article&folder=${F2}&site=${SITE_ID}`,
    );

    expect(
      buildNewPageHref({
        article: false,
        folderView: "unfiled",
        siteId: SITE_ID,
      }),
    ).toBe("/web-studio/pages/new-from-template");
  });
});
