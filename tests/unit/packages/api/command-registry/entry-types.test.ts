import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { diagnosticLocations } from "../../../../setup/tsc-diagnostics";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));

const API = path.join(ROOT, "packages/api");

const scratch = mkdtempSync(
  path.join(ROOT, "node_modules", ".command-registry-types-"),
);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const textOf = (fixture: string) =>
  readFileSync(new URL(`fixtures/${fixture}.ts.txt`, import.meta.url), "utf-8");

function compile(fixture: string) {
  const source = path.join(scratch, `${fixture}.ts`);

  const api = path
    .relative(scratch, path.join(API, "src"))
    .split(path.sep)
    .join("/");

  writeFileSync(source, textOf(fixture).replaceAll("__API__", api));

  const project = path.join(scratch, `${fixture}.tsconfig.json`);
  writeFileSync(
    project,
    JSON.stringify({
      extends: path.join(API, "tsconfig.json"),
      files: [source],
      include: [],
      compilerOptions: { noEmit: true, incremental: false, rootDir: ROOT },
    }),
  );

  const { error, status, stdout, stderr } = spawnSync(
    "bun",
    [
      "run",
      "--cwd",
      "packages/api",
      "tsc",
      "--noEmit",
      "--pretty",
      "false",
      "--project",
      project,
    ],
    { cwd: ROOT, encoding: "utf-8", shell: false, timeout: 110_000 },
  );

  expect(error).toBeUndefined();

  return { status, output: `${stdout}${stderr}` };
}

describe("AL-2898: what the type of an entry refuses", () => {
  it("takes a read that is open at tier 1, and a read and a command for people only", () => {
    const { status, output } = compile("entries-compile");
    expect(status, output).toBe(0);
  }, 120_000);

  it("refuses an entry without a decision about agents, a command open to agents, and each other marked line", () => {
    const { output } = compile("entries-refused");

    const refused = diagnosticLocations(output, API, scratch).map(
      (found) => found.split(" ")[0],
    );

    const marked = textOf("entries-refused")
      .split("\n")
      .flatMap((line, index) =>
        line.includes("// refused: ")
          ? [`entries-refused.ts:${index + 1}`]
          : [],
      );

    expect(marked).toHaveLength(10);
    expect(refused, output).toEqual(marked);
  }, 120_000);
});
