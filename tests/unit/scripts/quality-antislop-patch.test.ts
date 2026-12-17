import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, assert, beforeAll, describe, expect, it } from "vitest";

import manifest from "../../../package.json";

const root = path.resolve(import.meta.dirname, "../../..");
const cohort = "ultracite@8.3.2";
const patchPath = "tooling/quality/patches/ultracite@8.3.2.patch";
const pluginPath = "config/oxlint/anti-slop/plugin.mjs";
const installed = path.join(root, "node_modules/ultracite", pluginPath);
const oxlint = path.join(root, "node_modules/oxlint/bin/oxlint");

const pristineHash =
  "9bfb19ea9e86908fdf930103d3f1ee0825e0e0eabdf016ac54bc96ab871884c4";

const bundleRevision = "13909c9e07590f5a85d93c62712259fe14a883f7";

// Each test starts several Oxlint processes; a loaded machine must not turn that into a timeout.
const testTimeoutMs = 120_000;

// A caller's type parameter that shares a name with an alias's own parameter: upstream reports a false finding.
const scopeCases = [
  { fixture: "dictionary", rule: "no-unsafe-dictionary-type" },
  { fixture: "widening", rule: "no-known-value-widening" },
];

// An alias that passes a wrapped parameter on (`Box<Readonly<T>>`): upstream overflows the stack, so the
// genuinely unsafe line in the same file is never reported.
const crashCases = [
  {
    fixture: "crash-dictionary",
    rule: "no-unsafe-dictionary-type",
    lines: [5],
  },
  { fixture: "crash-widening", rule: "no-known-value-widening", lines: [7] },
];

function hash(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function applyPatch(directory: string, reverse = false) {
  execFileSync(
    "git",
    [
      "-c",
      "core.autocrlf=false",
      "apply",
      ...(reverse ? ["--reverse"] : []),
      path.join(root, patchPath),
    ],
    {
      cwd: directory,
      env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(directory) },
      shell: false,
      timeout: 15_000,
    },
  );
}

function lint(
  directory: string,
  plugin: string,
  fixture: string,
  rule: string,
) {
  const filename = `${fixture}.ts`;
  copyFileSync(
    path.join(root, "tests/fixtures/quality/antislop", `${filename}.txt`),
    path.join(directory, filename),
  );

  const config = {
    categories: { correctness: "off" },
    jsPlugins: [{ name: "anti-slop", specifier: plugin }],
    rules: { [`anti-slop/${rule}`]: "error" },
  };

  writeFileSync(path.join(directory, "config.json"), JSON.stringify(config));

  const result = spawnSync(
    process.execPath,
    [
      oxlint,
      "-c",
      "config.json",
      "--format",
      "json",
      "--threads",
      "1",
      filename,
    ],
    { cwd: directory, encoding: "utf-8", shell: false, timeout: 60_000 },
  );

  if (result.error) {
    throw result.error;
  }

  return { filename, result };
}

function check(
  directory: string,
  plugin: string,
  fixture: string,
  rule: string,
  lines: number[],
) {
  const { filename, result } = lint(directory, plugin, fixture, rule);
  expect(result.status, result.stderr + result.stdout).toBe(1);
  expect(result.stderr).toBe("");
  const report: unknown = JSON.parse(result.stdout);

  return {
    report,
    expected: {
      diagnostics: lines.map((line) => ({
        filename,
        code: `anti-slop(${rule})`,
        severity: "error",
        labels: [{ span: { line } }],
      })),
    },
  };
}

describe("Ultracite anti-slop alias scopes", () => {
  let directory: string;
  let pristine: string;
  let patched: string;

  beforeAll(() => {
    directory = mkdtempSync(path.join(tmpdir(), "core-antislop-"));
    const pristineRoot = path.join(directory, "upstream");
    const patchedRoot = path.join(directory, "patched");
    pristine = path.join(pristineRoot, pluginPath);
    patched = path.join(patchedRoot, pluginPath);
    mkdirSync(path.dirname(pristine), { recursive: true });
    mkdirSync(path.dirname(patched), { recursive: true });
    copyFileSync(installed, pristine);

    if (hash(pristine) !== pristineHash) {
      applyPatch(pristineRoot, true);
    }

    assert.strictEqual(
      hash(pristine),
      pristineHash,
      "unmodified upstream plugin",
    );
    assert.include(
      readFileSync(pristine, "utf-8"),
      `at commit ${bundleRevision}.`,
    );
    copyFileSync(pristine, patched);
    applyPatch(patchedRoot);
  });

  afterAll(() => {
    if (directory) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each(scopeCases)(
    "$rule respects the declaration scope",
    ({ fixture, rule }) => {
      const upstream = check(directory, pristine, fixture, rule, [6, 8]);
      expect(upstream.report).toMatchObject(upstream.expected);
      const corrected = check(directory, patched, fixture, rule, [8]);
      expect(corrected.report).toMatchObject(corrected.expected);
    },
    testTimeoutMs,
  );

  it.each(crashCases)(
    "$rule no longer overflows the stack on a wrapped alias",
    ({ fixture, rule, lines }) => {
      const { result } = lint(directory, pristine, fixture, rule);
      expect(result.status, result.stderr + result.stdout).toBe(1);
      expect(result.stdout).toContain("Error running JS plugin");
      expect(result.stdout).toContain("Maximum call stack size exceeded");
      // The upstream crash hides the real finding: that is why it cannot be left in place.
      expect(result.stdout).not.toContain(`anti-slop(${rule})`);
      const corrected = check(directory, patched, fixture, rule, lines);
      expect(corrected.report).toMatchObject(corrected.expected);
    },
    testTimeoutMs,
  );

  it("removes both obsolete substitution helpers", () => {
    expect(readFileSync(patched, "utf-8")).not.toMatch(
      /resolvedSubstitutionArgument|isUnappliedReferenceTo/,
    );
  });

  it("is installed by Bun from the exact manifest entry, byte for byte", () => {
    expect(manifest.patchedDependencies).toHaveProperty([cohort], patchPath);
    expect(readFileSync(installed).equals(readFileSync(patched))).toBe(true);
  });
});
