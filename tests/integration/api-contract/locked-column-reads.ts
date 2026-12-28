import ts from "typescript";

import {
  inventoryModules,
  parseModule,
  resolveString,
  unwrap,
} from "./select-inventory";
import type { ModuleLoader, SourceModule } from "./select-inventory";
import { LOCKED_READ_COLUMNS } from "../../../scripts/verify/tenant-rls-catalog.mjs";

export type LockedColumnRead = {
  file: string;
  line: number;
  column: string;
  functionName: string | null;
  receiver: string;
  client: string | null;
};

const COLUMN_METHODS = new Set([
  "containedBy",
  "contains",
  "eq",
  "filter",
  "gt",
  "gte",
  "ilike",
  "in",
  "is",
  "isDistinct",
  "like",
  "lt",
  "lte",
  "match",
  "neq",
  "not",
  "or",
  "order",
  "overlaps",
  "textSearch",
]);

const GUARDED_COLUMNS = [...LOCKED_READ_COLUMNS, "audit_logs.details"];
const LOCKED = new Map<string, string[]>();

for (const name of GUARDED_COLUMNS) {
  const [table = "", column = ""] = name.split(".");
  LOCKED.set(table, [...(LOCKED.get(table) ?? []), column]);
}

type Call = { method: string; call: ts.CallExpression };

function chainedCall(node: ts.Node): Call | null {
  const access = node.parent;

  return ts.isPropertyAccessExpression(access) &&
    access.expression === node &&
    ts.isCallExpression(access.parent) &&
    access.parent.expression === access
    ? { method: access.name.text, call: access.parent }
    : null;
}

function callsAfter(node: ts.Expression) {
  const calls: Call[] = [];
  let end: ts.Node = node;

  for (;;) {
    const next = chainedCall(end);

    if (next) {
      calls.push(next);
      end = next.call;
    } else if (
      ts.isParenthesizedExpression(end.parent) ||
      ts.isAwaitExpression(end.parent)
    ) {
      end = end.parent;
    } else {
      return { calls, end };
    }
  }
}

function enclosingFunction(node: ts.Node): ts.Node {
  let current = node.parent;

  while (!ts.isFunctionLike(current) && !ts.isSourceFile(current)) {
    current = current.parent;
  }

  return current;
}

function variableHolding({ parent }: ts.Node): string | null {
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }

  return ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(parent.left)
    ? parent.left.text
    : null;
}

function readerName(call: ts.CallExpression): string | null {
  const names: string[] = [];

  for (
    let scope = enclosingFunction(call);
    ts.isFunctionLike(scope);
    scope = enclosingFunction(scope)
  ) {
    names.unshift(
      scope.name?.getText() ?? variableHolding(scope) ?? "<anonymous>",
    );
  }

  return names.length > 0 ? names.join(".") : null;
}

function callsOnVariable(end: ts.Node): Call[] {
  const name = variableHolding(end);

  if (name === null) {
    return [];
  }

  const calls: Call[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name && chainedCall(node)) {
      calls.push(...callsAfter(node).calls);
    }

    ts.forEachChild(node, visit);
  };

  visit(enclosingFunction(end));

  return calls;
}

function clientType(receiver: ts.Expression): string | null {
  const root = unwrap(receiver);

  if (!ts.isIdentifier(root)) {
    return null;
  }

  for (
    let scope = enclosingFunction(root);
    !ts.isSourceFile(scope);
    scope = enclosingFunction(scope)
  ) {
    const parameter = ts.isFunctionLike(scope)
      ? scope.parameters.find(
          (item) => ts.isIdentifier(item.name) && item.name.text === root.text,
        )
      : undefined;

    if (parameter) {
      return parameter.type?.getText() ?? null;
    }
  }

  return null;
}

type Embed = { target: string; list: string };

