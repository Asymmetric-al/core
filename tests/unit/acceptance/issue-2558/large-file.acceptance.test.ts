import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

const MEMORY_LIMIT = 200_000_000;

const report = z.object({
  sizeBytes: z.number(),
  heapLimit: z.number(),
  peakMemory: z.number(),
  facts: z.object({
    encoding: z.string(),
    rowCount: z.number(),
    columnEnds: z.array(z.number()),
  }),
});

test("reads a file that is far larger than the memory it may use", () => {
  const stdout = execFileSync(
    process.execPath,
    [
      "--max-old-space-size=96",
      "--max-semi-space-size=8",
      path.join(import.meta.dirname, "read-large-file.mts"),
    ],
    { encoding: "utf-8" },
  );

  const read = report.parse(JSON.parse(stdout));

  expect(read.sizeBytes).toBeGreaterThan(300_000_000);
  expect(read.heapLimit).toBeLessThan(MEMORY_LIMIT);
  expect(read.peakMemory).toBeLessThan(MEMORY_LIMIT);
  expect(read.facts).toEqual({
    encoding: "utf-8",
    rowCount: 350_001,
    columnEnds: Array.from({ length: 5 }, () => 350_001),
  });
}, 60_000);
