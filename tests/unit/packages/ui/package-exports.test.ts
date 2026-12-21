import { statSync } from "node:fs";

import { expect, test } from "vitest";

import uiPackage from "../../../../packages/ui/package.json";

test("ships a file for every explicit UI package entrypoint", () => {
  const manifest = new URL(
    "../../../../packages/ui/package.json",
    import.meta.url,
  );

  const missing = Object.entries(uiPackage.exports).filter(([key, target]) => {
    if (key.includes("*")) {
      return false;
    }

    return !statSync(new URL(target, manifest), {
      throwIfNoEntry: false,
    })?.isFile();
  });

  expect(missing).toEqual([]);
});
