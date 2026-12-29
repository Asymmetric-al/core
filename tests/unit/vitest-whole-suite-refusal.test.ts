import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repoRoot = process.cwd();
const LOAD_NO_FILE = ["--exclude", "**", "--passWithNoTests"];
const refusal = "This would run every unit test";
let folder: string;

beforeAll(() => {
  mkdirSync(path.join(repoRoot, ".tmp"), { recursive: true });
  folder = mkdtempSync(path.join(repoRoot, ".tmp/whole-suite-"));

  writeFileSync(
    path.join(folder, "added.config.mts"),
    `import { mergeConfig } from "vitest/config";
import base from "../../vitest.config.mts";
export default mergeConfig(base, { test: { include: ["tests/unit/docs/**/*.test.ts"] } });
`,
  );

  writeFileSync(
    path.join(folder, "folder.config.mts"),
    `import base from "../../vitest.config.mts";
export default { ...base, test: { ...base.test, dir: "tests/unit/docs" } };
`,
  );

  writeFileSync(
    path.join(folder, "replaced.config.mts"),
    `import base from "../../vitest.config.mts";
export default { ...base, test: { ...base.test, include: ["tests/unit/docs/**/*.test.ts"] } };
`,
  );
});

afterAll(() => {
  rmSync(folder, { force: true, recursive: true });
});

function run(script: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI: undefined,
    CORE_VITEST_WHOLE_SUITE: undefined,
    ...extra,
  };

  const child = spawnSync(
    process.execPath,
    [script, ...args, ...LOAD_NO_FILE],
    {
      cwd: repoRoot,
      env,
      encoding: "utf-8",
      timeout: 50_000,
    },
  );

  return { status: child.status, output: child.stdout + child.stderr };
}

const vitest = (args: string[], extra?: NodeJS.ProcessEnv) =>
  run("node_modules/vitest/vitest.mjs", args, extra);

const config = (name: string) => [
  "--config",
  path.join(folder, `${name}.config.mts`),
];

describe("a local run of every unit test", () => {
  it.each([
    ["no file is named", () => vitest(["run"])],
    [
      "a custom config only adds to the file list",
      () => vitest(["run", ...config("added")]),
    ],
    [
      "the repository is named as the folder",
      () => vitest(["run", ...config("added"), "--root", ".", "--dir", "."]),
    ],
    ["the changed filter is off", () => vitest(["run", "--no-changed"])],
    ["doctor compares settings", () => vitest(["doctor", "--changed"])],
  ])("is refused when %s", (_case, start) => {
    const { status, output } = start();

    expect(output).toContain(refusal);
    expect(status).toBe(1);
  });

  it.each([
    [
      "a named file",
      () => vitest(["run", "tests/unit/vitest-max-workers.test.ts"]),
    ],
    ["changed files", () => vitest(["run", "--changed"])],
    ["one folder", () => vitest(["run", "--dir", "tests/unit/docs"])],
    [
      "a root and one folder",
      () => vitest(["run", "--root", ".", "--dir", "tests/unit/docs"]),
    ],
    ["a config for one folder", () => vitest(["run", ...config("folder")])],
    [
      "a list after other options",
      () => vitest(["--config", "vitest.config.mts", "list"]),
    ],
    [
      "a custom config that replaces the list",
      () => vitest(["run", ...config("replaced")]),
    ],
    ["CI", () => vitest(["run"], { CI: "true" })],
    [
      "the script for the whole suite",
      () => run("scripts/verify/unit-tests.mjs", ["--no-coverage"]),
    ],
  ])("is not refused for %s", (_case, start) => {
    const { status, output } = start();

    expect(output).not.toContain(refusal);
    expect(status, output).toBe(0);
  });
});
