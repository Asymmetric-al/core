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
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import config, { policyRules } from "../../../oxlint.config.mts";
import {
  countFindings,
  parsePending,
  pendingProblems,
} from "../../../scripts/verify/lint-pending.mts";
import {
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
const parity = new Set(["react/exhaustive-deps"]);
const counts = () => countFindings(report);

describe("pending lint policy", () => {
  it("exits 2 with the setup failure when its merge base cannot be resolved", () => {
    const run = spawnSync(
      process.execPath,
      [
        "scripts/verify/lint-pending.mts",
        "--base",
        "pl1-nonexistent-control-20261120",
      ],
      { cwd: root, encoding: "utf8", shell: false },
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
        encoding: "utf8",
        shell: false,
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    expect(listed.status, listed.stderr).toBe(0);
    const catalogue: unknown = JSON.parse(listed.stdout);
    if (!Array.isArray(catalogue))
      throw new Error("Expected native Oxlint rule catalogue");
    const typed = catalogue.flatMap((item: unknown) => {
      if (
        !item ||
        typeof item !== "object" ||
        !("type_aware" in item) ||
        item.type_aware !== true
      )
        return [];
      if (
        !("scope" in item) ||
        typeof item.scope !== "string" ||
        !("value" in item) ||
        typeof item.value !== "string"
      )
        throw new Error("Invalid native rule");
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
    expect(() => parsePending(value)).toThrow();
  });

  it("does not interpret a failed or unrecognizable audit as a clean workspace", () => {
    expect(() => countFindings({})).toThrow();
    expect(() =>
      countFindings({ ...report, number_of_files: 0, diagnostics: [] }),
    ).toThrow();
    expect(() =>
      countFindings({ ...report, diagnostics: [{ filename: "broken.ts" }] }),
    ).toThrow();
  });
});

it(
  "enforces literal parity and turns off a pending rule only in its workspace",
  { timeout },
  () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-pending-"));
    try {
      for (const file of [
        "oxlint.config.mts",
        "scripts/verify/lint-pending.mts",
        "tooling/quality/lint.mts",
        "tooling/quality/eslint-parity.json",
        "tests/fixtures/base-ui-compliance/tsconfig.json",
      ]) {
        mkdirSync(dirname(join(directory, file)), { recursive: true });
        copyFileSync(join(root, file), join(directory, file));
      }
      symlinkSync(
        join(root, "node_modules"),
        join(directory, "node_modules"),
        "junction",
      );
      for (const app of ["admin", "donor"]) {
        mkdirSync(join(directory, "apps", app), { recursive: true });
        for (const ext of ["ts", "js"])
          writeFileSync(
            join(directory, "apps", app, `sample.${ext}`),
            "var unused = 1;\ndebugger;\n",
          );
      }
      writeFileSync(join(directory, "root.js"), "debugger;\n");
      writeFileSync(
        join(directory, "tooling/quality/pending.json"),
        JSON.stringify([
          { ...entry, rule: "eslint/no-debugger", workspace: "(root)" },
          { ...entry, rule: "eslint/no-debugger" },
        ]),
      );
      const probe = (raw: boolean) => {
        const result = spawnSync(
          process.execPath,
          ["tooling/quality/lint.mts", "--format", "json", "apps", "root.js"],
          {
            cwd: directory,
            encoding: "utf8",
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
        expect(javascriptReport.number_of_files).toBe(5);
        return (code: string) =>
          javascriptReport.diagnostics
            .filter((item) => item.code === `eslint(${code})`)
            .map((item) => item.filename.replaceAll("\\", "/"))
            .sort();
      };
      const normal = probe(false);
      expect(normal("no-var")).toEqual([
        "apps/admin/sample.ts",
        "apps/donor/sample.ts",
      ]);
      expect(normal("no-unused-vars")).toEqual([
        "apps/admin/sample.js",
        "apps/donor/sample.js",
      ]);
      expect(normal("no-debugger")).toEqual([
        "apps/donor/sample.js",
        "apps/donor/sample.ts",
      ]);
      expect(probe(true)("no-debugger")).toHaveLength(5);
      const fixtures = join(directory, "tests/fixtures/base-ui-compliance");
      writeFileSync(
        join(fixtures, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { strict: true, target: "ES2022", types: [] },
          files: ["admin-shell-main.tsx", "workspace-main.tsx"],
          include: ["admin-shell-main.tsx"],
        }),
      );
      for (const file of ["admin-shell-main.tsx", "workspace-main.tsx"])
        writeFileSync(
          join(fixtures, file),
          "Promise.resolve(42);\ndebugger;\n",
        );
      const typed = spawnSync(
        process.execPath,
        ["tooling/quality/lint.mts", "--typed", "--format", "json", fixtures],
        { cwd: directory, encoding: "utf8", shell: false },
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
    git(
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=.git/empty-hooks",
      "commit",
      "-qm",
      "fixture inputs",
    );
  };

  const successfulAudit = () => {
    writeFileSync(
      join(directory, "tooling/quality/lint.mts"),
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
    directory = mkdtempSync(join(tmpdir(), "quality-counts-"));
    for (const file of [
      "oxlint.config.mts",
      "scripts/verify/lint-pending.mts",
      "tooling/quality/eslint-parity.json",
      "tests/fixtures/base-ui-compliance/tsconfig.json",
    ]) {
      mkdirSync(dirname(join(directory, file)), { recursive: true });
      copyFileSync(join(root, file), join(directory, file));
    }
    symlinkSync(
      join(root, "node_modules"),
      join(directory, "node_modules"),
      "junction",
    );
    git("init", "--quiet");
    mkdirSync(join(directory, ".git/empty-hooks"));
    writeFileSync(join(directory, ".gitignore"), "node_modules\n");
  });
  afterEach(() => removeFixture(tmpdir(), directory));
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
      const file = join(directory, "oxlint.config.mts");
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

      mkdirSync(dirname(join(directory, probe)), { recursive: true });
      writeFileSync(join(directory, probe), "debugger;\n");

      const target = join(directory, recordPath);

      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, "previous record");

      const result = command(flag);

      expect(result.status).toBe(2);
      expect(result.stderr).toContain(probe);
      expect(readFileSync(target, "utf-8")).toBe("previous record");
    },
  );

  it("allows the count record itself to differ from HEAD", () => {
    successfulAudit();
    const target = join(directory, recordPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, "old record");
    execFileSync("git", ["add", "--", recordPath], { cwd: directory });
    expect(command("--write").status).toBe(0);
    expect(command("--counts").status).toBe(0);
    expect(command("--check").status).toBe(0);
  });

  it("preserves the previous record when writing fails after a partial write", () => {
    successfulAudit();
    const target = join(directory, recordPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, "previous record");
    const fault = join(directory, "tooling/fail-record-write.cjs");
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
      join(directory, "tooling/quality/lint.mts"),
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
      const target = join(
        directory,
        "openspec/changes/adopt-ultracite-quality-toolchain/lint-counts.json",
      );
      const audit = join(directory, "tooling/quality/lint.mts");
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
