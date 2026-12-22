import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { assert, describe, expect, it } from "vitest";

import { repositoryGitEnvironment } from "../../../../../scripts/git/environment.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));

const SAFE_INSTANCEOF_ERROR_CLASSES = new Set([
  "ApiHttpError",
  "ConnectedAccountMismatchError",
  "CommentsForReaderError",
]);

const NEXT_RESPONSE_RAW_ERROR_ALLOWLIST = new Set([
  "packages/api/src/admin/contributions/posting-commands.ts",
  "packages/api/src/admin/members/invitations.ts",
  "packages/api/src/admin/posts/review.ts",
  "packages/api/src/admin/publication-policies.ts",
  "packages/api/src/posts/post.ts",
  "packages/api/src/posts/withdraw.ts",
  "packages/api/src/profile/withdraw.ts",
]);

const FALLBACK_RAW_ERROR_ALLOWLIST = new Set([
  "packages/api/src/admin/crm/detail/service.ts",
]);

function gitGrepFiles(pattern: string): string[] {
  const result = spawnSync(
    "git",
    [
      "grep",
      "-l",
      "-z",
      "-E",
      pattern,
      "--",
      "packages/api/src/*.ts",
      "packages/api/src/**/*.ts",
    ],
    {
      cwd: REPO_ROOT,
      encoding: "utf-8",
      env: { NODE_ENV: process.env.NODE_ENV, ...repositoryGitEnvironment() },
    },
  );

  if (result.status === 1) {
    return [];
  }

  if (result.status !== 0) {
    throw new Error(`git grep failed: ${result.stderr}`);
  }

  return result.stdout.split("\0").filter(Boolean);
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;

  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }

  return current;
}

function getBaseIdentifierName(expr: ts.Expression): string | null {
  const unwrapped = unwrapExpression(expr);

  if (ts.isIdentifier(unwrapped)) {
    return unwrapped.text;
  }

  if (ts.isPropertyAccessExpression(unwrapped)) {
    return unwrapped.name.text;
  }

  return null;
}

function isErrorLikeName(name: string | null): boolean {
  return name !== null && /^(?:error|err|cause|[a-zA-Z0-9_]*Error)$/.test(name);
}

function isSafeInstanceofCheck(
  expr: ts.Expression,
  baseExprText: string,
  sf: ts.SourceFile,
): boolean {
  const unwrapped = unwrapExpression(expr);

  if (ts.isBinaryExpression(unwrapped)) {
    if (unwrapped.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) {
      const left = unwrapExpression(unwrapped.left);
      const right = unwrapExpression(unwrapped.right);

      return (
        left.getText(sf) === baseExprText &&
        ts.isIdentifier(right) &&
        SAFE_INSTANCEOF_ERROR_CLASSES.has(right.text)
      );
    }

    if (
      unwrapped.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      return (
        isSafeInstanceofCheck(unwrapped.left, baseExprText, sf) ||
        isSafeInstanceofCheck(unwrapped.right, baseExprText, sf)
      );
    }
  }

  return false;
}

function isNegatedSafeInstanceofCheck(
  expr: ts.Expression,
  baseExprText: string,
  sf: ts.SourceFile,
): boolean {
  const unwrapped = unwrapExpression(expr);

  if (
    ts.isPrefixUnaryExpression(unwrapped) &&
    unwrapped.operator === ts.SyntaxKind.ExclamationToken
  ) {
    return isSafeInstanceofCheck(unwrapped.operand, baseExprText, sf);
  }

  if (
    ts.isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === ts.SyntaxKind.BarBarToken
  ) {
    return (
      isNegatedSafeInstanceofCheck(unwrapped.left, baseExprText, sf) ||
      isNegatedSafeInstanceofCheck(unwrapped.right, baseExprText, sf)
    );
  }

  return false;
}

function statementDefinitelyExits(stmt: ts.Statement): boolean {
  if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) {
    return true;
  }

  if (ts.isBlock(stmt)) {
    return stmt.statements.some((inner) => statementDefinitelyExits(inner));
  }

  if (ts.isIfStatement(stmt) && stmt.elseStatement) {
    return (
      statementDefinitelyExits(stmt.thenStatement) &&
      statementDefinitelyExits(stmt.elseStatement)
    );
  }

  return false;
}

