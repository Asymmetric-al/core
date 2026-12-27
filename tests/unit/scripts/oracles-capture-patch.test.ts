import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import manifest from "../../../package.json";

const root = path.resolve(import.meta.dirname, "../../..");
const dependency = "@tanstack/oracles@0.0.9";
const patchPath = "tooling/quality/patches/@tanstack%2Foracles@0.0.9.patch";
const installed = path.join(root, "node_modules/@tanstack/oracles/oracle-gaps");
const timeoutMs = 120_000;

const rowSchema = z.looseObject({ key: z.string(), hash: z.string() });

const suite = `import { expect, test } from "vitest";
test("first", () => { expect(1).toBe(1); });
test("second", () => { expect(2).toBe(2); });
test("third", () => { expect(3).toBe(3); });
`;

let directory = "";

beforeAll(() => {
  directory = realpathSync(
    mkdtempSync(path.join(tmpdir(), "oracle-capture-patch-")),
  );
  symlinkSync(
    path.join(root, "node_modules"),
    path.join(directory, "node_modules"),
    "junction",
  );
  writeFileSync(path.join(directory, "sample.test.ts"), suite);
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function recorded(tool: string, name: string, selected: string | null) {
  const work = path.join(directory, name);
  mkdirSync(work);
  const capture = path.join(work, "rows.jsonl");
  const state = path.join(work, "state.json");
  const config = path.join(work, "vitest.config.mjs");
  const file = path.join(directory, "sample.test.ts").replaceAll("\\", "/");

  writeFileSync(
    state,
    JSON.stringify({
      mutant: null,
      select: selected === null ? null : [`${file} > ${selected}`],
      capture,
    }),
  );
  writeFileSync(
    config,
    `export default ${JSON.stringify({
      root: directory,
      test: {
        include: ["sample.test.ts"],
        pool: "forks",
        setupFiles: [path.join(tool, "capture-setup.mjs")],
      },
    })};\n`,
  );
  execFileSync(
    process.execPath,
    [
      path.join(root, "node_modules/vitest/vitest.mjs"),
      "run",
      "--no-fsModuleCache",
      "--config",
      config,
    ],
    {
      cwd: directory,
      env: { ...process.env, ORACLE_GAPS_STATE: state },
      stdio: "pipe",
    },
  );

  return readFileSync(capture, "utf-8")
    .trim()
    .split("\n")
    .flatMap((line) => {
      const row = rowSchema.safeParse(JSON.parse(line));

      return row.success
        ? [{ test: row.data.key.split(" > ").at(-1), hash: row.data.hash }]
        : [];
    });
}

function withoutPatch() {
  const copy = path.join(directory, "shipped");
  cpSync(installed, path.join(copy, "oracle-gaps"), {
    recursive: true,
    dereference: true,
  });
  execFileSync(
    "git",
    [
      "-c",
      "core.autocrlf=false",
      "apply",
      "--reverse",
      path.join(root, patchPath),
    ],
    { cwd: copy, env: { PATH: process.env.PATH }, stdio: "pipe" },
  );

  return path.join(copy, "oracle-gaps");
}

describe("the gap tool's record of a run that selects some tests", () => {
  it(
    "holds what the selected test asserted, as in a full run, and nothing for a skipped one",
    () => {
      const full = recorded(installed, "full", null);
      expect(full.map(({ test }) => test)).toEqual([
        "first",
        "second",
        "third",
      ]);
      expect(recorded(installed, "third", "third")).toEqual([full[2]]);
    },
    timeoutMs,
  );

  it(
    "gives a skipped first test a blank record in the release Core patches",
    () => {
      expect(
        recorded(withoutPatch(), "unpatched", "third").map(({ test }) => test),
      ).toEqual(["first", "third"]);
    },
    timeoutMs,
  );

  it("comes from the patch the manifest names", () => {
    expect(manifest.patchedDependencies).toHaveProperty(
      [dependency],
      patchPath,
    );
    expect(manifest.devDependencies["@tanstack/oracles"]).toBe("0.0.9");
  });
});
