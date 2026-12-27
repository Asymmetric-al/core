import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { cpus, tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  checkPathCase,
  threadSettings,
} from "../../../tooling/quality/lint.mts";
import {
  bin,
  invoke,
  launcherFiles,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

let repo: string;
let script: string;
const run = (...args: string[]) => invoke(args, repo, script);

const config = (source: string) =>
  writeFileSync(path.join(repo, "oxlint.config.mts"), source);

const sample = (source: string) =>
  writeFileSync(path.join(repo, "sample.js"), source);

const git = (args: string[], input?: string) =>
  execFileSync("git", args, { cwd: repo, encoding: "utf-8", input });

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), "quality-launcher-"));
  git(["init", "--quiet"]);
  writeFileSync(path.join(repo, ".gitignore"), "node_modules/\n");
  script = path.join(repo, "tooling/quality/lint.mts");

  for (const file of launcherFiles) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    copyFileSync(path.join(root, file), path.join(repo, file));
  }

  const modules = path.join(repo, "node_modules");
  mkdirSync(path.join(modules, ".bin"), { recursive: true });
  symlinkSync(
    path.join(root, "node_modules/oxlint"),
    path.join(modules, "oxlint"),
    "junction",
  );

  if (process.platform === "win32") {
    for (const file of ["oxlint.exe", "oxlint.bunx"]) {
      copyFileSync(
        path.join(root, "node_modules/.bin", file),
        path.join(modules, ".bin", file),
      );
    }
  } else {
    symlinkSync(
      path.join(modules, "oxlint/bin/oxlint"),
      path.join(modules, ".bin/oxlint"),
    );
  }

  config(
    'export default { ignorePatterns: ["node_modules/**"], rules: { "no-debugger": "error" } };',
  );
  sample("export const value = 1;\n");
});

afterEach(() => {
  vi.unstubAllEnvs();
  removeFixture(tmpdir(), repo);
});

const fakeFinding = {
  message: "Debugger statement",
  code: "eslint(no-debugger)",
  severity: "error",
  filename: "sample.js",
  labels: [{ span: { offset: 0, length: 1, line: 1, column: 1 } }],
};

const jsonReport = (diagnostics: object[]) =>
  JSON.stringify({
    number_of_files: 1,
    number_of_rules: 1,
    threads_count: 1,
    start_time: 0.1,
    diagnostics,
  });

function fakeOxlint(status: number, output: string) {
  const module = path.join(repo, "node_modules/oxlint");
  renameSync(module, path.join(repo, "node_modules/real-oxlint"));
  mkdirSync(path.join(module, "bin"), { recursive: true });
  const child = path.join(module, "bin/oxlint");
  writeFileSync(
    child,
    `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(output)});process.exitCode = ${status};\n`,
  );
  chmodSync(child, 0o755);
}

test.each([
  ["truncated JSON", 0, '{"diagnostics":'],
  ["missing report fields", 0, '{"diagnostics":[]}'],
  ["findings on success", 0, jsonReport([fakeFinding])],
  ["empty findings on failure", 1, jsonReport([])],
  [
    "an unidentified failure among findings",
    1,
    jsonReport([
      fakeFinding,
      { message: "Worker stopped", severity: "error", labels: [] },
    ]),
  ],
])("fails closed on %s", { timeout }, (_name, status, output) => {
  fakeOxlint(status, output);
  expect(run("--format", "json", "sample.js").status).toBe(2);
});

test.each(["default", "json"])(
  "explains the zero-file report for an ignored directory in %s mode",
  { timeout },
  (format) => {
    const args = format === "json" ? ["--format", "json"] : [];

    const result = run(...args, "node_modules");

    expect(result.status).toBe(0);
    expect(result.stderr).toContain("Oxlint skipped: node_modules");
    expect(result.stdout).toContain(
      format === "json" ? "number_of_files" : "0 files",
    );
  },
);

test.each(["default", "json"])(
  "fails a root run that matches no file in %s mode",
  { timeout },
  (format) => {
    config(
      'export default { ignorePatterns: ["**/*"], rules: { "no-debugger": "error" } };',
    );

    const result = run(...(format === "json" ? ["--format", "json"] : []));

    expect(result.status, result.output).toBe(2);
    expect(result.stderr).toContain("The root lint run matched no file");
  },
);

