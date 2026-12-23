import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import { expect, test } from "vitest";
import { z } from "zod";

const LONGEST_STRING = 536_870_888;
const MEMORY_LIMIT = 400_000_000;

const report = z.object({
  characters: z.number(),
  heapLimit: z.number(),
  peakMemory: z.number(),
  rows: z.number(),
  lastOrdinal: z.number(),
  rowCount: z.number(),
});

test("reads a file longer than one string can be, under a fixed memory limit", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--max-old-space-size=64",
    path.join(import.meta.dirname, "read-large-file.mts"),
  ]);

  const read = report.parse(JSON.parse(stdout));

  expect(read.characters).toBeGreaterThan(LONGEST_STRING);
  expect(read.heapLimit).toBeLessThan(MEMORY_LIMIT);
  expect(read.peakMemory).toBeLessThan(MEMORY_LIMIT);
  expect(read).toMatchObject({
    rows: 600_000,
    lastOrdinal: 600_001,
    rowCount: 600_000,
  });
});
