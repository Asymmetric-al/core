import ts from "typescript";

import { calledName, parse } from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { PHASE_30_TABLE_PREFIX } from "../issue-2546/harness";
import {
  PHASE_30_MIGRATION,
  withoutComments,
} from "../issue-2546/source-rules";

const RETIRED_CARRIER =
  /crm_?(?:record_?links?|merge_?candidates?)|twenty[_-]?(?:object|record|crm)|_twenty_|[/@-]twenty\b|\btwenty\//i;

const SQL_WRITE =
  /\b(?:insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?)\s+(?:only\s+)?"?(public|private|authz|cms|platform|tenant_guard)"?\."?(\w+)"?/gi;

const SQL_TEXT =
  /\b(?:insert\s+into|delete\s+from|merge\s+into|update\s+\S+\s+set)\b/i;

const SQL_FUNCTION =
  /\bcreate\s+(?:or\s+replace\s+)?function\s+([\w."]+)\s*\([\s\S]*?\bas\s+(\$\w*\$)([\s\S]*?)\2/gi;

const PLAIN_FROM = new Set(["Array", "Buffer", "Object", "Uint8Array"]);

const SOURCE_ID =
  /^(?:p_)?(?:source|external|provider|legacy)_?(?:object|record)?_?id$/i;

const EFFECT =
  /charge|refund|updat|contact|capture|payment|invoice|subscri|email|sms|send|notif|messag|enrol/i;

const ASSIGNMENTS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

const PLATFORM_WRITES = new Set(["public.field_policies"]);

const PLATFORM_INSERTS = new Set(["public.workflow_dispatch_requests"]);

export function carrierProblems(file: string, text: string): string[] {
  return RETIRED_CARRIER.test(text)
    ? [`${file}: names the binding carrier, merge candidates or Twenty`]
    : [];
}

const literalText = (node: ts.Node) =>
  ts.isIdentifier(node) || ts.isStringLiteralLike(node)
    ? node.text
    : node.getText();

function eachNode(tree: ts.Node, look: (node: ts.Node) => void) {
  const visit = (node: ts.Node) => {
    look(node);
    ts.forEachChild(node, visit);
  };

  visit(tree);
}

function destructuredFrom(tree: ts.Node): ReadonlySet<string> {
  const names = new Set<string>();

  eachNode(tree, (node) => {
    if (
      ts.isBindingElement(node) &&
      literalText(node.propertyName ?? node.name) === "from"
    ) {
      names.add(node.name.getText());
    }
  });

  return names;
}

function callsFrom(node: ts.Expression, names: ReadonlySet<string>): boolean {
  if (ts.isIdentifier(node)) {
    return names.has(node.text);
  }

  const member = ts.isElementAccessExpression(node)
    ? literalText(node.argumentExpression)
    : calledName(node);

  return (
    member === "from" &&
    (ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)) &&
    !PLAIN_FROM.has(node.expression.getText())
  );
}

export function writeProblems(file: string, text: string): string[] {
  const problems = new Set<string>();
  const tree = parse(file, text);
  const fromNames = destructuredFrom(tree);

  eachNode(tree, (node) => {
    if (ts.isCallExpression(node) && callsFrom(node.expression, fromNames)) {
      problems.add(`${file}: reaches a table without a guarded command`);
    }

    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddleOrTemplateTail(node)) &&
      SQL_TEXT.test(node.text)
    ) {
      problems.add(`${file}: holds SQL that writes`);
    }
  });

  return [...problems];
}

const functionsOf = (code: string) =>
  [...code.matchAll(SQL_FUNCTION)].map(
    ({ 0: whole, 1: name = "", 3: body = "", index }) => ({
      name: name.replaceAll('"', "").toLowerCase(),
      body,
      start: index,
      end: index + whole.length,
    }),
  );

const statementAt = (code: string, index: number) =>
  code.slice(index).split(";", 1).join("").replaceAll(/\s+/g, " ").trim();

const writesOf = (code: string) =>
  [...code.matchAll(SQL_WRITE)].map(({ index }) => statementAt(code, index));

function carriedOver(
  migrations: Sources,
  file: string,
  code: string,
): (index: number) => boolean {
  const functions = functionsOf(code);

  const earlier = [...migrations]
    .filter(([other]) => other < file)
    .toSorted(([a], [b]) => b.localeCompare(a));

  const before = (name: string) => {
    for (const [, sql] of earlier) {
      if (sql.toLowerCase().includes(name.split(".").at(-1) ?? name)) {
        const known = functionsOf(withoutComments(sql)).findLast(
          (candidate) => candidate.name === name,
        );

        if (known !== undefined) {
          return writesOf(known.body);
        }
      }
    }

    return [];
  };

  return (index) => {
    const owner = functions.find(
      ({ start, end }) => start < index && index < end,
    );

    return (
      owner !== undefined &&
      before(owner.name).includes(statementAt(code, index))
    );
  };
}

