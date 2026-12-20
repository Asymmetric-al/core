import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";

import {
  bin,
  invoke,
  launcher,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";
import { toolFailure } from "../../../tooling/quality/lint.mts";

const realBackend = path.join(root, "node_modules/.bin", bin("tsrs-lint"));
const rule = "typescript(no-floating-promises)";
const lintReport = z.looseObject({ diagnostics: z.array(z.unknown()) });

const rootManifest = z.object({
  devDependencies: z.object({ tsrs: z.string() }),
});

let directory: string;
let source: string;
let recorder: string;
let record: string;

beforeAll(() => {
  directory = mkdtempSync(path.join(root, ".tmp-quality-tsrs-"));
  source = path.join(directory, "promise.ts");
  writeFileSync(
    source,
    "export const readValue = (): Promise<number> => Promise.resolve(42);\n\nreadValue();\n",
  );
  writeFileSync(
    path.join(directory, "plain.js"),
    '/* eslint-disable no-debugger */\ndebugger;\nPromise.resolve(42);\nReflect.get({}, "field");\n',
  );
  writeFileSync(
    path.join(directory, "casts.ts"),
    'export const narrowed = (value: string | undefined): string => value as string;\nexport const parsed = JSON.parse("1") as number;\n',
  );
  writeFileSync(
    path.join(directory, "voids.ts"),
    [
      "export function discard(effect: () => void): void {",
      "  void effect();",
      "}",
      "",
      "export function keep(value: number): number {",
      "  void value;",
      "  return value;",
      "}",
      "",
      "export function start(task: () => Promise<number>): void {",
      "  void task();",
      "}",
      "",
    ].join("\n"),
  );

  const directive =
    "// oxlint-disable-next-line typescript/no-floating-promises -- AL-2728 The fixture shows a typed promise diagnostic.";

  for (const [file, line] of [
    ["used.ts", "readValue();"],
    ["unused.ts", "export const answer = 42;"],
  ] as const) {
    writeFileSync(
      path.join(directory, file),
      `export const readValue = (): Promise<number> => Promise.resolve(42);\n\n${directive}\n${line}\n`,
    );
  }

  writeFileSync(
    path.join(directory, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "ES2022",
        types: [],
        allowJs: true,
        checkJs: true,
      },
      files: [
        "promise.ts",
        "plain.js",
        "casts.ts",
        "voids.ts",
        "used.ts",
        "unused.ts",
      ],
    }),
  );
  record = path.join(directory, "backend-calls.jsonl");
  writeFileSync(record, "");

  const recordingScript = path.join(
    root,
    "tests/fixtures/quality/record-backend.cjs",
  );

  let target = path.join(directory, "record-backend.cjs");
  recorder = target;

  if (process.platform === "win32") {
    const modules = path.join(directory, "node_modules");
    target = path.join(modules, "tsrs/bin/tsrs-lint");
    recorder = path.join(modules, ".bin/tsrs-lint.exe");
    mkdirSync(path.dirname(target), { recursive: true });
    mkdirSync(path.dirname(recorder), { recursive: true });
    copyFileSync(realBackend, recorder);
    copyFileSync(
      path.join(path.dirname(realBackend), "tsrs-lint.bunx"),
      path.join(path.dirname(recorder), "tsrs-lint.bunx"),
    );
  }

  copyFileSync(recordingScript, target);
  chmodSync(target, 0o755);
  writeFileSync(
    path.join(path.dirname(target), "settings.json"),
    JSON.stringify({ backend: realBackend, record }),
  );
});

afterAll(() => removeFixture(root, directory));

const locations = [
  { name: "repository root", cwd: root },
  { name: "workspace", cwd: path.join(root, "apps/factory-console") },
  { name: "outside repository", cwd: tmpdir() },
];

test(
  "checks unused directives only with typed rules active",
  { timeout },
  () => {
    const used = path.join(directory, "used.ts");
    const unused = path.join(directory, "unused.ts");

    const fast = invoke([used, unused]);
    expect(fast.status, fast.output).toBe(0);

    const active = invoke(["--typed", used]);
    expect(active.status, active.output).toBe(0);

    const stale = invoke(["--typed", unused]);
    expect(stale.status, stale.output).toBe(1);
    expect(stale.stdout).toContain("Unused oxlint-disable directive");

    const mixed = invoke(["--typed", "--format", "json", used, unused, source]);
    expect(mixed.status, mixed.output).toBe(1);

    const { diagnostics } = lintReport.parse(JSON.parse(mixed.stdout));
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics).toContainEqual(expect.objectContaining({ code: rule }));

    const directive = diagnostics
      .map((item) =>
        z
          .looseObject({ filename: z.string(), message: z.string() })
          .parse(item),
      )
      .find((item) => path.basename(item.filename) === "unused.ts");

    expect(directive).toMatchObject({
      severity: "error",
      labels: [{ span: { line: 3 } }],
    });
    expect(directive?.message).toContain("Unused oxlint-disable directive");
  },
);

