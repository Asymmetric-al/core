import { isText } from "../../../../packages/auth/guards";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const APPS = path.join(ROOT, "apps");
const PACKAGES = path.join(ROOT, "packages");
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
    if (SKIPPED_DIRECTORIES.has(entry)) {
      return [];
    }

    const entryPath = path.join(directory, entry);

    if (statSync(entryPath).isDirectory()) {
      return sourceFiles(entryPath);
    }

    return SOURCE.test(entry) ? [entryPath] : [];
  });
}

const NOT_A_LITERAL = "a specifier that is not a literal";

function specifiersIn(file: string, text: string): string[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    false,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  const specifiers: string[] = [];

  const named = (expression: ts.Expression | undefined) =>
    specifiers.push(
      expression && ts.isStringLiteralLike(expression)
        ? expression.text
        : NOT_A_LITERAL,
    );

  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword
    ) {
      named(node.moduleSpecifier);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      !node.isTypeOnly
    ) {
      named(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      named(node.moduleReference.expression);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    ) {
      named(node.arguments[0]);
    }

    ts.forEachChild(node, visit);
  };

  visit(source);

  return specifiers;
}

function runtimeSpecifiers(file: string): string[] {
  return specifiersIn(file, readFileSync(file, "utf-8"));
}

const appConfig = z.object({
  compilerOptions: z
    .object({ paths: z.record(z.string(), z.array(z.string())).optional() })
    .optional(),
});

const appAliases = new Map(
  readdirSync(APPS).flatMap((app) => {
    const config = path.join(APPS, app, "tsconfig.json");

    if (!existsSync(config)) {
      return [];
    }

    const result = ts.readConfigFile(config, (file) => ts.sys.readFile(file));
    const parsed = appConfig.parse(result.config);
    const target = parsed.compilerOptions?.paths?.["@/*"]?.[0];

    return target ? [[app, target] as const] : [];
  }),
);

function resolveAppAlias(from: string, specifier: string): string | null {
  const [app] = path.relative(APPS, from).split(/[\\/]/);
  const target = app ? appAliases.get(app) : undefined;

  return app && target
    ? path.join(APPS, app, target.replace("*", specifier.slice("@/".length)))
    : null;
}

const packageManifest = z.object({
  name: z.string(),
  exports: z.record(z.string(), z.unknown()).optional(),
});

const exportConditions = z
  .object({ import: z.unknown(), default: z.unknown(), types: z.unknown() })
  .partial();

const workspacePackages = new Map(
  [PACKAGES, path.join(ROOT, "tooling")]
    .flatMap((parent) =>
      readdirSync(parent).map((entry) => path.join(parent, entry)),
    )
    .flatMap((directory) => {
      if (!existsSync(path.join(directory, "package.json"))) {
        return [];
      }

      const manifest = packageManifest.parse(
        JSON.parse(readFileSync(path.join(directory, "package.json"), "utf-8")),
      );

      return [
        [
          manifest.name,
          { directory, exports: manifest.exports ?? {} },
        ] as const,
      ];
    }),
);

function exportTarget(value: unknown): string | null {
  if (isText(value)) {
    return value;
  }

  const conditions = exportConditions.safeParse(value);

  if (conditions.success) {
    for (const key of ["import", "default", "types"] as const) {
      const target = exportTarget(conditions.data[key]);

      if (target) {
        return target;
      }
    }
  }

  return null;
}

const VENDORED_IN_SCOPE = new Set(["@asym/pdf-template-schema"]);

function packageOf(specifier: string) {
  const [scope, name] = specifier.split("/");

  return `${scope}/${name}`;
}

function workspaceOf(specifier: string) {
  return workspacePackages.get(packageOf(specifier));
}

function leafPackage(specifier: string) {
  return (
    !specifier.startsWith("@asym/") ||
    VENDORED_IN_SCOPE.has(packageOf(specifier))
  );
}

