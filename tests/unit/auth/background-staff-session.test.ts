import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

function unmarkedQueries(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name.startsWith(".") || entry.name === "node_modules"
        ? []
        : unmarkedQueries(file);
    if (!/\.tsx?$/.test(entry.name)) return [];
    const source = readFileSync(file, "utf8");
    if (!source.includes("refetchInterval")) return [];
    const tree = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    const missing: string[] = [];
    function visit(node: ts.Node) {
      if (
        ts.isObjectLiteralExpression(node) &&
        node.properties.some(
          (p) =>
            ts.isPropertyAssignment(p) &&
            p.name.getText(tree) === "refetchInterval" &&
            p.initializer.kind !== ts.SyntaxKind.FalseKeyword,
        )
      ) {
        const query = node.properties.find(
          (p) => p.name?.getText(tree) === "queryFn",
        );
        if (!query?.getText(tree).includes("backgroundApiFetch"))
          missing.push(file);
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
    return missing;
  });
}
it("marks each polling query in the three product apps as background activity", () => {
  expect(
    ["admin", "donor", "missionary"].flatMap((app) =>
      unmarkedQueries("apps/" + app),
    ),
  ).toEqual([]);
});
