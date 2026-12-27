import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import manifest from "../../../package.json";
import {
  invoke,
  policyFixture,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const fixture = "packages/database";
let directory: string;

beforeEach(() => {
  directory = policyFixture();
  const workspace = path.join(directory, fixture);
  mkdirSync(workspace, { recursive: true });
  symlinkSync(
    path.join(root, fixture, "node_modules"),
    path.join(workspace, "node_modules"),
    "junction",
  );
  writeFileSync(
    path.join(workspace, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        module: "esnext",
        moduleResolution: "bundler",
        target: "es2022",
        strict: true,
      },
      include: ["*.ts"],
    }),
  );

  for (const file of [
    "package.json",
    "packages/database/package.json",
    "tooling/quality/eslint-query.config.mjs",
    "tooling/quality/eslint-residual.config.mjs",
    "tooling/eslint-config/oracles.mjs",
    "tooling/quality/eslint-bridge.mjs",
    "scripts/lib/eslint-policy.mjs",
  ]) {
    copyFileSync(path.join(root, file), path.join(directory, file));
  }
});

afterEach(() => removeFixture(tmpdir(), directory));

function run(cwd: string, command: string, ...args: string[]) {
  const result = spawnSync("bun", ["run", command, ...args], {
    cwd,
    encoding: "utf-8",
    timeout: timeout - 5000,
  });

  if (result.error) {
    throw result.error;
  }

  return { status: result.status, output: result.stdout + result.stderr };
}

test.each([
  [0, 0, 0, 0],
  [1, 0, 0, 1],
  [0, 1, 0, 1],
  [0, 0, 1, 1],
  [2, 1, 0, 2],
  [1, 2, 0, 2],
  [1, 1, 2, 2],
  [1, 0, 7, 2],
])(
  "runs all bridges and prioritizes tool failures for %i, %i, %i (exit %i)",
  { timeout },
  (residual, query, ui, expected) => {
    const names = ["lint:residual", "lint:query", "lint:ui"];
    const statuses = [residual, query, ui];

    const scripts = Object.fromEntries(
      names.map((name, index) => [
        name,
        `node -e "console.log('checked ${name}'); process.exitCode = ${statuses[index]}"`,
      ]),
    );

    writeFileSync(
      path.join(directory, "package.json"),
      JSON.stringify({ scripts }),
    );
    const script = path.join(directory, "tooling/quality/eslint-bridge.mjs");
    const result = invoke(["all"], directory, script);
    expect(result.status, result.output).toBe(expected);

    for (const name of names) {
      expect(result.output).toContain(`checked ${name}`);
    }

    expect(invoke(["all", "--fix"], directory, script).status).toBe(2);
  },
);

test.each([
  {
    command: "lint:query",
    scope: fixture,
    file: "probe.ts",
    rule: "@tanstack/query/no-void-query-fn",
    invalid:
      "import { queryOptions } from '@tanstack/react-query'; export const options = queryOptions({ queryKey: ['count'], queryFn: () => Promise.resolve() });",
    valid:
      "import { queryOptions } from '@tanstack/react-query'; export const options = queryOptions({ queryKey: ['count'], queryFn: () => Promise.resolve(1) });",
  },
  {
    command: "lint:residual",
    scope: ".",
    file: "probe.mjs",
    rule: "@typescript-eslint/no-this-alias",
    invalid: "export function owner() { const alias = this; return alias; }",
    valid: "export function owner() { return this; }",
  },
])(
  "$command never accepts an implicit suppression or replacement configuration",
  { timeout },
  ({ command, scope, file, rule, invalid, valid }) => {
    const cwd = path.join(directory, scope);
    const target = path.join(cwd, file);
    writeFileSync(target, valid);
    const clean = run(cwd, command);
    expect(clean.status, clean.output).toBe(0);
    writeFileSync(target, invalid);
    const bad = run(cwd, command);
    expect(bad.status, bad.output).toBe(1);
    expect(bad.output).toContain(rule);

    writeFileSync(
      path.join(cwd, "empty.config.mjs"),
      "export default [{files:['**/*.{ts,mjs}']}];",
    );
    const override = run(cwd, command, "--", "--config", "empty.config.mjs");
    expect(override.status, override.output).toBe(2);
    expect(override.output).toContain("--config");
    writeFileSync(
      path.join(cwd, "eslint-suppressions.json"),
      JSON.stringify({ [file]: { [rule]: { count: 1 } } }),
    );
    const hidden = run(cwd, command);
    expect(hidden.status, hidden.output).toBe(2);
    expect(hidden.output).toContain("eslint-suppressions.json");
  },
);