function resolveWorkspace(specifier: string): string | null {
  const workspace = workspaceOf(specifier);

  if (!workspace) {
    return null;
  }

  const rest = specifier.split("/").slice(2);
  const subpath = rest.length ? `./${rest.join("/")}` : ".";
  const exact = exportTarget(workspace.exports[subpath]);

  if (exact) {
    return path.join(workspace.directory, exact);
  }

  for (const [pattern, value] of Object.entries(workspace.exports)) {
    if (!pattern.endsWith("/*")) {
      continue;
    }

    const prefix = pattern.slice(0, -1);
    const target = exportTarget(value);

    if (subpath.startsWith(prefix) && target) {
      return path.join(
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
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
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

function targetOf(from: string, specifier: string): string | null | undefined {
  if (specifier.startsWith(".")) {
    return path.resolve(path.dirname(from), specifier);
  }

  if (specifier.startsWith("@/")) {
    return resolveAppAlias(from, specifier);
  }

  if (workspaceOf(specifier)) {
    return resolveWorkspace(specifier);
  }

  return leafPackage(specifier) ? undefined : null;
}

function step(from: string, specifier: string): Step {
  if (NODE_MODULES.has(specifier) || specifier === "server-only") {
    return { kind: "forbidden" };
  }

  const target = targetOf(from, specifier);

  if (target === undefined && specifier !== NOT_A_LITERAL) {
    return { kind: "leaf" };
  }

  const file = target ? resolveFile(target) : null;

  return file ? { kind: "file", path: file } : { kind: "unresolved" };
}

function forbiddenReaches(entry: string): string[] {
  const reaches: string[] = [];
  const seen = new Set<string>();

  const walk = (file: string, chain: string[]) => {
    if (seen.has(file)) {
      return;
    }

    seen.add(file);

    for (const specifier of runtimeSpecifiers(file)) {
      const next = step(file, specifier);
      const here = [...chain, path.relative(ROOT, file)];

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
      if (!ANSWER_MODULE.test(specifier)) {
        continue;
      }

      const next = step(file, specifier);

      if (next.kind === "leaf" || next.kind === "forbidden") {
        continue;
      }

      entries.add(
        next.kind === "file"
          ? path.relative(ROOT, next.path)
          : `${path.relative(ROOT, file)} → ${specifier}`,
      );
    }
  }

  return [...entries].sort();
}

const ADMIN = path.join(APPS, "admin");

const ROUTE_ANSWER = path.join(
  ADMIN,
  "features/mission-control/route-answer.ts",
);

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

  it("follows a workspace package to its file", () => {
    expect(step(ROUTE_ANSWER, "@asym/api/email/resend-answers")).toEqual({
      kind: "file",
      path: path.join(PACKAGES, "api/src/email/resend-answers.ts"),
    });
  });

  it.each([
    ["an installed package outside the workspace's scope", "zod"],
    [
      "the vendored package of the workspace's scope it names",
      "@asym/pdf-template-schema",
    ],
  ])("leaves %s", (_, specifier) => {
    expect(step(ROUTE_ANSWER, specifier)).toEqual({ kind: "leaf" });
  });

  it.each([
    ["a misspelt workspace package", "@asym/apl/email/resend-answers"],
    [
      "a package of the workspace's scope that it neither finds nor names",
      "@asym/pdf-renderer",
    ],
  ])("reports %s as unresolved, never as a leaf", (_, specifier) => {
    expect(step(ROUTE_ANSWER, specifier)).toEqual({ kind: "unresolved" });
  });

  it("follows the app's own @/ alias to its file", () => {
    expect(
      step(
        path.join(ADMIN, "app/page.tsx"),
        "@/features/mission-control/route-answer",
      ),
    ).toEqual({ kind: "file", path: ROUTE_ANSWER });
  });

  it("finds an answer module an app file names by relative path", () => {
    expect(
      answerEntries([
        path.join(
          ADMIN,
          "features/mission-control/use-reread-after-unknown.ts",
        ),
      ]),
    ).toEqual([path.relative(ROOT, ROUTE_ANSWER)]);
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
    expect(answers).toContain(path.relative(ROOT, ROUTE_ANSWER));
    expect(answers).toContain("packages/api/src/pdf-templates/answers.ts");
    expect(answers).toContain(
      "packages/api/src/admin/contributions/answers.ts",
    );
    expect(answers).toContain(
      "packages/api/src/admin/contribution-operations/answers.ts",
    );
  });

  it.each(answers)(
    "%s resolves and reaches neither a node: module nor server-only",
    (entry) => {
      const entryPath = path.join(ROOT, entry);
      expect(existsSync(entryPath), `${entry} resolves to a file`).toBe(true);
      expect(forbiddenReaches(entryPath)).toEqual([]);
    },
  );
});
