import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, test } from "vitest";

import { repositoryGitEnvironment } from "../../../scripts/git/environment.mjs";
import {
  collectModuleMocks,
  moduleMockPolicyOffenders,
} from "../../../scripts/verify/module-mock-inventory.mts";
import {
  lintSamples,
  policyFixture,
  removeFixture,
  timeout,
} from "../../fixtures/quality/launcher";

const verify = "scripts/agent-hooks/verify-checkout.mjs";
const fixtures: string[] = [];

const bun = execFileSync("bun", ["-p", "process.execPath"], {
  encoding: "utf-8",
}).trim();

function run(
  cwd: string,
  args: string[],
  status = 0,
  env: Record<string, string> = {},
) {
  const [program, ...options] = args;

  if (!program) {
    throw new Error("Missing fixture command");
  }

  const result = spawnSync(program, options, {
    cwd,
    encoding: "utf-8",
    timeout: timeout - 5000,
    env: {
      ...repositoryGitEnvironment(),
      NODE_ENV: process.env.NODE_ENV,
      PATH: [
        path.dirname(process.execPath),
        path.dirname(bun),
        process.env.PATH,
      ].join(path.delimiter),
      XDG_CONFIG_HOME: path.join(cwd, ".test-config"),
      HUSKY: "1",
      ...env,
    },
  });

  if (result.error) {
    throw result.error;
  }

  const output = result.stdout + result.stderr;

  expect(result.status, output).toBe(status);

  return output;
}

function fixture() {
  const root = policyFixture();
  fixtures.push(root);

  for (const file of [
    ".gitignore",
    ".prettierignore",
    ".husky/pre-commit",
    ".husky/pre-push",
    "oxfmt.config.mts",
    "package.json",
    "scripts/agent-hooks",
    "scripts/git/check-staged.mjs",
    "scripts/git/environment.mjs",
    "scripts/git/pre-push-guard.mjs",
    "scripts/git/pre-push.mjs",
    "scripts/lib/format-options.mts",
    "scripts/lib/quality-tools.mjs",
    "tooling/quality/format.mts",
  ]) {
    cpSync(file, path.join(root, file), { recursive: true });
  }

  run(root, ["git", "init", "--quiet"]);
  run(root, ["git", "config", "core.autocrlf", "false"]);
  run(root, ["git", "config", "core.hooksPath", ".fixture-hooks"]);
  run(root, ["git", "config", "commit.gpgSign", "false"]);
  run(root, ["git", "config", "user.name", "Fixture"]);
  run(root, ["git", "config", "user.email", "fixture@example.org"]);
  run(root, [
    "git",
    "add",
    "--force",
    ".husky/pre-commit",
    ".husky/pre-push",
    "package.json",
    ".gitignore",
    ".prettierignore",
    "oxfmt.config.mts",
    "scripts",
    "tooling",
    "tests",
    "oxlint.config.mts",
  ]);
  run(root, ["git", "commit", "-qm", "fixture"]);

  return root;
}

afterEach(() => {
  for (const root of fixtures.splice(0)) {
    removeFixture(tmpdir(), root);
  }
});

