import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      return ["node_modules", "dist", "tests", ".turbo"].includes(entry.name)
        ? []
        : sources(file);
    }

    return /(?<!\.test)\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

function readsBearer(file: string, text: string): boolean {
  if (!/authorization/i.test(text)) {
    return false;
  }

  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

  function visit(node: ts.Node, parentOwner?: string): boolean {
    const owner = ts.isFunctionDeclaration(node)
      ? node.name?.text
      : parentOwner;

    if (ts.isCallExpression(node)) {
      const access = node.expression;
      const key = node.arguments[0];

      if (
        ts.isPropertyAccessExpression(access) &&
        access.name.text === "get" &&
        key &&
        ts.isStringLiteralLike(key) &&
        key.text.toLowerCase() === "authorization"
      ) {
        return !(
          file === "packages/api/src/auth/auth-links.ts" &&
          owner === "visitorForwardingFetch" &&
          access.expression.getText(tree) === "headers"
        );
      }
    }

    if (
      ts.isPropertyAccessExpression(node) &&
      /(?:^|\.)headers$/i.test(node.expression.getText(tree)) &&
      node.name.text.toLowerCase() === "authorization"
    ) {
      return true;
    }

    if (
      ts.isElementAccessExpression(node) &&
      /(?:^|\.)headers$/i.test(node.expression.getText(tree)) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text.toLowerCase() === "authorization"
    ) {
      return true;
    }

    return (
      ts.forEachChild(node, (child) => visit(child, owner) || undefined) ===
      true
    );
  }

  return visit(tree);
}

test("reads inbound bearer headers in one shared module", () => {
  const readers = ["packages/auth", "packages/api/src"]
    .flatMap(sources)
    .flatMap((source) => {
      const file = source.split(path.sep).join("/");

      return readsBearer(file, readFileSync(file, "utf-8")) ? [file] : [];
    });

  expect(readers.sort()).toEqual(["packages/auth/bearer.ts"]);
});

test.each([
  "headers.get('Authorization')",
  'headers.get("authorization")',
  "headers.get(`authorization`)",
  "request.headers.authorization",
  "headers['Authorization']",
])("detects %s outside the outgoing reader", (expression) => {
  expect(
    readsBearer(
      "packages/api/src/auth/auth-links.ts",
      `function other() { return ${expression} }`,
    ),
  ).toBe(true);
});
