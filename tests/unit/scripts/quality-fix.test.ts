import type { SpawnSyncReturns } from "node:child_process";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createFixFixture as createFixture,
  invoke,
  removeFixture,
  timeout,
} from "../../fixtures/quality/launcher.ts";
import { runFix as fix } from "../../../tooling/quality/fix.mts";

const directories: string[] = [];

function createFixFixture() {
  const directory = createFixture();
  directories.push(directory);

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

  it("refuses to format if the lint launcher cannot start", { timeout }, () => {
    const directory = createFixFixture();
    const file = path.join(directory, "sample.ts");
    const original = "export   const   sample = 1;\n";
    writeFileSync(file, original);
    writeFileSync(
      path.join(directory, "tooling/quality/lint.mts"),
      'throw new Error("launcher startup failure");\n',
    );
    const result = runFix(directory, ["sample.ts"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("launcher startup failure");
    expect(readFileSync(file, "utf-8")).toBe(original);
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
    "repairs spacing exposed when the formatter wraps a declaration",
    { timeout },
    () => {
      const directory = createFixFixture();
      const relative = "packages/lib/archive-labels.mjs";
      const target = path.join(directory, relative);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(
        target,
        [
          "export function archiveLabels(project, rows) {",
          "  const prefix = project.trim();",
          `  const labels = rows.map((row) => row.archived ? \`\${prefix}/archive/\${row.code}\` : \`\${prefix}/active/\${row.code}\`);`,
          "  const sorted = labels.toSorted();",
          '  return sorted.join(", ");',
          "}",
          "",
        ].join("\n"),
      );

      const result = runFix(directory, [relative]);
      expect(result.status, result.stderr + result.stdout).toBe(0);
      const fixed = readFileSync(target, "utf-8");

      const lint = invoke(
        [relative],
        directory,
        path.join(directory, "tooling/quality/lint.mts"),
      );

      expect(lint.status, lint.output).toBe(0);

      const format = invoke(
        ["--check", relative],
        directory,
        path.join(directory, "tooling/quality/format.mts"),
      );

      expect(format.status, format.output).toBe(0);
      expect(runFix(directory, [relative]).status).toBe(0);
      expect(readFileSync(target, "utf-8")).toBe(fixed);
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

  it(
    "keeps explicitly named Git-ignored files private while repairing a sibling",
    { timeout },
    () => {
      const directory = createFixFixture();
      const folder = path.join(directory, "scripts/probe");
      mkdirSync(folder, { recursive: true });
      const ignored = "scripts/probe/private.ts";
      const sibling = "scripts/probe/sibling.ts";
      const original = "export    let    sample = 2;\n";
      writeFileSync(path.join(folder, ".gitignore"), "private.ts\n");
      writeFileSync(path.join(directory, ignored), original);
      writeFileSync(path.join(directory, sibling), original);
      const launcher = path.join(directory, "tooling/quality/lint.mts");
      const direct = invoke(["--fix", ignored], directory, launcher);
      expect(direct.status, direct.output).toBe(2);
      expect(direct.output).toContain(ignored);
      expect(readFileSync(path.join(directory, ignored), "utf-8")).toBe(
        original,
      );
      const result = runFix(directory, [ignored, sibling]);
      expect(result.status, result.stderr + result.stdout).toBe(0);
      expect(result.stdout).toContain(ignored);
      expect(readFileSync(path.join(directory, ignored), "utf-8")).toBe(
        original,
      );
      expect(readFileSync(path.join(directory, sibling), "utf-8")).toBe(
        "export const sample = 2;\n",
      );
    },
  );

  it(
    "leaves a fully staged input in the index and verifies the repaired working copy",
    { timeout },
    () => {
      const directory = createFixFixture();
      const relative = "scripts/staged.ts";
      const target = path.join(directory, relative);
      const staged = "export let    sample = 2;\n";
      const ignored = "docs/skipped.ts";
      mkdirSync(path.join(directory, "docs"));
      writeFileSync(
        path.join(directory, ignored),
        "export const skipped = 1;\n",
      );
      writeFileSync(target, staged);
      execFileSync("git", ["add", relative], { cwd: directory });

      const result = runFix(directory, [relative, ignored]);
      expect(result.status, result.stderr + result.stdout).toBe(0);
      expect(result.stderr.trim()).toBe(`Oxlint skipped: ${ignored}`);
      expect(readFileSync(target, "utf-8")).toBe("export const sample = 2;\n");
      expect(
        execFileSync("git", ["show", `:${relative}`], {
          cwd: directory,
          encoding: "utf-8",
        }).replaceAll("\r\n", "\n"),
      ).toBe(staged);
    },
  );

  it(
    "refuses a mixed directory with a partially staged file before changing anything",
    { timeout },
    () => {
      const directory = createFixFixture();
      const folder = path.join(directory, "scripts/probe");
      mkdirSync(folder, { recursive: true });
      const file = path.join(folder, "partial.ts");
      const staged = "export const value = 1;\n";
      const edited = "export let    value = 2;\n";
      writeFileSync(file, staged);
      execFileSync("git", ["add", "scripts/probe/partial.ts"], {
        cwd: directory,
      });
      writeFileSync(file, edited);
      const sibling = path.join(folder, "sibling.ts");
      writeFileSync(sibling, edited);
      const result = runFix(directory, ["scripts/probe"]);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("partial.ts");
      expect(readFileSync(file, "utf-8")).toBe(edited);
      expect(readFileSync(sibling, "utf-8")).toBe(edited);
      expect(
        execFileSync("git", ["show", ":scripts/probe/partial.ts"], {
          cwd: directory,
          encoding: "utf-8",
        }).replaceAll("\r\n", "\n"),
      ).toBe(staged);
      expect(runFix(directory, ["scripts/probe/sibling.ts"]).status).toBe(0);
    },
  );

  it(
    "leaves every documented manual repair intact and accepts its clean counterpart",
    { timeout },
    () => {
      const directory = createFixFixture();
      const folder = path.join(directory, "tests/unit");
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        path.join(directory, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            types: ["node"],
            strict: true,
            module: "NodeNext",
            target: "ESNext",
            noEmit: true,
          },
          include: ["tests/unit"],
        }),
      );

      const cases = [
        {
          code: "vitest(consistent-test-it)",
          fail: 'import { expect, it } from "vitest";\n\nit("uses it", () => {\n  expect(1).toBe(1);\n});\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("uses it", () => {\n  expect(1).toBe(1);\n});\n',
        },
        {
          code: "typescript(no-unnecessary-boolean-literal-compare)",
          fail: "export function enabled(value: boolean) {\n  return value === true;\n}\n",
          clean:
            "export function enabled(value: boolean) {\n  return value;\n}\n",
        },
        {
          code: "eslint(prefer-arrow-callback)",
          fail: 'import { vi } from "vitest";\n\nexport const build = vi.fn(function () {\n  return {};\n});\n',
          clean: "export class Build { readonly id = 1; }\n",
        },
        {
          code: "unicorn(prefer-dom-node-append)",
          fail: "export function attach(node: Node, child: Node) {\n  return node.appendChild(child);\n}\n",
          clean:
            "export function attach(node: Element, child: Node) {\n  node.append(child);\n\n  return child;\n}\n",
        },
        {
          code: "vitest(prefer-comparison-matcher)",
          fail: 'import { expect, test } from "vitest";\n\ntest("compares", () => {\n  expect(Math.abs(-3) > 0).toBe(true);\n});\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("compares", () => {\n  expect(Math.abs(-3)).toBeGreaterThan(0);\n});\n',
        },
        {
          code: "unicorn(prefer-import-meta-properties)",
          fail: 'import { fileURLToPath } from "node:url";\n\nexport const file = fileURLToPath(import.meta.url);\n',
          clean: "export const file = import.meta.filename;\n",
        },
        {
          code: "unicorn(no-useless-fallback-in-spread)",
          fail: "export const copy = (value: unknown) => ({ ...(value ?? {}) });\n",
          clean:
            "export const copy = (value: { id: string }) => ({ ...value });\n",
        },
        {
          code: "vitest(prefer-expect-resolves)",
          fail: 'import { expect, test } from "vitest";\n\ntest("reports", async () => {\n  expect(await Promise.resolve(1)).toBe(1);\n});\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("reports", async () => {\n  await expect(Promise.resolve(1)).resolves.toBe(1);\n});\n',
        },
        {
          code: "unicorn(text-encoding-identifier-case)",
          fail: 'export const matches = (label: string) => label === "UTF8";\n',
          clean: "export const matches = (a: string, b: string) => a === b;\n",
        },
        {
          code: "vitest(prefer-expect-type-of)",
          fail: 'import { expect, test } from "vitest";\n\ntest("checks", () => {\n  expect(typeof window).toBe("undefined");\n});\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("checks", () => {\n  expect(globalThis.window).toBeUndefined();\n});\n',
        },
      ];

      const check = () =>
        invoke(
          ["--typed", "--fix", "--format", "json", "tests/unit"],
          directory,
          path.join(directory, "tooling/quality/lint.mts"),
        );

      const filename = (index: number) =>
        path.join(folder, `case-${index}.test.ts`);

      for (const [index, item] of cases.entries()) {
        writeFileSync(filename(index), item.fail);
      }

      const result = check();
      expect(result.status, result.output).toBe(1);

      for (const [index, item] of cases.entries()) {
        expect(result.stdout).toContain(item.code);
        expect(readFileSync(filename(index), "utf-8")).toBe(item.fail);
        writeFileSync(filename(index), item.clean);
      }

      const clean = check();
      expect(clean.status, clean.output).toBe(0);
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
    "preserves database encodings and DOM return values in a mixed directory",
    { timeout },
    () => {
      const directory = createFixFixture();
      const relative = "packages/lib/src";
      const folder = path.join(directory, relative);
      const encoding = path.join(folder, "encoding.mjs");
      const append = path.join(folder, "append.mjs");
      const safe = path.join(folder, "safe.mjs");
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        encoding,
        'export const matches = (value) => value === "UTF8";\n',
      );
      writeFileSync(
        append,
        "export const attach = (parent, child) => parent.appendChild(child);\n",
      );
      writeFileSync(safe, "export let value = 2;\n");

      const evaluate = () =>
        execFileSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            [
              'import { matches } from "./encoding.mjs";',
              'import { attach } from "./append.mjs";',
              "const parent = {appendChild: child => child, append: () => undefined};",
              "const child = {};",
              'console.log(matches("UTF8"), attach(parent, child) === child);',
            ].join("\n"),
          ],
          { cwd: folder, encoding: "utf-8" },
        ).trim();

      expect(evaluate()).toBe("true true");
      const result = runFix(directory, [relative]);
      expect(evaluate()).toBe("true true");
      expect(result.status, result.stderr + result.stdout).toBe(1);
      expect(result.stdout).toContain("unicorn(text-encoding-identifier-case)");
      expect(result.stdout).toContain("unicorn(prefer-dom-node-append)");
      expect(readFileSync(safe, "utf-8")).toBe("export const value = 2;\n");

      const contents = () =>
        [encoding, append, safe].map((file) => readFileSync(file, "utf-8"));

      const first = contents();
      expect(runFix(directory, [relative]).status).toBe(1);
      expect(contents()).toEqual(first);
    },
  );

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
      writeFileSync(
        path.join(workspace, "oxfmt.config.mts"),
        'throw new Error("nested config loaded");\n',
      );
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
    ["a remaining formatting difference", 1, "", 1],
    ["a difference on stderr", 1, "Format issues found in above 1 files.", 1],
    ["a failed launcher", 1, "Cannot find module", 2],
    ["a formatter failure", 2, "", 2],
  ])("reports %s from the final check", (_case, status, message, expected) => {
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    const result = fix(["packages/lib/src/probe.ts"], {
      spawn: (_name, args) => ({
        pid: 0,
        output: [],
        stdout: Buffer.alloc(0),
        stderr: Buffer.from(args.includes("--check") ? message : ""),
        status: args.includes("--check") ? status : 0,
        signal: null,
      }),
    });

    stderr.mockRestore();
    expect(result).toBe(expected);
  });

  it.each([
    ["the first lint pass", []],
    ["the formatter", [0]],
    ["the second lint pass", [0, 0]],
    ["the final format check", [0, 0, 0]],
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
