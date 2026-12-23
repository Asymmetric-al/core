import ts from "typescript";

import {
  calledName,
  importsOf,
  parse,
  resolve,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";

export const SEGMENT = "apps/admin/app/(app)/granted/data-tools/";

const PAGE_SHELL = "@asym/ui/components/primitives/page-shell";

const SHARED_TABLES = new Map([
  ["@asym/ui/components/shadcn/data-table", new Set(["DataTableResponsive"])],
  ["@asym/ui/components/shadcn/data-grid", new Set(["DataGrid"])],
  ["@asym/ui/components/primitives/task-list", new Set<string>()],
]);

const TABLE_MODULE =
  /(?:^|[/-])(?:data-)?(?:table|tables|grid|grids|task-list)(?:[/.-]|$)/i;

const TABLE_LIBRARY = /^(?:@tanstack\/|ag-grid|react-data-grid|@glideapps\/)/;

const TABLE_NAME = /(?:Table|DataGrid|TaskList)$/;
const TABLE_TAGS = new Set(["table", "thead", "tbody", "tr", "td", "th"]);
const TABLE_ROLES = new Set(["table", "grid", "treegrid"]);

const isRouteFile = (file: string, name: string) =>
  new RegExp(`/${name}\\.(?:tsx?|jsx?)$`).test(file);

const segmentOf = (file: string) => /^apps\/[^/]+\/app\/(.+)$/.exec(file)?.[1];

const inDataTools = (file: string) =>
  segmentOf(file)
    ?.split("/")
    .slice(0, -1)
    .some((part) => part.replace(/^\(\.{1,3}\)+/, "") === "data-tools") ===
  true;

function renders(text: string, file: string, name: string): boolean {
  let found = false;

  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      node.tagName.getText() === name
    ) {
      found = true;
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, text));

  return found;
}

function shellProblems(sources: Sources): string[] {
  const layout = `${SEGMENT}layout.tsx`;
  const text = sources.get(layout) ?? "";
  const files = [...sources.keys()].filter(inDataTools);

  return [
    ...(importsOf(text).includes(PAGE_SHELL) &&
    renders(text, layout, "PageShell") &&
    /\{\s*children\s*\}\s*(?:<\/div>\s*)*<\/PageShell>/.test(text)
      ? []
      : [`${layout} does not render its pages in PageShell`]),
    ...files.flatMap((file) =>
      isRouteFile(file, "page") &&
      (!file.startsWith(SEGMENT) || /\/@|\/\(\.{1,3}\)/.test(file))
        ? [`${file} is outside the segment's PageShell`]
        : [],
    ),
  ];
}

function reachedFrom(sources: Sources): string[] {
  const reached = new Set(
    [...sources.keys()].filter((file) => file.startsWith(SEGMENT)),
  );

  for (const file of reached) {
    for (const specifier of importsOf(sources.get(file) ?? "")) {
      const imported = resolve(sources, file, specifier);

      if (imported?.startsWith("apps/admin/") === true) {
        reached.add(imported);
      }
    }
  }

  return [...reached];
}

function tableProblems(file: string, text: string): string[] {
  const problems: string[] = [];

  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const from = node.moduleSpecifier.text;
      const shared = SHARED_TABLES.get(from);

      const typeOnly = ts.isImportDeclaration(node)
        ? node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
        : node.isTypeOnly;

      if (
        !typeOnly &&
        shared === undefined &&
        (TABLE_MODULE.test(from) || TABLE_LIBRARY.test(from))
      ) {
        problems.push(`${file} imports ${from}`);
      }

      if (!typeOnly && shared !== undefined && shared.size > 0) {
        const bindings = ts.isImportDeclaration(node)
          ? node.importClause?.namedBindings
          : undefined;

        const names =
          bindings !== undefined && ts.isNamedImports(bindings)
            ? bindings.elements.map((element) =>
                (element.propertyName ?? element.name).getText(),
              )
            : ["everything"];

        problems.push(
          ...names
            .filter((name) => !shared.has(name))
            .map((name) => `${file} imports ${name} from ${from}`),
        );
      }
    }

    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText();

      if (TABLE_TAGS.has(tag)) {
        problems.push(`${file} renders a raw ${tag}`);
      }

      if (tag === "PageShell" && file !== `${SEGMENT}layout.tsx`) {
        problems.push(`${file} renders a second PageShell`);
      }
    }

    if (
      ts.isJsxAttribute(node) &&
      node.name.getText() === "role" &&
      node.initializer !== undefined &&
      ts.isStringLiteral(node.initializer) &&
      TABLE_ROLES.has(node.initializer.text)
    ) {
      problems.push(`${file} builds its own ${node.initializer.text}`);
    }

    if (
      (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name) &&
      TABLE_NAME.test(node.name.text)
    ) {
      problems.push(`${file} defines ${node.name.text}`);
    }

    if (
      ts.isCallExpression(node) &&
      calledName(node.expression) === "useReactTable"
    ) {
      problems.push(`${file} builds its own table`);
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, text));

  return problems;
}

export function routeProblems(sources: Sources): string[] {
  return [
    ...shellProblems(sources),
    ...reachedFrom(sources)
      .filter((file) => /(?:^|\/)data-tools\//.test(file))
      .flatMap((file) => tableProblems(file, sources.get(file) ?? "")),
  ];
}
