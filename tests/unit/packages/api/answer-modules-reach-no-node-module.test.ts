import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../../..");
const APPS = join(ROOT, "apps");
const PACKAGES = join(ROOT, "packages");
const ANSWER_MODULE = /(?:^|[/-])answers?$/;
const SOURCE = /\.(?:ts|tsx)$/;
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".next",
  ".turbo",
  "dist",
  "out",
  "coverage",
]);
const NODE_MODULES = new Set(
  builtinModules.flatMap((name) => [name, `node:${name}`]),
);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    if (SKIPPED_DIRECTORIES.has(entry)) return [];
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return SOURCE.test(entry) ? [path] : [];
  });
}

const NOT_A_LITERAL = "a specifier that is not a literal";

function runtimeSpecifiers(file: string): string[] {
  return specifiersIn(file, readFileSync(file, "utf8"));
}

function specifiersIn(file: string, text: string): string[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    false,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const specifiers: string[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (statement.importClause?.isTypeOnly) continue;
      specifiers.push((statement.moduleSpecifier as ts.StringLiteral).text);
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      !statement.isTypeOnly
    ) {
      specifiers.push((statement.moduleSpecifier as ts.StringLiteral).text);
    }
  }
  return specifiers;
}

const workspacePackages = new Map(
  readdirSync(PACKAGES)
    .map((entry) => join(PACKAGES, entry))
    .filter((directory) => existsSync(join(directory, "package.json")))
    .map((directory) => {
      const manifest = JSON.parse(
        readFileSync(join(directory, "package.json"), "utf8"),
      ) as { name: string; exports?: Record<string, unknown> };
      return [manifest.name, { directory, exports: manifest.exports ?? {} }];
    }),
);

function exportTarget(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const conditions = value as Record<string, unknown>;
    for (const key of ["import", "default", "types"]) {
      const target = exportTarget(conditions[key]);
      if (target) return target;
    }
  }
  return null;
}

function resolveWorkspace(specifier: string): string | null {
  const [scope, name, ...rest] = specifier.split("/");
  const workspace = workspacePackages.get(`${scope}/${name}`);
  if (!workspace) return null;
  const subpath = rest.length ? `./${rest.join("/")}` : ".";
  const exact = exportTarget(workspace.exports[subpath]);
  if (exact) return join(workspace.directory, exact);
  for (const [pattern, value] of Object.entries(workspace.exports)) {
    if (!pattern.endsWith("/*")) continue;
    const prefix = pattern.slice(0, -1);
    const target = exportTarget(value);
    if (subpath.startsWith(prefix) && target) {
      return join(
        workspace.directory,
        target.replace("*", subpath.slice(prefix.length)),
      );
    }
  }
  return null;
}

function resolveFile(base: string): string | null {
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
    base.replace(/\.js$/, ".ts"),
  ];
  return (
    candidates.find(
      (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
    ) ?? null
  );
}

type Step =
  | { kind: "file"; path: string }
  | { kind: "leaf" }
  | { kind: "forbidden" }
  | { kind: "unresolved" };

function step(from: string, specifier: string): Step {
  if (NODE_MODULES.has(specifier) || specifier === "server-only") {
    return { kind: "forbidden" };
  }
  if (specifier.startsWith(".")) {
    const path = resolveFile(resolve(dirname(from), specifier));
    return path ? { kind: "file", path } : { kind: "unresolved" };
  }
  if (specifier.startsWith("@asym/")) {
    const target = resolveWorkspace(specifier);
    const path = target ? resolveFile(target) : null;
    return path ? { kind: "file", path } : { kind: "unresolved" };
  }
  return { kind: "leaf" };
}

function forbiddenReaches(entry: string): string[] {
  const reaches: string[] = [];
  const seen = new Set<string>();
  const walk = (file: string, chain: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const specifier of runtimeSpecifiers(file)) {
      const next = step(file, specifier);
      const here = [...chain, relative(ROOT, file)];
      if (next.kind === "forbidden" || next.kind === "unresolved") {
        reaches.push(
          [
            ...here,
            `${specifier}${next.kind === "unresolved" ? " (unresolved)" : ""}`,
          ].join(" → "),
        );
      } else if (next.kind === "file") {
        walk(next.path, here);
      }
    }
  };
  walk(entry, []);
  return reaches;
}

