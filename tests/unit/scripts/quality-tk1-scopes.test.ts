import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { ESLint } from "eslint";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";

import policy from "../../../oxlint.config.mts";
import {
  invoke,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const cases = [
  ...["packages/lib/motion.ts", "packages/lib/motion-provider.tsx"].map(
    (file) =>
      [
        file,
        "eslint(no-restricted-imports)",
        'export { fulfilSitePublish } from "@asym/api/cms/publish/fulfil";',
        'export { AnimatePresence } from "motion/react";',
      ] as const,
  ),
  [
    "apps/admin/features/unused.js",
    "eslint(no-unused-vars)",
    "const _unused = 1;\nexport const live = 2;",
    "const _used = 1;\nexport const live = _used;",
  ],
  [
    "apps/admin/features/destructure.ts",
    "eslint(prefer-const)",
    "export function first(pair: [number,number]) { let [left,right] = pair; right += 1; return left + right; }",
    "export function first(pair: [number,number]) { const [left,right] = pair; return left + right + 1; }",
  ],
  [
    "apps/admin/features/expression.ts",
    "eslint(no-unused-expressions)",
    "export function run(enabled: boolean, read: () => void) { enabled && read(); }",
    "export function run(enabled: boolean, read: () => void) { if (enabled) { read(); } }",
  ],
  [
    "apps/admin/features/directive.ts",
    "typescript(ban-ts-comment)",
    "// @ts-ignore The literal violates the numeric contract.\nexport const answer: number = 'one';",
    "// @ts-expect-error The literal violates the numeric contract.\nexport const answer: number = 'one';",
  ],
  [
    "apps/admin/features/handwritten.generated.js",
    "eslint(no-unused-vars)",
    "const _unused = 1;\nexport const live = 2;",
    "const _used = 1;\nexport const live = _used;",
  ],
  ...[
    "tests/integration/api-contract/contract.test.ts",
    "packages/api/tests/oracles/contract.oracle.ts",
    "packages/auth/tests/oracles/contract.oracle.ts",
    "tests/unit/acceptance/issue-2206/probe/contract.probe.ts",
  ].map(
    (file) =>
      [
        file,
        "vitest(no-focused-tests)",
        'import { expect, test } from "vitest";\n\ntest.only("reads", () => { expect(1).toBe(1); });',
        'import { expect, test } from "vitest";\n\ntest("reads", () => { expect(1).toBe(1); });',
      ] as const,
  ),
  [
    "apps/admin/features/account.ts",
    "anti-slop(no-shape-in-symbol-names)",
    "export const accountShape = 1;",
    "export const account = 1;",
  ],
  [
    "apps/donor/features/check.tsx",
    "jsx-a11y(role-has-required-aria-props)",
    'export const Check = () => <div role="checkbox" />;',
    'export const Check = () => <div role="checkbox" aria-checked={true} />;',
  ],
  [
    "apps/donor/features/load.ts",
    "promise(no-callback-in-promise)",
    "export function load(callback: () => void) { return Promise.resolve().then(() => callback()); }",
    "export function load() { return Promise.resolve(1); }",
  ],
  [
    "apps/donor/features/event.ts",
    "typescript(no-deprecated)",
    "export const read = (e: Event) => e.returnValue;",
    "export const read = (e: Event) => e.defaultPrevented;",
  ],
  [
    "apps/donor/features/value.ts",
    "typescript(no-unnecessary-type-assertion)",
    "export const read = (value: string) => value as string;",
    "export const read = (value: string) => value;",
  ],
  [
    "apps/donor/features/segment.ts",
    "unicorn(prefer-string-slice)",
    "export const part = (value: string) => value.substring(1);",
    "export const part = (value: string) => value.slice(1);",
  ],
  [
    "tests/unit/callback.test.ts",
    "vitest(valid-describe-callback)",
    'import { describe, expect, it } from "vitest";\n\ndescribe("suite", () => { it("adds", () => { expect(1 + 1).toBe(2); }); return 1; });',
    'import { describe, expect, it } from "vitest";\n\ndescribe("suite", () => { it("adds", () => { expect(1 + 1).toBe(2); }); });',
  ],
  [
    "tooling/quality/message-argument.mts",
    "typescript(no-unsafe-argument)",
    'const text = (value: string) => value;\nexport const message = text(JSON.parse("1"));',
    'const text = (value: string) => value;\nexport const message = text("ready");',
  ],
  [
    "tooling/quality/message-property.mts",
    "typescript(no-unsafe-member-access)",
    'export const ready = JSON.parse("{}").code === "ready";',
    'export const ready = { code: "ready" }.code === "ready";',
  ],
  [
    "tooling/quality/text-value.mts",
    "anti-slop(no-runtime-typeof)",
    'export const isText = (value: string | number) => typeof value === "string";',
    'export const isText = (value: string | number): value is string => typeof value === "string";',
  ],
] as const;

const directory = mkdtempSync(path.join(tmpdir(), "quality-tk1-"));
const targets = cases.map(([file]) => file);

function lint(mode: "fail" | "clean") {
  for (const [file, , fail, clean] of cases) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    writeFileSync(
      path.join(directory, file),
      `${mode === "fail" ? fail : clean}\n`,
    );
  }
  const result = invoke(
    ["--typed", "--format", "json", ...targets],
    directory,
    path.join(directory, "tooling/quality/lint.mts"),
  );
  expect(result.status).toBe(mode === "fail" ? 1 : 0);
  return z
    .object({
      number_of_files: z.int().nonnegative(),
      diagnostics: z.array(
        z.object({ code: z.string(), filename: z.string() }),
      ),
    })
    .parse(JSON.parse(result.stdout));
}