test.each([
  ["default", "."],
  ["json", "."],
  ["default", "./"],
  ["json", "./"],
])(
  "fails a %s run that names the root as %s and matches no file",
  { timeout },
  (format, name) => {
    config(
      'export default { ignorePatterns: ["**/*"], rules: { "no-debugger": "error" } };',
    );

    const result = run(
      ...(format === "json" ? ["--format", "json"] : []),
      name,
    );

    expect(result.status, result.output).toBe(2);
    expect(result.stderr).toContain("The root lint run matched no file");
  },
);

test(
  "fails a run that names the root by its absolute path and matches no file",
  {
    timeout,
  },
  () => {
    config(
      'export default { ignorePatterns: ["**/*"], rules: { "no-debugger": "error" } };',
    );

    const result = run(repo);

    expect(result.status, result.output).toBe(2);
    expect(result.stderr).toContain("The root lint run matched no file");
  },
);

test.each([
  ["default", [], "Finished in 1ms on 0 files using 1 thread.\n"],
  [
    "json",
    ["--format", "json"],
    JSON.stringify({
      number_of_files: 0,
      number_of_rules: null,
      threads_count: 1,
      start_time: 0.1,
      diagnostics: [],
    }),
  ],
])(
  "fails a root run when Oxlint reports zero files and exits 0 in %s mode",
  { timeout },
  (_format, args, output) => {
    fakeOxlint(0, output);

    const result = run(...args);

    expect(result.status, result.output).toBe(2);
    expect(result.stderr).toContain("The root lint run matched no file");
  },
);

test("rejects a text footer without a rule count for a nonempty scope", () => {
  fakeOxlint(0, cleanSummary.replace(" with 1 rule", ""));
  expect(run("sample.js").status).toBe(2);
});

test.each([
  [1, null, []],
  [0, undefined, []],
  [0, null, [fakeFinding]],
] as const)(
  "rejects inconsistent zero-file metadata (%s files, %s rules, %j)",
  (files, rules, diagnostics) => {
    fakeOxlint(
      diagnostics.length ? 1 : 0,
      JSON.stringify({
        number_of_files: files,
        number_of_rules: rules,
        threads_count: 1,
        start_time: 0.1,
        diagnostics,
      }),
    );
    expect(run("--format", "json", "sample.js").status).toBe(2);
  },
);

const cleanSummary =
  "Found 0 warnings and 0 errors.\nFinished in 1ms on 1 file with 1 rule using 1 thread.\n";

test("a clean fix preview needs no second lint pass", () => {
  fakeOxlint(0, jsonReport([]));
  const result = run("--fix", "sample.js");
  expect(result.status, result.output).toBe(0);
  expect(result.stdout).toContain("1 file");
});

test("refuses fixes when a protected assertion cannot be matched to a target", () => {
  fakeOxlint(
    1,
    jsonReport([
      {
        ...fakeFinding,
        filename: "elsewhere.test.ts",
        code: "vitest(prefer-expect-resolves)",
      },
    ]),
  );

  const result = run("--fix", "--format", "json", "sample.js");
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("elsewhere.test.ts");
});

test("rejects a rule diagnostic without a source label", () => {
  fakeOxlint(1, jsonReport([{ ...fakeFinding, labels: [] }]));
  expect(run("--format", "json", "sample.js").status).toBe(2);
});

test("rejects an operational line alongside clean text output", () => {
  fakeOxlint(0, `Error: worker restarted\n${cleanSummary}`);
  expect(run("sample.js").status).toBe(2);
});

test("rejects a text finding count without its diagnostic block", () => {
  fakeOxlint(1, cleanSummary.replace("0 errors", "1 error"));
  expect(run("sample.js").status).toBe(2);
});

const continuedDiagnostic = [
  "  x typescript(no-deprecated): This option is deprecated.",
  "  | Use the newer option.",
  "   ,-[sample.js:1:1]",
  " 1 | oldOption",
  "   : ^^^^^^^^^",
  "   `----",
].join("\n");

test.each([
  ["a continued diagnostic message", "", 1],
  [
    "an unexpected line after the source frame",
    "\n        Error: worker restarted",
    2,
  ],
])("classifies %s", (_name, extra, expected) => {
  fakeOxlint(
    1,
    [
      continuedDiagnostic,
      extra,
      cleanSummary.replace("0 errors", "1 error"),
    ].join("\n"),
  );
  expect(run("sample.js").status).toBe(expected);
});

