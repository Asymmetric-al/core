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

import { afterEach, beforeEach, describe, expect, it, test } from "vitest";
import { isObject, isString } from "../helpers/workflow-values";
import { z } from "zod";

import config, {
  parityPaths,
  parityRules,
  policyRules,
} from "../../../oxlint.config.mts";
import {
  countFindings,
  oneTimeAdditions,
  overlapsParity,
  parsePending,
  pendingProblems,
  readPending,
} from "../../../scripts/verify/lint-pending.mts";
import groups from "../../../tooling/quality/parity-rules.json" with { type: "json" };
import {
  policyFiles,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const rule = "typescript/no-floating-promises";
const entry = { rule, workspace: "apps/admin", task: "RS-admin", count: 1 };

const report = {
  number_of_files: 4,
  diagnostics: [
    {
      code: "typescript(no-floating-promises)",
      filename: "apps\\admin\\page.ts",
    },
    {
      code: "typescript(no-floating-promises)",
      filename: "apps/admin/page.test.ts",
    },
    { code: "anti-slop(no-reflect-get)", filename: "scripts/read.mts" },
    {
      code: "eslint-plugin-react-hooks(exhaustive-deps)",
      filename: "packages/ui/view.tsx",
      url: "https://oxc.rs/docs/guide/usage/linter/rules/react/exhaustive-deps.html",
    },
  ],
};

const active = new Set([rule, "react/exhaustive-deps", "eslint/curly"]);

const parity = new Map([
  ["react/exhaustive-deps", ["apps/admin/**", "packages/ui/**"]],
]);

const counts = () => countFindings(report);

const fixtureCommit = [
  "-c",
  "user.name=fixture",
  "-c",
  "user.email=fixture@example.invalid",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "core.hooksPath=.git/empty-hooks",
  "commit",
];

describe("pending lint policy", () => {
  it("exits 2 with the setup failure when its merge base cannot be resolved", () => {
    const run = spawnSync(
      process.execPath,
      [
        "scripts/verify/lint-pending.mts",
        "--base",
        "pl1-nonexistent-control-20261120",
      ],
      { cwd: root, encoding: "utf-8", shell: false },
    );

    expect(run.status, run.stderr).toBe(2);
    expect(run.stderr).toContain("git rev-parse");
  });

  it("retains active product rules that a test preset disables", () => {
    expect(policyRules.has("eslint/no-empty-function")).toBe(true);
    expect(policyRules.has("eslint/no-await-in-loop")).toBe(false);
  });

  it("excludes exactly the pinned engine's type-aware rules from no-program fixtures", () => {
    const listed = spawnSync(
      process.execPath,
      ["node_modules/oxlint/bin/oxlint", "--rules", "--format", "json"],
      {
        cwd: root,
        encoding: "utf-8",
        shell: false,
        maxBuffer: 64 * 1024 * 1024,
      },
    );

    expect(listed.status, listed.stderr).toBe(0);
    const catalogue: unknown = JSON.parse(listed.stdout);

    if (!Array.isArray(catalogue)) {
      throw new TypeError("Expected native Oxlint rule catalogue");
    }

    const typed = catalogue.flatMap((item: unknown) => {
      if (
        !isObject(item) ||
        !("type_aware" in item) ||
        item.type_aware !== true
      ) {
        return [];
      }

      if (
        !("scope" in item) ||
        !isString(item.scope) ||
        !("value" in item) ||
        !isString(item.value)
      ) {
        throw new Error("Invalid native rule");
      }

      return [`${item.scope}/${item.value}`];
    });

    const fixture = config.overrides?.find((override) =>
      override.files?.includes("tests/fixtures/base-ui-compliance/*.{ts,tsx}"),
    );

    expect(fixture?.rules).toEqual(
      Object.fromEntries(typed.map((name) => [name, "off"])),
    );
  });

  it("classifies a diagnostic by canonical rule, owning workspace and profile", () => {
    expect(counts()).toEqual([
      {
        rule: "anti-slop/no-reflect-get",
        workspace: "scripts",
        scope: "scripts",
        count: 1,
      },
      {
        rule: "react/exhaustive-deps",
        workspace: "packages/ui",
        scope: "product",
        count: 1,
      },
      { rule, workspace: "apps/admin", scope: "product", count: 1 },
      { rule, workspace: "apps/admin", scope: "tests", count: 1 },
    ]);
  });

  it("does not make a snapshot count a ceiling", () => {
    expect(pendingProblems([entry], active, parity, counts(), [entry])).toEqual(
      [],
    );
  });

  it("rejects a clean workspace even if the same rule fires elsewhere", () => {
    expect(
      pendingProblems(
        [{ ...entry, workspace: "apps/donor" }],
        active,
        parity,
        counts(),
      ),
    ).toEqual([expect.stringMatching(/clean.*apps\/donor/i)]);
  });

  it("rejects a rule outside the policy and a mapped incumbent rule", () => {
    expect(
      pendingProblems(
        [
          { ...entry, rule: "eslint/not-a-policy-rule" },
          { ...entry, rule: "react/exhaustive-deps" },
        ],
        active,
        parity,
        counts(),
      ),
    ).toEqual([
      expect.stringMatching(/not in.*policy/i),
      expect.stringMatching(/parity/i),
    ]);
  });

  it("allows removal and narrowing, never addition or widening relative to the base", () => {
    const all = { rule, task: "RS-promises", count: 2 };
    expect(pendingProblems([entry], active, parity, counts(), [all])).toEqual(
      [],
    );
    expect(pendingProblems([], active, parity, counts(), [entry])).toEqual([]);
    expect(pendingProblems([all], active, parity, counts(), [entry])).toEqual([
      expect.stringMatching(/added or widened/i),
    ]);
    expect(pendingProblems([entry], active, parity, counts(), [])).toEqual([
      expect.stringMatching(/added or widened/i),
    ]);
  });

  it("refuses a parity rule only where its entry overlaps the rule's parity paths (C1)", () => {
    const outside = {
      ...entry,
      rule: "react/exhaustive-deps",
      workspace: "tests",
    };

    const row = {
      rule: "react/exhaustive-deps",
      workspace: "tests",
      scope: "tests",
      count: 1,
    };

    const rows = [row];
    expect(pendingProblems([outside], active, parity, rows)).toEqual([]);
    expect(
      pendingProblems(
        [{ ...outside, workspace: "packages/ui" }],
        active,
        parity,
        [row, { ...row, workspace: "packages/ui", scope: "product" }],
      ),
    ).toEqual([expect.stringMatching(/parity paths/i)]);
    const { workspace: _all, ...everywhere } = outside;
    expect(pendingProblems([everywhere], active, parity, rows)).toEqual([
      expect.stringMatching(/parity paths/i),
    ]);
  });

  it.each([
    { workspace: undefined, globs: ["apps/admin/**"], overlaps: true },
    { workspace: "(root)", globs: ["eslint.config.mjs"], overlaps: true },
    { workspace: "(root)", globs: ["**/*.js"], overlaps: true },
    { workspace: "(root)", globs: ["apps/**", "tests/*.ts"], overlaps: false },
    {
      workspace: "apps/admin",
      globs: ["apps/admin/**/*.{cjs,js}"],
      overlaps: true,
    },
    { workspace: "apps/admin", globs: ["apps/**"], overlaps: true },
    { workspace: "apps/admin", globs: ["apps/adm*/x.ts"], overlaps: true },
    {
      workspace: "apps/admin",
      globs: ["apps/admin/next.config.ts"],
      overlaps: true,
    },
    {
      workspace: "apps/admin",
      globs: ["apps/administrator/**"],
      overlaps: false,
    },
    {
      workspace: "tests",
      globs: ["apps/**", "packages/api/**/*.ts"],
      overlaps: false,
    },
    { workspace: "scripts", globs: [], overlaps: false },
  ])(
    "decides that $workspace overlaps $globs: $overlaps",
    ({ workspace, globs, overlaps }) => {
      expect(overlapsParity(workspace, globs)).toBe(overlaps);
    },
  );

  describe("one-time additions (C7)", () => {
    const debt = "eslint/no-unused-vars";
    const debtParity = new Map([[debt, ["apps/admin/**/*.{cjs,js,jsx,mjs}"]]]);
    const policy = new Set([...active, debt]);

    const added = {
      rule: debt,
      workspace: "tests",
      task: "RS-tests",
      count: 5,
    };

    const additions = [added];

    const measured = (count: number) => [
      { rule: debt, workspace: "tests", scope: "tests", count },
    ];

    const check = (
      entries: (typeof added)[] | Omit<typeof added, "workspace">[],
      count = 5,
      baseParity: ReadonlySet<string> = new Set([debt]),
    ) =>
      pendingProblems(
        entries,
        policy,
        debtParity,
        measured(count),
        [],
        baseParity,
        additions,
      );

    it("accepts a listed pair once, within its ceiling, when the base's parity record lists the rule", () => {
      expect(check([added])).toEqual([]);
      expect(check([{ ...added, count: 4 }], 4)).toEqual([]);
    });

    it("rejects a higher count in the entry or in the findings", () => {
      expect(check([{ ...added, count: 6 }], 5)).toEqual([
        expect.stringMatching(/ceiling of 5/i),
      ]);
      expect(check([added], 6)).toEqual([
        expect.stringMatching(/ceiling of 5/i),
      ]);
    });

    it("rejects another pair and a widened scope", () => {
      expect(
        pendingProblems(
          [added, { ...added, workspace: "scripts", task: "RS-scripts" }],
          policy,
          debtParity,
          [
            ...measured(5),
            { rule: debt, workspace: "scripts", scope: "scripts", count: 1 },
          ],
          [],
          new Set([debt]),
          additions,
        ),
      ).toEqual([expect.stringMatching(/added or widened/i)]);
      const { workspace: _tests, ...widened } = added;
      expect(check([widened])).toEqual([
        expect.stringMatching(/parity paths/i),
        expect.stringMatching(/added or widened/i),
        expect.stringMatching(
          /one-time row whose entry is gone: eslint\/no-unused-vars \(tests\) RS-tests/i,
        ),
      ]);
      expect(
        pendingProblems(
          [{ ...added, rule: "eslint/curly" }],
          policy,
          debtParity,
          [
            {
              rule: "eslint/curly",
              workspace: "tests",
              scope: "tests",
              count: 1,
            },
          ],
          [],
          new Set([debt, "eslint/curly"]),
          additions,
        ),
      ).toEqual([
        expect.stringMatching(/added or widened/i),
        expect.stringMatching(
          /one-time row whose entry is gone: eslint\/no-unused-vars \(tests\) RS-tests/i,
        ),
      ]);
    });

    it("rejects a listed pair under another owner (C20)", () => {
      expect(check([{ ...added, task: "RS-scripts" }])).toEqual([
        expect.stringMatching(/added or widened/i),
        expect.stringMatching(
          /one-time row whose entry is gone: eslint\/no-unused-vars \(tests\) RS-tests/i,
        ),
      ]);
    });

    it("rejects a pair again once its row is gone, as it rejects any other addition (C21)", () => {
      expect(
        pendingProblems(
          [added],
          policy,
          debtParity,
          measured(5),
          [],
          new Set([debt]),
          [],
        ),
      ).toEqual([expect.stringMatching(/added or widened/i)]);
    });

    it.each([
      { base: undefined, named: "no merge base" },
      { base: [], named: "a base without the entry" },
      { base: [added], named: "a base that holds the entry" },
    ])("reports a row that has no entry, with $named (C20)", ({ base }) => {
      expect(
        pendingProblems(
          [],
          policy,
          debtParity,
          [],
          base,
          new Set([debt]),
          additions,
        ),
      ).toEqual([
        expect.stringMatching(
          /one-time row whose entry is gone: eslint\/no-unused-vars \(tests\) RS-tests/i,
        ),
      ]);
    });

    it("rejects a listed pair whose rule the base's parity record does not list", () => {
      expect(check([added], 5, new Set())).toEqual([
        expect.stringMatching(/added or widened/i),
      ]);
    });

    const rowOf = ({
      rule: name,
      workspace,
      task,
      count,
    }: (typeof oneTimeAdditions)[number]) =>
      [name, workspace, task, count].join(" ");

    const pairOf = ({
      rule: name,
      workspace,
      task,
    }: (typeof oneTimeAdditions)[number]) => [name, workspace, task].join(" ");

    const ruled = new Set(
      [
        ["eslint/no-unused-vars", "scripts", "RS-scripts", 6],
        ["eslint/no-unused-vars", "tests", "RS-tests", 57],
        ["react/exhaustive-deps", "tests", "RS-tests", 2],
        ["react/globals", "packages/database", "RS-react", 5],
        ["react/globals", "tests", "RS-tests", 4],
        ["react/immutability", "packages/ui", "RS-react", 6],
        ["react/immutability", "tests", "RS-tests", 6],
        ["react/preserve-manual-memoization", "packages/ui", "RS-react", 4],
        ["react/purity", "packages/lib", "RS-react", 2],
        ["react/refs", "packages/missionary", "RS-react", 1],
        ["react/refs", "packages/ui", "RS-react", 8],
        ["react/set-state-in-effect", "packages/auth", "RS-react", 1],
        ["react/set-state-in-effect", "packages/database", "RS-react", 1],
        ["react/set-state-in-effect", "packages/lib", "RS-react", 4],
        ["react/set-state-in-effect", "packages/ui", "RS-react", 7],
        ["react/set-state-in-effect", "tests", "RS-tests", 2],
        ["react/static-components", "packages/database", "RS-react", 1],
        ["react/use-memo", "packages/ui", "RS-react", 1],
        ["typescript/no-explicit-any", "tests", "RS-tests", 185],
      ].map((row) => row.join(" ")),
    );

    const deleted: string[] = [
      "react/globals packages/database RS-react 5",
      "react/static-components packages/database RS-react 1",
      "react/refs packages/ui RS-react 8",
      "react/set-state-in-effect packages/ui RS-react 7",
      "react/refs packages/missionary RS-react 1",
      "react/set-state-in-effect packages/lib RS-react 4",
      "react/purity packages/lib RS-react 2",
      "react/set-state-in-effect packages/auth RS-react 1",
      "react/set-state-in-effect packages/database RS-react 1",
      "react/immutability packages/ui RS-react 6",
      "react/preserve-manual-memoization packages/ui RS-react 4",
      "react/use-memo packages/ui RS-react 1",
      "react/set-state-in-effect tests RS-tests 2",
      "react/immutability tests RS-tests 6",
      "react/exhaustive-deps tests RS-tests 2",
      "react/globals tests RS-tests 4",
      "eslint/no-unused-vars scripts RS-scripts 6",
      "eslint/no-unused-vars tests RS-tests 57",
      "typescript/no-explicit-any tests RS-tests 185",
    ];

    const pinnedWith = (gone: readonly string[]) =>
      new Set([...ruled].filter((row) => !gone.includes(row)));

    const unruled = (
      rows: typeof oneTimeAdditions,
      pinned: ReadonlySet<string>,
    ) => rows.filter((row) => !pinned.has(rowOf(row)));

    const unlisted = (listed: readonly string[], pinned: ReadonlySet<string>) =>
      [...pinned].filter((row) => !listed.includes(row));

    const sample = {
      rule: "react/refs",
      workspace: "packages/ui",
      task: "RS-react",
      count: 8,
    };

    it("lists exactly the ruled rows not listed here as deleted: the 19 pairs the rulings of 11 December 2026 admit, each with its ruled owner and ceiling, and none twice (C22)", () => {
      const parityNames = new Set(groups.flatMap((group) => group.rules));
      const pinned = pinnedWith(deleted);
      expect(ruled.size).toBe(19);
      expect(unruled(oneTimeAdditions, pinned)).toEqual([]);
      expect(unlisted(oneTimeAdditions.map(rowOf), pinned)).toEqual([]);
      expect(new Set(oneTimeAdditions.map(pairOf)).size).toBe(
        oneTimeAdditions.length,
      );
      expect(
        oneTimeAdditions.filter((addition) => !parityNames.has(addition.rule)),
      ).toEqual([]);
    });

    it("would report a row outside the ruled pairs, another owner or a higher ceiling (C22)", () => {
      const outside = [
        { ...sample, workspace: "packages/api" },
        { ...sample, task: "RS-tests" },
        { ...sample, count: 9 },
        { ...sample, rule: "eslint/prefer-const", workspace: "tests" },
      ];

      expect(unruled([sample, ...outside], ruled)).toEqual(outside);
    });

    it("names a ruled row the script no longer lists until that row is listed here as deleted, and from then on names it if the script lists it again, so deleting a row or putting one back means editing the script and this pin", () => {
      const gone = rowOf(sample);
      const rest = [...ruled].filter((row) => row !== gone);
      expect(rest).toHaveLength(18);
      expect(unlisted(rest, pinnedWith([]))).toEqual([gone]);
      expect(unlisted(rest, pinnedWith([gone]))).toEqual([]);
      expect(unruled([sample], pinnedWith([gone]))).toEqual([sample]);
    });

    it("has one row for each pending entry of a parity rule and one such entry for each row, so an unlisted parity-rule entry fails here (C7, C12, C20)", () => {
      const entries = readPending().filter((item) =>
        parityRules.has(item.rule),
      );

      expect(entries.map(pairOf).sort()).toEqual(
        oneTimeAdditions.map(pairOf).sort(),
      );
      expect(
        entries.filter((item) =>
          oneTimeAdditions.some(
            (row) => pairOf(row) === pairOf(item) && item.count > row.count,
          ),
        ),
      ).toEqual([]);
    });

    it("admits no pair whose workspace overlaps its rule's parity paths", () => {
      expect(
        oneTimeAdditions.filter((addition) =>
          overlapsParity(
            addition.workspace,
            parityPaths.get(addition.rule) ?? [],
          ),
        ),
      ).toEqual([]);
      expect(
        oneTimeAdditions.filter(
          (addition) => (parityPaths.get(addition.rule) ?? []).length === 0,
        ),
      ).toEqual([]);
    });
  });

  it.each(
    [
      {},
      [null],
      [{ ...entry, count: 0 }],
      [{ ...entry, count: 0.5 }],
      [{ ...entry, task: "later" }],
      [{ ...entry, scope: "**" }],
      [{ ...entry, workspace: "../apps" }],
      [{ ...entry, workspace: "apps/*" }],
      [entry, entry],
      [entry, { rule, task: "RS-promises", count: 2 }],
    ].map((value) => ({ value })),
  )("rejects malformed or overlapping entries: $value", ({ value }) => {
    expect(() => parsePending(value)).toThrow(
      /Expected an array of pending rules|Invalid pending entry|Malformed pending entry|Overlapping entry/,
    );
  });

  it("does not interpret a failed or unrecognizable audit as a clean workspace", () => {
    expect(() => countFindings({})).toThrow(
      "Expected a nonempty Oxlint JSON audit",
    );
    expect(() =>
      countFindings({ ...report, number_of_files: 0, diagnostics: [] }),
    ).toThrow("Expected a nonempty Oxlint JSON audit");
    expect(() =>
      countFindings({ ...report, diagnostics: [{ filename: "broken.ts" }] }),
    ).toThrow("Unclassified Oxlint diagnostic");
  });
});

test(
  "enforces a parity-only rule on ESLint's paths alone, a preset rule everywhere, and a pending rule off only in its workspace",
  { timeout },
  () => {
    const directory = mkdtempSync(path.join(tmpdir(), "quality-pending-"));

    try {
      for (const file of [...policyFiles, "tooling/quality/lint.mts"]) {
        mkdirSync(path.dirname(path.join(directory, file)), {
          recursive: true,
        });
        copyFileSync(path.join(root, file), path.join(directory, file));
      }

      symlinkSync(
        path.join(root, "node_modules"),
        path.join(directory, "node_modules"),
        "junction",
      );

      for (const app of ["admin", "donor"]) {
        mkdirSync(path.join(directory, "apps", app), { recursive: true });

        for (const ext of ["ts", "js"]) {
          writeFileSync(
            path.join(directory, "apps", app, `sample.${ext}`),
            'var unused = 1;\ndebugger;\nexport const path = require("node:path");\n',
          );
        }
      }

      writeFileSync(path.join(directory, "root.js"), "debugger;\n");
      writeFileSync(
        path.join(directory, "root.ts"),
        'export const path = require("node:path");\n',
      );
      writeFileSync(
        path.join(directory, "tooling/quality/pending.json"),
        JSON.stringify([
          { ...entry, rule: "eslint/no-debugger", workspace: "(root)" },
          { ...entry, rule: "eslint/no-debugger" },
        ]),
      );

      const probe = (raw: boolean) => {
        const result = spawnSync(
          process.execPath,
          [
            "tooling/quality/lint.mts",
            "--format",
            "json",
            "apps",
            "root.js",
            "root.ts",
          ],
          {
            cwd: directory,
            encoding: "utf-8",
            env: { ...process.env, CORE_LINT_AUDIT_PENDING: raw ? "1" : "0" },
            shell: false,
          },
        );

        expect(
          result.status,
          result.stderr || result.stdout.slice(0, 1200),
        ).toBe(1);

        const javascriptReport = z
          .object({
            number_of_files: z.int().nonnegative(),
            diagnostics: z.array(
              z.object({ code: z.string(), filename: z.string() }),
            ),
          })
          .parse(JSON.parse(result.stdout));

        expect(javascriptReport.number_of_files).toBe(6);

        return (code: string) =>
          javascriptReport.diagnostics
            .filter((item) =>
              [`eslint(${code})`, `typescript(${code})`].includes(item.code),
            )
            .map((item) => item.filename.replaceAll("\\", "/"))
            .sort();
      };

      const normal = probe(false);
      expect(
        normal("no-require-imports"),
        "a parity-only rule fires on ESLint's paths alone: every file in the apps, never at the root",
      ).toEqual([
        "apps/admin/sample.js",
        "apps/admin/sample.ts",
        "apps/donor/sample.js",
        "apps/donor/sample.ts",
      ]);

      for (const shared of ["no-var", "no-unused-vars"]) {
        expect(
          normal(shared),
          `${shared} is on in the presets, so it keeps their scope beyond ESLint's TypeScript-only or JavaScript-only paths`,
        ).toEqual([
          "apps/admin/sample.js",
          "apps/admin/sample.ts",
          "apps/donor/sample.js",
          "apps/donor/sample.ts",
        ]);
      }

      expect(normal("no-debugger")).toEqual([
        "apps/donor/sample.js",
        "apps/donor/sample.ts",
      ]);
      expect(probe(true)("no-debugger")).toHaveLength(5);

      const fixtures = path.join(
        directory,
        "tests/fixtures/base-ui-compliance",
      );

      writeFileSync(
        path.join(fixtures, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { strict: true, target: "ES2022", types: [] },
          files: ["admin-shell-main.tsx", "workspace-main.tsx"],
          include: ["admin-shell-main.tsx"],
        }),
      );

      for (const file of ["admin-shell-main.tsx", "workspace-main.tsx"]) {
        writeFileSync(
          path.join(fixtures, file),
          "Promise.resolve(42);\ndebugger;\n",
        );
      }

      const typed = spawnSync(
        process.execPath,
        ["tooling/quality/lint.mts", "--typed", "--format", "json", fixtures],
        { cwd: directory, encoding: "utf-8", shell: false },
      );

      expect(typed.status, typed.stderr || typed.stdout.slice(0, 1200)).toBe(1);
      const typedReport: unknown = JSON.parse(typed.stdout);
      expect(typedReport).toHaveProperty("number_of_files", 2);
      const findings = countFindings(typedReport);
      expect(findings.find((row) => row.rule === rule)?.count).toBe(1);
      expect(
        findings.find((row) => row.rule === "eslint/no-debugger")?.count,
      ).toBe(2);
    } finally {
      removeFixture(tmpdir(), directory);
    }
  },
);

