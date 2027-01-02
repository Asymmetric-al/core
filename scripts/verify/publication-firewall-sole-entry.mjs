#!/usr/bin/env node

import { readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import {
  LOCKED_ROOM_FIELDS,
  LOCKED_ROOM_TABLE,
  isLockedRoomFieldName,
} from "../../packages/lib/locked-room.ts";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import {
  accessedProperty,
  bindingsOf,
  isConstant,
  listReachableSourceFiles,
  normalizeRepoPath,
  propertyNameText,
  resolveReachableImport,
} from "./cms-public-sole-entry.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..", "..");

function foldName(name) {
  return name.toLowerCase().replaceAll("_", "");
}

export const PUBLIC_EGRESS_PATH_PATTERNS = [
  /^apps\/donor\/app\/\(public\)\//,
  /^apps\/donor\/app\/api\//,
  /^apps\/donor\/app\/(?:.+\/)?(?:sitemap|robots|manifest|opengraph-image|twitter-image|feed|rss)(?:[./]|$)/,
  /^apps\/donor\/lib\/cms\//,
  /^apps\/admin\/app\/api\/cms\/public\//,
  /^apps\/admin\/src\/cms\/public\//,
  /^apps\/admin\/src\/cms\/publish-serializer\.ts$/,
  /^packages\/api\/src\/cms\/public\//,
  /^packages\/api\/src\/public-giving\//,
  /^packages\/api\/src\/donate\//,
  /^packages\/api\/src\/donor-portal\//,
  /^packages\/api\/src\/receipt-files\//,
  /^packages\/api\/src\/admin\/support-hub\/rep(?:ly|ort)-[^/]+\.ts$/,
  /^packages\/api\/src\/admin\/contribution-operations\/worker-public-names\.ts$/,
  /^packages\/lib\/cms\/(?:public-|release-)/,
  /^packages\/ui\/components\/public\//,
];

export const LOCKED_ROOM_WORKER_FIELDS = [...LOCKED_ROOM_FIELDS];

export const LOCKED_ROOM_READ_ALLOWLIST = ["packages/lib/locked-room.ts"];

export const OTHER_LEGAL_NAME_FILES = {
  "apps/donor/openpolicy.ts": "The company that runs the website.",
  "packages/api/src/stripe/connect.ts":
    "The organization that opens a Stripe account.",
  "packages/database/partner-page.ts":
    "A missionary's partner, on the missionary's own screens.",
};

const PROJECTION_FOLDER = "packages/api/src/projection/";
const SECURITY_LEVEL_MODULE = `${PROJECTION_FOLDER}security-level.ts`;
const SAFETY_TABLE = "parties";

const LOCKED_ROOM_READS = [
  LOCKED_ROOM_TABLE,
  "reveal_worker_identity",
  "read_party_restricted",
].map(foldName);

const SAFETY_FACTS = new Set(
  ["security_level", "do_not_publish", "worker_security_level"].map(foldName),
);

const RENAMED_SAFETY_FACT =
  /(?<!:):\s*"?(?:security_level|do_not_publish|worker_security_level)\b|\b(?:security_level|do_not_publish|worker_security_level)"?\s+as\s/i;

