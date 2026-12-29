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
  run("node_modules/vitest/vitest.mjs", ["run", ...args], extra);

const config = (name: string) => [
  "--config",
  path.join(folder, `${name}.config.mts`),
];

describe("a local run of every unit test", () => {
  it("is refused when no file is named", () => {
    const { status, output } = vitest([]);

    expect(output).toContain(refusal);
    expect(status).toBe(1);
  });

  it("is refused when a custom config only adds to the file list", () => {
    const { status, output } = vitest(config("added"));

    expect(output).toContain(refusal);
    expect(status).toBe(1);
  });

  it.each([
    ["a named file", () => vitest(["tests/unit/vitest-max-workers.test.ts"])],
    ["changed files", () => vitest(["--changed"])],
    [
      "a custom config that replaces the list",
      () => vitest(config("replaced")),
    ],
    ["CI", () => vitest([], { CI: "true" })],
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