test(
  "the Vitest skill example passes the real test policy",
  { timeout },
  () => {
    const text = readFileSync("docs/ai/skills/vitest/SKILL.md", "utf-8");
    const example = /`(const send = [^`]+)`/.exec(text)?.[1];

    if (!example) {
      throw new Error("Expected a typed send example in the Vitest skill");
    }

    const root = policyFixture();
    fixtures.push(root);
    const file = "tests/unit/send.test.ts";

    const source = [
      'import { expect, test, vi } from "vitest";',
      "",
      'test("sends a donation receipt", async () => {',
      `  ${example};`,
      "",
      '  await send("donation");',
      "",
      '  expect(send).toHaveBeenCalledWith("donation");',
      "});",
      "",
    ].join("\n");

    expect(lintSamples(root, new Map([[file, source]]), 0)).toEqual([]);
    expect(moduleMockPolicyOffenders(collectModuleMocks(root, [file]))).toEqual(
      [],
    );
  },
);

test(
  "reports missing or disabled Git hooks and gives explicit checks when edit feedback is off",
  { timeout },
  () => {
    const root = fixture();

    expect(run(root, [process.execPath, verify], 1)).toContain(
      "core.hooksPath",
    );
    run(root, ["bun", "run", "prepare"]);
    expect(run(root, [process.execPath, verify], 1, { HUSKY: "0" })).toContain(
      "HUSKY=0",
    );

    for (const mode of ["format", "off"]) {
      const output = run(root, [process.execPath, verify], 0, {
        ASYM_EDIT_HOOK: mode,
      });

      expect(output).toContain(`ASYM_EDIT_HOOK=${mode}`);
      expect(output).toContain("bun run format:check <paths>");
      expect(output).toContain("bun run lint:fast -- <paths>");
    }

    const shim = path.join(root, ".husky/_/pre-push");

    if (process.platform !== "win32") {
      chmodSync(shim, 0o644);
      run(root, [process.execPath, verify], 1);
    }

    rmSync(shim);
    expect(run(root, [process.execPath, verify], 1)).toContain("pre-push");
  },
);

test(
  "reports stale and missing quality tools even with working hooks",
  { timeout },
  () => {
    const root = fixture();
    run(root, ["bun", "run", "prepare"]);
    const modules = path.join(root, "node_modules");
    renameSync(modules, path.join(root, "original-modules"));
    mkdirSync(path.join(modules, "ultracite"), { recursive: true });
    writeFileSync(
      path.join(modules, "ultracite/package.json"),
      JSON.stringify({ version: "0.0.1" }),
    );

    const output = run(root, [process.execPath, verify], 1);
    expect(output).toContain("ultracite");
    expect(output).toContain("0.0.1");
    expect(output).toContain("eslint-plugin-turbo");
    expect(output).toContain("bun install --frozen-lockfile");

    const push = run(root, ["git", "hook", "run", "pre-push"], 1);
    expect(push).toContain("ultracite");
    expect(push).toContain("bun install --frozen-lockfile");
    expect(push).not.toContain("ci:preflight");
  },
);

test(
  "runs the installed pre-commit check and explicit fast lint in fresh and linked checkouts",
  { timeout },
  () => {
    const root = fixture();
    const linked = path.join(root, "linked");
    run(root, ["bun", "run", "prepare"]);
    run(root, [
      "git",
      "worktree",
      "add",
      "--quiet",
      "--detach",
      linked,
      "HEAD",
    ]);
    symlinkSync(
      path.resolve("node_modules"),
      path.join(linked, "node_modules"),
      "junction",
    );
    expect(run(linked, [process.execPath, verify], 1)).toContain("pre-commit");
    run(linked, ["bun", "run", "prepare"]);

    for (const cwd of [root, linked]) {
      expect(run(cwd, [process.execPath, verify])).toContain(".husky/_");
      const file = "apps/example/route (test)/probe.ts";
      const target = path.join(cwd, file);
      const invalid = "debugger;\n";
      const valid = "export const value = 1;\n";
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, "export const    value=1;\n");
      expect(run(cwd, ["bun", "run", "format:check", file], 1)).toContain(
        "probe.ts",
      );
      expect(readFileSync(target, "utf-8")).toBe("export const    value=1;\n");
      writeFileSync(target, invalid);
      run(cwd, ["git", "add", "--", file]);

      for (const command of [
        ["git", "hook", "run", "pre-commit"],
        ["bun", "run", "lint:fast", "--", file],
      ]) {
        expect(run(cwd, command, 1)).toContain("no-debugger");
        expect(run(cwd, ["git", "show", `:${file}`])).toBe(invalid);
        expect(readFileSync(target, "utf-8")).toBe(invalid);
      }

      writeFileSync(target, valid);
      run(cwd, ["git", "add", "--", file]);
      run(cwd, ["git", "hook", "run", "pre-commit"]);
      run(cwd, ["bun", "run", "format:check", file]);
      run(cwd, ["bun", "run", "lint:fast", "--", file]);
      expect(run(cwd, ["git", "show", `:${file}`])).toBe(valid);
    }
  },
);
