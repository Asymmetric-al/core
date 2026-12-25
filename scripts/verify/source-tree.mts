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

export class SourceTree {
  readonly #files: ReadonlySet<string>;
  readonly #read: ReadFile;
  readonly #modules = new Map<string, ts.SourceFile>();
  readonly #declared = new WeakMap<ts.Node, Map<string, ts.Node>>();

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

  #exported(name: string, source: ts.SourceFile): ts.Node | undefined {
    const local = this.#declarationsIn(source).get(name);

    if (local) {
      return ts.isImportSpecifier(local) ? this.#followed(local) : local;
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
            ? this.#exported(original, from)
            : undefined;
      }
    }

    return declaration;
  }

  #followed(specifier: ts.ImportSpecifier) {
    const source = this.#imported(
      specifier,
      specifier.parent.parent.parent.moduleSpecifier,
    );

    return (
      source &&
      this.#exported((specifier.propertyName ?? specifier.name).text, source)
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
}
