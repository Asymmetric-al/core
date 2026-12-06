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

function runtimeSpecifiers(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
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
  if (
    specifier.startsWith("@asym/") &&
    workspacePackages.has(specifier.split("/").slice(0, 2).join("/"))
  ) {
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

function answerModulesTheAppsImport(): string[] {
  const specifiers = new Set<string>();
  for (const file of sourceFiles(APPS)) {
    for (const specifier of runtimeSpecifiers(file)) {
      if (specifier.startsWith("@asym/") && ANSWER_MODULE.test(specifier)) {
        specifiers.add(specifier);
      }
    }
  }
  return [...specifiers].sort();
}

describe("the answer modules the apps import reach no Node module", () => {
  const answers = answerModulesTheAppsImport();

  it("finds the answer modules the screens read through", () => {
    expect(answers).toContain("@asym/api/eve/launch-readiness/answer");
    expect(answers).toContain("@asym/api/admin/payment-accounts/answer");
    expect(answers).toContain("@asym/api/email/resend-answers");
    expect(answers).toContain("@asym/api/pdf-templates/answers");
    expect(answers).toContain("@asym/api/admin/contributions/answers");
    expect(answers).toContain(
      "@asym/api/admin/contribution-operations/answers",
    );
  });

  it.each(answers)(
    "%s reaches neither a node: module nor server-only through a runtime import",
    (specifier) => {
      const entry = resolveWorkspace(specifier);
      const path = entry ? resolveFile(entry) : null;
      expect(path, `${specifier} resolves to a file`).not.toBeNull();
      expect(forbiddenReaches(path!)).toEqual([]);
    },
  );
});
