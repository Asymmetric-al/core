import { expect, test } from "vitest";

import {
  readAllAfterId,
  readAllPages,
} from "../../../../../packages/api/src/shared/read-all-pages";

test("returns 9,999 non-empty pages followed by an empty one, but refuses 10,000 non-empty pages", async () => {
  const read = (count: number) =>
    readAllPages(
      async (from) => ({ data: from < count ? [from] : [], error: null }),
      1,
    );

  await expect(read(9999)).resolves.toHaveLength(9999);
  await expect(read(10_000)).rejects.toThrow(/10000 pages/);
});

const ids = Array.from({ length: 12 }, (_, index) => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
}));

test("reads every row after the last id, past a server cap below the page size, until a page is empty", async () => {
  const asked: (string | null)[] = [];

  const rows = await readAllAfterId(async (afterId, pageSize) => {
    asked.push(afterId);

    return {
      data: ids
        .filter((row) => afterId === null || row.id > afterId)
        .slice(0, Math.min(pageSize, 5)),
      error: null,
    };
  }, 500);

  expect(rows).toEqual(ids);
  expect(asked).toEqual([null, ids[4]?.id, ids[9]?.id, ids[11]?.id]);
});

test("refuses a page that does not move past the last id, and reports a read error", async () => {
  await expect(
    readAllAfterId(async () => ({ data: ids.slice(0, 2), error: null })),
  ).rejects.toThrow(/did not move past the last id/);

  await expect(
    readAllAfterId(async () => ({ data: null, error: { message: "denied" } })),
  ).rejects.toThrow("denied");
});
