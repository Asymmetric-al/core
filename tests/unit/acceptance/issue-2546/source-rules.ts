import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { z } from "zod";

import { scanSource } from "../../../../scripts/verify/service-role-client-gate.mjs";
import { PHASE_30_TABLE_PREFIX } from "./harness";

export type Sources = ReadonlyMap<string, string>;

const MIGRATIONS = "supabase/migrations";
const GUARD = "packages/api/src/identity/tenant-guard.ts";

const PHASE_30_FOLDER = /(?:^|\/)(?:imports-migration|data-tools)(?:\/|$)/;
const TEST_FILE = /(?:^|\/)(?:tests|__tests__|e2e)\/|\.(?:test|spec)\./;

const PHASE_30_MIGRATION = new RegExp(
  String.raw`\bphase[ -]?30\b|\bP30-|${PHASE_30_TABLE_PREFIX}`,
  "i",
);

const OPERATIONS = new Set([
  "withImportsOperation",
  "withOperation",
  "withPlatformOperation",
]);

const ADMIN_CLIENTS = new Set([
  "createAdminClient",
  "getAdminClient",
  "requireWorkflowAdminClient",
]);

export const read = (file: string) => readFileSync(file, "utf-8");

export const withoutComments = (sql: string) =>
  sql.replaceAll(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ");

export function migrationSources(): Sources {
  return new Map(
    readdirSync(MIGRATIONS)
      .filter((file) => /^\d{14}_.+\.sql$/.test(file))
      .map((file) => [file, read(path.join(MIGRATIONS, file))]),
  );
}

export function createdTables(sql: string): string[] {
  const created =
    /\bcreate\s+(?:unlogged\s+|foreign\s+)?table\s+(?:if\s+not\s+exists\s+)?([\w."]+)|\balter\s+table\s+(?:if\s+exists\s+)?[\w."]+\s+rename\s+to\s+([\w"]+)/gi;

  return [...withoutComments(sql).matchAll(created)].map(([, table, renamed]) =>
    (table ?? `public.${renamed}`).replaceAll('"', ""),
  );
}

export function phase30Tables(migrations: Sources): string[] {
  return [...migrations.values()]
    .filter((sql) => PHASE_30_MIGRATION.test(sql))
    .flatMap(createdTables);
}

export function prefixProblems(migrations: Sources): string[] {
  return phase30Tables(migrations)
    .filter((table) => !table.startsWith(`public.${PHASE_30_TABLE_PREFIX}`))
    .map(
      (table) => `${table} does not start with public.${PHASE_30_TABLE_PREFIX}`,
    );
}

export function repositorySources(): Sources {
  const files = execFileSync(
    "git",
    ["ls-files", "-co", "--exclude-standard", "--", "apps", "packages"],
    { encoding: "utf-8", maxBuffer: 32 * 1024 * 1024 },
  )
    .split("\n")
    .filter(
      (file) =>
        /\.tsx?$/.test(file) &&
        !/\.(?:d|generated)\.ts$/.test(file) &&
        !TEST_FILE.test(file) &&
        existsSync(file),
    );

  return new Map(files.map((file) => [file, read(file)]));
}

export function phase30Files(sources: Sources): string[] {
  return [...sources].flatMap(([file, text]) =>
    PHASE_30_FOLDER.test(path.posix.dirname(file)) ||
    ts
      .preProcessFile(text, true, true)
      .importedFiles.some((imported) => PHASE_30_FOLDER.test(imported.fileName))
      ? [file]
      : [],
  );
}

const parse = (file: string, text: string) =>
  ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

const calledName = (node: ts.Expression) =>
  ts.isIdentifier(node) ? node.text : "";

export function guardedRpcNames(text = read(GUARD)): string[] {
  const names: string[] = [];

  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText() === "GUARDED_RPCS"
    ) {
      const collect = (inner: ts.Node) => {
        if (
          ts.isStringLiteral(inner) &&
          ts.isArrayLiteralExpression(inner.parent)
        ) {
          names.push(inner.text);
        }

        ts.forEachChild(inner, collect);
      };

      collect(node);
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(GUARD, text));

  return names;
}

function contextProblems(handler: ts.Expression | undefined): string[] {
  if (
    handler === undefined ||
    !(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))
  ) {
    return ["gives an operation a handler this check cannot read"];
  }

  const [context] = handler.parameters;

  if (context === undefined) {
    return [];
  }

  if (ts.isObjectBindingPattern(context.name)) {
    return context.name.elements.flatMap((element) => {
      if (element.dotDotDotToken !== undefined) {
        return ["takes the rest of the operation context"];
      }

      const field = element.propertyName ?? element.name;

      if (!ts.isIdentifier(field)) {
        return ["reads an operation context field by a computed name"];
      }

      return field.text === "supabaseAdmin" ? ["reads supabaseAdmin"] : [];
    });
  }

  const name = context.name.getText();
  const problems: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === name) {
      const { parent } = node;

      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        if (parent.name.text === "supabaseAdmin") {
          problems.push("reads supabaseAdmin");
        }
      } else if (!(
        ts.isPropertyAccessExpression(parent) && parent.name === node
      )) {
        problems.push("passes the operation context on whole");
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(handler.body);

  return problems;
}

function guardParameter(node: ts.Node): string | undefined {
  for (
    let current: ts.Node | undefined = node;
    current !== undefined;
    current = current.parent
  ) {
    if (
      (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) &&
      ts.isCallExpression(current.parent) &&
      calledName(current.parent.expression) === "withTenant" &&
      current.parent.arguments[1] === current
    ) {
      return current.parameters[0]?.name.getText();
    }
  }

  return undefined;
}

function rpcProblems(
  node: ts.CallExpression,
  guarded: readonly string[],
): string[] {
  if (
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.name.text !== "rpc"
  ) {
    return [];
  }

  const problems: string[] = [];
  const [name] = node.arguments;

  if (
    name === undefined ||
    !ts.isStringLiteralLike(name) ||
    !guarded.includes(name.text)
  ) {
    problems.push(
      `calls ${name?.getText() ?? "an RPC"}, which is not in GUARDED_RPCS`,
    );
  }

  if (node.expression.expression.getText() !== guardParameter(node)) {
    problems.push("calls an RPC outside withTenant");
  }

  return problems;
}

export function fileProblems(
  file: string,
  text: string,
  guarded: readonly string[] = guardedRpcNames(),
): string[] {
  const { sites } = z
    .looseObject({ sites: z.array(z.looseObject({ kind: z.string() })) })
    .parse(scanSource(file, text));

  const problems = sites.map(
    ({ kind }) => `is a service-role client site (${kind})`,
  );

  const visit = (node: ts.Node) => {
    if (ts.isImportSpecifier(node)) {
      const imported = (node.propertyName ?? node.name).text;

      if (ADMIN_CLIENTS.has(imported)) {
        problems.push(`imports ${imported}`);
      }
    }

    if (ts.isCallExpression(node)) {
      const name = calledName(node.expression);

      if (OPERATIONS.has(name)) {
        problems.push(...contextProblems(node.arguments[0]));
      }

      if (name === "withTenant" && node.arguments.length !== 2) {
        problems.push("gives withTenant a client");
      }

      problems.push(...rpcProblems(node, guarded));
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, text));

  return [...new Set(problems)].map((problem) => `${file}: ${problem}`);
}