const EVERY_COLUMN = /(?:^|[,(])\s*\*/;
const EVERY_TOP_LEVEL_COLUMN = /^(?:[^()]|\([^()]*\))*(?<![^\s,])\*/;

const EVERY_SAFETY_COLUMN = new RegExp(
  `\\b${SAFETY_TABLE}\\b[^()]*\\(.*\\*`,
  "s",
);

const SAFETY_VOCABULARY = new Set(
  [
    "HIDDEN_WORKER_LEVELS",
    "high_risk",
    "SECURITY_LEVELS",
    "effectiveSensitivity",
    "isIdentityProtected",
    "readSecurityLevel",
    "securityLevelRank",
    "strictestSecurityLevel",
  ].map(foldName),
);

const FIREWALL_ENTRIES = new Set([
  "toPublicProjection",
  "toPublicFundProjection",
  "assertNoRestrictedLegalNameLeak",
]);

const FIREWALL_MODULES = new Set([
  `${PROJECTION_FOLDER}index.ts`,
  `${PROJECTION_FOLDER}public-firewall.ts`,
]);

const KNOWN_MODULES = new Set([...FIREWALL_MODULES, SECURITY_LEVEL_MODULE]);

const RULE_MESSAGES = {
  "locked-room-read":
    "Public or external code reaches the restricted worker identity. Nothing it sends may come from there.",
  "locked-room-field":
    "Public or external code names a locked-room worker field. Only donor and issuer legal names belong on a tax receipt.",
  "inline-safety-check":
    "Public or external code decides on a worker's safety level or do-not-publish flag itself. Pass the facts to toPublicProjection (packages/api/src/projection/public-firewall.ts).",
};

export function isPublicEgressPath(file) {
  const normalized = normalizeRepoPath(file);

  return PUBLIC_EGRESS_PATH_PATTERNS.some((pattern) =>
    pattern.test(normalized),
  );
}

function namesIn(text) {
  return text.split(/[^A-Za-z0-9_$]+/);
}

function scopeOf(source) {
  const constants = new Set();

  function visit(node) {
    if (isConstant(node) && node.initializer) {
      constants.add(node.name.text);
    }

    ts.forEachChild(node, visit);
  }

  visit(source);

  return { constants, declarationOf: bindingsOf(source) };
}

function staticText(node, scope, seen = new Set()) {
  const read = (child) => staticText(child, scope, seen);

  if (ts.isStringLiteralLike(node)) {
    return node.text;
  }

  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return read(node.expression);
  }

  if (ts.isIdentifier(node)) {
    const declaration = scope.constants.has(node.text)
      ? scope.declarationOf(node)
      : undefined;

    const value = isConstant(declaration) ? declaration.initializer : undefined;

    return value && !seen.has(value)
      ? staticText(value, scope, new Set([...seen, value]))
      : null;
  }

  if (ts.isTemplateExpression(node)) {
    const spans = node.templateSpans.map(
      (span) => `${read(span.expression) ?? " "}${span.literal.text}`,
    );

    return [node.head.text, ...spans].join("");
  }

  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = read(node.left);
    const right = read(node.right);

    return left === null && right === null
      ? null
      : `${left ?? " "}${right ?? " "}`;
  }

  if (ts.isCallExpression(node)) {
    const property = accessedProperty(node.expression);

    if (
      property?.name === "join" &&
      ts.isArrayLiteralExpression(property.receiver)
    ) {
      const separator = node.arguments[0] ? read(node.arguments[0]) : ",";

      return property.receiver.elements
        .map((element) => read(element) ?? " ")
        .join(separator ?? " ");
    }
  }

  return null;
}

function isTypeOnlyImport(node) {
  if (ts.isExportDeclaration(node)) {
    return node.isTypeOnly;
  }

  const clause = node.importClause;
  const bindings = clause?.namedBindings;

  return (
    clause !== undefined &&
    (clause.isTypeOnly ||
      (!clause.name &&
        bindings !== undefined &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((element) => element.isTypeOnly)))
  );
}

function resolveImport(file, specifier, files) {
  const target = resolveReachableImport(file, specifier, files);

  if (target) {
    return target;
  }

  return resolveReachableImport(file, specifier, KNOWN_MODULES);
}

function readImports(file, source, files) {
  const targets = [];
  const levelImports = [];

  function add(node, specifier) {
    const target =
      specifier && ts.isStringLiteralLike(specifier)
        ? resolveImport(file, specifier.text, files)
        : null;

    if (target) {
      targets.push(target);
    }

    if (target === SECURITY_LEVEL_MODULE) {
      levelImports.push(node);
    }
  }

  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      !isTypeOnlyImport(node)
    ) {
      add(node, node.moduleSpecifier);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    ) {
      add(node, node.arguments[0]);
    }

    ts.forEachChild(node, visit);
  }

  visit(source);

  return { targets, levelImports };
}

function firewallCheck(file, files, { declarationOf }) {
  return (callee) => {
    const declaration = declarationOf(callee);

    return (
      declaration !== undefined &&
      ts.isImportSpecifier(declaration) &&
      FIREWALL_ENTRIES.has(
        (declaration.propertyName ?? declaration.name).text,
      ) &&
      FIREWALL_MODULES.has(
        resolveImport(
          file,
          declaration.parent.parent.parent.moduleSpecifier.text,
          files,
        ),
      )
    );
  };
}

function isNullishLiteral(node) {
  let current = node;

  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }

  return (
    current.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(current) && current.text === "undefined") ||
    ts.isVoidExpression(current)
  );
}

