import { readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

function hasUnmarkedQuery(tree: ts.SourceFile, checker?: ts.TypeChecker) {
  if (!/react-query|refetchInterval|useQuery|queryOptions/.test(tree.text))
    return false;
  const queryFunctions = new Set([
    "useQuery",
    "useInfiniteQuery",
    "useSuspenseQuery",
    "useSuspenseInfiniteQuery",
    "queryOptions",
    "infiniteQueryOptions",
  ]);
  for (const statement of tree.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== "@tanstack/react-query"
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings))
      for (const spec of bindings.elements) {
        if (spec.propertyName && queryFunctions.has(spec.propertyName.text))
          queryFunctions.add(spec.name.text);
      }
  }
  function field(p: ts.ObjectLiteralElementLike) {
    return p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name))
      ? p.name.text
      : undefined;
  }
  function properties(
    expression: ts.Expression,
    seen = new Set<ts.Node>(),
  ): ts.ObjectLiteralElementLike[] | undefined {
    if (seen.has(expression)) return undefined;
    const visited = new Set(seen).add(expression);
    if (
      ts.isAsExpression(expression) ||
      ts.isSatisfiesExpression(expression) ||
      ts.isParenthesizedExpression(expression)
    )
      return properties(expression.expression, visited);
    if (ts.isIdentifier(expression) && checker) {
      let symbol = checker.getSymbolAtLocation(expression);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias)
        symbol = checker.getAliasedSymbol(symbol);
      const decl = symbol?.valueDeclaration;
      if (
        !decl ||
        !ts.isVariableDeclaration(decl) ||
        !(decl.parent.flags & ts.NodeFlags.Const) ||
        !decl.initializer
      )
        return undefined;
      return properties(decl.initializer, visited);
    }
    if (!ts.isObjectLiteralExpression(expression)) return undefined;
    const fields: ts.ObjectLiteralElementLike[] = [];
    for (const p of expression.properties) {
      if (ts.isSpreadAssignment(p)) {
        const spread = properties(p.expression, visited);
        if (!spread) return undefined;
        fields.push(...spread);
      } else if (field(p)) fields.push(p);
      else return undefined;
    }
    return fields;
  }
  function check(expression: ts.Expression) {
    const fields = properties(expression);
    if (!fields) return true;
    // In an object literal the last property wins, including properties from spreads.
    const effective = new Map(fields.map((p) => [field(p), p]));
    const interval = effective.get("refetchInterval");
    if (
      !interval ||
      (ts.isPropertyAssignment(interval) &&
        interval.initializer.kind === ts.SyntaxKind.FalseKeyword)
    )
      return false;
    const fn = effective.get("queryFn");
    function marked(n: ts.Node): boolean {
      if (ts.isIdentifier(n) && n.text === "backgroundApiFetch") return true;
      return ts.forEachChild(n, (c) => marked(c) || undefined) === true;
    }
    return !fn || !marked(fn);
  }
  function visit(node: ts.Node): boolean {
    if (ts.isCallExpression(node)) {
      const name = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : undefined;
      if (name && queryFunctions.has(name)) {
        const options = node.arguments[0];
        if (!options || check(options)) return true;
      }
    }
    if (
      ts.isObjectLiteralExpression(node) &&
      node.properties.some((p) => field(p) === "refetchInterval") &&
      check(node)
    )
      return true;
    return ts.forEachChild(node, (child) => visit(child) || undefined) === true;
  }
  return visit(tree);
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name.startsWith(".") || entry.name === "node_modules"
        ? []
        : sources(file);
    return /\\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

it("marks each polling query in the three product apps as background activity", () => {
  const files = ["admin", "donor", "missionary"].flatMap((app) =>
    sources("apps/" + app),
  );
  const program = ts.createProgram(files, {
    noResolve: true,
    noLib: true,
    types: [],
    jsx: ts.JsxEmit.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
  });
  const checker = program.getTypeChecker();
  expect(
    files.filter((f) => hasUnmarkedQuery(program.getSourceFile(f)!, checker)),
  ).toEqual([]);
}, 30_000);

it.each([
  "useQuery({refetchInterval, queryFn: foreground})",
  "useQuery({...options, queryFn: foreground})",
  "useQuery(options)",
  "useQuery({[key]: interval, queryFn: foreground})",
])("rejects unverified polling options in %s", (source) => {
  expect(
    hasUnmarkedQuery(
      ts.createSourceFile("query.ts", source, ts.ScriptTarget.Latest, true),
    ),
  ).toBe(true);
});
