import type { SpawnSyncReturns } from "node:child_process";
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
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  invoke,
  launcherFiles,
  policyFiles,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";
import { runFix as fix } from "../../../tooling/quality/fix.mts";

const directories: string[] = [];

function createFixFixture() {
  const directory = mkdtempSync(path.join(tmpdir(), "quality-fix-"));
  directories.push(directory);
  symlinkSync(
    path.join(root, "node_modules"),
    path.join(directory, "node_modules"),
    "junction",
  );

  for (const file of [
    ...policyFiles,
    ...launcherFiles,
    "tooling/quality/fix.mts",
    "oxfmt.config.mts",
    "scripts/lib/format-options.mts",
    ".prettierignore",
    ".gitignore",
    "package.json",
  ]) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    copyFileSync(path.join(root, file), path.join(directory, file));
  }

  execFileSync("git", ["init", "--quiet"], { cwd: directory });

  return directory;
}

function runFix(cwd: string, args: string[], directory = cwd) {
  const result = spawnSync(
    process.execPath,
    [path.join(directory, "tooling/quality/fix.mts"), ...args],
    {
      cwd,
      encoding: "utf-8",
      env: { ...process.env, CORE_LINT_PARALLEL: "1" },
      shell: false,
      timeout: timeout - 10_000,
    },
  );

  if (result.error) {
    throw result.error;
  }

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
      const target = path.join(directory, relative);
      mkdirSync(path.dirname(target), { recursive: true });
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
          path.join(directory, "tooling/quality/lint.mts"),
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

  it(
    "preserves a Vitest failure message and still fixes a safe sibling",
    { timeout },
    () => {
      const directory = createFixFixture();
      const risky = "tests/unit/checkout [probe].test.ts";
      const sibling = "tests/unit/twin.test.ts";

      const source = [
        'import { expect, test } from "vitest";',
        "",
        'test("reports the context", async () => {',
        "  const promise = Promise.resolve(2);",
        '  const context = "calculation";',
        "  expect(await promise, context).not.toBe(3);",
        "});",
        "",
      ].join("\n");

      mkdirSync(path.join(directory, "tests/unit"), { recursive: true });
      writeFileSync(path.join(directory, risky), source);

      const typed = invoke(
        ["--typed", "--fix", "--format", "json", "tests/unit"],
        directory,
        path.join(directory, "tooling/quality/lint.mts"),
      );

      expect(typed.status, typed.output).toBe(1);
      expect(JSON.parse(typed.stdout)).toMatchObject({
        diagnostics: [{ code: "vitest(prefer-expect-resolves)" }],
      });
      expect(readFileSync(path.join(directory, risky), "utf-8")).toBe(source);

      writeFileSync(
        path.join(directory, sibling),
        'export let message = "vitest(prefer-expect-resolves)";\n',
      );
      const result = runFix(directory, [risky, sibling]);
      expect(result.status, result.stderr + result.stdout).toBe(1);
      expect(
        result.stdout.match(/vitest\(prefer-expect-resolves\)/g),
      ).toHaveLength(1);
      expect(readFileSync(path.join(directory, risky), "utf-8")).toBe(source);
      expect(readFileSync(path.join(directory, sibling), "utf-8")).toBe(
        'export const message = "vitest(prefer-expect-resolves)";\n',
      );
    },
  );

  it("reports unfixable lint findings once and exits 1", { timeout }, () => {
    const directory = createFixFixture();
    const relative = "packages/lib/src/fix-unfixable.ts";
    const target = path.join(directory, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "const unused = 1;\n\nexport const probe = 2;\n");

    const result = runFix(directory, [relative]);
    expect(result.status).toBe(1);
    const combined = result.stdout + result.stderr;
    expect(combined.match(/no-unused-vars/g)).toHaveLength(1);
  });

  it(
    "keeps the root ignore files when run from a subdirectory",
    { timeout },
    () => {
      const directory = createFixFixture();
      const workspace = path.join(directory, "apps/admin");
      const target = path.join(workspace, "payload-types.ts");
      const sibling = path.join(workspace, "sibling-probe.ts");
      const generated = "export   type   PayloadProbe = { id:string }\n";
      mkdirSync(workspace, { recursive: true });
      writeFileSync(target, generated);
      writeFileSync(sibling, "export   const   sibling = 1;\n");

      const result = runFix(
        workspace,
        ["payload-types.ts", "sibling-probe.ts"],
        directory,
      );

      expect(result.status).toBe(0);
      expect(readFileSync(target, "utf-8")).toBe(generated);
      expect(readFileSync(sibling, "utf-8")).toBe(
        "export const sibling = 1;\n",
      );
    },
  );

  it.each([
    ["the first lint pass", []],
    ["the second lint pass", [1]],
    ["the formatter", [0]],
  ])(
    "writes the error to stderr and exits 2 when %s cannot start",
    (_step, statuses) => {
      const spawned = (status: number): SpawnSyncReturns<Buffer> => ({
        pid: 0,
        output: [],
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        status,
        signal: null,
      });

      const results = statuses.map(spawned);
      const written: string[] = [];

      const stderr = vi
        .spyOn(process.stderr, "write")
        .mockImplementation((chunk) => {
          written.push(String(chunk));

          return true;
        });

      const status = fix(["packages/lib/src/probe.ts"], {
        spawn: () =>
          results.shift() ?? {
            ...spawned(0),
            status: null,
            error: new Error("spawnSync probe EACCES"),
          },
      });

      stderr.mockRestore();

      expect(status).toBe(2);
      expect(written.join("")).toContain("spawnSync probe EACCES");
    },
  );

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
