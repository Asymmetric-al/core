import path from "node:path";

import ts from "typescript";
import { isText, isObjectValue } from "../../../packages/auth/guards";

export const AUTH_LINKS = "packages/api/src/auth/auth-links.ts";
export const ADDRESS_CHANGE = "packages/api/src/auth/address-change.ts";
export const PRODUCERS = "packages/api/src/auth/doorway-producers.ts";
export const DOORWAY = "packages/api/src/auth/doorway.ts";

export const LINK_ROUTES = [
  "apps/admin/app/auth/link/[selector]/route.ts",
  "apps/donor/app/auth/link/[selector]/route.ts",
  "apps/missionary/app/auth/link/[selector]/route.ts",
];

export const GATE_LIMIT =
  "This gate is a tripwire for the ordinary spellings of a login's address update, not a proof that none exists. It does not see: a module reached through createRequire or a path with a query or hash suffix; a table handle kept in a variable before its update; a view or other relation over the users table; a name looked up through Reflect.get or joined with .concat; anything built while the program runs; a signed-in person calling the provider's own update-user interface with their session, which needs neither key (issue 2877 item 54). What holds the rule is that the provider's secret key is read in one module (packages/api/src/auth/auth-links.ts, pinned by tests/unit/auth/auth-links-custody.test.ts) and the service-role clients are frozen to the reviewed allowlist (docs/security/service-role-client-allowlist.json), apart from packages/database/supabase/admin.ts and packages/api/src/identity/*, which that gate exempts and which call nothing on the provider's user interface; and a reviewer of any change that touches a login's address looks for the classes above.";

export interface PackageInfo {
  name: string;
  dir: string;
  exports: unknown;
}

export interface Sources {
  files: ReadonlyMap<string, string>;
  packages: readonly PackageInfo[];
}

type Form =
  | "import"
  | "default"
  | "namespace"
  | "re-export"
  | "dynamic"
  | "require";

interface Reference {
  from: string;
  target: string;
  form: Form;
  bindings: { imported: string; local: string }[];
}

interface Site {
  file: string;
  what: string;
  node: ts.Node;
}

interface Spec {
  specifier: string;
  form: Form;
  bindings: Reference["bindings"];
}

interface Parsed {
  text: string;
  source: ts.SourceFile | null;
  sites: Site[];
  sql: string[];
  specs: Spec[];
}

const SCRIPT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

const EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

const HOLE = "\u0000";
const ADDRESS_UPDATES = new Set(["updateUser", "updateUserById"]);
const PROVIDER_USERS = new RegExp(`(?<!api/)(?<![^/${HOLE}])admin/users/`);
const PROVIDER_SELF = /\/auth\/v1\/user(?![A-Za-z0-9_])/;
const PROTECTED = [AUTH_LINKS, ADDRESS_CHANGE, PRODUCERS];
const SEED = "supabase/seed.sql";

function scriptKind(file: string) {
  if (file.endsWith(".tsx")) {
    return ts.ScriptKind.TSX;
  }

  if (file.endsWith(".jsx")) {
    return ts.ScriptKind.JSX;
  }

  return /\.(js|mjs|cjs)$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
}

function parse(file: string, text: string): ts.SourceFile {
  const kind = scriptKind(file);

  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

const lineOf = (node: ts.Node) =>
  node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;

function staticText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }

  if (ts.isTemplateExpression(node)) {
    return (
      node.head.text +
      node.templateSpans.map((span) => HOLE + span.literal.text).join("")
    );
  }

  if (ts.isParenthesizedExpression(node)) {
    return staticText(node.expression);
  }

  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = staticText(node.left);
    const right = staticText(node.right);

    if (left === null && right === null) {
      return null;
    }

    return (left ?? HOLE) + (right ?? HOLE);
  }

  return null;
}

const wholeText = (node: ts.Node) => {
  const text = staticText(node);

  return text !== null && !text.includes(HOLE) ? text : null;
};