test(
  "the scoped residual bridge checks literal paths and rejects attempts to change its policy",
  { timeout },
  () => {
    const file = "./packages/database/route (group) [id].mjs";
    const target = path.join(directory, file);

    const scoped = (...args: string[]) =>
      invoke(
        ["residual-files", ...args],
        directory,
        path.join(directory, "tooling/quality/eslint-bridge.mjs"),
      );

    writeFileSync(target, "export function owner() { return this; }");
    const good = scoped(file);
    expect(good.status, good.output).toBe(0);
    writeFileSync(
      target,
      "export function owner() { const alias = this; return alias; }",
    );
    const bad = scoped(file);
    expect(bad.status, bad.output).toBe(1);
    expect(bad.output).toContain("@typescript-eslint/no-this-alias");
    writeFileSync(target, "export const broken = ;");
    const fatal = scoped(file);
    expect(fatal.status, fatal.output).toBe(2);
    expect(fatal.output).toContain("Parsing error");

    for (const args of [
      [],
      [file, "--config", "./other.mjs"],
      ["--ignore-pattern=**/*.mjs"],
      ["./outside/../../file.mjs"],
      ["./missing.mjs"],
    ]) {
      const invalid = scoped(...args);
      expect(invalid.status, invalid.output).toBe(2);
    }

    writeFileSync(path.join(directory, "eslint-suppressions.json"), "{}");
    const suppressed = scoped(file);
    expect(suppressed.status, suppressed.output).toBe(2);
    expect(suppressed.output).toContain("eslint-suppressions.json");
  },
);

test("the root Query entry rejects unexpected Turbo options before task selection", () => {
  const override = run(directory, "lint:query", "--", "--filter=@asym/env");
  expect(override.status, override.output).toBe(2);
  expect(override.output).toContain("Refused unexpected ESLint argument");
});

test(
  "the Query bridge distinguishes invalid Turbo configuration from workspace findings",
  { timeout },
  () => {
    writeFileSync(
      path.join(directory, "package.json"),
      JSON.stringify({
        name: "query-fixture",
        private: true,
        packageManager: manifest.packageManager,
        workspaces: ["packages/*"],
        scripts: { "lint:query": manifest.scripts["lint:query"] },
      }),
    );

    function workspace(name: string, status: number) {
      const target = path.join(directory, "packages", name);
      mkdirSync(target, { recursive: true });
      writeFileSync(
        path.join(target, "package.json"),
        JSON.stringify({
          name,
          scripts: {
            "lint:query": `echo checked ${name} && exit ${status}`,
          },
        }),
      );
    }

    const turbo = path.join(directory, "turbo.json");
    writeFileSync(
      turbo,
      JSON.stringify({ tasks: { "lint:query": { cache: false } } }),
    );
    workspace("database", 1);
    workspace("second", 1);
    const findings = run(directory, "lint:query");
    expect(findings.status, findings.output).toBe(1);
    expect(findings.output).toContain("checked database");
    expect(findings.output).toContain("checked second");

    workspace("second", 2);
    const mixed = run(directory, "lint:query");
    expect(mixed.status, mixed.output).toBe(2);
    expect(mixed.output).toContain("checked database");
    expect(mixed.output).toContain("checked second");

    writeFileSync(turbo, JSON.stringify({ invalidTaskGraph: true }));
    const invalid = run(directory, "lint:query");
    expect(invalid.output).toContain("invalidTaskGraph");
    expect(invalid.status, invalid.output).toBe(2);
  },
);