test.each([
  ["a collapsed source span", "... : |   ", 1],
  ["an operational line in a collapsed span", "... : | worker failed", 2],
])("classifies %s", (_name, gap, expected) => {
  const source = [
    "  x anti-slop(no-module-mocking): Replace module mocking.",
    "    ,-[sample.js:8:1]",
    "  8 | ,-> vi.mock('client', () => ({",
    gap,
    " 23 | `-> }));",
    "    `----",
  ].join("\n");

  fakeOxlint(1, `${source}\n\n${cleanSummary.replace("0 errors", "1 error")}`);
  expect(run("sample.js").status).toBe(expected);
});

const elidedFile = [
  "  ! File is too long to fit on the screen",
  "  help: sample.js seems like a minified file",
].join("\n");

test.each([
  ["an elided file with its hidden findings", 1, elidedFile, "2 errors", 1],
  [
    "an elided file beside a shown finding",
    1,
    `${continuedDiagnostic}\n\n${elidedFile}`,
    "2 errors",
    1,
  ],
  [
    "an elided file in the Unicode theme",
    1,
    elidedFile.replace("!", "⚠"),
    "2 errors",
    1,
  ],
  ["an elided file whose summary hides nothing", 0, elidedFile, "0 errors", 2],
  [
    "an elided file beside a finding when the summary hides nothing",
    1,
    `${continuedDiagnostic}\n\n${elidedFile}`,
    "1 error",
    2,
  ],
  [
    "a placeholder without its minified-file note",
    1,
    "  ! File is too long to fit on the screen",
    "1 error",
    2,
  ],
  [
    "a placeholder followed by another note",
    1,
    `${elidedFile}\n  help: Remove the debugger statement`,
    "1 error",
    2,
  ],
])("classifies %s", (_name, status, body, count, expected) => {
  fakeOxlint(
    status,
    [body, "", cleanSummary.replace("0 errors", count)].join("\n"),
  );
  expect(run("sample.js").status).toBe(expected);
});

test.each([
  ["outside CI", undefined],
  ["in CI", "true"],
])(
  "counts the findings Oxlint hides in a file with a very long line (%s)",
  { timeout },
  (_name, ci) => {
    vi.stubEnv("CI", ci);
    sample(`debugger;\nexport const value = "${"a".repeat(1600)}";\n`);
    writeFileSync(path.join(repo, "other.js"), "debugger;\n");
    const result = run("sample.js", "other.js");
    expect(result).toMatchObject({ status: 1 });
    expect(result.output).toContain("File is too long to fit on the screen");
    expect(result.output).toContain("eslint(no-debugger)");
  },
);

test.each(["default", "json"])(
  "keeps a source parser error alongside a rule finding (%s)",
  { timeout },
  (format) => {
    sample("export const = 1;");
    writeFileSync(path.join(repo, "other.js"), "debugger;");

    const result = run(
      ...(format === "json" ? ["--format", "json"] : []),
      "sample.js",
      "other.js",
    );

    expect(result.status).toBe(1);
    expect(result.output).toMatch(/Unexpected token/i);
    expect(result.output).toContain("eslint(no-debugger)");
  },
);

test("returns 0 for a clean file", { timeout }, () => {
  const result = run("--format", "json", "sample.js");
  expect(result.status, result.output).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    diagnostics: [],
    number_of_files: 1,
  });
});

test(
  "defaults to its own repository even when started outside",
  { timeout },
  () => {
    sample("debugger;\n");
    const result = invoke(["--format", "json"], tmpdir(), script);
    expect(result.status, result.output).toBe(1);

    const report = z
      .looseObject({ diagnostics: z.array(z.json()) })
      .parse(JSON.parse(result.stdout));

    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({
        filename: "sample.js",
        code: "eslint(no-debugger)",
      }),
    );
  },
);

test("applies a safe fix only when --fix is requested", { timeout }, () => {
  config('export default { rules: { "object-shorthand": "error" } };');
  const original = "export function test(value) { return { value: value }; }\n";
  sample(original);
  expect(run("sample.js").status).toBe(1);
  expect(readFileSync(path.join(repo, "sample.js"), "utf-8")).toBe(original);
  const result = run("--fix", "sample.js");
  expect(result.status, result.output).toBe(0);
  expect(readFileSync(path.join(repo, "sample.js"), "utf-8")).toBe(
    original.replace("value: value", "value"),
  );
});

