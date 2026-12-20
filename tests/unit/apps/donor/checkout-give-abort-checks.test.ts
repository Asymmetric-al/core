import { readFileSync } from "node:fs";

import ts from "typescript";
import { assert, describe, expect, it } from "vitest";

const FILE = new URL(
  "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-client.tsx",
  import.meta.url,
);

const source = ts.createSourceFile(
  "checkout-client.tsx",
  readFileSync(FILE, "utf-8"),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);

function arrowBody(name: string): ts.Block {
  let found: ts.Block | null = null;

  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer &&
      ts.isArrowFunction(node.initializer) &&
      ts.isBlock(node.initializer.body)
    ) {
      found = node.initializer.body;
    }

    ts.forEachChild(node, visit);
  };

  visit(source);

  if (found === null) {
    throw new Error(`${name} not found`);
  }

  return found;
}

function isGoneCheck(statement: ts.Statement | undefined): boolean {
  if (!statement || !ts.isIfStatement(statement)) {
    return false;
  }

  const test = statement.expression;
  const then = statement.thenStatement;

  const returns =
    ts.isReturnStatement(then) ||
    (ts.isBlock(then) &&
      then.statements.length === 1 &&
      then.statements.every((entry) => ts.isReturnStatement(entry)));

  return (
    returns &&
    ts.isCallExpression(test) &&
    ts.isIdentifier(test.expression) &&
    test.expression.text === "gone" &&
    test.arguments.length === 0
  );
}

function awaitsWithoutCheck(body: ts.Block): string[] {
  const missing: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isAwaitExpression(node)) {
      let statement: ts.Node = node;

      while (!ts.isBlock(statement.parent)) {
        statement = statement.parent;
      }

      const block = statement.parent;
      const statements: readonly ts.Node[] = block.statements;
      const index = statements.indexOf(statement);
      assert.notStrictEqual(index, -1);
      const next = block.statements[index + 1];

      const ends =
        next === undefined ||
        (ts.isReturnStatement(next) && next.expression === undefined);

      if (!isGoneCheck(next) && !ends) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        missing.push(`line ${line + 1}: ${node.getText().slice(0, 60)}`);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(body);

  return missing;
}

describe("AL-2681 part C-3 fix round R1 (c), issue 2857 item 72: after every await of a submission, a form that went away stops before any effect", () => {
  it.each(["give", "confirmWith"])(
    "each await in %s is followed by the gone() check, or ends the submission",
    (name) => {
      const body = arrowBody(name);
      expect(body.getText()).toMatch(/\bawait\b/);
      expect(awaitsWithoutCheck(body)).toEqual([]);
    },
  );

  it("an await inside a condition does not hide one: markHandedOut's answer is read before its branch", () => {
    expect(arrowBody("give").getText()).not.toMatch(/if \(!\(await /);
  });
});
