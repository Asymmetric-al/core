import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

export const ORACLE_CONFIG = "vitest.oracle.config.mjs";
export const ORACLE_DIRECTORY = "tests/oracles";
export const ORACLE_SUFFIX = ".oracle.ts";
export const WORKSPACE_PARENTS = ["apps", "packages", "tooling"];

const PART_KEYS = ["model", "resolve", "reached", "driver", "check"];
const ORACLE_FAMILY = /\.oracle\.[^./\\]+(?:\.[^./\\]+)*$/;

const posix = (file) => file.split(path.sep).join("/");

function filesUnder(directory) {
  if (!existsSync(directory)) {
    return [];
  }

  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);

    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

export function oracleWorkspaces(root) {
  return WORKSPACE_PARENTS.flatMap((parent) => {
    const parentDirectory = path.join(root, parent);

    if (!existsSync(parentDirectory)) {
      return [];
    }

    return readdirSync(parentDirectory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(parentDirectory, entry.name))
      .filter((directory) => existsSync(path.join(directory, "package.json")))
      .map((directory) => {
        const held = filesUnder(path.join(directory, ORACLE_DIRECTORY));

        return {
          dir: posix(path.relative(root, directory)),
          hasConfig: existsSync(path.join(directory, ORACLE_CONFIG)),
          oracleFiles: held
            .filter((file) => file.endsWith(ORACLE_SUFFIX))
            .map((file) => posix(path.relative(directory, file)))
            .sort(),
          holdsOracleFamily: held.some((file) => ORACLE_FAMILY.test(file)),
        };
      })
      .filter(
        (workspace) => workspace.hasConfig || workspace.holdsOracleFamily,
      );
  }).sort((left, right) => left.dir.localeCompare(right.dir));
}

export const runsOracles = (workspace) =>
  workspace.hasConfig || workspace.oracleFiles.length > 0;

function valueOf(property, name) {
  if (
    ts.isShorthandPropertyAssignment(property) &&
    property.name.text === name
  ) {
    return property.name;
  }

  if (
    ts.isPropertyAssignment(property) &&
    (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
    property.name.text === name
  ) {
    return property.initializer;
  }

  return undefined;
}

function propertyOf(object, name) {
  return object.properties
    .map((property) => valueOf(property, name))
    .findLast((value) => value !== undefined);
}

function replaceable(object, names) {
  const lastSpread = object.properties.findLastIndex((property) =>
    ts.isSpreadAssignment(property),
  );

  return names.filter((name) => {
    const set = object.properties.findLastIndex(
      (property) => valueOf(property, name) !== undefined,
    );

    return set !== -1 && set < lastSpread;
  });
}

function objectProblems(line, object, fields, where) {
  const problems = [];

  if (
    object.properties.some(
      (property) => property.name && ts.isComputedPropertyName(property.name),
    )
  ) {
    problems.push(
      `line ${line}: a computed key in ${where} can replace a validated field; use a literal key`,
    );
  }

  const names = replaceable(object, fields);

  if (names.length > 0) {
    const pronoun = names.length === 1 ? "it" : "them";
    problems.push(
      `line ${line}: a spread follows ${names.join(", ")} in ${where} and can replace ${pronoun}; put every spread before ${pronoun}`,
    );
  }

  return problems;
}

function textOf(node, constants) {
  if (node === undefined) {
    return undefined;
  }

  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }

  if (ts.isTemplateExpression(node)) {
    let result = node.head.text;

    for (const span of node.templateSpans) {
      const part = textOf(span.expression, constants);

      if (part === undefined) {
        return undefined;
      }

      result += part + span.literal.text;
    }

    return result;
  }

  if (ts.isParenthesizedExpression(node)) {
    return textOf(node.expression, constants);
  }

  if (ts.isIdentifier(node)) {
    return constants.read(node);
  }

  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = textOf(node.left, constants);
    const right = textOf(node.right, constants);

    return left === undefined || right === undefined ? undefined : left + right;
  }

  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "join" &&
    ts.isArrayLiteralExpression(node.expression.expression)
  ) {
    const separator =
      node.arguments.length === 0 ? "," : textOf(node.arguments[0], constants);

    const parts = node.expression.expression.elements.map((element) =>
      textOf(element, constants),
    );

    return separator === undefined || parts.includes(undefined)
      ? undefined
      : parts.join(separator);
  }

  return undefined;
}

const nameOf = (node) =>
  node !== undefined && ts.isIdentifier(node) ? node.text : null;

function historySource(node) {
  if (node === undefined) {
    return null;
  }

  if (ts.isIdentifier(node)) {
    return node.text;
  }

  if (!ts.isObjectLiteralExpression(node)) {
    return null;
  }

  return (
    nameOf(propertyOf(node, "arbitrary")) ??
    nameOf(propertyOf(node, "enumerated"))
  );
}

const opensFunctionScope = (node) =>
  ts.isFunctionLike(node) ||
  ts.isSourceFile(node) ||
  ts.isModuleBlock(node) ||
  ts.isClassStaticBlockDeclaration(node);

