import { expect, test } from "vitest";

import { readAllPages } from "../../../../../packages/api/src/shared/read-all-pages";

test("returns 9,999 non-empty pages followed by an empty one, but refuses 10,000 non-empty pages", async () => {
  const read = (count: number) =>
    readAllPages(
      async (from) => ({ data: from < count ? [from] : [], error: null }),
      1,
    );

  await expect(read(9999)).resolves.toHaveLength(9999);
  await expect(read(10_000)).rejects.toThrow(/10000 pages/);
});