test(
  "keeps constructible functions when object-shorthand requests a method",
  { timeout },
  () => {
    config('export default { rules: { "object-shorthand": "error" } };');

    const source =
      "export const api = { worker: function () { this.ready = true; } };\n";

    sample(source);
    const result = run("--fix", "sample.js");
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain("object-shorthand");
    expect(readFileSync(path.join(repo, "sample.js"), "utf-8")).toBe(source);
  },
);

test.each(["warn", "error"])(
  "returns 1 for a %s finding",
  { timeout },
  (level) => {
    config(`export default { rules: { "no-debugger": "${level}" } };`);
    sample("debugger;\n");
    const result = run("sample.js");
    expect(result.status, result.output).toBe(1);
    expect(result.stdout).toContain("no-debugger");
  },
);

test.for(["default", "json"])(
  "returns 2 for a failed fix write (%s)",
  { timeout },
  (format, { skip }) => {
    const file = path.join(repo, "sample.js");
    config('export default { rules: { "object-shorthand": "error" } };');
    sample("export function test(value) { return { value: value }; }\n");
    chmodSync(file, 0o444);

    try {
      let writable = true;

      try {
        closeSync(openSync(file, "r+"));
      } catch (error) {
        if (!(
          error instanceof Error &&
          "code" in error &&
          ["EACCES", "EPERM"].includes(String(error.code))
        )) {
          throw error;
        }

        writable = false;
      }

      if (writable) {
        skip("This user can still open a read-only file for writing");
      }

      const result = run(
        "--fix",
        ...(format === "json" ? ["--format", "json"] : []),
        "sample.js",
      );

      expect(result.output).toContain("Failed to write file");
      expect(result.status, result.output).toBe(2);
    } finally {
      chmodSync(file, 0o644);
    }
  },
);

test(
  "does not classify a quoted plugin error in a source snippet as a crash",
  { timeout },
  () => {
    sample("debugger; // Error running JS plugin\n");
    const result = run("sample.js");
    expect(result.stdout).toContain("Error running JS plugin");
    expect(result.status, result.output).toBe(1);
  },
);

test.each([
  { args: [], ci: false },
  { args: ["--format", "json"], ci: false },
  { args: [], ci: true },
])(
  "returns 2 for a throwing JS plugin ($args, GitHub Actions: $ci)",
  { timeout },
  ({ args, ci }) => {
    // Under GitHub Actions Oxlint defaults to its `github` reporter; the launcher must still classify the crash.
    if (ci) {
      vi.stubEnv("GITHUB_ACTIONS", "true");
    }

    copyFileSync(
      path.join(root, "tests/fixtures/quality/throwing-plugin.mjs"),
      path.join(repo, "throw.mjs"),
    );
    config(
      'export default { jsPlugins: ["./throw.mjs"], rules: { "fault/crash": "error" } };',
    );
    const result = run(...args, "sample.js");
    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain("Error running JS plugin");
    expect(result.output).toContain("fixture-plugin-crash");
  },
);

test("returns 2 with the config loader's error", { timeout }, () => {
  config('throw new Error("fixture config failure");');
  const result = run("sample.js");
  expect(result.status, result.output).toBe(2);
  expect(result.output).toContain("fixture config failure");
});

test("classifies a JSON report larger than 64 MiB", { timeout }, () => {
  const statements = "debugger;\n".repeat(10_000);

  for (let index = 0; index < 24; index += 1) {
    writeFileSync(path.join(repo, `large-${index}.js`), statements);
  }

  const report = path.join(repo, "report.json");
  const output = openSync(report, "w");

  try {
    const result = spawnSync(process.execPath, [script, "--format", "json"], {
      cwd: repo,
      encoding: "utf-8",
      env: { ...process.env, CORE_LINT_PARALLEL: "1" },
      shell: false,
      stdio: ["ignore", output, "pipe"],
      timeout: timeout - 10_000,
    });

    expect(result).toMatchObject({ status: 1 });
  } finally {
    closeSync(output);
  }

  expect(statSync(report).size).toBeGreaterThan(64 * 1024 * 1024);
  const parsed: unknown = JSON.parse(readFileSync(report, "utf-8"));
  expect(parsed).toHaveProperty("diagnostics.length", 240_000);
});

test("returns 2 when Oxlint cannot start", { timeout }, () => {
  unlinkSync(path.join(repo, "node_modules/.bin", bin("oxlint")));
  const result = run("sample.js");
  expect(result.status, result.output).toBe(2);
  expect(result.output).toMatch(/oxlint/i);
});

