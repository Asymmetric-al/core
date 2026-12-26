import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { z } from "zod";

import { scanSource } from "../../../../scripts/verify/service-role-client-gate.mjs";
import { calledName, operationCalls, parse } from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { PHASE_30_TABLE_PREFIX } from "./harness";

const MIGRATIONS = "supabase/migrations";
const GUARD = "packages/api/src/identity/tenant-guard.ts";

export const PHASE_30_MIGRATION = new RegExp(
  String.raw`\bphase[ -]?30\b|\bP30-|${PHASE_30_TABLE_PREFIX}`,
  "i",
);

interface OtherOwnerTable {
  readonly table: string;
  readonly reason: string;
}

export const OTHER_OWNER_TABLES: readonly OtherOwnerTable[] = [
  {
    table: "public.sensitive_read_audit",
    reason:
      "AL-634's record of who asked for a protected person, for every surface that shows people; an import is its first writer.",
  },
];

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

export function phase30Tables(
  migrations: Sources,
  otherOwners = OTHER_OWNER_TABLES,
): string[] {
  const others = new Set(otherOwners.map(({ table }) => table));

  return [...migrations.values()]
    .filter((sql) => PHASE_30_MIGRATION.test(sql))
    .flatMap(createdTables)
    .filter((table) => !others.has(table));
}

export function prefixProblems(
  migrations: Sources,
  otherOwners = OTHER_OWNER_TABLES,
): string[] {
  return phase30Tables(migrations, otherOwners)
    .filter((table) => !table.startsWith(`public.${PHASE_30_TABLE_PREFIX}`))
    .map(
      (table) =>
        `${table} does not start with public.${PHASE_30_TABLE_PREFIX}. Give it the prefix or, if it belongs to another owner, a reviewed entry with a reason in OTHER_OWNER_TABLES.`,
    );
}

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

interface Context {
  readonly problems: readonly string[];
  readonly clients: ReadonlySet<string>;
}

function readContext(context: ts.ParameterDeclaration | undefined): Context {
  if (context === undefined) {
    return { problems: [], clients: new Set() };
  }

  if (ts.isIdentifier(context.name)) {
    const name = context.name.text;
    const problems: string[] = [];

    const visit = (node: ts.Node) => {
      const { parent } = node;

      if (
        ts.isIdentifier(node) &&
        node.text === name &&
        !(ts.isPropertyAccessExpression(parent) && parent.name === node)
      ) {
        if (!ts.isPropertyAccessExpression(parent)) {
          problems.push("passes the operation context on whole");
        } else if (parent.name.text === "supabaseAdmin") {
          problems.push("reads supabaseAdmin");
        }
      }

      ts.forEachChild(node, visit);
    };

    const { parent: handler } = context;

    if (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) {
      visit(handler.body);
    }

    return { problems, clients: new Set([`${name}.sessionClient`]) };
  }

  const problems: string[] = [];
  const clients = new Set<string>();

  for (const element of context.name.elements) {
    if (ts.isBindingElement(element)) {
      const field = (element.propertyName ?? element.name).getText();

      if (element.dotDotDotToken !== undefined) {
        problems.push("takes the rest of the operation context");
      } else if (field === "supabaseAdmin") {
        problems.push("reads supabaseAdmin");
      } else if (field === "sessionClient") {
        clients.add(element.name.getText());
      } else if (!/^\w+$/.test(field)) {
        problems.push("reads an operation context field by a computed name");
      }
    }
  }

  return { problems, clients };
}

function rpcCalls(root: ts.Node) {
  const calls: { client: string; name: ts.Expression | undefined }[] = [];

  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "rpc"
    ) {
      calls.push({
        client: node.expression.expression.getText(),
        name: node.arguments[0],
      });
    }

    ts.forEachChild(node, visit);
  };

  visit(root);

  return calls;
}

function handlerProblems(handler: ts.ArrowFunction | ts.FunctionExpression) {
  const { problems, clients } = readContext(handler.parameters[0]);

  return [
    ...problems,
    ...rpcCalls(handler.body).flatMap(({ client }) =>
      clients.has(client) ? [] : ["calls an RPC that is not on sessionClient"],
    ),
  ];
}

const guardProblems = (
  handler: ts.Expression | undefined,
  guarded: readonly string[],
) =>
  handler !== undefined &&
  (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))
    ? rpcCalls(handler.body).flatMap(({ name }) =>
        name !== undefined &&
        ts.isStringLiteralLike(name) &&
        guarded.includes(name.text)
          ? []
          : ["calls an RPC through withTenant, which takes no new name"],
      )
    : ["gives withTenant a function this check cannot read"];

function localNames(tree: ts.SourceFile, names: ReadonlySet<string>) {
  const local = new Set(names);

  const visit = (node: ts.Node) => {
    if (
      ts.isImportSpecifier(node) &&
      node.propertyName !== undefined &&
      names.has(node.propertyName.text)
    ) {
      local.add(node.name.text);
    }

    ts.forEachChild(node, visit);
  };

  visit(tree);

  return local;
}

export function fileProblems(
  file: string,
  text: string,
  guarded: readonly string[] = guardedRpcNames(),
): string[] {
  const tree = parse(file, text);
  const tenantCalls = localNames(tree, new Set(["withTenant"]));

  const { sites } = z
    .looseObject({ sites: z.array(z.looseObject({ kind: z.string() })) })
    .parse(scanSource(file, text));

  const problems = [
    ...sites.map(({ kind }) => `is a service-role client site (${kind})`),
    ...operationCalls(tree, localNames(tree, OPERATIONS)).flatMap(
      ({ handler }) =>
        handler === undefined
          ? ["gives an operation a handler this check cannot read"]
          : handlerProblems(handler),
    ),
  ];

  const visit = (node: ts.Node) => {
    if (ts.isImportSpecifier(node)) {
      const imported = (node.propertyName ?? node.name).text;

      if (ADMIN_CLIENTS.has(imported)) {
        problems.push(`imports ${imported}`);
      }
    }

    if (
      ts.isCallExpression(node) &&
      tenantCalls.has(calledName(node.expression))
    ) {
      problems.push(...guardProblems(node.arguments[1], guarded));
    }

    ts.forEachChild(node, visit);
  };

  visit(tree);

  return [...new Set(problems)].map((problem) => `${file}: ${problem}`);
}