function isInsideSafeInstanceofGuard(
  node: ts.Node,
  baseExprText: string,
  sf: ts.SourceFile,
): boolean {
  let current: ts.Node | undefined = node.parent;

  while (current !== undefined) {
    if (ts.isIfStatement(current)) {
      const inThen =
        current.thenStatement.pos <= node.pos &&
        node.end <= current.thenStatement.end;

      if (
        inThen &&
        isSafeInstanceofCheck(current.expression, baseExprText, sf)
      ) {
        return true;
      }

      const inElse =
        current.elseStatement !== undefined &&
        current.elseStatement.pos <= node.pos &&
        node.end <= current.elseStatement.end;

      if (
        inElse &&
        isNegatedSafeInstanceofCheck(current.expression, baseExprText, sf)
      ) {
        return true;
      }
    }

    if (ts.isBlock(current)) {
      for (const stmt of current.statements) {
        if (stmt.end > node.pos) {
          break;
        }

        if (
          ts.isIfStatement(stmt) &&
          isNegatedSafeInstanceofCheck(stmt.expression, baseExprText, sf) &&
          statementDefinitelyExits(stmt.thenStatement)
        ) {
          return true;
        }
      }
    }

    current = current.parent;
  }

  return false;
}

function isInsideSanitizerCall(node: ts.Node, sf: ts.SourceFile): boolean {
  let current: ts.Node | undefined = node.parent;

  while (current !== undefined) {
    if (
      ts.isCallExpression(current) &&
      ts.isIdentifier(current.expression) &&
      current.expression.text === "toSafeDemoError"
    ) {
      return true;
    }

    if (
      ts.isCallExpression(current) &&
      current.expression.getText(sf) === "NextResponse.json"
    ) {
      return false;
    }

    current = current.parent;
  }

  return false;
}

function findDirectNextResponseErrorMessageHits(
  fileName: string,
  source: string,
): string[] {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
  );

  const hits: string[] = [];

  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "NextResponse" &&
      node.expression.name.text === "json" &&
      node.arguments.length > 0
    ) {
      const bodyArg = node.arguments[0];
      assert.isDefined(bodyArg);

      const walkBody = (inner: ts.Node) => {
        if (
          ts.isPropertyAccessExpression(inner) &&
          inner.name.text === "message"
        ) {
          const base = unwrapExpression(inner.expression);

          if (isErrorLikeName(getBaseIdentifierName(base))) {
            const baseText = base.getText(sf);

            if (
              !isInsideSafeInstanceofGuard(inner, baseText, sf) &&
              !isInsideSanitizerCall(inner, sf)
            ) {
              const { line } = sf.getLineAndCharacterOfPosition(
                inner.getStart(sf),
              );

              hits.push(`${fileName}:${line + 1} (${inner.getText(sf)})`);
            }
          }
        }

        ts.forEachChild(inner, walkBody);
      };

      walkBody(bodyArg);
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);

  return hits;
}

function findErrorMessageAsFallbackHits(
  fileName: string,
  source: string,
): string[] {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
  );

  const hits: string[] = [];

  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === "toApiHttpError" ||
        node.expression.text === "toErrorResponse") &&
      node.arguments.length >= 2
    ) {
      const fallbackArg = node.arguments[1];
      assert.isDefined(fallbackArg);

      const walkArg = (inner: ts.Node) => {
        if (
          ts.isPropertyAccessExpression(inner) &&
          inner.name.text === "message"
        ) {
          const base = unwrapExpression(inner.expression);

          if (isErrorLikeName(getBaseIdentifierName(base))) {
            const { line } = sf.getLineAndCharacterOfPosition(
              inner.getStart(sf),
            );

            hits.push(`${fileName}:${line + 1} (${inner.getText(sf)})`);
          }
        }

        ts.forEachChild(inner, walkArg);
      };

      walkArg(fallbackArg);
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);

  return hits;
}