test(
  "returns 2 when the selected typed backend is missing",
  { timeout },
  () => {
    const result = invoke(
      ["--typed", "sample.js"],
      repo,
      script,
      path.join(repo, "missing-backend"),
    );

    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain("missing-backend");
  },
);

test("refuses implicit root suppressions", { timeout }, () => {
  writeFileSync(path.join(repo, "oxlint-suppressions.json"), "{}");
  const result = run("sample.js");
  expect(result.status, result.output).toBe(2);
  expect(result.stderr).toContain("oxlint-suppressions.json");
});

test.each([
  "--fix-suggestions",
  "--fix-dangerously",
  "--suppress-all",
  "--prune-suppressions",
  "-c",
  "-cother.json",
  "--config",
  "--config=other.json",
])("refuses %s with usage on one line", { timeout }, (flag) => {
  const result = run(flag, "sample.js");
  expect(result.status, result.output).toBe(2);
  expect(result.stderr.trim()).toMatch(
    /^.*node tooling\/quality\/lint\.mts.*$/,
  );
});

test("refuses a path outside the repository", { timeout }, () => {
  const result = run("..");
  expect(result.status, result.output).toBe(2);
  expect(result.stderr).toMatch(/outside/i);
});

test(
  "refuses paths through a directory link outside the repository",
  { timeout },
  () => {
    symlinkSync(tmpdir(), path.join(repo, "external"), "junction");
    const result = run("--fix", "external/would-create.js");
    expect(result.status, result.output).toBe(2);
    expect(result.stderr).toMatch(/outside/i);
  },
);

test.each([
  { tracked: false, paths: ["parent"] },
  { tracked: true, paths: ["."] },
  { tracked: false, paths: [] },
])(
  "refuses an external directory link before starting a fix ($tracked, $paths)",
  { timeout },
  ({ tracked, paths }) => {
    const outside = mkdtempSync(path.join(tmpdir(), "quality-link-target-"));

    try {
      mkdirSync(path.join(repo, "parent"));
      symlinkSync(outside, path.join(repo, "parent/external"), "junction");

      if (tracked) {
        const blob = git(["hash-object", "-w", "--stdin"], outside).trim();
        git([
          "update-index",
          "--add",
          "--cacheinfo",
          `120000,${blob},parent/external`,
        ]);
      }

      unlinkSync(path.join(repo, "node_modules/.bin", bin("oxlint")));
      const result = run("--fix", ...paths);
      expect(result.status, result.output).toBe(2);
      expect(result.stderr).toMatch(/outside.*parent[/\\]external/i);
    } finally {
      removeFixture(tmpdir(), outside);
    }
  },
);

test(
  "refuses an external file link before starting a fix",
  { timeout },
  (context) => {
    const outside = mkdtempSync(path.join(tmpdir(), "quality-link-target-"));

    try {
      writeFileSync(
        path.join(outside, "external.js"),
        "export const value = { value: value };\n",
      );
      mkdirSync(path.join(repo, "selected"));

      try {
        symlinkSync(
          path.join(outside, "external.js"),
          path.join(repo, "selected/external.js"),
          "file",
        );
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          String(error.code) === "EPERM"
        ) {
          context.skip("This user cannot create file symlinks");
        }

        throw error;
      }

      unlinkSync(path.join(repo, "node_modules/.bin", bin("oxlint")));
      const result = run("--fix", "selected");
      expect(result.status, result.output).toBe(2);
      expect(result.stderr).toMatch(/outside.*selected[/\\]external\.js/i);
    } finally {
      removeFixture(tmpdir(), outside);
    }
  },
);

test.for(["default", "json"])(
  "returns 2 when Oxlint cannot read a file (%s)",
  { timeout },
  (format, context) => {
    const file = path.join(repo, "sample.js");
    config('export default { rules: { "no-debugger": "error" } };');
    sample("debugger;\n");
    chmodSync(file, 0o000);

    try {
      let readable = true;

      try {
        closeSync(openSync(file, "r"));
      } catch (error) {
        if (!(
          error instanceof Error &&
          "code" in error &&
          ["EACCES", "EPERM"].includes(String(error.code))
        )) {
          throw error;
        }

        readable = false;
      }

      if (readable) {
        context.skip("This user can still read a file without permissions");
      }

      const result = run(
        ...(format === "json" ? ["--format", "json"] : []),
        "sample.js",
      );

      expect(result.output).toContain("Failed to open file");
      expect(result.status, result.output).toBe(2);
    } finally {
      chmodSync(file, 0o644);
    }
  },
);