describe("the root config's own refusal of a pending entry (C1)", () => {
  let directory: string;

  const load = (entries: unknown[]) => {
    writeFileSync(
      path.join(directory, "tooling/quality/pending.json"),
      JSON.stringify(entries),
    );

    return spawnSync(
      process.execPath,
      ["--input-type=module", "-e", 'await import("./oxlint.config.mts");'],
      { cwd: directory, encoding: "utf-8", shell: false },
    );
  };

  const everywhere = {
    rule: "react/exhaustive-deps",
    task: "RS-react",
    count: 1,
  };

  const refusal =
    "Refusing to disable non-policy rule or parity rule on its parity paths:";

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), "quality-refusal-"));

    for (const file of policyFiles) {
      mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
      copyFileSync(path.join(root, file), path.join(directory, file));
    }

    symlinkSync(
      path.join(root, "node_modules"),
      path.join(directory, "node_modules"),
      "junction",
    );
  });
  afterEach(() => removeFixture(tmpdir(), directory));

  it.each([
    {
      named: "a parity rule in a package ESLint covers",
      pending: { ...everywhere, workspace: "packages/ui" },
    },
    { named: "a parity rule in every workspace", pending: everywhere },
    {
      named: "a rule outside the policy",
      pending: {
        ...everywhere,
        rule: "eslint/no-await-in-loop",
        workspace: "tests",
      },
    },
  ])("refuses to load with an entry for $named", ({ pending }) => {
    expect(policyRules.has("eslint/no-await-in-loop")).toBe(false);
    const result = load([pending]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`${refusal} ${pending.rule}`);
  });

  it("loads with the same parity rule pending in root tests, outside ESLint's paths, and with no entry at all", () => {
    expect(load([{ ...everywhere, workspace: "tests" }])).toMatchObject({
      status: 0,
      stderr: "",
    });
    expect(load([])).toMatchObject({ status: 0, stderr: "" });
  });
});

