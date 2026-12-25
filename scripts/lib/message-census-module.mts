import ts from "typescript";

import { TABLE_NAME } from "./message-census-tree.mts";
import type { FindKind } from "./message-census-tree.mts";

export const SEND_METHOD = "sendEmail";
export const PROVIDER_ADDRESS = /\b(?:api|smtp)\.resend\.com\b/;

const AUTH_MAIL_METHODS = new Set([
  "resetPasswordForEmail",
  "inviteUserByEmail",
  "signInWithOtp",
]);

const AUTH_CLIENT_MAIL_METHODS = new Set([
  "signUp",
  "resend",
  "reauthenticate",
  "updateUser",
]);

export const AUTH_MAIL_WORD = String.raw`\b(?:${[
  ...AUTH_MAIL_METHODS,
  ...AUTH_CLIENT_MAIL_METHODS,
].join("|")})\b`;

const WEBHOOK_WORD =
  /^svix-|^email\.(?:sent|delivered|delivery_delayed|opened|clicked|bounced|complained|suppressed|failed|received)$/;

export type Kinds = Set<FindKind>;

export type Binding = { specifier: string; name: string };

export type Unit = {
  names: string[];
  aliasOf: string | null;
  constantKinds: Kinds;
  direct: Kinds;
  references: Set<string>;
  members: Map<string, Set<string>>;
  loaded: Set<string>;
};

export type Module = {
  file: string;
  imports: Map<string, Binding>;
  sideEffects: string[];
  units: Unit[];
  locals: Map<string, Unit>;
  exports: Map<string, { local: string } | Binding>;
  stars: string[];
};

export function addAll<T>(target: Set<T>, values: Iterable<T>) {
  const before = target.size;

  for (const value of values) {
    target.add(value);
  }

  return target.size > before;
}

function literalKinds(text: string): FindKind[] {
  const kinds: FindKind[] = [];

  if (TABLE_NAME.test(text)) {
    kinds.push("table");
  }

  if (PROVIDER_ADDRESS.test(text)) {
    kinds.push("address");
  }

  if (WEBHOOK_WORD.test(text)) {
    kinds.push("webhook");
  }

  return kinds;
}

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) {
    return [name.text];
  }

  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : bindingNames(element.name),
  );
}

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
    ? unwrap(node.expression)
    : node;
}

function isExported(node: ts.Statement) {
  return (
    ts.canHaveModifiers(node) &&
    Boolean(
      ts
        .getModifiers(node)
        ?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword),
    )
  );
}

function isDefault(node: ts.Statement) {
  return (
    ts.canHaveModifiers(node) &&
    Boolean(
      ts
        .getModifiers(node)
        ?.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword),
    )
  );
}

function isValueReference(node: ts.Identifier) {
  const { parent } = node;

  if (ts.isPropertyAccessExpression(parent)) {
    return parent.expression === node;
  }

  if (ts.isBindingElement(parent)) {
    return parent.initializer === node;
  }

  if (
    ts.isPropertyAssignment(parent) ||
    ts.isParameter(parent) ||
    ts.isVariableDeclaration(parent)
  ) {
    return parent.initializer === node;
  }

  if (
    ts.isFunctionDeclaration(parent) ||
    ts.isFunctionExpression(parent) ||
    ts.isClassDeclaration(parent) ||
    ts.isClassExpression(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isJsxAttribute(parent)
  ) {
    return "initializer" in parent && parent.initializer === node;
  }

  return true;
}

function loadedSpecifier(node: ts.CallExpression) {
  const [argument] = node.arguments;

  const loads =
    node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) && node.expression.text === "require");

  return loads && argument && ts.isStringLiteralLike(argument)
    ? argument.text
    : null;
}

function memberName(node: ts.Expression) {
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text;
  }

  return ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression)
    ? node.argumentExpression.text
    : null;
}

function propertyText(name: ts.PropertyName) {
  if (ts.isComputedPropertyName(name)) {
    return ts.isStringLiteralLike(name.expression)
      ? name.expression.text
      : null;
  }

  return name.text;
}

function changesAddress(node: ts.CallExpression) {
  const [attributes] = node.arguments;

  return (
    !attributes ||
    !ts.isObjectLiteralExpression(attributes) ||
    attributes.properties.some(
      ({ name }) => !name || [null, "email"].includes(propertyText(name)),
    )
  );
}

function isAuthMailCall(node: ts.CallExpression) {
  const callee = unwrap(node.expression);
  const method = memberName(callee);

  if (
    method === null ||
    !(
      ts.isPropertyAccessExpression(callee) ||
      ts.isElementAccessExpression(callee)
    )
  ) {
    return false;
  }

  if (AUTH_MAIL_METHODS.has(method)) {
    return true;
  }

  const client = unwrap(callee.expression);

  const clientName = ts.isIdentifier(client) ? client.text : memberName(client);

  return (
    clientName === "auth" &&
    AUTH_CLIENT_MAIL_METHODS.has(method) &&
    (method !== "updateUser" || changesAddress(node))
  );
}

function takesByName(node: ts.Node, names: ReadonlySet<string>) {
  if (
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node)
  ) {
    return names.has(memberName(node) ?? "");
  }

  if (ts.isBindingElement(node)) {
    const name = node.propertyName ?? node.name;

    return ts.isIdentifier(name) && names.has(name.text);
  }

  return false;
}