function isHandedToFirewall(node, isFirewall) {
  let child = node;

  for (let { parent } = node; parent; { parent } = parent) {
    if (ts.isCallExpression(parent)) {
      return child !== parent.expression && isFirewall(parent.expression);
    }

    const passesValueOn =
      ts.isObjectLiteralExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isSpreadAssignment(parent) ||
      ts.isParenthesizedExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      (ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
        parent.left === child &&
        isNullishLiteral(parent.right));

    if (!passesValueOn) {
      return false;
    }

    child = parent;
  }

  return false;
}

function accessedNames(node, scope) {
  if (ts.isPropertyAccessExpression(node)) {
    return [node.name.text];
  }

  if (ts.isElementAccessExpression(node)) {
    return namesIn(staticText(node.argumentExpression, scope) ?? "");
  }

  return [];
}

function isAssignmentTarget(node) {
  let child = node;
  let { parent } = node;

  while (
    ts.isParenthesizedExpression(parent) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isObjectLiteralExpression(parent) ||
    ts.isPropertyAssignment(parent)
  ) {
    child = parent;
    ({ parent } = parent);
  }

  return (
    (ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.left === child) ||
    (ts.isForOfStatement(parent) && parent.initializer === child)
  );
}

function destructuredKey(node) {
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    return node.propertyName ?? node.name;
  }

  return (ts.isPropertyAssignment(node) ||
    ts.isShorthandPropertyAssignment(node)) &&
    isAssignmentTarget(node.parent)
    ? node.name
    : null;
}

function keyText(name, scope) {
  if (ts.isComputedPropertyName(name)) {
    return staticText(name.expression, scope);
  }

  return ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)
    ? null
    : propertyNameText(name);
}

function tableOf(node, scope) {
  for (
    let property = accessedProperty(node.expression);
    property;
    property = ts.isCallExpression(property.receiver)
      ? accessedProperty(property.receiver.expression)
      : null
  ) {
    const { receiver } = property;

    if (
      ts.isCallExpression(receiver) &&
      accessedProperty(receiver.expression)?.name === "from"
    ) {
      const [table] = receiver.arguments;

      return { name: table ? staticText(table, scope) : null };
    }
  }

  return null;
}

function selectsEveryColumn(node, scope, isEgress) {
  if (
    !ts.isCallExpression(node) ||
    accessedProperty(node.expression)?.name !== "select"
  ) {
    return false;
  }

  const table = tableOf(node, scope);
  const [columns] = node.arguments;

  if (!columns) {
    return table !== null && (isEgress || table.name === SAFETY_TABLE);
  }

  const text = staticText(columns, scope) ?? "";

  return (
    EVERY_SAFETY_COLUMN.test(text) ||
    (isEgress && EVERY_COLUMN.test(text)) ||
    (table?.name === SAFETY_TABLE && EVERY_TOP_LEVEL_COLUMN.test(text))
  );
}

function standsInForFirewall(node) {
  return (
    (ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isBindingElement(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node)) &&
    node.name !== undefined &&
    ts.isIdentifier(node.name) &&
    FIREWALL_ENTRIES.has(node.name.text)
  );
}

function readsSafetyFact(node, scope, isFirewall) {
  const isFact = (name) => SAFETY_FACTS.has(foldName(name));
  const mentionsFact = (text) => text !== null && namesIn(text).some(isFact);

  if (accessedNames(node, scope).some(isFact)) {
    return !isHandedToFirewall(node, isFirewall);
  }

  const key = destructuredKey(node);

  if (key) {
    return mentionsFact(keyText(key, scope));
  }

  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.InKeyword
  ) {
    return mentionsFact(staticText(node.left, scope));
  }

  return (
    ts.isCallExpression(node) &&
    accessedProperty(node.expression)?.name !== "select" &&
    node.arguments.some((argument) => mentionsFact(staticText(argument, scope)))
  );
}

function isTextNode(node) {
  return (
    ts.isStringLiteralLike(node) ||
    ts.isTemplateExpression(node) ||
    ts.isBinaryExpression(node) ||
    ts.isCallExpression(node)
  );
}

function overridesSafetyFactForFirewall(node, scope) {
  if (!ts.isPropertyAssignment(node)) {
    return false;
  }

  const key = keyText(node.name, scope);

  if (!key || !SAFETY_FACTS.has(foldName(key))) {
    return false;
  }

  let value = node.initializer;

  while (ts.isParenthesizedExpression(value)) {
    value = value.expression;
  }

  if (
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    ts.isNumericLiteral(value) ||
    staticText(value, scope) !== null
  ) {
    return true;
  }

  if (
    ts.isBinaryExpression(value) &&
    value.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
    !isNullishLiteral(value.right)
  ) {
    return true;
  }

  return false;
}