const foldsInto = (parent: ts.Node | undefined) =>
  parent !== undefined &&
  (ts.isParenthesizedExpression(parent) ||
    (ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.PlusToken));

const isModuleCall = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) && node.expression.text === "require"));

const isModulePath = (node: ts.Node) => {
  const parent = node.parent;

  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent) ||
    ts.isLiteralTypeNode(parent) ||
    isModuleCall(parent)
  );
};

function nameOf(name: ts.Node | undefined): string | null {
  if (!name) {
    return null;
  }

  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNumericLiteral(name) ||
    ts.isPrivateIdentifier(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }

  if (ts.isComputedPropertyName(name)) {
    return wholeText(name.expression);
  }

  return null;
}

const isLiteral = (node: ts.Expression) =>
  ts.isStringLiteral(node) ||
  ts.isNoSubstitutionTemplateLiteral(node) ||
  ts.isNumericLiteral(node) ||
  node.kind === ts.SyntaxKind.NullKeyword ||
  node.kind === ts.SyntaxKind.TrueKeyword ||
  node.kind === ts.SyntaxKind.FalseKeyword ||
  (ts.isIdentifier(node) && node.text === "undefined");

const isStringify = (node: ts.Expression): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  ts.isIdentifier(node.expression.expression) &&
  node.expression.expression.text === "JSON" &&
  node.expression.name.text === "stringify";

function objectMayWriteAddress(object: ts.ObjectLiteralExpression): boolean {
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) {
      return true;
    }

    const name = nameOf(property.name);

    if (name === null || name === "email") {
      return true;
    }

    if (!ts.isPropertyAssignment(property)) {
      if (name === "body") {
        return true;
      }

      continue;
    }

    const value = property.initializer;

    if (ts.isObjectLiteralExpression(value)) {
      if (objectMayWriteAddress(value)) {
        return true;
      }

      continue;
    }

    if (isStringify(value)) {
      const [first] = value.arguments;

      if (!first) {
        continue;
      }

      if (ts.isObjectLiteralExpression(first)) {
        if (objectMayWriteAddress(first)) {
          return true;
        }
      } else if (!isLiteral(first)) {
        return true;
      }

      continue;
    }

    if (
      name === "body" &&
      value.kind !== ts.SyntaxKind.NullKeyword &&
      !(ts.isIdentifier(value) && value.text === "undefined")
    ) {
      return true;
    }
  }

  return false;
}

const contains = (outer: ts.Node, inner: ts.Node) =>
  inner.pos >= outer.pos && inner.end <= outer.end;

function callMayWriteAddress(
  call: ts.CallExpression | ts.NewExpression,
  site: ts.Node,
): boolean {
  return (call.arguments ?? []).some((argument) => {
    if (contains(argument, site)) {
      return false;
    }

    if (ts.isObjectLiteralExpression(argument)) {
      return objectMayWriteAddress(argument);
    }

    return !isLiteral(argument);
  });
}

function enclosingCall(
  node: ts.Node,
): ts.CallExpression | ts.NewExpression | null {
  for (let at: ts.Node = node; at.parent !== undefined; at = at.parent) {
    const parent = at.parent;

    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      at !== parent.expression
    ) {
      return parent;
    }

    if (ts.isBlock(parent) || ts.isSourceFile(parent)) {
      return null;
    }
  }

  return null;
}

function insideFunction(node: ts.Node, name: string): boolean {
  for (
    let at: ts.Node | undefined = node.parent;
    at !== undefined;
    at = at.parent
  ) {
    if (ts.isFunctionDeclaration(at) && at.name?.text === name) {
      return true;
    }
  }

  return false;
}

function calleeName(call: ts.CallExpression): string | null {
  const callee = call.expression;

  if (ts.isIdentifier(callee)) {
    return callee.text;
  }

  if (ts.isPropertyAccessExpression(callee)) {
    return callee.name.text;
  }

  if (ts.isElementAccessExpression(callee)) {
    return wholeText(callee.argumentExpression);
  }

  return null;
}

