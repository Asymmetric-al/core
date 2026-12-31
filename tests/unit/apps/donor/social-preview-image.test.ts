import { expect, test } from "vitest";
import { readFile } from "node:fs/promises";

test("serves a real 1200 by 630 PNG at the declared donor social preview URL", async () => {
  const bytes = await readFile(
    new URL("../../../../apps/donor/public/og-image.png", import.meta.url),
  );

  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(bytes.readUInt32BE(16)).toBe(1200);
  expect(bytes.readUInt32BE(20)).toBe(630);
});

test("serves the accepted GiveHope icon, which only the metadata of Core's addresses names", async () => {
  const icon = await readFile(
    new URL("../../../../apps/donor/public/icon.svg", import.meta.url),
    "utf-8",
  );

  const acceptedIcon = await readFile(
    new URL("../../../../public/icon.svg", import.meta.url),
    "utf-8",
  );

  expect(icon).toBe(acceptedIcon);
});
