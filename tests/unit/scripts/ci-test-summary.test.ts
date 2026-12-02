import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

it("reports each failed test and collection failure, with its file rerun, and preserves Vitest's exit status", () => {
  const root = mkdtempSync(path.join(tmpdir(), "core-summary-"));
  roots.push(root);
  mkdirSync(path.join(root, "tests/unit"), { recursive: true });
  mkdirSync(path.join(root, "tests/setup"), { recursive: true });
  writeFileSync(path.join(root, "tests/setup/unit-env.ts"), "");
  const sample = path.join(root, "tests/unit/sample.test.ts");
  const broken = path.join(root, "tests/unit/collection.test.ts");
  writeFileSync(
    sample,
    'test("a < b", () => expect(1).toBe(2)); test("it works", () => {});',
  );
  writeFileSync(broken, 'throw new Error("private diagnostic");');
  const summary = path.join(root, "summary.md");
  const env = { ...process.env, GITHUB_STEP_SUMMARY: summary };
  delete env.VITEST_WORKER_ID;
  const run = () =>
    spawnSync(
      process.execPath,
      [
        path.resolve("node_modules/vitest/vitest.mjs"),
        "run",
        "--globals",
        "--root",
        root,
        "--config",
        path.resolve("vitest.config.mts"),
      ],
      { encoding: "utf8", env },
    );
  expect(run().status).toBe(1);
  const result = readFileSync(summary, "utf8");
  expect(result).toContain("a &lt; b");
  expect(result).toContain("bunx vitest run './tests/unit/sample.test.ts'");
  expect(result).toContain("bunx vitest run './tests/unit/collection.test.ts'");
  expect(result).not.toContain("private diagnostic");
  expect(result).not.toContain("it works");
  writeFileSync(sample, 'test("it works", () => {});');
  rmSync(broken);
  rmSync(summary);
  expect(run().status).toBe(0);
  expect(existsSync(summary)).toBe(false);
}, 30_000);