let fail: ReturnType<typeof lint>;
let clean: ReturnType<typeof lint>;
beforeAll(() => {
  vi.stubEnv("CORE_LINT_AUDIT_PENDING", "0");
  for (const file of [
    "oxlint.config.mts",
    "tooling/quality/lint.mts",
    "scripts/verify/lint-pending.mts",
    "tooling/quality/eslint-parity.json",
    "tooling/quality/pending.json",
    "tests/fixtures/base-ui-compliance/tsconfig.json",
  ]) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    copyFileSync(path.join(root, file), path.join(directory, file));
  }
  symlinkSync(
    path.join(root, "node_modules"),
    path.join(directory, "node_modules"),
    "junction",
  );
  writeFileSync(
    path.join(directory, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        jsx: "preserve",
        types: [],
      },
      files: targets.filter((file) => !file.endsWith(".js")),
    }),
  );
  fail = lint("fail");
  clean = lint("clean");
}, 2 * timeout);
afterAll(() => {
  vi.unstubAllEnvs();
  removeFixture(tmpdir(), directory);
});

test("lints every named file with the pending policy applied", () => {
  expect(fail.number_of_files).toBe(targets.length);
  expect(clean.number_of_files).toBe(targets.length);
});
test.each(cases)("%s reports %s only on the violation", (file, rule) => {
  const inFile = (report: ReturnType<typeof lint>) =>
    report.diagnostics
      .filter(
        (diagnostic) => diagnostic.filename.replaceAll("\\", "/") === file,
      )
      .map((diagnostic) => diagnostic.code);
  expect(inFile(fail)).toContain(rule);
  expect(inFile(clean)).toEqual([]);
});

const incumbents = new Map([
  ["eslint(no-unused-vars)", "@typescript-eslint/no-unused-vars"],
  ["eslint(prefer-const)", "prefer-const"],
  ["eslint(no-unused-expressions)", "@typescript-eslint/no-unused-expressions"],
  ["typescript(ban-ts-comment)", "@typescript-eslint/ban-ts-comment"],
]);

test(
  "matches the incumbent error options on the same Admin sources",
  { timeout },
  async () => {
    const ids = new Set(incumbents.values());
    const eslint = new ESLint({
      cwd: path.join(root, "apps/admin"),
      ruleFilter: ({ ruleId }) => ids.has(ruleId),
      overrideConfig: {
        files: ["**/*.ts"],
        languageOptions: { parserOptions: { projectService: false } },
      },
    });
    for (const [file, rule, violation, cleanSource] of cases) {
      const incumbent = incumbents.get(rule);
      if (!incumbent) continue;
      for (const [source, expected] of [
        [violation, 1],
        [cleanSource, 0],
      ] as const) {
        const [result] = await eslint.lintText(source, {
          filePath: path.join(root, file),
        });
        expect(result?.fatalErrorCount).toBe(0);
        expect(
          result?.messages.filter(
            (message) => message.ruleId === incumbent && message.severity === 2,
          ),
        ).toHaveLength(expected);
      }
    }
  },
);

const unitTests = "tests/unit/**/*.test.{ts,tsx}";
const apiTests = "packages/api/tests/unit/**/*.test.{ts,tsx}";
const workspaceTests = "apps/factory-console/tests/**/*.test.ts";
const oracles = "packages/{api,auth}/tests/oracles/**/*.oracle.ts";
const rootGlobs = [
  unitTests,
  apiTests,
  "packages/auth/**/*.test.ts",
  workspaceTests,
];
const contract = "tests/integration/api-contract/**/*.test.ts";
const locale = "tests/unit/acceptance/issue-2206/probe/*.probe.ts";
const liveConfigs = new Map([
  ["vitest.config.mts", rootGlobs],
  ["tests/integration/api-contract/vitest.config.mts", [contract, unitTests]],
  ["apps/factory-console/vitest.config.ts", [workspaceTests]],
  ["packages/api/vitest.oracle.config.mjs", [oracles]],
  ["packages/auth/vitest.oracle.config.mjs", [oracles]],
  [
    "tests/unit/acceptance/issue-2068/mutation/vitest.mutation.config.mts",
    rootGlobs,
  ],
  [
    "tests/unit/acceptance/issue-2206/probe/vitest.locale.config.mts",
    [...rootGlobs, locale],
  ],
]);

