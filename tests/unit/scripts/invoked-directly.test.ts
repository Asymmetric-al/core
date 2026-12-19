import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { invokedDirectly } from "../../../scripts/lib/invoked-directly.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const HELPER = "scripts/lib/invoked-directly.mjs";
const SCANNED = ["scripts", "tooling"];
const OWN_DECISION = /process\.argv\[1\]|import\.meta\.main\b|require\.main\b/u;
const EVERY_OWN_DECISION = new RegExp(OWN_DECISION.source, "gu");

const LEFT_TREES = new Map([
  [
    "scripts/archon-factory/",
    "the factory pack: a changed pack is a new release that reaches the VM only through its installer (scripts/AGENTS.md)",
  ],
]);

const NOT_ENTRY_CHECKS = new Map([
  [
    HELPER,
    {
      reads: 1,
      why: "the one place that reads process.argv[1] for this decision",
    },
  ],
  [
    "scripts/shadscan-glob.mjs",
    {
      reads: 2,
      why: "a loader hook that reads process.argv[1] to find the scanner it patches, not to decide whether to run",
    },
  ],
  [
    "scripts/document-cutover/assess-document-cutover.ts",
    {
      reads: 3,
      why: "started only by bun, whose import.meta.main it reads, because its acceptance harness (tests/unit/acceptance/issue-2066 and issue-2067, owned by Acceptance) sets process.argv[1] to this file while it imports it",
    },
  ],
  [
    "scripts/verify-e2e.mjs",
    {
      reads: 2,
      why: "compares the real paths of both sides itself, and must import only node: built-ins (acceptance constraint C7 of issue 2239, owned by Acceptance)",
    },
  ],
  [
    "scripts/refresh-upstream-skills.mjs",
    {
      reads: 1,
      why: "process.argv[1] is inside shell text it writes, where node -e reads its own argument",
    },
  ],
]);

function trackedScripts() {
  const listed = spawnSync("git", ["ls-files", "-z", "--", ...SCANNED], {
    cwd: ROOT,
    encoding: "utf-8",
  });

  expect(listed.status, listed.stderr).toBe(0);

  return listed.stdout
    .split("\0")
    .filter((file) => /\.(?:mjs|mts|cjs|cts|js|ts)$/u.test(file))
    .filter(
      (file) => ![...LEFT_TREES.keys()].some((tree) => file.startsWith(tree)),
    );
}

function importsHelper(file: string, source: string) {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);

  return parsed.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      path.resolve(path.dirname(file), statement.moduleSpecifier.text) ===
        path.resolve(HELPER) &&
      statement.importClause?.namedBindings !== undefined &&
      ts.isNamedImports(statement.importClause.namedBindings) &&
      statement.importClause.namedBindings.elements.some(
        (element) => element.name.text === "invokedDirectly",
      ),
  );
}

let folder: string;
let script: string;
let link: string;

beforeAll(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), "invoked-directly-"));
  script = path.join(folder, "gate.mjs");
  link = path.join(folder, "link.mjs");
  writeFileSync(script, "");
  writeFileSync(path.join(folder, "other.mjs"), "");
  symlinkSync(script, link);
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("a script knows it was started directly", () => {
  it.each([
    ["by its own path", () => script, true],
    ["through a link to it", () => link, true],
    [
      "by a path with a parent segment",
      () => path.join(folder, "nested", "..", "gate.mjs"),
      true,
    ],
    ["as another script's import", () => path.join(folder, "other.mjs"), false],
    ["with a script that does not exist", () => path.join(folder, "x"), false],
    ["with no script", () => undefined, false],
  ])("%s", (_name, started, expected) => {
    expect(invokedDirectly(pathToFileURL(script).href, started())).toBe(
      expected,
    );
  });

  it("when its own URL names a link to the script that was started", () => {
    expect(invokedDirectly(pathToFileURL(link).href, script)).toBe(true);
  });

  it.each([
    ["the same path", "gone.mjs", true],
    ["another path", "other.mjs", false],
  ])(
    "compares the written paths when its file is no longer there: %s",
    (_name, started, expected) => {
      expect(
        invokedDirectly(
          pathToFileURL(path.join(folder, "gone.mjs")).href,
          path.join(folder, "nested", "..", started),
        ),
      ).toBe(expected);
    },
  );

  it.each([
    ["-e", "code"],
    ["--eval", "code"],
    ["--eval=code"],
    ["-p", "code"],
    ["--print", "code"],
    ["--print=code"],
    ["-pe", "code"],
    ["--no-warnings", "-e", "code"],
  ])(
    "not when the program is code given by %s, whatever its first argument",
    (...execArgv) => {
      expect(
        invokedDirectly(pathToFileURL(script).href, script, execArgv),
      ).toBe(false);
    },
  );

  it.each([[[]], [["--no-warnings"]], [["--import", "tsx"]]])(
    "still when node runs the script with %j",
    (execArgv) => {
      expect(
        invokedDirectly(pathToFileURL(script).href, script, execArgv),
      ).toBe(true);
    },
  );

  it("not when node -e imports it with the script as its first argument", () => {
    const code = [
      `const { invokedDirectly } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, HELPER)).href)});`,
      `console.log(invokedDirectly(${JSON.stringify(pathToFileURL(script).href)}));`,
    ].join("\n");

    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", code, "--", script],
      { cwd: ROOT, encoding: "utf-8" },
    );

    expect([result.status, result.stderr, result.stdout.trim()]).toEqual([
      0,
      "",
      "false",
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "runs a gate started through a link, where it once did nothing and exited 0",
    { timeout: 60_000 },
    () => {
      const gate = path.join(folder, "toolchain.mjs");
      symlinkSync(
        path.join(ROOT, "scripts/verify/typescript-toolchain.mjs"),
        gate,
      );

      const result = spawnSync(process.execPath, [gate], {
        cwd: ROOT,
        encoding: "utf-8",
      });

      expect([result.status, result.stderr]).toEqual([0, ""]);
      expect(result.stdout).toContain("product workspaces");
    },
  );

  it("is the only way a script decides it", () => {
    const scripts = trackedScripts();

    expect(scripts.length).toBeGreaterThan(200);

    expect(
      scripts.filter(
        (file) =>
          !NOT_ENTRY_CHECKS.has(file) &&
          OWN_DECISION.test(readFileSync(path.join(ROOT, file), "utf-8")),
      ),
    ).toEqual([]);

    expect(
      [...NOT_ENTRY_CHECKS].map(([file]) => [
        file,
        readFileSync(path.join(ROOT, file), "utf-8").match(EVERY_OWN_DECISION)
          ?.length ?? 0,
      ]),
    ).toEqual([...NOT_ENTRY_CHECKS].map(([file, { reads }]) => [file, reads]));

    expect(readFileSync(path.join(ROOT, HELPER), "utf-8")).toContain(
      "realpathSync",
    );
  });

  it("is imported, and called with the script's own URL, by every script that uses it", () => {
    const callers = trackedScripts().flatMap((file) => {
      const source = readFileSync(path.join(ROOT, file), "utf-8");

      return file !== HELPER && source.includes("invokedDirectly(")
        ? [{ file, source }]
        : [];
    });

    expect(callers.length).toBeGreaterThan(100);

    expect(
      callers
        .filter(
          ({ file, source }) =>
            !importsHelper(file, source) ||
            source.split("invokedDirectly(").length - 1 !==
              source.split("invokedDirectly(import.meta.url)").length - 1,
        )
        .map(({ file }) => file),
    ).toEqual([]);
  });
});
