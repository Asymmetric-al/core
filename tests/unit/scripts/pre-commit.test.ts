import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

let root: string;

function git(...args: string[]) {
  return execFileSync("git", args, { cwd: root, encoding: "utf-8" });
}

function write(file: string, text: string) {
  const destination = path.join(root, file);

  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, text);
}

function hook(env = process.env) {
  const result = spawnSync(
    "git",
    ["-c", "core.hooksPath=.husky", "hook", "run", "pre-commit"],
    {
      cwd: root,
      env,
      encoding: "utf-8",
      timeout: 20_000,
    },
  );

  expect(result.error).toBeUndefined();

  return { status: result.status, output: result.stdout + result.stderr };
}

const formatted = "export const value = 1;\n";
const messy = "export const   value=1;\n";
const receipt = /Running tasks for (?:staged|changed) files/;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "pre-commit-"));
  git("init", "--quiet");
  git("config", "core.autocrlf", "false");
  git("config", "core.hooksPath", ".fixture-hooks");
  git("config", "commit.gpgSign", "false");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.org");
  write("original.ts", formatted);
  write("other.ts", formatted);
  git("add", "original.ts", "other.ts");
  git("commit", "-qm", "fixture");
  symlinkSync(
    path.resolve("node_modules"),
    path.join(root, "node_modules"),
    "junction",
  );

  for (const name of [
    ".husky/pre-commit",
    "scripts/git/check-staged.mjs",
    "oxfmt.config.mts",
    "scripts/lib/format-options.mts",
    "scripts/lib/quality-tools.mjs",
    "package.json",
    ".prettierignore",
  ]) {
    cpSync(name, path.join(root, name), { recursive: true });
  }

  write("tooling/quality/lint.mts", "process.exitCode = 0;\n");

  chmodSync(path.join(root, ".husky/pre-commit"), 0o755);
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

test("refuses stale quality tools before lint-staged runs", () => {
  const manifest = readFileSync(path.join(root, "package.json"), "utf-8");
  write(
    "package.json",
    manifest.replace(/"ultracite": "[^"]+"/u, '"ultracite": "0.0.1"'),
  );
  write("original.ts", "export const value = 2;\n");
  git("add", "original.ts");

  const result = hook();

  expect(result.status).toBe(1);
  expect(result.output).toContain("ultracite");
  expect(result.output).toContain("bun install --frozen-lockfile");
  expect(result.output).not.toMatch(receipt);
});

test("refuses a partial addition by name before tasks see the formatted working copy", () => {
  const name =
    process.platform === "win32" ? "Mixed Case.ts" : "Mixed Case\nline.ts";

  write(name, messy);
  git("add", name);
  write(name, formatted);

  const result = hook();

  expect(result.status).toBe(1);
  expect(result.output).toContain(name);
  expect(result.output).not.toMatch(receipt);
  expect(git("show", `:${name}`)).toBe(messy);
  expect(readFileSync(path.join(root, name), "utf-8")).toBe(formatted);
});

test("checks a rename at its destination and ignores unrelated unstaged edits", () => {
  git("mv", "original.ts", "Renamed file.ts");
  write("other.ts", messy);
  write("other.xyz", messy);
  git("add", "other.xyz");

  const result = hook();

  expect(result.status).toBe(0);
  expect(result.output).toMatch(receipt);
  write("Renamed file.ts", messy);

  const partial = hook();

  expect(partial.status).toBe(1);
  expect(partial.output).toContain("Renamed file.ts");
  expect(git("show", ":other.ts")).toBe(formatted);
  expect(readFileSync(path.join(root, "other.ts"), "utf-8")).toBe(messy);
  expect(git("show", ":Renamed file.ts")).toBe(formatted);
});

test("accepts empty and deletion-only stages without claiming any tasks ran", () => {
  const empty = hook();

  git("rm", "original.ts");

  for (const result of [empty, hook()]) {
    expect(result.status).toBe(0);
    expect(result.output).not.toMatch(receipt);
  }
});

test("reports unformatted content without rewriting or staging anything", () => {
  write("original.ts", messy);
  git("add", "original.ts");

  const result = hook();

  expect(result.status).toBe(1);
  expect(result.output).toContain("bun run format");
  expect(git("show", ":original.ts")).toBe(messy);
  expect(readFileSync(path.join(root, "original.ts"), "utf-8")).toBe(messy);
});

test("propagates a failing lint task and names the manual fix", () => {
  write("tooling/quality/lint.mts", "process.exitCode = 7;\n");
  write("apps/example/source.ts", formatted);
  git("add", "apps/example/source.ts");

  const result = hook();

  expect(result.status).toBe(1);
  expect(result.output).toContain("docs/ai/rules/code-quality.md");
  expect(result.output).toContain("bun run fix --");
  expect(git("show", ":apps/example/source.ts")).toBe(formatted);
});

test("accepts staging only unsupported files without failing oxfmt", () => {
  write("supabase/migrations/20270199000000_example.sql", "select 1;\n");
  git("add", "supabase/migrations/20270199000000_example.sql");

  const result = hook();

  expect(result.status).toBe(0);
});

test("refuses a save during lint by name without losing it or recording it", () => {
  const file = "apps/example/source.ts";
  const saved = "export const saved = 2;\n";

  write(
    "tooling/quality/lint.mts",
    `import {writeFileSync} from "node:fs"; writeFileSync("${file}", ${JSON.stringify(saved)});\n`,
  );
  write(file, formatted);
  git("add", file);

  const result = hook();

  expect(result.status).toBe(1);
  expect(result.output).toContain(file);
  expect(git("show", `:${file}`)).toBe(formatted);
  expect(readFileSync(path.join(root, file), "utf-8")).toBe(saved);
  expect(git("stash", "list")).toBe("");
});

test("uses the repository tasks even beside an untracked nested config", () => {
  write("scripts/.lintstagedrc.json", '{"*.md":"node --version"}');
  write("scripts/example.ts", messy);
  git("add", "scripts/example.ts");

  const result = hook();

  expect(result.status).toBe(1);
  expect(result.output).toContain("scripts/example.ts");
  expect(git("show", ":scripts/example.ts")).toBe(messy);
});

test("uses the root tasks when package.json resolves on the module search path", () => {
  const modules = path.join(root, "modules");

  write("modules/package.json", '{"lint-staged":{"*.md":"node --version"}}');
  write("original.ts", messy);
  git("add", "original.ts");

  const result = hook({ ...process.env, NODE_PATH: modules });

  expect(result.status).toBe(1);
  expect(result.output).toMatch(receipt);
  expect(result.output).toContain("original.ts");
  expect(git("show", ":original.ts")).toBe(messy);
  expect(readFileSync(path.join(root, "original.ts"), "utf-8")).toBe(messy);
});

test("checks a staged file supplied by the incoming merge parent", () => {
  git("switch", "-qc", "incoming");
  write("from-incoming.ts", messy);
  git("add", "from-incoming.ts");
  git("commit", "-qm", "incoming");
  git("switch", "-q", "-");
  git("merge", "--no-commit", "--no-ff", "incoming");

  const result = hook();

  expect(result.status).toBe(1);
  expect(result.output).toMatch(receipt);
  expect(result.output).toContain("from-incoming.ts");
  expect(git("show", ":from-incoming.ts")).toBe(messy);
});
