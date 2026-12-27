import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

const project = "scripts/tsconfig.json";
const other = "tooling/tsconfig.json";

function programFixture() {
  const repo = mkdtempSync(path.join(directory, "repo-"));
  const script = "tooling/quality/typecheck.mts";

  for (const file of [
    script,
    "tooling/quality/program-inventory.json",
    "scripts/lib/invoked-directly.mjs",
  ]) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    copyFileSync(path.join(root, file), path.join(repo, file));
  }

  symlinkSync(
    path.join(root, "node_modules"),
    path.join(repo, "node_modules"),
    "junction",
  );

  for (const config of [project, other]) {
    writeFileSync(
      path.join(repo, config),
      JSON.stringify({
        compilerOptions: {
          noEmit: true,
          incremental: false,
          types: [],
          skipLibCheck: true,
        },
        files: ["../consumer.ts"],
      }),
    );
  }

  writeFileSync(
    path.join(repo, "consumer.ts"),
    'import { count } from "./dependency";\nexport const value: number = count;\n',
  );

  return {
    dependency: path.join(repo, "dependency.ts"),
    buildInfo: (config: string) =>
      path.join(repo, ".tmp/tsrs", `${config}.tsbuildinfo`),
    run: (config: string, ci = "", ...options: string[]) =>
      spawnSync(process.execPath, [script, "-p", config, ...options], {
        cwd: repo,
        encoding: "utf-8",
        env: { ...process.env, CI: ci, TSRS_FAST: "1" },
        timeout: timeout - 10_000,
      }),
  };
}

test(
  "local root programs keep separate build info and recheck unchanged consumers",
  { timeout },
  () => {
    const { dependency, buildInfo, run } = programFixture();
    const valid = "export const count = 3;\n";
    writeFileSync(dependency, valid);
    expect(run(project).status).toBe(0);
    expect(existsSync(buildInfo(project))).toBe(true);
    expect(run(other).status).toBe(0);
    expect(existsSync(buildInfo(other))).toBe(true);

    writeFileSync(dependency, 'export const count = "three";\n');
    const broken = run(project);
    expect(broken.status, broken.stderr).toBe(2);
    expect(broken.stdout).toContain("consumer.ts(2,14): error TS2322:");
    expect(run(project)).toMatchObject({ status: 2, stdout: broken.stdout });
    writeFileSync(dependency, valid);
    expect(run(project).status).toBe(0);
  },
);

test(
  "CI, custom arguments and concurrent writers still check without writing build info",
  { timeout },
  () => {
    const { dependency, buildInfo, run } = programFixture();
    writeFileSync(dependency, 'export const count = "three";\n');
    const reference = run(project, "true");
    expect(reference.status, reference.stderr).toBe(2);
    expect(reference.stdout).toContain("consumer.ts(2,14): error TS2322:");
    const failure = { status: 2, stdout: reference.stdout };
    expect(run(project, "", "--pretty", "false")).toMatchObject(failure);
    expect(existsSync(buildInfo(project))).toBe(false);

    const lock = `${buildInfo(project)}.lock`;
    mkdirSync(lock, { recursive: true });
    expect(run(project)).toMatchObject(failure);
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(buildInfo(project))).toBe(false);
  },
);
