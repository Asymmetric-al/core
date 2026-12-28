import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import {
  policyFixture,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const launcher = "tooling/quality/format.mts";
const source = "apps/admin/app/(app)/contacts/[id]/two words.ts";
const generated = "apps/admin/payload-types.ts";
const invalid = "export   const   value = 1;\n";
const valid = "export const value = 1;\n";
let directory: string;

function write(file: string, text: string) {
  const target = path.join(directory, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function read(file: string) {
  return readFileSync(path.join(directory, file), "utf-8");
}

function run(args: string[], folder = "", script = true) {
  const result = spawnSync(
    script ? "bun" : process.execPath,
    script ? ["run", ...args] : [path.join(directory, launcher), ...args],
    {
      cwd: path.join(directory, folder),
      encoding: "utf-8",
      timeout: timeout - 10_000,
    },
  );

  if (result.error) {
    throw result.error;
  }

  return { status: result.status, output: result.stdout + result.stderr };
}

beforeEach(() => {
  directory = policyFixture();

  for (const file of [
    "package.json",
    ".prettierignore",
    ".gitignore",
    "oxfmt.config.mts",
    "scripts/lib/format-options.mts",
    launcher,
  ]) {
    copyFileSync(path.join(root, file), path.join(directory, file));
  }

  execFileSync("git", ["init", "--quiet"], { cwd: directory });
  write(source, valid);
  write(generated, invalid);
  write("docs/probe.sh", "echo probe\n");
});

afterEach(() => {
  removeFixture(tmpdir(), directory);
});

test("a clean format request finishes with the checked selection", () => {
  const result = run(["format", "--", source]);
  expect(result.status, result.output).toBe(0);
  expect(result.output).toContain("All matched files use the correct format");
  expect(read(source)).toBe(valid);
});

test(
  "checks and writes small explicit file batches with one worker",
  { timeout },
  () => {
    const sibling = "apps/admin/sibling.ts";
    write(sibling, invalid);
    const check = run(["format:check", source, sibling]);
    expect(check.status, check.output).toBe(1);
    expect(check.output).toMatch(/on 2 files using 1 threads?\./);
    expect(read(sibling)).toBe(invalid);

    const fixed = run(["format", "--", source, sibling]);
    expect(fixed.status, fixed.output).toBe(0);
    expect(fixed.output).toMatch(/on 2 files using 1 threads?\./);
    expect(read(sibling)).toBe(valid);
  },
);

test(
  "rejects nonexistent, ignored and unsupported files even in a mixed selection",
  { timeout },
  () => {
    for (const file of ["gone.ts", generated, "docs/probe.sh"]) {
      const result = run(["format:check", source, file]);
      expect(result.status, result.output).toBe(2);
      expect(result.output).toContain(file);
    }

    const ignored = run(["format:check", generated]);
    expect(ignored.status, ignored.output).toBe(2);
    expect(ignored.output).toMatch(/ignored|excluded/i);
    const clean = run(["format:check", source]);
    expect(clean.status, clean.output).toBe(0);
    expect(clean.output).toMatch(/1 file/);
  },
);

test(
  "keeps nested Git ignores in effect for named files and preflight",
  { timeout },
  () => {
    const secret = "apps/admin/private.ts";
    write("apps/admin/.gitignore", "private.ts\n");
    write(secret, invalid);
    write(source, invalid);
    const result = run(["format", "--", source, secret]);
    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain(secret);
    expect(read(source)).toBe(invalid);
    expect(read(secret)).toBe(invalid);
    const changed = run(["--changed", "--", secret], "", false);
    expect(changed.status, changed.output).toBe(0);
    expect(changed.output).toMatch(/skipped.*ignored/i);
    expect(changed.output).toMatch(/0 files/);
  },
);

test(
  "leaves both versions of a partially staged file and its siblings untouched",
  { timeout },
  () => {
    const sibling = "apps/admin/sibling.ts";
    write(sibling, invalid);
    execFileSync("git", ["--literal-pathspecs", "add", "--", source], {
      cwd: directory,
    });
    write(source, invalid);
    const result = run(["format", "--", sibling, source]);
    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain("partially staged");
    expect(read(source)).toBe(invalid);
    expect(read(sibling)).toBe(invalid);
    expect(
      execFileSync("git", ["show", `:${source}`], {
        cwd: directory,
        encoding: "utf-8",
      }),
    ).toBe(valid);
  },
);

test(
  "validates the entire write selection before formatting any file",
  { timeout },
  () => {
    write(source, invalid);
    write("malformed.ts", "export const missing = ;\n");

    for (const args of [
      [],
      ["--", "--check"],
      [source, "missing.ts"],
      [source, generated],
      [source, "malformed.ts"],
      [""],
      ["*.ts"],
    ]) {
      const result = run(["format", ...args]);
      expect(result.status, result.output).toBe(2);
      expect(read(source)).toBe(invalid);
      expect(read(generated)).toBe(invalid);
    }

    write("malformed.ts", valid);
    const check = run(["format:check"]);
    expect(check.status, check.output).toBe(1);
    expect(check.output.replaceAll("\\", "/")).toContain(source);
    expect(read(source)).toBe(invalid);
    const fixed = run(["format", "--", source]);
    expect(fixed.status, fixed.output).toBe(0);
    expect(read(source)).toBe(valid);
    expect(read(generated)).toBe(invalid);
  },
);

test(
  "preserves the same policy under a workspace and explains preflight skips",
  { timeout },
  () => {
    const workspace = "apps/admin";

    const result = run(
      ["--check", path.relative(workspace, source)],
      workspace,
      false,
    );

    expect(result.status, result.output).toBe(0);
    const ignored = run(["--check", "payload-types.ts"], workspace, false);
    expect(ignored.status, ignored.output).toBe(2);

    const changed = run(
      ["--changed", "--", source, generated, "docs/probe.sh"],
      "",
      false,
    );

    expect(changed.status, changed.output).toBe(0);
    expect(changed.output).toMatch(/1 file/);
    expect(changed.output).toMatch(/skipped|excluded/i);
    const skip = run(["--changed", "--", generated], "", false);
    expect(skip.status, skip.output).toBe(0);
    expect(skip.output).toMatch(/skipped|excluded/i);
  },
);