function selectEntries(select: string) {
  const columns: string[] = [];
  const embeds: Embed[] = [];
  let depth = 0;
  let head = "";
  let list = "";

  for (const ch of `${select},`) {
    if (ch === ")") {
      depth -= 1;
    }

    if (depth > 0) {
      list += ch;
    } else if (ch === "," || ch === ")") {
      const name = head.trim().replace(/^[^:]*:(?!:)/, "");

      if (ch === ")") {
        embeds.push({ target: name, list });
      } else if (name) {
        columns.push(name.replace(/(?:::|->).*$/, "").trim());
      }

      head = "";
      list = "";
    } else if (ch !== "(") {
      head += ch;
    }

    if (ch === "(") {
      depth += 1;
    }
  }

  return { columns, embeds };
}

function lockedInSelect(table: string, select: string): string[] {
  const locked = LOCKED.get(table) ?? [];
  const { columns, embeds } = selectEntries(select);

  const own = [
    ...locked.filter((column) => columns.includes(column)),
    ...(locked.length > 0 && columns.includes("*") ? ["*"] : []),
  ].map((column) => `${table}.${column}`);

  const embedded = embeds.flatMap(({ target, list }) => {
    const [relation = "", ...hints] = target.split("!");

    const joinsOnDonor = [table, relation].some(
      (name) => name === "donors" || name === "donor_id",
    );

    const joined = [table, relation].flatMap((name) =>
      joinsOnDonor && LOCKED.get(name)?.includes("donor_id")
        ? [`${name}.donor_id`]
        : [],
    );

    const targets = [...LOCKED.keys()].filter(
      (name) =>
        relation === name || hints.some((hint) => hint.startsWith(name)),
    );

    return [
      ...joined,
      ...(targets.length > 0 ? targets : [relation]).flatMap((name) =>
        lockedInSelect(name, list),
      ),
    ];
  });

  return [...own, ...embedded];
}

function lockedInFilter(table: string | null, text: string): string[] {
  return GUARDED_COLUMNS.filter((name) => {
    const [lockedTable, column] = name.split(".");

    return (
      new RegExp(String.raw`\b${lockedTable}\.${column}\b`).test(text) ||
      (table === lockedTable &&
        new RegExp(String.raw`(?<![\w.])${column}\b`).test(text))
    );
  });
}

export function lockedReadsOfModule(
  module: SourceModule,
  load: ModuleLoader,
): LockedColumnRead[] {
  const reads: LockedColumnRead[] = [];

  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);

    if (
      !ts.isCallExpression(node) ||
      !ts.isPropertyAccessExpression(node.expression) ||
      node.expression.name.text !== "from" ||
      !node.arguments[0]
    ) {
      return;
    }

    const table = resolveString(node.arguments[0], module, load);
    const receiver = node.expression.expression;
    const client = clientType(receiver);
    const { calls, end } = callsAfter(node);

    for (const { method, call } of [...calls, ...callsOnVariable(end)]) {
      const argument = call.arguments[0];
      let columns: string[] = [];

      if (method === "select" && table !== null) {
        const select = argument ? resolveString(argument, module, load) : "*";

        columns =
          select === null && LOCKED.has(table)
            ? [`${table}.?`]
            : lockedInSelect(table, select ?? "");
      } else if (COLUMN_METHODS.has(method) && argument) {
        columns = lockedInFilter(
          table,
          resolveString(argument, module, load) ?? argument.getText(),
        );
      }

      const line =
        module.sourceFile.getLineAndCharacterOfPosition(call.arguments.pos)
          .line + 1;

      for (const column of new Set(columns)) {
        reads.push({
          file: module.file,
          line,
          column,
          functionName: readerName(call),
          receiver: receiver.getText().replaceAll(/\s+/g, ""),
          client,
        });
      }
    }
  };

  visit(module.sourceFile);

  return reads;
}

export const lockedReadsInSource = (file: string, source: string) =>
  lockedReadsOfModule(parseModule(file, source), () => null);

export const lockedReads = (input: {
  repoRoot: string;
  roots: readonly string[];
}) => inventoryModules(input, lockedReadsOfModule);