const isCallee = (node: ts.Node) =>
  ts.isCallExpression(node.parent) && node.parent.expression === node;

function writesUsersTable(call: ts.CallExpression): boolean {
  let at: ts.Expression = call.expression;

  for (;;) {
    if (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)) {
      at = at.expression;
    } else if (ts.isCallExpression(at)) {
      const [first] = at.arguments;

      if (calleeName(at) === "from" && first && wholeText(first) === "users") {
        return true;
      }

      at = at.expression;
    } else {
      return false;
    }
  }
}

function scriptSites(file: string, source: ts.SourceFile): Site[] {
  const sites: Site[] = [];
  const product = /^(apps|packages)\//.test(file);

  const at = (node: ts.Node, what: string) =>
    sites.push({ file, what: `${what} at line ${lineOf(node)}`, node });

  walk(source, (node) => {
    if (
      ts.isExpression(node) &&
      !foldsInto(node.parent) &&
      !isModulePath(node)
    ) {
      const text = staticText(node);

      if (text !== null) {
        const users = PROVIDER_USERS.test(text);

        if (users || PROVIDER_SELF.test(text)) {
          const call = enclosingCall(node);

          if ((users && product) || !call || callMayWriteAddress(call, node)) {
            at(node, "the provider's user endpoint");
          }
        }
      }
    }

    if (ts.isCallExpression(node)) {
      const name = calleeName(node);

      if (name !== null && ADDRESS_UPDATES.has(name)) {
        const attributes = node.arguments[name === "updateUser" ? 0 : 1];

        if (!attributes || !ts.isObjectLiteralExpression(attributes)) {
          at(node, `${name} with an argument the gate cannot read`);
        } else if (objectMayWriteAddress(attributes)) {
          at(node, `${name} with an address`);
        }
      }

      if ((name === "update" || name === "upsert") && writesUsersTable(node)) {
        at(node, "a users table written through the Data API");
      }
    }

    if (
      ts.isPropertyAccessExpression(node) &&
      ADDRESS_UPDATES.has(node.name.text) &&
      !isCallee(node)
    ) {
      at(node, `${node.name.text} taken as a value`);
    }

    if (ts.isElementAccessExpression(node) && !isCallee(node)) {
      const text = wholeText(node.argumentExpression);

      if (text !== null && ADDRESS_UPDATES.has(text)) {
        at(node, `${text} taken as a value`);
      }
    }

    if (ts.isBindingElement(node)) {
      const name = nameOf(node.propertyName) ?? nameOf(node.name);

      if (name !== null && ADDRESS_UPDATES.has(name)) {
        at(node, `${name} taken as a value`);
      }
    }
  });

  return sites;
}

function statementEnd(sql: string, from: number): number {
  let quoted = false;

  for (let at = from; at < sql.length; at += 1) {
    if (sql[at] === "'") {
      quoted = !quoted;
    } else if (sql[at] === ";" && !quoted) {
      return at;
    }
  }

  return sql.length;
}

function assignsEmail(statement: string, keyword: RegExp): boolean {
  const top: boolean[] = [];
  let depth = 0;
  let quoted = false;

  for (const char of statement.split("")) {
    if (char === "'") {
      quoted = !quoted;
    }

    if (!quoted && char === "(") {
      depth += 1;
    }

    top.push(!quoted && char !== "'" && depth === 0);

    if (!quoted && char === ")") {
      depth -= 1;
    }
  }

  const find = (pattern: RegExp, from: number) => {
    pattern.lastIndex = from;

    for (
      let hit = pattern.exec(statement);
      hit;
      hit = pattern.exec(statement)
    ) {
      if (top[hit.index]) {
        return hit;
      }
    }

    return null;
  };

  const set = find(keyword, 0);

  if (!set) {
    return false;
  }

  const begin = set.index + set[0].length;

  const end =
    find(/\b(?:where|from|returning)\b/g, begin)?.index ?? statement.length;

  let item = begin;

  for (let at = begin; at <= end; at += 1) {
    if (at < end && !(top[at] && statement[at] === ",")) {
      continue;
    }

    const part = statement.slice(item, at);

    let equals = -1;
    let index = 0;

    for (const char of part) {
      if (char === "=" && top[item + index]) {
        equals = index;
        break;
      }

      index += 1;
    }

    if (equals > 0 && /\bemail\b/.test(part.slice(0, equals))) {
      return true;
    }

    item = at + 1;
  }

  return false;
}

