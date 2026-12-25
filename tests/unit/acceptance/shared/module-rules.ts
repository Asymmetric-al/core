import ts from "typescript";

import { importsOf, parse } from "./phase-30-sources";
import type { Sources } from "./phase-30-sources";

export interface ModuleRules {
  readonly folder: string;
  readonly ownFile: RegExp;
  readonly imports: ReadonlyMap<string, ReadonlySet<string>>;
  readonly globals: ReadonlySet<string>;
  readonly characters: ReadonlySet<string>;
  readonly refusesHiddenCode?: true;
}

function importProblems(
  tree: ts.SourceFile,
  { ownFile, imports }: ModuleRules,
): string[] {
  return tree.statements.flatMap((statement) => {
    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      !ownFile.test(statement.moduleSpecifier.text)
    ) {
      return [`exports from ${statement.moduleSpecifier.text}`];
    }

    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      return [];
    }

    const { text } = statement.moduleSpecifier;
    const names = imports.get(text);

    if (ownFile.test(text)) {
      return [];
    }

    if (names === undefined) {
      return [`imports ${text}`];
    }

    const { importClause } = statement;

    if (importClause === undefined) {
      return [];
    }

    const { namedBindings } = importClause;

    if (
      importClause.name !== undefined ||
      namedBindings === undefined ||
      !ts.isNamedImports(namedBindings)
    ) {
      return [`imports all of ${text}`];
    }

    return namedBindings.elements
      .map(({ name, propertyName }) => (propertyName ?? name).text)
      .filter((name) => !names.has(name))
      .map((name) => `imports ${name} from ${text}`);
  });
}

function globalProblems(
  file: string,
  text: string,
  { globals }: ModuleRules,
): string[] {
  const options: ts.CompilerOptions = {
    noLib: true,
    noResolve: true,
    types: [],
    target: ts.ScriptTarget.Latest,
  };

  const tree = parse(file, text);
  const host = ts.createCompilerHost(options);

  const program = ts.createProgram([file], options, {
    ...host,
    getSourceFile: (name) => (name === file ? tree : undefined),
  });

  const problems = program.getSemanticDiagnostics(tree).flatMap((found) => {
    const [, name] =
      /^Cannot find name '([^':]+)'/.exec(
        ts.flattenDiagnosticMessageText(found.messageText, "\n"),
      ) ?? [];

    return name === undefined || globals.has(name) ? [] : [`uses ${name}`];
  });

  return [...new Set(problems)];
}

function wordProblems(
  tree: ts.SourceFile,
  { characters }: ModuleRules,
): string[] {
  const problems: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === "globalThis") {
      problems.push("uses globalThis");
    }

    if (ts.isStringLiteralLike(node) && characters.has(node.text)) {
      problems.push(`states the character ${JSON.stringify(node.text)}`);
    }

    ts.forEachChild(node, visit);
  };

  visit(tree);

  return problems;
}

function hiddenCodeProblems(
  tree: ts.SourceFile,
  { refusesHiddenCode }: ModuleRules,
): string[] {
  const problems: string[] = [];

  const visit = (node: ts.Node) => {
    if (
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      node.text === "constructor"
    ) {
      problems.push("uses constructor");
    }

    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      problems.push("loads code at run time");
    }

    if (node.kind === ts.SyntaxKind.DeclareKeyword) {
      problems.push("declares what it does not import");
    }

    if (
      ts.isMetaProperty(node) &&
      node.keywordToken === ts.SyntaxKind.ImportKeyword
    ) {
      problems.push("uses import.meta");
    }

    ts.forEachChild(node, visit);
  };

  if (refusesHiddenCode === true) {
    visit(tree);

    if (tree.text.includes("@ts-")) {
      problems.push("silences the type check");
    }
  }

  return problems;
}

export function moduleProblems(sources: Sources, rules: ModuleRules): string[] {
  return [...sources]
    .filter(([file]) => file.startsWith(rules.folder))
    .flatMap(([file, text]) => {
      const tree = parse(file, text);

      const loaded = importsOf(text).filter(
        (specifier) =>
          !tree.statements.some(
            (statement) =>
              (ts.isImportDeclaration(statement) ||
                ts.isExportDeclaration(statement)) &&
              statement.moduleSpecifier !== undefined &&
              ts.isStringLiteral(statement.moduleSpecifier) &&
              statement.moduleSpecifier.text === specifier,
          ),
      );

      return [
        ...importProblems(tree, rules),
        ...loaded.map((specifier) => `loads ${specifier} at run time`),
        ...globalProblems(file, text, rules),
        ...wordProblems(tree, rules),
        ...hiddenCodeProblems(tree, rules),
      ].map((problem) => `${file}: ${problem}`);
    });
}
