import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  policyFiles,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const directories: string[] = [];

function createFixFixture() {
  const directory = mkdtempSync(join(tmpdir(), "quality-fix-"));
  directories.push(directory);
  symlinkSync(
    join(root, "node_modules"),
    join(directory, "node_modules"),
    "junction",
  );

  for (const file of [
    ...policyFiles,
    "tooling/quality/lint.mts",
    "tooling/quality/fix.mts",
    "tooling/quality/pending.json",
    "oxfmt.config.mts",
    "scripts/lib/format-options.mts",
    ".prettierignore",
    "package.json",
  ]) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    copyFileSync(join(root, file), join(directory, file));
  }

  execFileSync("git", ["init", "--quiet"], { cwd: directory });

  return directory;
}

function runFix(cwd: string, args: string[]) {
  const result = spawnSync(
    process.execPath,
    [join(cwd, "tooling/quality/fix.mts"), ...args],
    {
      cwd,
      encoding: "utf-8",
      env: { ...process.env, CORE_LINT_PARALLEL: "1" },
      shell: false,
      timeout: timeout - 10_000,
    },
  );

  if (result.error) throw result.error;

  return result;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    removeFixture(tmpdir(), directory);
  }
});

describe("tooling/quality/fix.mts", () => {
  it("refuses an invocation with no target paths", () => {
    const directory = createFixFixture();
    const result = runFix(directory, []);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("bun run fix -- <paths...>");
  });

  it("executes when invoked through a symlinked directory path", () => {
    const directory = createFixFixture();
    const link = `${directory}-link`;
    symlinkSync(directory, link, "junction");
    directories.push(link);
    const result = runFix(link, []);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("bun run fix -- <paths...>");
  });

  it("refuses repository-wide dot targets", () => {
    const directory = createFixFixture();
    const result = runFix(directory, ["."]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Refusing broad target");
  });

  it(
    "applies Oxlint safe fixes and Oxfmt formatting to named files",
    { timeout },
    () => {
      const directory = createFixFixture();
      const relative = "packages/lib/src/fix-probe.ts";
      const target = join(directory, relative);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(
        target,
        "export const   probe = (x: number) => { let y = x + 1; return y; }\n",
      );

      const result = runFix(directory, [relative]);
      expect(result.status, result.stderr + result.stdout).toBe(0);
      const updated = readFileSync(target, "utf-8");
      expect(updated).toContain("const y = x + 1;\n\n  return y;");
      expect(updated).not.toContain("let y");
      expect(updated).not.toContain("const   probe");

      const recheck = spawnSync(
        process.execPath,
        [
          join(directory, "tooling/quality/lint.mts"),
          "--format",
          "json",
          relative,
        ],
        {
          cwd: directory,
          encoding: "utf-8",
          env: { ...process.env, CORE_LINT_PARALLEL: "1" },
          shell: false,
          timeout: timeout - 10_000,
        },
      );

      expect(recheck.status).toBe(0);
    },
  );

  it("reports unfixable lint findings once and exits 1", { timeout }, () => {
    const directory = createFixFixture();
    const relative = "packages/lib/src/fix-unfixable.ts";
    const target = join(directory, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, "const unused = 1;\n\nexport const probe = 2;\n");

    const result = runFix(directory, [relative]);
    expect(result.status).toBe(1);
    const combined = result.stdout + result.stderr;
    expect(combined.match(/no-unused-vars/g)).toHaveLength(1);
  });

  it(
    "prints pass-1 usage errors once and exits 2 for missing paths",
    { timeout },
    () => {
      const directory = createFixFixture();
      const missing = "packages/lib/src/missing-fix-probe.ts";

      const result = runFix(directory, [missing]);
      expect(result.status).toBe(2);
      const combined = result.stdout + result.stderr;
      expect(combined).toContain(missing);
      expect(combined.match(/missing-fix-probe\.ts/g)).toHaveLength(1);
    },
  );
});