function withoutSqlComments(sql: string): string {
  const kept: string[] = [];
  let from = 0;
  let quoted = false;

  for (let at = 0; at < sql.length; at += 1) {
    if (sql[at] === "'") {
      quoted = !quoted;
    }

    const pair = quoted ? "" : sql.slice(at, at + 2);

    if (pair !== "--" && pair !== "/*") {
      continue;
    }

    const close =
      pair === "--" ? sql.indexOf("\n", at) : sql.indexOf("*/", at + 2);

    kept.push(sql.slice(from, at), " ");

    if (close === -1) {
      from = sql.length;
    } else {
      from = pair === "--" ? close : close + 2;
    }

    at = from - 1;
  }

  kept.push(sql.slice(from));

  return kept.join("");
}

function sqlSites(file: string, text: string): string[] {
  const plain = (file.endsWith(".sql") ? withoutSqlComments(text) : text)
    .toLowerCase()
    .replaceAll(/["`\\]/g, "");

  const found: string[] = [];

  const statement = (from: number) =>
    plain.slice(from, statementEnd(plain, from));

  const users = String.raw`(?:only\s+)?(?:auth\s*\.\s*)?users\b(?![.\w])`;

  for (const match of plain.matchAll(
    new RegExp(String.raw`\bupdate\s+${users}`, "g"),
  )) {
    if (assignsEmail(statement(match.index + match[0].length), /\bset\b/g)) {
      found.push(`${file}: an address written to auth.users`);
    }
  }

  for (const match of file === SEED
    ? []
    : plain.matchAll(
        new RegExp(String.raw`\b(?:insert|merge)\s+into\s+${users}`, "g"),
      )) {
    if (
      assignsEmail(
        statement(match.index + match[0].length),
        /\b(?:do|then)\s+update\s+set\b/g,
      )
    ) {
      found.push(`${file}: an address written to auth.users`);
    }
  }

  return found;
}

function leaves(value: unknown): string[] {
  if (isText(value)) {
    return [value];
  }

  if (Array.isArray(value)) {
    return value.flatMap(leaves);
  }

  if (isObjectValue(value)) {
    return Object.values(value).flatMap(leaves);
  }

  return [];
}

function subpathMap(exports: unknown): Map<string, unknown> {
  if (isObjectValue(exports) && !Array.isArray(exports)) {
    const entries = Object.entries(exports);

    if (entries.some(([key]) => key.startsWith("."))) {
      return new Map(entries);
    }
  }

  return exports === null || exports === undefined
    ? new Map<string, unknown>()
    : new Map([[".", exports]]);
}

function exportTargets(exports: unknown, subpath: string): string[] {
  const map = subpathMap(exports);

  if (map.has(subpath)) {
    return leaves(map.get(subpath));
  }

  return [...map.keys()].flatMap((key) => {
    const star = key.indexOf("*");

    if (star === -1) {
      return [];
    }

    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);

    if (
      !subpath.startsWith(prefix) ||
      !subpath.endsWith(suffix) ||
      subpath.length < prefix.length + suffix.length
    ) {
      return [];
    }

    const middle = subpath.slice(prefix.length, subpath.length - suffix.length);

    return leaves(map.get(key)).map((target) => target.replace("*", middle));
  });
}

function withExtensions(
  files: ReadonlyMap<string, string>,
  base: string,
): string | null {
  const stem = base.replace(/\.(m|c)?(t|j)sx?$/, "");

  return (
    [
      base,
      ...EXTENSIONS.map((extension) => stem + extension),
      ...EXTENSIONS.map((extension) => `${stem}/index${extension}`),
    ].find((candidate) => files.has(candidate)) ?? null
  );
}

function resolveModule(
  { files, packages }: Sources,
  from: string,
  specifier: string,
): string | null {
  if (specifier.startsWith(".")) {
    return withExtensions(
      files,
      path.posix.normalize(
        path.posix.join(path.posix.dirname(from), specifier),
      ),
    );
  }

  const owner = packages.find(
    (info) => specifier === info.name || specifier.startsWith(`${info.name}/`),
  );

  if (!owner) {
    return null;
  }

  const subpath = `.${specifier.slice(owner.name.length)}`;

  for (const target of exportTargets(owner.exports, subpath)) {
    const hit = withExtensions(
      files,
      path.posix.normalize(path.posix.join(owner.dir, target)),
    );

    if (hit) {
      return hit;
    }
  }

  return null;
}

function moduleSpecs(source: ts.SourceFile): Spec[] {
  const found: Spec[] = [];

  const add = (
    specifier: ts.Node | undefined,
    form: Form,
    bindings: Reference["bindings"] = [],
  ) => {
    const text = specifier ? wholeText(specifier) : null;

    if (text !== null) {
      found.push({ specifier: text, form, bindings });
    }
  };

  walk(source, (node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;

      if (clause?.phaseModifier === ts.SyntaxKind.TypeKeyword) {
        return;
      }

      if (!clause) {
        add(node.moduleSpecifier, "import");

        return;
      }

      if (clause.name) {
        add(node.moduleSpecifier, "default");
      }

      const bindings = clause.namedBindings;

      if (bindings && ts.isNamespaceImport(bindings)) {
        add(node.moduleSpecifier, "namespace");
      }

      if (bindings && ts.isNamedImports(bindings)) {
        add(
          node.moduleSpecifier,
          "import",
          bindings.elements
            .filter((element) => !element.isTypeOnly)
            .map((element) => ({
              imported: (element.propertyName ?? element.name).text,
              local: element.name.text,
            })),
        );
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      !node.isTypeOnly
    ) {
      add(node.moduleSpecifier, "re-export");
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      add(node.moduleReference.expression, "require");
    } else if (isModuleCall(node)) {
      add(
        node.arguments[0],
        node.expression.kind === ts.SyntaxKind.ImportKeyword
          ? "dynamic"
          : "require",
      );
    }
  });

  return found;
}

function bindingReferences(
  source: ts.SourceFile,
  name: string,
): ts.Identifier[] {
  const found: ts.Identifier[] = [];
  walk(source, (node) => {
    if (!ts.isIdentifier(node) || node.text !== name) {
      return;
    }

    const parent = node.parent;

    if (
      ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isPropertyAssignment(parent) && parent.name === node) ||
      (ts.isFunctionDeclaration(parent) && parent.name === node)
    ) {
      return;
    }

    found.push(node);
  });

  return found;
}