function answerEntries(files: string[]): string[] {
  const entries = new Set<string>();
  for (const file of files) {
    for (const specifier of runtimeSpecifiers(file)) {
      if (!specifier.startsWith("@asym/") || !ANSWER_MODULE.test(specifier)) {
        continue;
      }
      const next = step(file, specifier);
      entries.add(
        next.kind === "file"
          ? relative(ROOT, next.path)
          : `${relative(ROOT, file)} → ${specifier}`,
      );
    }
  }
  return [...entries].sort();
}

const ADMIN = join(APPS, "admin");
const ROUTE_ANSWER = join(ADMIN, "features/mission-control/route-answer.ts");

describe("the import guard follows every way a module is loaded at run time", () => {
  it.each([
    ["a static import", `import { a } from "node:fs";`, ["node:fs"]],
    ["a side-effect import", `import "server-only";`, ["server-only"]],
    ["a re-export", `export { a } from "node:fs";`, ["node:fs"]],
    ["a dynamic import", `await import("node:fs");`, ["node:fs"]],
    [
      "a dynamic import inside a function",
      `export function load() { return import("./x"); }`,
      ["./x"],
    ],
    ["a require", `const fs = require("node:fs");`, ["node:fs"]],
    [
      "an import-equals require",
      `import fs = require("node:fs");`,
      ["node:fs"],
    ],
    ["a dynamic import of no literal", `await import(name);`, [NOT_A_LITERAL]],
    ["a require of no literal", `require(name);`, [NOT_A_LITERAL]],
  ])("follows %s", (_, text, expected) => {
    expect(specifiersIn("module.ts", text)).toEqual(expected);
  });

  it.each([
    ["a type-only import", `import type { A } from "node:fs";`],
    ["a type-only re-export", `export type { A } from "node:fs";`],
    ["an import type", `type Fs = typeof import("node:fs");`],
  ])("leaves %s, which is erased", (_, text) => {
    expect(specifiersIn("module.ts", text)).toEqual([]);
  });

  it("reports a specifier that is not a literal as unresolved", () => {
    expect(step(ROUTE_ANSWER, NOT_A_LITERAL)).toEqual({ kind: "unresolved" });
  });

  it("follows the app's own @/ alias to its file", () => {
    expect(
      step(
        join(ADMIN, "app/page.tsx"),
        "@/features/mission-control/route-answer",
      ),
    ).toEqual({ kind: "file", path: ROUTE_ANSWER });
  });

  it("finds an answer module an app file names by relative path", () => {
    expect(
      answerEntries([
        join(ADMIN, "features/mission-control/use-reread-after-unknown.ts"),
      ]),
    ).toEqual([relative(ROOT, ROUTE_ANSWER)]);
  });
});

describe("the answer modules the apps import, by package, by the app's @/ alias or by relative path, through a static import, re-export, dynamic import or require, reach no Node module through any of those", () => {
  const answers = answerEntries(sourceFiles(APPS));

  it("finds the answer modules the screens read through", () => {
    expect(answers).toContain(
      "packages/api/src/eve/launch-readiness/answer.ts",
    );
    expect(answers).toContain(
      "packages/api/src/admin/payment-accounts/answer.ts",
    );
    expect(answers).toContain("packages/api/src/email/resend-answers.ts");
    expect(answers).toContain(relative(ROOT, ROUTE_ANSWER));
  });

  it.each(answers)(
    "%s resolves and reaches neither a node: module nor server-only",
    (entry) => {
      const path = join(ROOT, entry);
      expect(existsSync(path), `${entry} resolves to a file`).toBe(true);
      expect(forbiddenReaches(path)).toEqual([]);
    },
  );
});
