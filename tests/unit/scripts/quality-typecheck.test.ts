import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, expect, test } from "vitest";

import { root, timeout } from "../../fixtures/quality/launcher.ts";
import { compilerEnvironment } from "../../../tooling/quality/typecheck.mts";

const launcher = path.join(root, "tooling/quality/typecheck.mts");
let directory: string;

beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), "core-typecheck-"));
  writeFileSync(
    path.join(directory, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, types: [] },
      include: ["*.ts"],
    }),
  );
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function check(source: string) {
  writeFileSync(path.join(directory, "value.ts"), source);

  return spawnSync(
    process.execPath,
    [
      launcher,
      "-p",
      path.join(directory, "tsconfig.json"),
      "--pretty",
      "false",
    ],
    {
      encoding: "utf-8",
      shell: false,
      timeout: timeout - 10_000,
      env: {
        ...process.env,
        TSRS_BINARY: path.join(directory, "missing-tsrs"),
        TSRS_FAST: "1",
        TSRS_FIXTURE_POISON: "unexpected",
      },
    },
  );
}

test("drops every inherited TSRS variable and checks in reference mode", () => {
  expect(
    compilerEnvironment({
      PATH: "/usr/bin",
      TSRS_BINARY: "/elsewhere/tsrs",
      TSRS_FAST: "1",
      tsrs_threads: "2",
    }),
  ).toEqual({ PATH: "/usr/bin", TSRS_FAST: "0" });
});

test(
  "reports a type error with the pinned compiler when TSRS_BINARY points elsewhere",
  { timeout },
  () => {
    const result = check('export const count: number = "three";\n');

    expect(result.status, result.stderr).toBe(2);
    expect(result.stdout).toContain("value.ts(1,14): error TS2322:");
  },
);

test("exits 0 on a program without errors", { timeout }, () => {
  const result = check("export const count: number = 3;\n");

  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toBe("");
});
