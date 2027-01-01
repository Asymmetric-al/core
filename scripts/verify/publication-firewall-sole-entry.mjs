#!/usr/bin/env node

import { readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import {
  accessedProperty,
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

export const LOCKED_ROOM_WORKER_FIELDS = [
  "legal_name",
  "real_country",
  "precise_location",
  "real_photo_ref",
];

export const LOCKED_ROOM_READ_ALLOWLIST = ["packages/lib/locked-room.ts"];

const LOCKED_ROOM_READS = [
  "party_restricted",
  "reveal_worker_identity",
  "read_party_restricted",
].map(foldName);

const LOCKED_FIELDS = LOCKED_ROOM_WORKER_FIELDS.map(foldName);

const TAX_ENTITY_NAMES = new Set(
  [
    "donor_legal_name",
    "donor_legal_name_missing",
    "issuer_legal_name",
    "needs_legal_name",
  ].map(foldName),
);

const SAFETY_FACTS = new Set(
  ["security_level", "do_not_publish", "worker_security_level"].map(foldName),
);

const SAFETY_VOCABULARY = new Set(
  ["HIDDEN_WORKER_LEVELS", "high_risk"].map(foldName),
);

const FIREWALL_ENTRIES = new Set([
  "toPublicProjection",
  "toPublicFundProjection",
  "assertNoRestrictedLegalNameLeak",
]);

const FIREWALL_MODULES = new Set([
  "packages/api/src/projection/index.ts",
  "packages/api/src/projection/public-firewall.ts",
]);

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
  return text.split(/[^A-Za-z0-9_$]+/).map(foldName);
}

function constantsOf(source) {
  const constants = new Map();

  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      constants.set(
        node.name.text,
        constants.has(node.name.text) ? null : node.initializer,
      );
    }

    ts.forEachChild(node, visit);
  }

  visit(source);

  return constants;
}

function staticText(node, constants, seen = new Set()) {
  const read = (child) => staticText(child, constants, seen);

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
    const value = constants.get(node.text);

    return value && !seen.has(value)
      ? staticText(value, constants, new Set([...seen, value]))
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

  return [...FIREWALL_MODULES].find(
    (known) =>
      resolveReachableImport(file, specifier, FIREWALL_MODULES) === known,
  );
}

function readImports(file, source, files) {
  const targets = [];
  const firewall = new Set();

  function add(specifier) {
    const target =
      specifier && ts.isStringLiteralLike(specifier)
        ? resolveImport(file, specifier.text, files)
        : null;

    if (target) {
      targets.push(target);
    }

    return target;
  }

  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      !isTypeOnlyImport(node)
    ) {
      const target = add(node.moduleSpecifier);

      const bindings = ts.isImportDeclaration(node)
        ? node.importClause?.namedBindings
        : undefined;

      if (
        FIREWALL_MODULES.has(target) &&
        bindings &&
        ts.isNamedImports(bindings)
      ) {
        for (const { name, propertyName } of bindings.elements) {
          if (FIREWALL_ENTRIES.has((propertyName ?? name).text)) {
            firewall.add(name.text);
          }
        }
      }
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    ) {
      add(node.arguments[0]);
    }

    ts.forEachChild(node, visit);
  }

  visit(source);

  return { targets, firewall };
}

function isHandedToFirewall(node, firewall) {
  let child = node;

  for (let { parent } = node; parent; { parent } = parent) {
    if (ts.isCallExpression(parent)) {
      return (
        child !== parent.expression &&
        ts.isIdentifier(parent.expression) &&
        firewall.has(parent.expression.text)
      );
    }

    const passesValueOn =
      ts.isObjectLiteralExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isSpreadAssignment(parent) ||
      ts.isParenthesizedExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      (ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken);

    if (!passesValueOn) {
      return false;
    }

    child = parent;
  }

  return false;
}

function accessedNames(node, constants) {
  if (ts.isPropertyAccessExpression(node)) {
    return [foldName(node.name.text)];
  }

  if (ts.isElementAccessExpression(node)) {
    const text = staticText(node.argumentExpression, constants);

    return text === null ? [] : namesIn(text);
  }

  return [];
}

function readsSafetyFact(node, constants, firewall) {
  const isFact = (name) => SAFETY_FACTS.has(name);
  const mentionsFact = (text) => text !== null && namesIn(text).some(isFact);

  if (accessedNames(node, constants).some(isFact)) {
    return !isHandedToFirewall(node, firewall);
  }

  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const name = node.propertyName ?? node.name;

    const text =
      ts.isBindingName(name) && !ts.isIdentifier(name)
        ? null
        : propertyNameText(name);

    return text !== null && isFact(foldName(text));
  }

  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.InKeyword
  ) {
    return mentionsFact(staticText(node.left, constants));
  }

  return (
    ts.isCallExpression(node) &&
    accessedProperty(node.expression)?.name !== "select" &&
    node.arguments.some((argument) =>
      mentionsFact(staticText(argument, constants)),
    )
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

function inspect(file, text, files) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

  const constants = constantsOf(source);
  const { targets, firewall } = readImports(file, source, files);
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
      names = [foldName(node.text)];
    } else if (isTextNode(node)) {
      names = namesIn(staticText(node, constants) ?? "");
    }

    if (
      names.some((name) =>
        LOCKED_ROOM_READS.some((read) => name.includes(read)),
      )
    ) {
      add(lockedRoom, node, "locked-room-read");
    }

    if (
      names.some(
        (name) =>
          !TAX_ENTITY_NAMES.has(name) &&
          LOCKED_FIELDS.some((field) => name.includes(field)),
      )
    ) {
      add(egress, node, "locked-room-field");
    }

    if (
      names.some((name) => SAFETY_VOCABULARY.has(name)) ||
      readsSafetyFact(node, constants, firewall)
    ) {
      add(egress, node, "inline-safety-check");
    }

    ts.forEachChild(node, visit);
  }

  visit(source);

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

    violations.push(
      ...(LOCKED_ROOM_READ_ALLOWLIST.includes(file)
        ? []
        : result.lockedRoom
      ).map((message) => `${message} (${chain})`),
      ...(isPublicEgressPath(file) ? result.egress : []),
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
    `Publication firewall check passed: ${egressCount} public and external files read no locked-room identity and decide no safety level themselves.`,
  );
}

if (invokedDirectly(import.meta.url)) {
  main();
}
