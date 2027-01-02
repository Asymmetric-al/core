import { describe, expect, it } from "vitest";

import { PUBLIC_BLOCK_TYPES } from "@asym/ui/components/public/blocks";

import {
  PAGE_BLOCKS,
  workerPageBlocks,
} from "../../e2e/helpers/one-gift/page-blocks";

describe("WP9 (#2682): the missionary's page", () => {
  it("holds one block of every type the public website renders", () => {
    const blocks = workerPageBlocks({
      picture: "3f0a4f0e-5a0c-4c1e-8a55-0d7f1c2b3a49",
      workerId: "worker",
      workerName: "Wren Fielding",
    });

    expect(Object.keys(PAGE_BLOCKS).sort()).toEqual(
      [...PUBLIC_BLOCK_TYPES].sort(),
    );
    expect(blocks.map(({ blockType }) => blockType)).toEqual(
      Object.keys(PAGE_BLOCKS),
    );
  });
});