test(
  "enforces focused-test detection at every tracked Vitest suite path",
  { timeout },
  () => {
    const patterns = [...new Set([...liveConfigs.values()].flat())];

    const suites = execFileSync(
      "git",
      ["ls-files", "-z", "--", "*.ts", "*.tsx"],
      {
        cwd: root,
        encoding: "utf-8",
      },
    )
      .split("\0")
      .filter((file) =>
        patterns.some((glob) => path.posix.matchesGlob(file, glob)),
      );

    expect(suites.length).toBeGreaterThan(0);

    for (const file of suites) {
      const target = path.join(directory, file);

      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(
        target,
        'import { test } from "vitest";\n\ntest.only("probe", () => {});\n',
      );
    }

    const result = spawnSync(
      process.execPath,
      [
        path.join(directory, "tooling/quality/lint.mts"),
        "--format",
        "json",
        "apps",
        "packages",
        "tests",
      ],
      {
        cwd: directory,
        encoding: "utf-8",
        maxBuffer: 16 * 1024 * 1024,
        timeout: timeout - 10_000,
      },
    );

    expect(result.status).toBe(1);

    const report = z
      .object({
        diagnostics: z.array(
          z.object({ filename: z.string(), code: z.string() }),
        ),
      })
      .parse(JSON.parse(result.stdout));

    const detected = new Set(
      report.diagnostics
        .filter(({ code }) => code === "vitest(no-focused-tests)")
        .map(({ filename }) => filename.replaceAll("\\", "/")),
    );

    expect(suites.filter((file) => !detected.has(file))).toEqual([]);
  },
);

const archivedConfigs = new Map([
  ...Object.entries({
    d6: ["docs/**", unitTests],
    d7: ["docs/**", unitTests],
    d11: [unitTests],
    d16: ["docs/**"],
    d17: ["docs/**"],
    d19: ["docs/**"],
  }).map(([round, globs]): [string, string[]] => [
    `docs/features/donor-development/grill/${round}-evidence/source-probe/vitest.config.mjs`,
    globs,
  ]),
  [
    "docs/qa/admin-workspaces-hillclimb/review/round13/runtime/react-doctor/round13r2-grid-repro/vitest.repro.config.mts",
    ["docs/**"],
  ],
]);

test("maps every tracked Vitest config to its lint scope", () => {
  const tracked = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--",
      "vitest*.config.*",
      "*/vitest*.config.*",
      "vitest.*.config.*",
      "*/vitest.*.config.*",
    ],
    { cwd: root, encoding: "utf-8" },
  )
    .split("\0")
    .filter(Boolean)
    .sort();
  expect(tracked).toEqual(
    [...liveConfigs.keys(), ...archivedConfigs.keys()].sort(),
  );
});

const vitestScope = policy.overrides?.find(
  (override) => override.rules?.["vitest/no-focused-tests"] === "error",
);
const sourceConfig = z.object({
  default: z.object({
    root: z.string().optional(),
    test: z.object({ include: z.array(z.string()).nonempty() }),
  }),
});

test.each([...liveConfigs])(
  "%s includes only suites covered by its Vitest lint globs",
  async (file, globs) => {
    const config = sourceConfig.parse(
      await import(pathToFileURL(path.join(root, file)).href),
    ).default;
    const from =
      config.root ??
      (file === "apps/factory-console/vitest.config.ts"
        ? path.join(root, "apps/factory-console")
        : root);
    const includes = config.test.include.map((pattern) =>
      path.posix.join(
        path.relative(root, from).split(path.sep).join("/"),
        pattern,
      ),
    );
    const covers = (pattern: string, include: string) => {
      const group = /\{([^}]+)\}/.exec(pattern);
      const expanded = group?.[1]
        ? group[1]
            .split(",")
            .map((alternative) => pattern.replace(group[0], alternative))
        : [pattern];
      return (
        expanded.includes(include) ||
        (pattern === unitTests &&
          include === "tests/unit/api-contract/**/*.test.ts")
      );
    };
    expect(vitestScope?.files).toEqual(expect.arrayContaining(globs));
    for (const include of includes)
      expect(globs.some((glob) => covers(glob, include))).toBe(true);
    for (const glob of globs)
      expect(includes.some((include) => covers(glob, include))).toBe(true);
  },
);

test("keeps the archived Vitest reproducers within their recorded policy scopes", () => {
  for (const scopes of archivedConfigs.values()) {
    for (const glob of scopes)
      expect(
        glob === "docs/**" ? policy.ignorePatterns : vitestScope?.files,
      ).toContain(glob);
  }
});
