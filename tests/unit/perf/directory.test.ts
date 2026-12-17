import { expect, test } from "vitest";

import { directoryBody } from "../../perf/directory";

test("publishes all 24 distinct seeded images as media features", () => {
  const ids = Array.from({ length: 24 }, (_, i) => `asset-${i + 1}`);
  const body = directoryBody(ids);
  expect(body.path).toBe("/tp3-directory");
  expect(body.blocks).toHaveLength(24);
  expect(body.blocks.map((block) => [block.blockType, block.mediaId])).toEqual(
    ids.map((id) => ["media-feature", id]),
  );
});