function isLockedField(file, name) {
  const isOtherLegalName =
    Object.hasOwn(OTHER_LEGAL_NAME_FILES, file) &&
    foldName(name) === "legalname";

  return (
    isLockedRoomFieldName(name) &&
    !isOtherLegalName &&
    !FIREWALL_ENTRIES.has(name)
  );
}

function inspect(file, text, files) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

  const scope = scopeOf(source);
  const isFirewall = firewallCheck(file, files, scope);
  const isEgress = isPublicEgressPath(file);
  const { targets, levelImports } = readImports(file, source, files);
  const lockedRoom = new Set();
  const egress = new Set();

  function add(found, node, id) {
    const { line } = source.getLineAndCharacterOfPosition(
      node.getStart(source),
    );

    found.add(`${file}:${line + 1}: ${RULE_MESSAGES[id]} [${id}]`);
  }

  function visit(node) {
    let names = [];

    if (ts.isIdentifier(node)) {
      names = [node.text];
    } else if (isTextNode(node)) {
      const spelled = staticText(node, scope) ?? "";
      names = namesIn(spelled);

      if (RENAMED_SAFETY_FACT.test(spelled)) {
        add(egress, node, "inline-safety-check");
      }
    }

    if (
      names.some((name) =>
        LOCKED_ROOM_READS.some((read) => foldName(name).includes(read)),
      )
    ) {
      add(lockedRoom, node, "locked-room-read");
    }

    if (names.some((name) => isLockedField(file, name))) {
      add(egress, node, "locked-room-field");
    }

    if (
      names.some((name) => SAFETY_VOCABULARY.has(foldName(name))) ||
      standsInForFirewall(node) ||
      selectsEveryColumn(node, scope, isEgress) ||
      readsSafetyFact(node, scope, isFirewall) ||
      overridesSafetyFactForFirewall(node, scope)
    ) {
      add(egress, node, "inline-safety-check");
    }

    ts.forEachChild(node, visit);
  }

  visit(source);

  for (const node of levelImports) {
    add(egress, node, "inline-safety-check");
  }

  return { targets, lockedRoom: [...lockedRoom], egress: [...egress] };
}

export function collectPublicationFirewallViolationsFromSource(file, text) {
  const normalized = normalizeRepoPath(file);

  if (!isPublicEgressPath(normalized)) {
    return [];
  }

  const { lockedRoom, egress } = inspect(normalized, text, new Map());

  return [...lockedRoom, ...egress];
}

export function collectPublicationFirewallViolations(sources) {
  const files = new Map(
    [...sources].map(([file, text]) => [normalizeRepoPath(file), text]),
  );

  const queue = new Map(
    [...files.keys()].flatMap((file) =>
      isPublicEgressPath(file) ? [[file, file]] : [],
    ),
  );

  const violations = [];

  for (const [file, chain] of queue) {
    if (!files.has(file)) {
      continue;
    }

    const result = inspect(file, files.get(file), files);

    for (const target of result.targets) {
      if (!queue.has(target)) {
        queue.set(target, `${chain} -> ${target}`);
      }
    }

    if (LOCKED_ROOM_READ_ALLOWLIST.includes(file)) {
      continue;
    }

    violations.push(
      ...[
        ...result.lockedRoom,
        ...(file.startsWith(PROJECTION_FOLDER) ? [] : result.egress),
      ].map((message) => `${message} (${chain})`),
    );
  }

  return violations;
}

function main() {
  const files = listReachableSourceFiles();
  const egressCount = files.filter(isPublicEgressPath).length;

  const violations = collectPublicationFirewallViolations(
    files.map((file) => [
      file,
      readFileSync(path.join(repoRoot, file), "utf-8"),
    ]),
  );

  if (violations.length > 0) {
    console.error(
      "A worker's identity may leave Core only through the publication firewall.",
    );
    console.error(violations.join("\n"));
    process.exit(1);
  }

  console.log(
    `Publication firewall check passed: ${egressCount} public and external files and the code they import read no locked-room identity and decide no safety level themselves.`,
  );
}

if (invokedDirectly(import.meta.url)) {
  main();
}