function exportedProtected(sources: Sources): string[] {
  const found: string[] = [];

  for (const info of sources.packages) {
    for (const target of [...subpathMap(info.exports).values()].flatMap(
      leaves,
    )) {
      const full = path.posix.normalize(path.posix.join(info.dir, target));

      if (target.includes("*")) {
        const pattern = new RegExp(
          `^${full
            .split("*")
            .map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/g, "\\$&"))
            .join(".+")}$`,
        );

        for (const file of PROTECTED) {
          if (pattern.test(file)) {
            found.push(`${info.name} exports ${file}`);
          }
        }
      } else {
        const hit = withExtensions(sources.files, full);

        if (hit && PROTECTED.includes(hit)) {
          found.push(`${info.name} exports ${hit}`);
        }
      }
    }
  }

  return found;
}

const PARSED = new Map<string, Parsed>();

function parsedOf(file: string, text: string): Parsed {
  const kept = PARSED.get(file);

  if (kept?.text === text) {
    return kept;
  }

  const source = SCRIPT.test(file) ? parse(file, text) : null;

  const parsed: Parsed = {
    text,
    source,
    sites: source ? scriptSites(file, source) : [],
    sql: sqlSites(file, text),
    specs: source ? moduleSpecs(source) : [],
  };

  PARSED.set(file, parsed);

  return parsed;
}