test.each(locations)(
  "reports the typed finding from $name",
  { timeout },
  ({ cwd }) => {
    const result = invoke(
      [
        "--typed",
        "--format",
        "json",
        cwd === tmpdir() ? source : path.relative(cwd, source),
      ],
      cwd,
    );

    expect(result.status, result.output).toBe(1);
    expect(
      lintReport.parse(JSON.parse(result.stdout)).diagnostics,
    ).toContainEqual(expect.objectContaining({ code: rule }));
  },
);

test.each(locations)(
  "records the real backend invocation from $name",
  { timeout },
  ({ cwd }) => {
    const previous = readFileSync(record, "utf-8").length;

    const result = invoke(
      ["--typed", "--format", "json", source],
      cwd,
      launcher,
      recorder,
    );

    expect(result.status, result.output).toBe(1);
    expect(
      lintReport.parse(JSON.parse(result.stdout)).diagnostics,
    ).toContainEqual(expect.objectContaining({ code: rule }));

    const calls = readFileSync(record, "utf-8")
      .slice(previous)
      .trim()
      .split("\n");

    const invocation = z.strictObject({
      args: z.array(z.string()),
      fast: z.string(),
    });

    const recorded = calls.map((line) => invocation.parse(JSON.parse(line)));

    expect(
      recorded.some(
        ({ args, fast }) => fast === "0" && args.includes("headless"),
      ),
    ).toBe(true);
  },
);

test(
  "reports a narrowing cast and a cast from any without asking for a comment",
  { timeout },
  () => {
    const result = invoke([
      "--typed",
      "--format",
      "json",
      path.join(directory, "casts.ts"),
    ]);

    expect(result).toMatchObject({ status: 1 });
    const parsed: unknown = JSON.parse(result.stdout);

    const cast = (line: number) => ({
      code: "typescript(no-unsafe-type-assertion)",
      labels: [{ span: { line } }],
    });

    expect(parsed).toMatchObject({ diagnostics: [cast(1), cast(2)] });
  },
);

test(
  "reports a void of a call that returns nothing and a void of a value, but not a void of a promise",
  { timeout },
  () => {
    const meaninglessVoid = "typescript(no-meaningless-void-operator)";

    const result = invoke([
      "--typed",
      "--format",
      "json",
      path.join(directory, "voids.ts"),
    ]);

    expect(result).toMatchObject({ status: 1 });
    const parsed: unknown = JSON.parse(result.stdout);

    const report = z
      .object({
        diagnostics: z.array(
          z.object({
            code: z.string().optional(),
            labels: z.array(z.object({ span: z.object({ line: z.number() }) })),
          }),
        ),
      })
      .parse(parsed);

    const lines = report.diagnostics
      .filter(({ code }) => code === meaninglessVoid)
      .map(({ labels }) => labels.map(({ span }) => span.line));

    expect(lines).toHaveLength(2);
    expect(lines).toContainEqual([2]);
    expect(lines).toContainEqual([6]);
  },
);

test("does not report the typed rule without --typed", { timeout }, () => {
  const result = invoke(["--format", "json", source]);
  expect(result.status, result.output).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ number_of_files: 1 });
  expect(result.stdout).not.toContain(rule);
});

test(
  "treats a rejected tsconfig as a tool failure even alongside a finding",
  { timeout },
  () => {
    const invalid = path.join(directory, "invalid");
    mkdirSync(invalid);
    writeFileSync(
      path.join(invalid, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { allowJs: true, types: [] },
        files: ["issue.ts", "other.js"],
      }),
    );
    writeFileSync(path.join(invalid, "other.js"), "export const value = 1;\n");
    const issue = path.join(invalid, "issue.ts");
    writeFileSync(issue, "debugger;\n");
    const result = invoke(["--typed", "--format", "json", issue]);
    expect(result.output).toContain("typescript(tsconfig-error)");
    expect(result.output).toContain("eslint(no-debugger)");
    expect(result.status, result.output).toBe(2);
  },
);

test(
  "keeps JS rules and the bundled plugin active without TS rules or ESLint suppressions",
  { timeout },
  () => {
    const result = invoke([
      "--typed",
      "--format",
      "json",
      path.join(directory, "plain.js"),
    ]);

    expect(result.status, result.output).toBe(1);
    expect(lintReport.parse(JSON.parse(result.stdout)).diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "eslint(no-debugger)" }),
        expect.objectContaining({ code: "anti-slop(no-reflect-get)" }),
      ]),
    );
    expect(result.stdout).not.toContain(rule);
  },
);