test(
  "refuses a tracked file replaced by an external link",
  { timeout },
  (context) => {
    const outside = mkdtempSync(path.join(tmpdir(), "quality-link-target-"));

    try {
      writeFileSync(
        path.join(outside, "external.js"),
        "export const value = { value: value };\n",
      );
      mkdirSync(path.join(repo, "selected"));
      writeFileSync(
        path.join(repo, "selected/tracked.js"),
        "export const kept = 1;\n",
      );
      git(["add", "selected/tracked.js"]);
      unlinkSync(path.join(repo, "selected/tracked.js"));

      try {
        symlinkSync(
          path.join(outside, "external.js"),
          path.join(repo, "selected/tracked.js"),
          "file",
        );
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          String(error.code) === "EPERM"
        ) {
          context.skip("This user cannot create file symlinks");
        }

        throw error;
      }

      unlinkSync(path.join(repo, "node_modules/.bin", bin("oxlint")));
      const result = run("--fix", "selected");
      expect(result.status, result.output).toBe(2);
      expect(result.stderr).toMatch(/outside.*selected[/\\]tracked\.js/i);
    } finally {
      removeFixture(tmpdir(), outside);
    }
  },
);

test("refuses to fix through a supplied link path", { timeout }, () => {
  const outside = mkdtempSync(path.join(tmpdir(), "quality-link-target-"));

  try {
    writeFileSync(path.join(repo, ".gitignore"), "node_modules/\nhidden/\n");
    mkdirSync(path.join(repo, "hidden"));
    symlinkSync(outside, path.join(repo, "hidden/external"), "junction");
    symlinkSync(
      path.join(repo, "hidden"),
      path.join(repo, "selected"),
      "junction",
    );
    unlinkSync(path.join(repo, "node_modules/.bin", bin("oxlint")));
    const result = run("--fix", "selected");
    expect(result.status, result.output).toBe(2);
    expect(result.stderr).toMatch(/through a link.*selected/i);
  } finally {
    removeFixture(tmpdir(), outside);
  }
});

test(
  "fixes a selected directory without rejecting ignored or out-of-scope links",
  { timeout },
  () => {
    const outside = mkdtempSync(path.join(tmpdir(), "quality-link-target-"));

    try {
      mkdirSync(path.join(repo, "selected"));
      writeFileSync(
        path.join(repo, ".gitignore"),
        "node_modules/\nselected/ignored/\n",
      );
      mkdirSync(path.join(repo, "selected/ignored"));
      symlinkSync(
        outside,
        path.join(repo, "selected/ignored/link"),
        "junction",
      );
      symlinkSync(outside, path.join(repo, "unselected"), "junction");
      config('export default { rules: { "object-shorthand": "error" } };');
      const file = path.join(repo, "selected/example.js");

      const original =
        "export function test(value) { return { value: value }; }\n";

      writeFileSync(file, original);
      const result = run("--fix", "selected");
      expect(result.status, result.output).toBe(0);
      expect(readFileSync(file, "utf-8")).toBe(
        original.replace("value: value", "value"),
      );
    } finally {
      removeFixture(tmpdir(), outside);
    }
  },
);

test(
  "uses one worker for small file lists but keeps the directory budget",
  { timeout },
  () => {
    mkdirSync(path.join(repo, "nested"));
    writeFileSync(path.join(repo, "nested/other.js"), "debugger;\n");
    const files = run("--format", "json", "sample.js", "nested/other.js");
    expect(files.status, files.output).toBe(1);
    expect(JSON.parse(files.stdout)).toMatchObject({
      number_of_files: 2,
      threads_count: 1,
      diagnostics: [{ code: "eslint(no-debugger)" }],
    });

    const mixed = run("--format", "json", "sample.js", "nested");
    expect(mixed.status, mixed.output).toBe(1);
    expect(JSON.parse(mixed.stdout)).toMatchObject({
      number_of_files: 2,
      threads_count: Math.max(1, Math.floor(cpus().length / 4)),
      diagnostics: [{ code: "eslint(no-debugger)" }],
    });
  },
);