const same = (left: readonly string[], right: readonly string[]) =>
  JSON.stringify([...new Set(left)].sort()) ===
  JSON.stringify([...new Set(right)].sort());

const isExported = (statement: ts.FunctionDeclaration) =>
  statement.modifiers?.some(
    (modifier) =>
      modifier.kind === ts.SyntaxKind.ExportKeyword ||
      modifier.kind === ts.SyntaxKind.DefaultKeyword,
  ) ?? false;

const declarations = (source: ts.SourceFile, name: string) =>
  source.statements.filter(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === name,
  );

function providerCallIn(site: Site, name: string) {
  if (
    site.file !== AUTH_LINKS ||
    !site.what.startsWith("the provider's user endpoint") ||
    !insideFunction(site.node, name)
  ) {
    return null;
  }

  const call = enclosingCall(site.node);

  if (
    !call ||
    !ts.isCallExpression(call) ||
    calleeName(call) !== "callProvider"
  ) {
    return null;
  }

  const [, body, , method] = call.arguments;

  return body && method && ts.isStringLiteral(method)
    ? { body, method: method.text }
    : null;
}

function isConfirmationRead(site: Site): boolean {
  const call = providerCallIn(site, "readLogin");

  return call?.body.kind === ts.SyntaxKind.NullKeyword && call.method === "GET";
}

const NAME_KEYS = [
  "first_name",
  "last_name",
  "full_name",
  "display_name",
  "name",
  "avatar_url",
].join(",");

function isClearedNames(sent: ts.ObjectLiteralElementLike): boolean {
  if (
    !ts.isPropertyAssignment(sent) ||
    !ts.isIdentifier(sent.name) ||
    sent.name.text !== "user_metadata" ||
    !ts.isObjectLiteralExpression(sent.initializer)
  ) {
    return false;
  }

  const keys = sent.initializer.properties.map((entry) =>
    ts.isPropertyAssignment(entry) &&
    ts.isIdentifier(entry.name) &&
    entry.initializer.kind === ts.SyntaxKind.NullKeyword
      ? entry.name.text
      : "",
  );

  return keys.join(",") === NAME_KEYS;
}

function isPasswordReplacement(site: Site): boolean {
  const call = providerCallIn(site, "replaceUnconfirmedPassword");

  if (
    call?.method !== "PUT" ||
    !ts.isObjectLiteralExpression(call.body) ||
    call.body.properties.length !== 2
  ) {
    return false;
  }

  const [sent, cleared] = call.body.properties;

  return (
    cleared !== undefined &&
    isClearedNames(cleared) &&
    sent !== undefined &&
    ts.isPropertyAssignment(sent) &&
    ts.isIdentifier(sent.name) &&
    sent.name.text === "password" &&
    ts.isCallExpression(sent.initializer) &&
    calleeName(sent.initializer) === "unkeptPassword"
  );
}

