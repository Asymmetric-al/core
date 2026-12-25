import path from "node:path";

import ts from "typescript";

export type ReadFile = (file: string) => string;

const NOTHING_DECLARED: ReadonlyMap<string, ts.Node> = new Map();

const MODULE_ENDINGS = ["", ".ts", ".tsx", ".mts", ".mjs", ".js", "/index.ts"];

function namesIn(name: ts.BindingName): string[] {
  return ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) =>
        ts.isOmittedExpression(element) ? [] : namesIn(element.name),
      );
}

const READS = new Set([
  "at",
  "every",
  "filter",
  "find",
  "flatMap",
  "forEach",
  "includes",
  "indexOf",
  "join",
  "length",
  "map",
  "reduce",
  "slice",
  "some",
]);

const isWrapped = (node: ts.Node) =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node);

const outermost = (node: ts.Node): ts.Node =>
  isWrapped(node.parent) ? outermost(node.parent) : node;

function isWritten(node: ts.Node) {
  const { parent } = node;

  return (
    (ts.isBinaryExpression(parent) &&
      parent.left === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
    ts.isPostfixUnaryExpression(parent) ||
    (ts.isPrefixUnaryExpression(parent) &&
      (parent.operator === ts.SyntaxKind.PlusPlusToken ||
        parent.operator === ts.SyntaxKind.MinusMinusToken)) ||
    ts.isDeleteExpression(parent)
  );
}

const isOnlyAName = (name: ts.Identifier) =>
  (ts.isPropertyAccessExpression(name.parent) ||
    ts.isPropertyAssignment(name.parent) ||
    ts.isVariableDeclaration(name.parent) ||
    ts.isParameter(name.parent)) &&
  name.parent.name === name;

function isRead(name: ts.Identifier) {
  const node = outermost(name);
  const { parent } = node;

  if (ts.isPropertyAccessExpression(parent)) {
    return READS.has(parent.name.text) && !isWritten(outermost(parent));
  }

  if (ts.isElementAccessExpression(parent)) {
    return !isWritten(outermost(parent));
  }

  return (
    ts.isSpreadElement(parent) ||
    ts.isReturnStatement(parent) ||
    ts.isForOfStatement(parent) ||
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isTypeQueryNode(parent)
  );
}

export class SourceTree {
  readonly #files: ReadonlySet<string>;
  readonly #read: ReadFile;
  readonly #modules = new Map<string, ts.SourceFile>();
  readonly #declared = new WeakMap<ts.Node, Map<string, ts.Node>>();
  readonly #named = new WeakMap<ts.SourceFile, Map<string, ts.Identifier[]>>();

  constructor(files: ReadonlySet<string>, read: ReadFile) {
    this.#files = files;
    this.#read = read;
  }

  parse(file: string) {
    return ts.createSourceFile(
      file,
      this.#read(file),
      ts.ScriptTarget.Latest,
      true,
    );
  }

  #imported(from: ts.Node, specifier: ts.Expression | undefined) {
    const name =
      specifier && ts.isStringLiteral(specifier) ? specifier.text : "";

    const base = path.posix.join(from.getSourceFile().fileName, "..", name);

    const file = name.startsWith(".")
      ? MODULE_ENDINGS.map((ending) => base + ending).find((candidate) =>
          this.#files.has(candidate),
        )
      : undefined;

    const source =
      file === undefined
        ? undefined
        : (this.#modules.get(file) ?? this.parse(file));

    if (source) {
      this.#modules.set(source.fileName, source);
    }

    return source;
  }

  #declarationsIn(scope: ts.Node) {
    if (!(
      ts.isSourceFile(scope) ||
      ts.isBlock(scope) ||
      ts.isFunctionLike(scope) ||
      ts.isIterationStatement(scope, false) ||
      ts.isCatchClause(scope)
    )) {
      return NOTHING_DECLARED;
    }

    const earlier = this.#declared.get(scope);

    if (earlier) {
      return earlier;
    }

    const names = new Map<string, ts.Node>();

    const add = (list: ts.VariableDeclarationList) => {
      for (const variable of list.declarations) {
        for (const name of namesIn(variable.name)) {
          names.set(name, variable);
        }
      }
    };

    if (ts.isFunctionLike(scope)) {
      for (const parameter of scope.parameters) {
        for (const name of namesIn(parameter.name)) {
          names.set(name, parameter);
        }
      }
    } else if (ts.isCatchClause(scope) && scope.variableDeclaration) {
      for (const name of namesIn(scope.variableDeclaration.name)) {
        names.set(name, scope);
      }
    } else if (
      (ts.isForStatement(scope) ||
        ts.isForOfStatement(scope) ||
        ts.isForInStatement(scope)) &&
      scope.initializer &&
      ts.isVariableDeclarationList(scope.initializer)
    ) {
      for (const variable of scope.initializer.declarations) {
        for (const name of namesIn(variable.name)) {
          names.set(name, scope);
        }
      }
    } else if (ts.isSourceFile(scope) || ts.isBlock(scope)) {
      for (const statement of scope.statements) {
        if (ts.isVariableStatement(statement)) {
          add(statement.declarationList);
        } else if (ts.isFunctionDeclaration(statement) && statement.name) {
          names.set(statement.name.text, statement);
        } else if (ts.isImportDeclaration(statement)) {
          const bindings = statement.importClause?.namedBindings;

          if (bindings && ts.isNamedImports(bindings)) {
            for (const element of bindings.elements) {
              names.set(element.name.text, element);
            }
          }
        }
      }
    }

    this.#declared.set(scope, names);

    return names;
  }

  #exported(
    name: string,
    source: ts.SourceFile,
    seen: Set<string>,
  ): ts.Node | undefined {
    const key = `${source.fileName} ${name}`;

    if (seen.has(key)) {
      return undefined;
    }

    seen.add(key);

    const local = this.#declarationsIn(source).get(name);

    if (local) {
      return ts.isImportSpecifier(local) ? this.#followed(local, seen) : local;
    }

    let declaration: ts.Node | undefined;

    for (const statement of source.statements) {
      if (!declaration && ts.isExportDeclaration(statement)) {
        const from = this.#imported(statement, statement.moduleSpecifier);
        const clause = statement.exportClause;

        const element =
          clause && ts.isNamedExports(clause)
            ? clause.elements.find((entry) => entry.name.text === name)
            : undefined;

        const original = (element?.propertyName ?? element?.name)?.text ?? name;

        declaration =
          from && (element !== undefined || !clause)
            ? this.#exported(original, from, seen)
            : undefined;
      }
    }

    return declaration;
  }

  #followed(specifier: ts.ImportSpecifier, seen = new Set<string>()) {
    const source = this.#imported(
      specifier,
      specifier.parent.parent.parent.moduleSpecifier,
    );

    return (
      source &&
      this.#exported(
        (specifier.propertyName ?? specifier.name).text,
        source,
        seen,
      )
    );
  }

  declarationOf(name: ts.Identifier) {
    let found: ts.Node | undefined;

    for (
      let scope: ts.Node = name;
      !found && !ts.isSourceFile(scope);
      scope = scope.parent
    ) {
      found = this.#declarationsIn(scope.parent).get(name.text);
    }

    return found && ts.isImportSpecifier(found) ? this.#followed(found) : found;
  }

  #usesIn(source: ts.SourceFile, name: string) {
    const earlier = this.#named.get(source);

    if (earlier) {
      return earlier.get(name) ?? [];
    }

    const uses = new Map<string, ts.Identifier[]>();

    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node) && !isOnlyAName(node)) {
        const same = uses.get(node.text) ?? [];

        same.push(node);
        uses.set(node.text, same);
      }

      node.forEachChild(visit);
    };

    visit(source);
    this.#named.set(source, uses);

    return uses.get(name) ?? [];
  }

  #usesOf(name: ts.Identifier, declaration: ts.Declaration) {
    const own = ts.getNameOfDeclaration(declaration);

    return [
      ...this.#usesIn(name.getSourceFile(), name.text),
      ...(own && ts.isIdentifier(own)
        ? this.#usesIn(own.getSourceFile(), own.text)
        : []),
    ].filter((use) => this.declarationOf(use) === declaration);
  }

  keepsItsItems(name: ts.Identifier, declaration: ts.Declaration) {
    return this.#usesOf(name, declaration).every(isRead);
  }

  keepsItsValue(name: ts.Identifier, declaration: ts.Declaration) {
    return (
      Boolean(declaration.parent.flags & ts.NodeFlags.Const) ||
      !this.#usesOf(name, declaration).some((use) => isWritten(outermost(use)))
    );
  }
}