describe("lint count records", () => {
  let directory: string;

  const recordPath =
    "openspec/changes/adopt-ultracite-quality-toolchain/lint-counts.json";

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: directory });

  const commitInputs = () => {
    git(
      "add",
      "--",
      ".gitignore",
      "oxlint.config.mts",
      "scripts",
      "tests",
      "tooling",
    );
    git(...fixtureCommit, "-qm", "fixture inputs");
  };

  const successfulAudit = () => {
    writeFileSync(
      path.join(directory, "tooling/quality/lint.mts"),
      "console.log(JSON.stringify({number_of_files:1,diagnostics:[]}));",
    );
    commitInputs();
  };

  const command = (flag: string, ...nodeArgs: string[]) =>
    spawnSync(
      process.execPath,
      [...nodeArgs, "scripts/verify/lint-pending.mts", flag],
      {
        cwd: directory,
        encoding: "utf-8",
      },
    );

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), "quality-counts-"));

    for (const file of policyFiles) {
      mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
      copyFileSync(path.join(root, file), path.join(directory, file));
    }

    symlinkSync(
      path.join(root, "node_modules"),
      path.join(directory, "node_modules"),
      "junction",
    );
    git("init", "--quiet");
    mkdirSync(path.join(directory, ".git/empty-hooks"));
    writeFileSync(path.join(directory, ".gitignore"), "node_modules\n");
  });
  afterEach(() => removeFixture(tmpdir(), directory));

  it.each(["eslint-parity", "parity-rules"])(
    "admits a one-time entry only when the %s record at the merge base lists its rule, whatever the record says at HEAD, in the working tree or at the base branch's tip (C7, C12)",
    { timeout },
    (format) => {
      const parityFile = `tooling/quality/${format}.json`;
      const pendingFile = "tooling/quality/pending.json";
      const script = path.join(directory, "scripts/verify/lint-pending.mts");

      const emptyList =
        "export const oneTimeAdditions: readonly Pending[] = [];";

      const additions: typeof oneTimeAdditions = [
        {
          rule: "eslint/no-unused-vars",
          workspace: "tests",
          task: "RS-tests",
          count: 57,
        },
        {
          rule: "typescript/no-explicit-any",
          workspace: "tests",
          task: "RS-tests",
          count: 185,
        },
      ];

      const source = readFileSync(script, "utf-8");

      expect(source).toContain(emptyList);
      writeFileSync(
        script,
        source.replace(
          emptyList,
          `export const oneTimeAdditions: readonly Pending[] = ${JSON.stringify(additions)};`,
        ),
      );

      const unlisted = additions.at(0)?.rule;

      const commit = (
        message: string,
        parityRecord: string,
        pending: readonly unknown[],
      ) => {
        writeFileSync(path.join(directory, parityFile), parityRecord);
        writeFileSync(
          path.join(directory, pendingFile),
          JSON.stringify(pending),
        );
        git("add", "--", parityFile, pendingFile);
        git(...fixtureCommit, "--quiet", `--message=${message}`);
      };

      const legacyRecord = {
        rules: groups.flatMap((group) =>
          group.rules.map((name) => ({
            mapping: { kind: "oxlint", name },
            scopes: { all: group.files },
          })),
        ),
      };

      const full =
        format === "eslint-parity"
          ? JSON.stringify(legacyRecord)
          : readFileSync(path.join(root, parityFile), "utf-8");

      const reduced = groups.map((group) => ({
        ...group,
        rules: group.rules.filter((name) => name !== unlisted),
      }));

      expect(reduced).not.toEqual(groups);

      const rules = legacyRecord.rules.filter(
        (item) => item.mapping.name !== unlisted,
      );

      expect(rules.length).toBeLessThan(legacyRecord.rules.length);
      commit(
        "the merge base, whose parity record lacks one rule",
        JSON.stringify(
          format === "eslint-parity" ? { ...legacyRecord, rules } : reduced,
        ),
        [],
      );
      git("branch", "base");
      git("checkout", "--quiet", "-b", "change");
      commit("a change with the full record and the entries", full, [
        ...additions,
      ]);
      git("checkout", "--quiet", "base");
      commit("the base branch moves on and lists every rule", full, []);
      git("checkout", "--quiet", "change");

      const rows = additions.map((row) => ({
        ...row,
        workspace: row.workspace ?? "",
      }));

      const diagnostics = rows.map((row) => {
        const [plugin = "", name = ""] = row.rule.split("/");

        return {
          code: `${plugin}(${name})`,
          filename: `${row.workspace}/sample.ts`,
        };
      });

      writeFileSync(
        path.join(directory, "tooling/quality/lint.mts"),
        `process.stdout.write(${JSON.stringify(JSON.stringify({ number_of_files: diagnostics.length, diagnostics }))});process.exitCode=1;`,
      );

      const verify = () =>
        spawnSync(
          process.execPath,
          ["scripts/verify/lint-pending.mts", "--base", "base"],
          { cwd: directory, encoding: "utf-8" },
        );

      const refused = verify();
      expect(refused.stderr.trim().split("\n")).toEqual(
        rows.flatMap((row) =>
          row.rule === unlisted
            ? [`Pending entry added or widened: ${row.rule} (${row.workspace})`]
            : [],
        ),
      );
      expect(refused.status).toBe(1);
      git("checkout", "--quiet", "-b", "later", "base");
      commit("a change made from the base that lists every rule", full, [
        ...additions,
      ]);
      const admitted = verify();
      expect(admitted).toMatchObject({ status: 0, stderr: "" });
      expect(admitted.stdout).toContain(
        `${additions.length} pending scopes verified`,
      );
    },
  );

  it("treats a missing count record as setup failure", () => {
    successfulAudit();
    const result = command("--check");
    expect(result.stderr).toContain("lint-counts.json");
    expect(result.status).toBe(2);
  });

  it.each(["--write", "--counts"])(
    "refuses %s with staged and unstaged tracked inputs",
    (flag) => {
      successfulAudit();
      const file = path.join(directory, "oxlint.config.mts");
      writeFileSync(file, `${readFileSync(file, "utf-8")}\n`);
      git("add", "--", "oxlint.config.mts");
      const staged = command(flag);
      expect(staged.status).toBe(2);
      expect(staged.stderr).toContain("oxlint.config.mts");
      commitInputs();
      writeFileSync(file, `${readFileSync(file, "utf-8")}\n`);
      const unstaged = command(flag);
      expect(unstaged.status).toBe(2);
      expect(unstaged.stderr).toContain("oxlint.config.mts");
    },
  );

  it.each(["--counts", "--write"])(
    "refuses %s with an untracked source file",
    (flag) => {
      successfulAudit();

      const probe = "apps/admin/review-probe.ts";

      mkdirSync(path.dirname(path.join(directory, probe)), { recursive: true });
      writeFileSync(path.join(directory, probe), "debugger;\n");

      const target = path.join(directory, recordPath);

      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, "previous record");

      const result = command(flag);

      expect(result.status).toBe(2);
      expect(result.stderr).toContain(probe);
      expect(readFileSync(target, "utf-8")).toBe("previous record");
    },
  );

  it("allows the count record itself to differ from HEAD", () => {
    successfulAudit();
    const target = path.join(directory, recordPath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "old record");
    execFileSync("git", ["add", "--", recordPath], { cwd: directory });
    expect(command("--write").status).toBe(0);
    expect(command("--counts").status).toBe(0);
    expect(command("--check").status).toBe(0);
  });

  it("preserves the previous record when writing fails after a partial write", () => {
    successfulAudit();
    const target = path.join(directory, recordPath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "previous record");
    const fault = path.join(directory, "tooling/fail-record-write.cjs");
    writeFileSync(
      fault,
      [
        'const fs = require("node:fs");',
        "const original = fs.writeFileSync;",
        "fs.writeFileSync = function(file, data, options) {",
        '  if (!String(file).includes("lint-counts.json")) return original(file, data, options);',
        "  original(file, data.slice(0, 5), options);",
        '  throw new Error("fixture partial record write");',
        "};",
        'require("node:module").syncBuiltinESMExports();',
      ].join("\n"),
    );
    commitInputs();
    const result = command("--write", "--require", fault);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("fixture partial record write");
    expect(readFileSync(target, "utf-8")).toBe("previous record");
  });

  it("counts a typed lint audit larger than 64 MiB", { timeout }, () => {
    writeFileSync(
      path.join(directory, "tooling/quality/lint.mts"),
      [
        'const diagnostic = { code: "eslint(no-debugger)", filename: "apps/admin/sample.ts", message: "x".repeat(300) };',
        "const diagnostics = Array.from({ length: 250_000 }, () => diagnostic);",
        "process.stdout.write(JSON.stringify({ number_of_files: 1, diagnostics }));",
        "process.exitCode = 1;",
      ].join("\n"),
    );
    commitInputs();
    const result = command("--counts");
    expect(result).toMatchObject({ status: 0 });
    const parsed: unknown = JSON.parse(result.stdout);
    expect(parsed).toHaveProperty("counts", [
      {
        rule: "eslint/no-debugger",
        workspace: "apps/admin",
        scope: "product",
        count: 250_000,
      },
    ]);
  });

  it(
    "checks normalized rows, reports drift and preserves the record if the audit fails",
    { timeout },
    () => {
      const target = path.join(
        directory,
        "openspec/changes/adopt-ultracite-quality-toolchain/lint-counts.json",
      );

      const audit = path.join(directory, "tooling/quality/lint.mts");

      const diagnostics = [
        { code: "eslint(no-debugger)", filename: "apps/admin/sample.ts" },
        { code: "eslint(no-var)", filename: "scripts/sample.ts" },
      ];

      writeFileSync(
        audit,
        `process.stdout.write(${JSON.stringify(JSON.stringify({ number_of_files: 2, diagnostics }))});process.exitCode=1;`,
      );
      commitInputs();
      expect(command("--write").status).toBe(0);

      const current = z
        .object({
          revision: z.string(),
          counts: z.array(
            z.object({
              rule: z.string(),
              workspace: z.string(),
              scope: z.string(),
              count: z.int(),
            }),
          ),
        })
        .parse(JSON.parse(readFileSync(target, "utf-8")));

      writeFileSync(
        target,
        JSON.stringify({
          ...current,
          revision: "earlier",
          counts: [current.counts[1], current.counts[0]],
        }),
      );
      expect(command("--check").status).toBe(0);
      const stale = JSON.stringify({ ...current, counts: [current.counts[0]] });
      writeFileSync(target, stale);
      const drift = command("--check");
      expect(drift.status).toBe(1);
      expect(drift.stderr).toContain("eslint/no-var");
      expect(readFileSync(target, "utf-8")).toBe(stale);
      writeFileSync(audit, "process.exitCode = 2;");
      expect(command("--check").status).toBe(2);
      expect(command("--write").status).toBe(2);
      expect(readFileSync(target, "utf-8")).toBe(stale);
    },
  );
});
