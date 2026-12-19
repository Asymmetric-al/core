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

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { invokedDirectly } from "../../../scripts/lib/invoked-directly.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const HELPER = "scripts/lib/invoked-directly.mjs";
const GATE_FOLDERS = ["scripts/verify", "scripts/git", "tooling"];

const OWN_COMPARISON = [
  /import\.meta\.main\b/u,
  /import\.meta\.(?:url|filename)\s*===/u,
  /(?:===)\s*import\.meta\.(?:url|filename)\b/u,
  /(?:===)\s*__filename\b/u,
];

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

  it("is the only way a gate script decides it", () => {
    const listed = spawnSync("git", ["ls-files", "-z", "--", ...GATE_FOLDERS], {
      cwd: ROOT,
      encoding: "utf-8",
    });

    expect(listed.status, listed.stderr).toBe(0);

    const scripts = listed.stdout
      .split("\0")
      .filter((file) => /\.(?:mjs|mts|cjs|cts|js|ts)$/u.test(file));

    expect(scripts.length).toBeGreaterThan(60);

    expect(
      scripts.filter((file) => {
        const source = readFileSync(path.join(ROOT, file), "utf-8");

        return OWN_COMPARISON.some((form) => form.test(source));
      }),
    ).toEqual([]);

    expect(
      scripts.filter((file) =>
        readFileSync(path.join(ROOT, file), "utf-8").includes(
          "invokedDirectly(import.meta.url)",
        ),
      ).length,
    ).toBeGreaterThan(40);

    expect(readFileSync(path.join(ROOT, HELPER), "utf-8")).toContain(
      "realpathSync",
    );
  });
});