test(
  "uses the same bounded thread count for Oxlint and Rayon",
  { timeout },
  () => {
    expect(threadSettings(11, "1")).toEqual({
      argument: "--threads=2",
      rayon: "2",
    });
    expect(threadSettings(3, "1")).toEqual({
      argument: "--threads=1",
      rayon: "1",
    });
    expect(threadSettings(11, undefined)).toEqual({
      argument: "--threads=11",
      rayon: "11",
    });
  },
);

test("requires exact spelling at every segment even when directory lookups ignore case", () => {
  const entries = new Map([
    ["", ["Apps"]],
    ["apps", ["Admin"]],
    ["apps/admin", ["Screen.tsx"]],
  ]);

  const lookup = (dir: string) => entries.get(dir.toLowerCase()) ?? [];
  expect(() => checkPathCase("Apps/Admin/Screen.tsx", lookup)).not.toThrow();

  for (const name of [
    "apps/Admin/Screen.tsx",
    "Apps/ADMIN/Screen.tsx",
    "Apps/Admin/screen.tsx",
  ]) {
    expect(() => checkPathCase(name, lookup)).toThrow(/case/u);
  }
});

test(
  "wrong-case paths cannot bypass scoped rules for files or directories",
  { timeout },
  () => {
    mkdirSync(path.join(repo, "App"));
    writeFileSync(path.join(repo, "App", "Page.js"), "debugger;");
    config(
      'export default {categories:{correctness:"off"},overrides:[{files:["App/**/*.js"],rules:{"no-debugger":"error"}}]};',
    );

    for (const file of ["App/Page.js", "App"]) {
      const exact = run(file);
      expect(exact.status).toBe(1);
      expect(exact.stdout).toContain("no-debugger");
    }

    for (const name of ["app/Page.js", "App/page.js", "app"]) {
      const wrong = run(name);
      expect(wrong).toMatchObject({ status: 2, stdout: "" });
      expect(wrong.stderr).toContain(name);
    }
  },
);

test(
  "ignores nested configs and fails on an explicit path that matches no file",
  { timeout },
  () => {
    const nested = path.join(repo, "nested");
    mkdirSync(nested);
    writeFileSync(
      path.join(nested, ".oxlintrc.json"),
      '{"rules":{"no-debugger":"off"}}',
    );
    writeFileSync(path.join(nested, "sample.js"), "debugger;\n");
    const result = invoke(["sample.js"], nested, script);
    expect(result.status, result.output).toBe(1);
    expect(result.stdout).toContain("no-debugger");

    for (const args of [["unmatched.js"], ["sample.js", "missing/dir"]]) {
      const unmatched = run(...args);
      expect(unmatched).toMatchObject({ status: 2, stdout: "" });
      expect(unmatched.stderr).toContain(args.at(-1));
    }
  },
);

test(
  "names every explicit target the config ignores, including in mixed JSON selections",
  { timeout },
  () => {
    config(
      'export default { ignorePatterns: ["node_modules/**", "ignored/**"], rules: { "no-debugger": "error" } };',
    );
    mkdirSync(path.join(repo, "ignored"));
    writeFileSync(path.join(repo, "ignored/sample.js"), "debugger;\n");

    sample("export const good = true;\n");

    for (const target of ["ignored", "ignored/sample.js"]) {
      const result = run("--format", "json", target);
      expect(result).toMatchObject({ status: 0 });
      expect(result.stderr).toContain(`Oxlint skipped: ${target}`);

      const mixed = run("--format", "json", target, "sample.js");

      expect(mixed.status).toBe(0);
      expect(JSON.parse(mixed.stdout)).toMatchObject({ number_of_files: 1 });
      expect(mixed.stderr.trim()).toBe(`Oxlint skipped: ${target}`);
    }
  },
);

test.each([
  { args: ["--format", "xml", "sample.js"], named: "Refused --format xml." },
  {
    args: ["--format", "default", "sample.js"],
    named: "Refused --format default.",
  },
  {
    args: ["--format", "sample.js"],
    named: "Refused --format sample.js.",
  },
  {
    args: ["sample.js", "--format"],
    named: "Refused --format without a value.",
  },
])(
  "refuses an unknown or missing --format value: $args",
  { timeout },
  ({ args, named }) => {
    sample("debugger;\n");
    const result = run(...args);
    expect(result).toMatchObject({ status: 2, stdout: "" });
    expect(result.stderr).toContain(named);
  },
);