const opensBlockScope = (node) =>
  opensFunctionScope(node) ||
  ts.isBlock(node) ||
  ts.isCaseBlock(node) ||
  ts.isCatchClause(node) ||
  ts.isForStatement(node) ||
  ts.isForInStatement(node) ||
  ts.isForOfStatement(node);

function enclosing(node, opensScope) {
  let current = node.parent;

  while (current !== undefined && !opensScope(current)) {
    current = current.parent;
  }

  return current;
}

function boundNames(name) {
  if (ts.isIdentifier(name)) {
    return [name.text];
  }

  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : boundNames(element.name),
  );
}

function innerBindings(sourceFile) {
  const bindings = [];

  const bind = (name, scope) => {
    if (scope === undefined || ts.isSourceFile(scope)) {
      return;
    }

    for (const text of boundNames(name)) {
      bindings.push({ name: text, scope });
    }
  };

  const visit = (node) => {
    if (ts.isParameter(node)) {
      bind(node.name, node.parent);
    } else if (ts.isVariableDeclaration(node)) {
      const blockScoped =
        ts.isCatchClause(node.parent) ||
        (node.parent.flags & ts.NodeFlags.BlockScoped) !== 0;

      bind(
        node.name,
        enclosing(node, blockScoped ? opensBlockScope : opensFunctionScope),
      );
    } else if (
      (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
      node.name !== undefined
    ) {
      bind(node.name, enclosing(node, opensBlockScope));
    } else if (
      (ts.isFunctionExpression(node) || ts.isClassExpression(node)) &&
      node.name !== undefined
    ) {
      bind(node.name, node);
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  return bindings;
}

function topLevelTextConstants(sourceFile) {
  const values = new Map();
  const inner = innerBindings(sourceFile);

  const constants = {
    read: (identifier) =>
      inner.some(
        (binding) =>
          binding.name === identifier.text &&
          binding.scope.pos <= identifier.pos &&
          identifier.end <= binding.scope.end,
      )
        ? undefined
        : values.get(identifier.text),
  };

  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue;
    }

    if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0) {
      continue;
    }

    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) {
        continue;
      }

      const text = textOf(declaration.initializer, constants);

      if (text !== undefined) {
        values.set(declaration.name.text, text);
      }
    }
  }

  return constants;
}

function readProperty(call, sourceFile, constants) {
  const line =
    sourceFile.getLineAndCharacterOfPosition(call.getStart(sourceFile)).line +
    1;

  const options = call.arguments[0];

  if (options === undefined || !ts.isObjectLiteralExpression(options)) {
    return {
      line,
      problems: [`line ${line}: oracleProperty needs an object literal`],
    };
  }

  const problems = [];

  const required = (label, node) => {
    const text = textOf(node, constants);

    if (text === undefined || text.trim() === "") {
      problems.push(
        `line ${line}: ${label} must be a non-empty string the check can read (a literal, a joined list of literals, or a top-level constant)`,
      );
    }

    return text ?? "";
  };

  const law = propertyOf(options, "law");

  const lawObject =
    law !== undefined && ts.isObjectLiteralExpression(law) ? law : undefined;

  if (lawObject === undefined) {
    problems.push(`line ${line}: law must be an object literal`);
  }

  problems.push(
    ...objectProblems(
      line,
      options,
      ["id", "law", "owns", "histories", ...PART_KEYS, "calibrations"],
      "the oracleProperty options",
    ),
    ...(lawObject
      ? objectProblems(
          line,
          lawObject,
          ["statement", "authority", "limits"],
          "law",
        )
      : []),
  );
  const ownsNode = propertyOf(options, "owns");

  const owns =
    ownsNode !== undefined && ts.isArrayLiteralExpression(ownsNode)
      ? ownsNode.elements.map((element) => textOf(element, constants))
      : [];

  if (owns.length === 0 || owns.includes(undefined)) {
    problems.push(
      `line ${line}: owns must be a non-empty list of string literals`,
    );
  }

  return {
    line,
    id: required("id", propertyOf(options, "id")),
    statement: lawObject
      ? required("law.statement", propertyOf(lawObject, "statement"))
      : "",
    authority: lawObject
      ? required("law.authority", propertyOf(lawObject, "authority"))
      : "",
    limits: lawObject
      ? required("law.limits", propertyOf(lawObject, "limits"))
      : "",
    owns: owns.filter((entry) => entry !== undefined),
    parts: {
      ...Object.fromEntries(
        PART_KEYS.map((key) => [key, nameOf(propertyOf(options, key))]),
      ),
      histories: historySource(propertyOf(options, "histories")),
    },
    problems,
  };
}

export function parseOracleSource(text, fileName = "oracle.ts") {
  const sourceFile = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  const constants = topLevelTextConstants(sourceFile);
  const properties = [];

  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "oracleProperty"
    ) {
      properties.push(readProperty(node, sourceFile, constants));
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  return properties;
}

export function readOracleFile(root, workspaceDir, file) {
  const absolute = path.join(root, workspaceDir, file);

  return parseOracleSource(readFileSync(absolute, "utf-8"), absolute);
}

export const ownedSource = (entry) => entry.split("#")[0];
