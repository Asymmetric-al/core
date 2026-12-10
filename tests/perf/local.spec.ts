import { spawnSync } from "node:child_process";

import { expect, test } from "@playwright/test";

test("the warm directory meets its budgets and only A7b exceeds the refused-page read budget after withdrawal", () => {
  const run = spawnSync("bun", ["tests/perf/local-proof.ts"], {
    encoding: "utf8",
    timeout: 170_000,
  });
  process.stdout.write(run.stdout ?? "");
  expect(run.status, run.stderr || run.error?.message).toBe(0);
});