test("reports an absent selected backend as tool failure", { timeout }, () => {
  const result = invoke(
    ["--typed", source],
    root,
    launcher,
    path.join(directory, "absent-tsrs-lint"),
  );

  expect(result.status, result.output).toBe(2);
  expect(result.output).toContain("absent-tsrs-lint");
});

test(
  "preserves a started backend's failure instead of counting a finding",
  { timeout },
  () => {
    const result = invoke(
      ["--typed", source],
      root,
      launcher,
      process.execPath,
    );

    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain("Error running type-aware linter");
    expect(result.output).not.toContain("Oxlint failed");
  },
);

test.each([
  { name: "text", format: [] },
  { name: "JSON", format: ["--format", "json"] },
])(
  "fails a run whose backend fails beside untyped findings ($name)",
  { timeout },
  ({ format }) => {
    const result = invoke(
      ["--typed", ...format, path.join(directory, "plain.js"), source],
      root,
      launcher,
      process.execPath,
    );

    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain("Error running type-aware linter");
    expect(result.output).not.toContain("Oxlint failed");
  },
);

const backendFailures = [
  'Error running type-aware linter: "exit status: signal: 9 (SIGKILL)"',
  "Failed to find type-aware linter executable: OXLINT_TSGOLINT_PATH points to '/missing/tsrs-lint' which does not exist",
  "Failed to find type-aware linter executable: OXLINT_TSGOLINT_PATH points to directory '/tmp' but no 'tsrs-lint' or 'tsgolint' binary found inside",
  "Failed to initialize type-aware linting: no tsconfig.json found",
  "Failed to spawn type-aware linter from path `/missing/tsrs-lint`: No such file or directory (os error 2)",
  "Failed to write to type-aware linter stdin: Broken pipe (os error 32)",
  "Failed to read from type-aware linter stdout: unexpected end of file",
  "Failed to parse type-aware linter diagnostic payload: expected value at line 1 column 1",
  "Failed to parse type-aware linter error payload: expected value at line 1 column 1",
  "Failed to parse type-aware linter timing payload: expected value at line 1 column 1",
  "Failed to open tsgolint stdin",
  "Failed to open tsgolint stdout",
  "Failed to wait for tsgolint process",
  "Failed to join stdout processing thread",
  "Failed to find tsgolint executable. Go profiling requires the `oxlint-tsgolint` package.",
];

test.each(
  backendFailures.flatMap((message) => [
    { line: message, form: "bare" },
    { line: `  x ${message}`, form: "as a diagnostic" },
  ]),
)(
  "matches the backend failure Oxlint prints as a tool failure ($form): $line",
  ({ line }) => {
    expect(toolFailure.test(`${line}\n`)).toBe(true);
  },
);

const findingReport = (line: string) =>
  [
    "  x eslint(no-debugger): `debugger` statement is not allowed",
    "   ,-[plain.js:1:1]",
    line,
    "   : ^^^^^^^^^",
    "   `----",
  ].join("\n");

test("matches a backend failure printed beside a finding as a tool failure", () => {
  const output = [
    findingReport(" 1 | debugger;"),
    'Error running type-aware linter: "exit status: exit status: 1"',
    "Found 0 warnings and 1 error.",
  ].join("\n");

  expect(toolFailure.test(output)).toBe(true);
});

test("does not match a backend message quoted in a source snippet", () => {
  const output = [
    findingReport(
      ' 1 | debugger; const quoted = "Error running type-aware linter";',
    ),
    "Found 0 warnings and 1 error.",
  ].join("\n");

  expect(toolFailure.test(output)).toBe(false);
});

test("runs the pinned TSRS version", { timeout }, () => {
  const pinned = rootManifest.parse(
    JSON.parse(readFileSync(path.join(root, "package.json"), "utf-8")),
  ).devDependencies.tsrs;

  const result = spawnSync(
    path.join(root, "node_modules/.bin", bin("tsrs")),
    ["--version"],
    { encoding: "utf-8", shell: false, timeout: timeout - 10_000 },
  );

  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain(`(tsrs ${pinned}, microsoft/TypeScript@`);
});

test("has no alternate type-aware backend installed", { timeout }, () => {
  for (const name of ["oxlint-tsgolint", "@oxlint-tsgolint"]) {
    expect(existsSync(path.join(root, "node_modules", name))).toBe(false);
  }
});