export function migrationProblems(migrations: Sources): string[] {
  return [...migrations]
    .filter(([, sql]) => PHASE_30_MIGRATION.test(sql))
    .flatMap(([file, sql]) => {
      const code = withoutComments(sql);
      const isCarriedOver = carriedOver(migrations, file, code);

      const writes = [...code.matchAll(SQL_WRITE)].flatMap(
        ({ 0: verb, 1: schema = "", 2: name = "", index }) => {
          const table = `${schema}.${name}`.toLowerCase();
          const statement = statementAt(code, index);

          const onlyInserts =
            /^insert/i.test(verb) && !/\bdo\s+update\b/i.test(statement);

          return table.startsWith(`public.${PHASE_30_TABLE_PREFIX}`) ||
            PLATFORM_WRITES.has(table) ||
            (onlyInserts && PLATFORM_INSERTS.has(table)) ||
            isCarriedOver(index)
            ? []
            : [table];
        },
      );

      return [
        ...carrierProblems(file, code),
        ...[...new Set(writes)].map((table) => `${file}: writes ${table}`),
      ];
    });
}

function namesOf(node: ts.Node): string[] {
  const names: string[] = [];

  const visit = (inner: ts.Node) => {
    if (ts.isIdentifier(inner) || ts.isStringLiteralLike(inner)) {
      names.push(inner.text);
    }

    ts.forEachChild(inner, visit);
  };

  visit(node);

  return names;
}

function boundNames(name: ts.BindingName): string[] {
  return ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) =>
        ts.isBindingElement(element) ? boundNames(element.name) : [],
      );
}

const isFunction = (node: ts.Node) =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node);

function assignedNames(node: ts.Expression): string[] {
  if (
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node)
  ) {
    return assignedNames(node.expression);
  }

  return ts.isIdentifier(node) ||
    ts.isObjectLiteralExpression(node) ||
    ts.isArrayLiteralExpression(node)
    ? namesOf(node)
    : [];
}

function importedNames(tree: ts.Node): ReadonlyMap<string, string> {
  const names = new Map<string, string>();

  eachNode(tree, (node) => {
    if (ts.isImportSpecifier(node)) {
      names.set(node.name.text, (node.propertyName ?? node.name).text);
    }
  });

  return names;
}

export function inertIdentifierProblems(file: string, text: string): string[] {
  const tree = parse(file, text);
  const imported = importedNames(tree);
  const carriers = new Set<string>();

  const carries = (node: ts.Node) =>
    namesOf(node).some((name) => SOURCE_ID.test(name) || carriers.has(name));

  const keep = (names: readonly string[], value: ts.Node) => {
    if (!isFunction(value) && carries(value)) {
      for (const name of names) {
        carriers.add(name);
      }
    }
  };

  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
      keep(boundNames(node.name), node.initializer);
    }

    if (
      ts.isBinaryExpression(node) &&
      ASSIGNMENTS.has(node.operatorToken.kind)
    ) {
      keep(
        assignedNames(node.left),
        ts.isObjectLiteralExpression(node.left) ? node : node.right,
      );
    }

    if (
      ts.isBindingElement(node) &&
      SOURCE_ID.test(literalText(node.propertyName ?? node.name))
    ) {
      for (const name of boundNames(node.name)) {
        carriers.add(name);
      }
    }
  };

  for (let known = -1; known !== carriers.size;) {
    known = carriers.size;
    eachNode(tree, collect);
  }

  const problems = new Set<string>();

  eachNode(tree, (node) => {
    if (!ts.isCallExpression(node) || !node.arguments.some(carries)) {
      return;
    }

    const [first] = node.arguments;
    const written = node.expression.getText();
    let called = imported.get(written) ?? written;

    if (calledName(node.expression) === "rpc" && first !== undefined) {
      if (!ts.isStringLiteralLike(first)) {
        problems.add(`${file}: passes a source ID to an unnamed command`);

        return;
      }

      called = first.text;
    }

    if (EFFECT.test(called)) {
      problems.add(`${file}: passes a source ID to ${called}`);
    }
  });

  return [...problems];
}

const BINDING_FUNCTIONS = new Set([
  "recordSourceBinding",
  "lookUpSource",
  "findBoundPeople",
  "lookUpMoneyReference",
  "readProvenance",
]);

const passesLiveOwners = (ports: ts.Expression | undefined) =>
  ports !== undefined &&
  ts.isObjectLiteralExpression(ports) &&
  !ports.properties.some(ts.isSpreadAssignment) &&
  ports.properties.some(
    (property) =>
      ts.isPropertyAssignment(property) &&
      property.name.getText() === "owners" &&
      property.initializer.getText() === "LIVE_OWNERS",
  );

export function ownerProblems(file: string, text: string): string[] {
  const tree = parse(file, text);
  const imported = importedNames(tree);
  const problems = new Set<string>();

  eachNode(tree, (node) => {
    if (!ts.isIdentifier(node) || ts.isImportSpecifier(node.parent)) {
      return;
    }

    const name = imported.get(node.text) ?? node.text;

    if (!BINDING_FUNCTIONS.has(name)) {
      return;
    }

    const callee = ts.isPropertyAccessExpression(node.parent)
      ? node.parent
      : node;

    const call = callee.parent;

    if (
      !ts.isCallExpression(call) ||
      call.expression !== callee ||
      !passesLiveOwners(call.arguments[0])
    ) {
      problems.add(`${file}: uses ${name} without LIVE_OWNERS`);
    }
  });

  return [...problems];
}