function isSendCall(node: ts.CallExpression) {
  const callee = unwrap(node.expression);
  const method = memberName(callee);

  return (
    method === SEND_METHOD ||
    (method === "send" &&
      (ts.isPropertyAccessExpression(callee) ||
        ts.isElementAccessExpression(callee)) &&
      memberName(unwrap(callee.expression)) === "emails")
  );
}

function newUnit(names: string[]): Unit {
  return {
    names,
    aliasOf: null,
    constantKinds: new Set(),
    direct: new Set(),
    references: new Set(),
    members: new Map(),
    loaded: new Set(),
  };
}

function readUnit(
  unit: Unit,
  root: ts.Node,
  namespaces: Set<string>,
  sendNames: ReadonlySet<string>,
) {
  const visit = (node: ts.Node) => {
    if (
      (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node)
    ) {
      return;
    }

    if (takesByName(node, sendNames)) {
      unit.direct.add("gateway");
    }

    if (ts.isCallExpression(node)) {
      const specifier = loadedSpecifier(node);

      if (specifier !== null) {
        unit.loaded.add(specifier);

        return;
      }

      if (isSendCall(node)) {
        unit.direct.add("provider");
      }

      if (isAuthMailCall(node)) {
        unit.direct.add("auth-mail");
      }
    } else if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    ) {
      addAll(unit.direct, literalKinds(node.text));
    } else if (ts.isIdentifier(node) && isValueReference(node)) {
      if (
        namespaces.has(node.text) &&
        ts.isPropertyAccessExpression(node.parent)
      ) {
        const members = unit.members.get(node.text) ?? new Set();
        members.add(node.parent.name.text);
        unit.members.set(node.text, members);
      } else {
        unit.references.add(node.text);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(root);
}

function readConstant(unit: Unit, initializer: ts.Expression) {
  const value = unwrap(initializer);

  if (ts.isIdentifier(value)) {
    unit.aliasOf = value.text;
  } else if (ts.isStringLiteralLike(value)) {
    addAll(
      unit.constantKinds,
      literalKinds(value.text).filter((kind) => kind !== "webhook"),
    );
  }
}

function readImport(module: Module, node: ts.ImportDeclaration) {
  if (!ts.isStringLiteral(node.moduleSpecifier)) {
    return;
  }

  const specifier = node.moduleSpecifier.text;
  const clause = node.importClause;

  if (!clause) {
    module.sideEffects.push(specifier);

    return;
  }

  if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) {
    return;
  }

  if (clause.name) {
    module.imports.set(clause.name.text, { specifier, name: "default" });
  }

  const bindings = clause.namedBindings;

  if (bindings && ts.isNamespaceImport(bindings)) {
    module.imports.set(bindings.name.text, { specifier, name: "*" });
  } else if (bindings) {
    for (const element of bindings.elements) {
      if (!element.isTypeOnly) {
        module.imports.set(element.name.text, {
          specifier,
          name: (element.propertyName ?? element.name).text,
        });
      }
    }
  }
}

function readExport(module: Module, node: ts.ExportDeclaration) {
  if (node.isTypeOnly) {
    return;
  }

  const specifier =
    node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
      ? node.moduleSpecifier.text
      : null;

  if (!node.exportClause) {
    if (specifier !== null) {
      module.stars.push(specifier);
    }

    return;
  }

  if (ts.isNamespaceExport(node.exportClause)) {
    if (specifier !== null) {
      module.exports.set(node.exportClause.name.text, { specifier, name: "*" });
    }

    return;
  }

  for (const element of node.exportClause.elements) {
    if (!element.isTypeOnly) {
      const name = (element.propertyName ?? element.name).text;

      module.exports.set(
        element.name.text,
        specifier === null ? { local: name } : { specifier, name },
      );
    }
  }
}

export function parseModule(
  file: string,
  text: string,
  sendNames: ReadonlySet<string> = new Set(),
): Module {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

  const module: Module = {
    file,
    imports: new Map(),
    sideEffects: [],
    units: [],
    locals: new Map(),
    exports: new Map(),
    stars: [],
  };

  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      readImport(module, statement);
    } else if (ts.isExportDeclaration(statement)) {
      readExport(module, statement);
    }
  }

  const namespaces = new Set(
    [...module.imports].flatMap(([local, { name }]) =>
      name === "*" ? [local] : [],
    ),
  );

  const loose = newUnit(["(module)"]);

  const add = (names: string[], node: ts.Node, exported: boolean) => {
    const unit = newUnit(names);
    readUnit(unit, node, namespaces, sendNames);
    module.units.push(unit);

    for (const name of names) {
      module.locals.set(name, unit);

      if (exported) {
        module.exports.set(name, { local: name });
      }
    }

    return unit;
  };

  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const unit = add(
          bindingNames(declaration.name),
          declaration,
          isExported(statement),
        );

        if (declaration.initializer) {
          readConstant(unit, declaration.initializer);
        }
      }
    } else if (
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isEnumDeclaration(statement)
    ) {
      const name = statement.name?.text ?? "default";
      add([name], statement, isExported(statement) && !isDefault(statement));

      if (isDefault(statement)) {
        module.exports.set("default", { local: name });
      }
    } else if (ts.isExportAssignment(statement)) {
      const unit = add(["default"], statement.expression, true);
      readConstant(unit, statement.expression);
    } else if (
      !ts.isImportDeclaration(statement) &&
      !ts.isExportDeclaration(statement)
    ) {
      readUnit(loose, statement, namespaces, sendNames);
    }
  }

  module.units.push(loose);

  return module;
}
