import { spawnSync } from "node:child_process";
import path from "node:path";

import { describe, expect, it } from "vitest";

const SCRIPT = path.join(import.meta.dirname, "read-with-small-heap.mts");

describe("#2087 what stays in memory", () => {
  it.each([
    "sheet names",
    "content types",
    "relations",
    "formulas",
    "values",
    "attributes of open elements",
  ])(
    "does not keep the XML around %s",
    (name) => {
      const child = spawnSync(
        process.execPath,
        ["--no-warnings", "--max-old-space-size=64", SCRIPT, name],
        { encoding: "utf-8", timeout: 110_000 },
      );

      expect({ status: child.status, output: child.stdout.trim() }).toEqual({
        status: 0,
        output: "read",
      });
    },
    120_000,
  );
});