export function loginAddressViolations(sources: Sources): string[] {
  const violations: string[] = [];
  const parsed = new Map<string, ts.SourceFile>();
  const sites: Site[] = [];
  const refs: Reference[] = [];

  for (const [file, text] of sources.files) {
    const each = parsedOf(file, text);
    violations.push(...each.sql);

    if (!each.source) {
      continue;
    }

    parsed.set(file, each.source);
    sites.push(...each.sites);

    for (const spec of each.specs) {
      const target = resolveModule(sources, file, spec.specifier);

      if (target) {
        refs.push({
          from: file,
          target,
          form: spec.form,
          bindings: spec.bindings,
        });
      }
    }
  }

  const allowed = sites.filter(
    (site) =>
      site.file === AUTH_LINKS &&
      site.what.startsWith("the provider's user endpoint") &&
      insideFunction(site.node, "setLoginAddress"),
  );

  if (allowed.length !== 1) {
    violations.push(
      `${AUTH_LINKS}: setLoginAddress holds ${allowed.length} provider address writes, not one`,
    );
  }

  for (const site of sites) {
    if (
      !allowed.includes(site) &&
      !isConfirmationRead(site) &&
      !isPasswordReplacement(site)
    ) {
      violations.push(`${site.file}: ${site.what}`);
    }
  }

  const [only] = allowed;
  const sending = only ? enclosingCall(only.node) : null;

  if (!only || !sending || !callMayWriteAddress(sending, only.node)) {
    violations.push(`${AUTH_LINKS}: setLoginAddress does not send the address`);
  }

  const links = parsed.get(AUTH_LINKS);

  if (links) {
    if (declarations(links, "setLoginAddress").length !== 1) {
      violations.push(`${AUTH_LINKS}: setLoginAddress is not declared once`);
    }

    for (const use of bindingReferences(links, "setLoginAddress")) {
      violations.push(
        `${AUTH_LINKS}: setLoginAddress is used again at line ${lineOf(use)}`,
      );
    }
  }

  for (const ref of refs.filter((each) => each.target === AUTH_LINKS)) {
    if (ref.form !== "import") {
      violations.push(
        `${ref.from}: reaches ${AUTH_LINKS} by a ${ref.form} import`,
      );
    } else if (
      ref.from !== ADDRESS_CHANGE &&
      ref.bindings.some((binding) => binding.imported === "setLoginAddress")
    ) {
      violations.push(`${ref.from}: imports setLoginAddress`);
    }
  }

  const change = parsed.get(ADDRESS_CHANGE);

  if (change) {
    const locals = refs
      .filter((ref) => ref.from === ADDRESS_CHANGE && ref.target === AUTH_LINKS)
      .flatMap((ref) => ref.bindings)
      .flatMap((binding) =>
        binding.imported === "setLoginAddress" ? [binding.local] : [],
      );

    const uses = locals.flatMap((local) => bindingReferences(change, local));
    const [use] = uses;

    if (
      locals.length !== 1 ||
      uses.length !== 1 ||
      !use ||
      !isCallee(use) ||
      !insideFunction(use, "applyLoginAddressChange")
    ) {
      violations.push(
        `${ADDRESS_CHANGE}: setLoginAddress is not called once, by its name, inside applyLoginAddressChange`,
      );
    }

    const declared = declarations(change, "applyLoginAddressChange");

    if (declared.length !== 1 || declared.some(isExported)) {
      violations.push(
        `${ADDRESS_CHANGE}: applyLoginAddressChange is not one unexported function`,
      );
    }

    const reached = bindingReferences(change, "applyLoginAddressChange");
    const [call] = reached;

    if (reached.length !== 1 || !call || !isCallee(call)) {
      violations.push(
        `${ADDRESS_CHANGE}: applyLoginAddressChange is reached other than by one call`,
      );
    }
  }

  const reach = (
    target: string,
    allowedFrom: readonly string[],
    forms: readonly Form[],
  ) => {
    const toTarget = refs.filter((ref) => ref.target === target);

    for (const ref of toTarget) {
      if (!allowedFrom.includes(ref.from) || !forms.includes(ref.form)) {
        violations.push(
          `${target} is reached from ${ref.from} by a ${ref.form} import`,
        );
      }
    }

    if (
      !same(
        toTarget.map((ref) => ref.from),
        allowedFrom,
      )
    ) {
      violations.push(
        `${target} is reached from ${
          [...new Set(toTarget.map((ref) => ref.from))].sort().join(", ") ||
          "nowhere"
        }`,
      );
    }
  };

  reach(ADDRESS_CHANGE, [PRODUCERS], ["import"]);
  reach(PRODUCERS, [DOORWAY], ["import"]);
  reach(DOORWAY, LINK_ROUTES, ["import", "re-export"]);
  violations.push(...exportedProtected(sources));

  return violations;
}