describe("API error response hygiene structural guard (AL-2671)", () => {
  it("detector catches raw error.message inside NextResponse.json and permits ApiHttpError and Zod issue messages", () => {
    const unsafeSnippet = `
      import { NextResponse } from "next/server";
      export function bad(error: { message: string }, res: { error?: { message: string } }, authorError: unknown, retry: boolean) {
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        if (res.error) return NextResponse.json({ error: res.error?.message }, { status: 409 });
        if (error instanceof ApiHttpError || error instanceof Error) {
          return NextResponse.json({ error: error.message }, { status: 500 });
        }
        if (!(authorError instanceof ApiHttpError)) {
          if (retry) return null;
        }
        return NextResponse.json({ error: (authorError as Error).message }, { status: 500 });
      }
    `;

    expect(
      findDirectNextResponseErrorMessageHits(
        "synthetic-unsafe.ts",
        unsafeSnippet,
      ),
    ).toHaveLength(4);

    const safeSnippet = `
      import { NextResponse } from "next/server";
      export function good(error: unknown, cause: unknown, parsed: { error: { issues: { message: string }[] } }) {
        if (error instanceof ApiHttpError && error.status === 400) {
          return NextResponse.json({ error: error.message }, { status: error.status });
        }
        if (!(cause instanceof CommentsForReaderError)) {
          throw cause;
        }
        return NextResponse.json(
          { error: cause.message, validation: parsed.error.issues[0]?.message ?? "Invalid" },
          { status: 400 },
        );
      }
    `;

    expect(
      findDirectNextResponseErrorMessageHits("synthetic-safe.ts", safeSnippet),
    ).toEqual([]);
  });

  it("prevents handlers under packages/api/src from returning raw error.message directly in NextResponse.json outside the shrink-only allowlist", () => {
    const matchedFiles = gitGrepFiles("NextResponse\\.json");
    const filesWithHits = new Set<string>();
    const unexpectedHits: string[] = [];

    for (const relativeFile of matchedFiles) {
      const source = readFileSync(path.join(REPO_ROOT, relativeFile), "utf-8");
      const hits = findDirectNextResponseErrorMessageHits(relativeFile, source);

      if (hits.length > 0) {
        filesWithHits.add(relativeFile);

        if (!NEXT_RESPONSE_RAW_ERROR_ALLOWLIST.has(relativeFile)) {
          unexpectedHits.push(...hits);
        }
      }
    }

    expect(
      unexpectedHits,
      "Direct raw error.message in NextResponse.json is forbidden; map errors through toErrorResponse or fixed safe messages.",
    ).toEqual([]);

    const staleAllowlist = [...NEXT_RESPONSE_RAW_ERROR_ALLOWLIST].filter(
      (entry) => !filesWithHits.has(entry),
    );

    expect(
      staleAllowlist,
      "Shrink NEXT_RESPONSE_RAW_ERROR_ALLOWLIST when a previously allowlisted file is cleaned up.",
    ).toEqual([]);
  });

  it("prevents callers under packages/api/src from passing raw error.message as fallbackMessage to toApiHttpError or toErrorResponse outside the shrink-only allowlist", () => {
    const matchedFiles = gitGrepFiles("(toApiHttpError|toErrorResponse)\\(");
    const filesWithHits = new Set<string>();
    const unexpectedHits: string[] = [];

    for (const relativeFile of matchedFiles) {
      const source = readFileSync(path.join(REPO_ROOT, relativeFile), "utf-8");
      const hits = findErrorMessageAsFallbackHits(relativeFile, source);

      if (hits.length > 0) {
        filesWithHits.add(relativeFile);

        if (!FALLBACK_RAW_ERROR_ALLOWLIST.has(relativeFile)) {
          unexpectedHits.push(...hits);
        }
      }
    }

    expect(
      unexpectedHits,
      "Never pass raw error.message as fallbackMessage to toApiHttpError or toErrorResponse; supply a fixed safe fallback string.",
    ).toEqual([]);

    const staleAllowlist = [...FALLBACK_RAW_ERROR_ALLOWLIST].filter(
      (entry) => !filesWithHits.has(entry),
    );

    expect(
      staleAllowlist,
      "Shrink FALLBACK_RAW_ERROR_ALLOWLIST when a previously allowlisted file is cleaned up.",
    ).toEqual([]);
  });
});
