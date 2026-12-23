import ts from "typescript";

import { calledName, parse } from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { PHASE_30_TABLE_PREFIX } from "../issue-2546/harness";
import { withoutComments } from "../issue-2546/source-rules";

const RETIRED_CARRIER =
  /crm_?(?:record_?links?|merge_?candidates?)|twenty[_-]?(?:object|record|crm)|_twenty_|[/@-]twenty\b|\btwenty\//i;

const SQL_WRITE =
  /\b(?:insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?)\s+(?:only\s+)?"?(public|private|authz|cms|platform|tenant_guard)"?\."?(\w+)"?/gi;

const SQL_TEXT =
  /\b(?:insert\s+into|delete\s+from|merge\s+into|update\s+\S+\s+set)\b/i;

const PLAIN_FROM = new Set(["Array", "Buffer", "Object", "Uint8Array"]);

const SOURCE_ID =
  /^(?:p_)?(?:source|external|provider|legacy)_?(?:object|record)?_?id$/i;

const EFFECT =
  /charge|refund|updat|contact|capture|payment|invoice|subscri|email|sms|send|notif|messag|enrol/i;

const PLATFORM_WRITES = new Set(["public.field_policies"]);

export function carrierProblems(file: string, text: string): string[] {
  return RETIRED_CARRIER.test(text)
    ? [`${file}: names the binding carrier, merge candidates or Twenty`]
    : [];
}

export function writeProblems(file: string, text: string): string[] {
  const problems = new Set<string>();

  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "from" &&
      !PLAIN_FROM.has(node.expression.expression.getText())
    ) {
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

    ts.forEachChild(node, visit);
  };

  visit(parse(file, text));

  return [...problems];
}

export function migrationProblems(migrations: Sources): string[] {
  return [...migrations]
    .filter(([, sql]) => sql.includes(PHASE_30_TABLE_PREFIX))
    .flatMap(([file, sql]) => {
      const code = withoutComments(sql);

      const writes = [...code.matchAll(SQL_WRITE)].flatMap(
        ([, schema = "", name = ""]) => {
          const table = `${schema}.${name}`.toLowerCase();

          return table.startsWith(`public.${PHASE_30_TABLE_PREFIX}`) ||
            PLATFORM_WRITES.has(table)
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

export function inertIdentifierProblems(file: string, text: string): string[] {
  const tree = parse(file, text);
  const carriers = new Set<string>();

  const carries = (node: ts.Node) =>
    namesOf(node).some((name) => SOURCE_ID.test(name) || carriers.has(name));

  const collect = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      !ts.isArrowFunction(node.initializer) &&
      !ts.isFunctionExpression(node.initializer) &&
      ts.isIdentifier(node.name) &&
      carries(node.initializer)
    ) {
      carriers.add(node.name.text);
    }

    if (
      ts.isBindingElement(node) &&
      SOURCE_ID.test((node.propertyName ?? node.name).getText())
    ) {
      for (const name of boundNames(node.name)) {
        carriers.add(name);
      }
    }

    ts.forEachChild(node, collect);
  };

  for (let known = -1; known !== carriers.size;) {
    known = carriers.size;
    collect(tree);
  }

  const problems = new Set<string>();

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const [first] = node.arguments;

      const called =
        calledName(node.expression) === "rpc" &&
        first !== undefined &&
        ts.isStringLiteralLike(first)
          ? first.text
          : node.expression.getText();

      if (EFFECT.test(called) && node.arguments.some(carries)) {
        problems.add(`${file}: passes a source ID to ${called}`);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(tree);

  return [...problems];
}
