import { execFileSync } from "node:child_process";
import path from "node:path";

import ts from "typescript";
import { z } from "zod";

import { collectRetiredTwentyRuntimeViolationsFromSource } from "../../../../scripts/verify/data-boundary-check.mjs";
import { read, ROOT } from "./harness";

export type Sources = ReadonlyMap<string, string>;

export const DOMAIN = "packages/api/src/admin/imports-migration/";
export const WRAPPER = `${DOMAIN}with-imports-operation.ts`;

const HELPER = `${DOMAIN}telemetry.ts`;
const WRAPPER_NAME = "withImportsOperation";
const OPERATIONS = "packages/api/src/shared/with-operation";

const JOB_ENDPOINT = new Set([
  "apps/admin/app/api/inngest/route.ts",
  "packages/api/src/workflows/serve.ts",
]);

const ERROR_BUILDERS = new Set([
  HELPER,
  `${DOMAIN}outcome-codes.ts`,
  `${DOMAIN}job-step.ts`,
]);

const PHASE_30_FOLDER = /(?:^|\/)(?:imports-migration|data-tools)(?:\/|$)/;
const ROUTE_FILE = /^apps\/[^/]+\/app\/(?:.+\/)?route\.tsx?$/;
const TEST_FILE = /(?:^|\/)(?:tests|__tests__|e2e)\/|\.(?:test|spec)\./;

const METHODS = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
]);

const LOGGING_MODULE =
  /^(?:@sentry\/|@asym\/lib\/(?:monitoring|audit)(?:\/|$)|packages\/lib\/(?:monitoring|audit)\/|packages\/api\/src\/workflows\/(?:events|envelope-guard|dispatch|ledger)(?:\.|$)|(?:node:)?console$)/;

const LOGGING_NAMES = new Set([
  "captureError",
  "captureException",
  "captureMessage",
  "console",
  "createAuditLogger",
  "invoke",
  "logApiError",
  "logExport",
  "reportOperationFailure",
  "send",
  "sendEvent",
  "stderr",
  "stdout",
]);

const MESSAGE_NAMES = new Set(["error", "message", "nextStep", "reason"]);

const TWENTY_NAME = /twenty/i;

const TWENTY_TEXT =
  /twenty[_-]|[_-]twenty|twenty crm|^twenty$|\bcrm_(?:sync|projection)_|\bcrm_record_links\b/i;

const manifest = z.looseObject({
  exports: z.record(
    z.string(),
    z.union([z.string(), z.record(z.string(), z.string())]),
  ),
});

const packageExports = new Map(
  ["api", "lib"].map((name) => [
    name,
    manifest.parse(JSON.parse(read(`packages/${name}/package.json`))).exports,
  ]),
);

function findPackageTarget(specifier: string): string | undefined {
  const [, name = "", rest = ""] =
    /^@asym\/([^/]+)(\/.*)?$/.exec(specifier) ?? [];

  for (const [key, target] of Object.entries(packageExports.get(name) ?? {})) {
    const file = z.string().safeParse(target).data;
    const [before = "", after] = key.slice(1).split("*");

    if (file !== undefined && after === undefined && before === rest) {
      return path.posix.join("packages", name, file);
    }

    if (
      file !== undefined &&
      after !== undefined &&
      rest.startsWith(before) &&
      rest.endsWith(after)
    ) {
      const matched = rest.slice(before.length, rest.length - after.length);

      return path.posix.join("packages", name, file.replace("*", matched));
    }
  }

  return undefined;
}

const targetsBySpecifier = new Map<string, string | undefined>();

function packageTarget(specifier: string): string | undefined {
  if (!targetsBySpecifier.has(specifier)) {
    targetsBySpecifier.set(specifier, findPackageTarget(specifier));
  }

  return targetsBySpecifier.get(specifier);
}

function importPath(from: string, specifier: string): string {
  if (specifier.startsWith(".")) {
    return path.posix.join(path.posix.dirname(from), specifier);
  }

  if (specifier.startsWith("@/")) {
    return path.posix.join(
      from.split("/").slice(0, 2).join("/"),
      specifier.slice(2),
    );
  }

  return packageTarget(specifier) ?? specifier;
}

function resolve(
  sources: Sources,
  from: string,
  specifier: string,
): string | undefined {
  const base = importPath(from, specifier);

  return [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    base.replace(/\.js$/, ".ts"),
  ].find((file) => sources.has(file));
}

const parse = (file: string, text: string) =>
  ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

const importsByText = new Map<string, readonly string[]>();

function importsOf(text: string): readonly string[] {
  const known = importsByText.get(text);

  if (known !== undefined) {
    return known;
  }

  const found = ts
    .preProcessFile(text, true, true)
    .importedFiles.map((file) => file.fileName);

  importsByText.set(text, found);

  return found;
}

export function repositorySources(): Sources {
  const files = execFileSync(
    "git",
    ["ls-files", "-co", "--exclude-standard", "--", "apps", "packages"],
    { cwd: ROOT, encoding: "utf-8", maxBuffer: 32 * 1024 * 1024 },
  )
    .split("\n")
    .filter(
      (file) =>
        /\.tsx?$/.test(file) &&
        !file.endsWith(".d.ts") &&
        !file.endsWith(".generated.ts") &&
        !TEST_FILE.test(file) &&
        ts.sys.fileExists(path.join(ROOT, file)),
    );

  return new Map(files.map((file) => [file, read(file)]));
}

function phase30Files(sources: Sources) {
  const importers = new Map<string, string[]>();
  const modules = new Set<string>();

  for (const [file, text] of sources) {
    if (PHASE_30_FOLDER.test(path.posix.dirname(file))) {
      modules.add(file);
    }

    for (const specifier of importsOf(text)) {
      const imported = resolve(sources, file, specifier);

      if (imported !== undefined) {
        importers.set(imported, [...(importers.get(imported) ?? []), file]);

        if (imported.startsWith(DOMAIN)) {
          modules.add(file);
        }
      }
    }
  }

  const reaching = new Set(modules);

  for (const file of reaching) {
    for (const importer of importers.get(file) ?? []) {
      reaching.add(importer);
    }
  }

  return {
    modules,
    routes: [...reaching].filter((file) => ROUTE_FILE.test(file)),
  };
}

function isFixed(node: ts.Expression): boolean {
  return (
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(node) && node.text === "undefined")
  );
}

const FALLBACKS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

const TEXT_BUILDERS = new Set(["concat", "join"]);

function readsMessage(node: ts.Expression): boolean {
  return ts.isElementAccessExpression(node)
    ? ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === "message"
    : ts.isPropertyAccessExpression(node) && node.name.text === "message";
}

function constantsNamed(name: ts.Identifier): ts.Expression[] {
  const found: ts.Expression[] = [];

  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name.text &&
      node.initializer !== undefined &&
      ts.isVariableDeclarationList(node.parent) &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      found.push(node.initializer);
    }

    ts.forEachChild(node, visit);
  };

  visit(name.getSourceFile());

  return found;
}

function isBuiltText(node: ts.Expression, followNames = true): boolean {
  if (ts.isTemplateExpression(node) || readsMessage(node)) {
    return true;
  }

  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    return isBuiltText(node.expression, followNames);
  }

  if (ts.isConditionalExpression(node)) {
    return (
      isBuiltText(node.whenTrue, followNames) ||
      isBuiltText(node.whenFalse, followNames)
    );
  }

  if (ts.isCallExpression(node)) {
    return (
      ts.isPropertyAccessExpression(node.expression) &&
      TEXT_BUILDERS.has(node.expression.name.text)
    );
  }

  if (ts.isBinaryExpression(node)) {
    return FALLBACKS.has(node.operatorToken.kind)
      ? isBuiltText(node.left, followNames) ||
          isBuiltText(node.right, followNames)
      : node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
          !(isFixed(node.left) && isFixed(node.right));
  }

  return (
    followNames &&
    ts.isIdentifier(node) &&
    constantsNamed(node).some((value) => isBuiltText(value, false))
  );
}

function calledName(node: ts.Expression): string {
  if (ts.isIdentifier(node)) {
    return node.text;
  }

  return ts.isPropertyAccessExpression(node) ? node.name.text : "";
}

function extendsError(node: ts.Node): boolean {
  for (
    let current: ts.Node | undefined = node;
    current !== undefined;
    current = current.parent
  ) {
    if (ts.isClassLike(current)) {
      return (current.heritageClauses ?? []).some((clause) =>
        clause.types.some((type) =>
          calledName(type.expression).endsWith("Error"),
        ),
      );
    }
  }

  return false;
}

const isScreen = (node: ts.Node) =>
  node.getSourceFile().fileName.endsWith(".tsx");

const isMessageKey = (node: ts.Identifier | ts.StringLiteral) =>
  MESSAGE_NAMES.has(node.text) && !(node.text === "message" && isScreen(node));

function buildsErrorMessage(node: ts.Node): boolean {
  if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
    const name = calledName(node.expression);

    const makesError =
      (name.endsWith("Error") &&
        (ts.isNewExpression(node) || /^[A-Z]/.test(name))) ||
      (node.expression.kind === ts.SyntaxKind.SuperKeyword &&
        extendsError(node));

    return makesError && !(node.arguments ?? []).every(isFixed);
  }

  if (ts.isPropertyAssignment(node)) {
    return (
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      isMessageKey(node.name) &&
      isBuiltText(node.initializer)
    );
  }

  if (ts.isShorthandPropertyAssignment(node)) {
    return isMessageKey(node.name) && isBuiltText(node.name);
  }

  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.left) &&
    node.left.name.text === "message" &&
    !isFixed(node.right)
  );
}

function namesLogging(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node) && LOGGING_NAMES.has(node.text)) {
    return node.text === "send" && isScreen(node) ? undefined : node.text;
  }

  return ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression) &&
    LOGGING_NAMES.has(node.argumentExpression.text)
    ? node.argumentExpression.text
    : undefined;
}

function namesTwenty(node: ts.Node): boolean {
  if (ts.isIdentifier(node)) {
    return TWENTY_NAME.test(node.text) || TWENTY_TEXT.test(node.text);
  }

  return (
    (ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)) &&
    TWENTY_TEXT.test(node.text)
  );
}

function moduleProblems(sources: Sources, file: string): string[] {
  const text = sources.get(file) ?? "";
  const problems = new Set<string>();

  for (const specifier of importsOf(text)) {
    const imported = resolve(sources, file, specifier) ?? specifier;

    if (
      file !== HELPER &&
      (LOGGING_MODULE.test(specifier) || LOGGING_MODULE.test(imported))
    ) {
      problems.add(`imports ${specifier} instead of the telemetry helper`);
    }

    if (file !== WRAPPER && imported.startsWith(OPERATIONS)) {
      problems.add(`imports ${specifier} instead of ${WRAPPER_NAME}`);
    }

    if (TWENTY_NAME.test(specifier) || TWENTY_NAME.test(imported)) {
      problems.add(`imports the Twenty CRM module ${specifier}`);
    }
  }

  const visit = (node: ts.Node) => {
    const logging = file === HELPER ? undefined : namesLogging(node);

    if (logging !== undefined) {
      problems.add(`uses ${logging} instead of the telemetry helper`);
    }

    if (
      file !== WRAPPER &&
      ts.isIdentifier(node) &&
      node.text === "toErrorResponse"
    ) {
      problems.add(
        "uses toErrorResponse instead of throwing a catalogue refusal",
      );
    }

    if (!ERROR_BUILDERS.has(file) && buildsErrorMessage(node)) {
      problems.add("builds an error message instead of using a safe code");
    }

    if (namesTwenty(node)) {
      problems.add("names a Twenty CRM table or column");
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, text));

  return [
    ...[...problems].map((problem) => `${file}: ${problem}`),
    ...z
      .array(z.string())
      .parse(collectRetiredTwentyRuntimeViolationsFromSource(file, text)),
  ];
}

interface Handler {
  readonly name: string;
  readonly wrapped: boolean;
}

function isWrapperCall(
  sources: Sources,
  file: string,
  tree: ts.SourceFile,
  value: ts.Expression | undefined,
): boolean {
  if (
    value === undefined ||
    !ts.isCallExpression(value) ||
    !ts.isIdentifier(value.expression)
  ) {
    return false;
  }

  const called = value.expression.text;

  return tree.statements.some((statement) => {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      resolve(sources, file, statement.moduleSpecifier.text) !== WRAPPER
    ) {
      return false;
    }

    const bindings = statement.importClause?.namedBindings;

    return (
      bindings !== undefined &&
      ts.isNamedImports(bindings) &&
      bindings.elements.some(
        (element) =>
          element.name.text === called &&
          (element.propertyName ?? element.name).text === WRAPPER_NAME,
      )
    );
  });
}

function handlersOf(
  sources: Sources,
  file: string,
  seen: ReadonlySet<string> = new Set(),
): Handler[] {
  const text = sources.get(file);

  if (text === undefined || seen.has(file)) {
    return [];
  }

  const tree = parse(file, text);
  const visited = new Set([...seen, file]);
  const locals = new Map<string, boolean>();
  const imported = new Map<string, { from: string; name: string }>();
  const handlers: Handler[] = [];

  const followed = (specifier: string, name: string) => {
    const next = resolve(sources, file, specifier);

    return next === undefined
      ? undefined
      : handlersOf(sources, next, visited).find(
          (handler) => handler.name === name,
        );
  };

  for (const statement of tree.statements) {
    if (ts.isVariableStatement(statement)) {
      const exported = statement.modifiers?.some(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
      );

      for (const { name, initializer } of statement.declarationList
        .declarations) {
        if (ts.isIdentifier(name)) {
          const wrapped = isWrapperCall(sources, file, tree, initializer);
          locals.set(name.text, wrapped);

          if (exported) {
            handlers.push({ name: name.text, wrapped });
          }
        } else if (exported) {
          for (const element of name.elements) {
            if (ts.isBindingElement(element) && ts.isIdentifier(element.name)) {
              handlers.push({ name: element.name.text, wrapped: false });
            }
          }
        }
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      locals.set(statement.name.text, false);

      if (
        statement.modifiers?.some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
        )
      ) {
        handlers.push({ name: statement.name.text, wrapped: false });
      }
    } else if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const bindings = statement.importClause?.namedBindings;

      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          imported.set(element.name.text, {
            from: statement.moduleSpecifier.text,
            name: (element.propertyName ?? element.name).text,
          });
        }
      }
    }
  }

  for (const statement of tree.statements) {
    if (!ts.isExportDeclaration(statement)) {
      continue;
    }

    const from =
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
        ? statement.moduleSpecifier.text
        : undefined;

    if (statement.exportClause === undefined && from !== undefined) {
      const next = resolve(sources, file, from);

      if (next !== undefined) {
        handlers.push(...handlersOf(sources, next, visited));
      }
    } else if (
      statement.exportClause !== undefined &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) {
        const local = (element.propertyName ?? element.name).text;

        const origin =
          from === undefined ? imported.get(local) : { from, name: local };

        handlers.push({
          name: element.name.text,
          wrapped:
            origin === undefined
              ? (locals.get(local) ?? false)
              : (followed(origin.from, origin.name)?.wrapped ?? false),
        });
      }
    }
  }

  return handlers;
}

export function confinementProblems(sources: Sources): string[] {
  const { modules, routes } = phase30Files(sources);

  const unwrapped = [...new Set([...routes, ...modules])]
    .filter((file) => !JOB_ENDPOINT.has(file))
    .flatMap((file) =>
      handlersOf(sources, file)
        .filter((handler) => METHODS.has(handler.name) && !handler.wrapped)
        .map(
          (handler) =>
            `${file}: ${handler.name} is not built with ${WRAPPER_NAME}`,
        ),
    );

  return [
    ...[...modules].flatMap((file) => moduleProblems(sources, file)),
    ...unwrapped,
  ];
}

export function wrapperCallProblems(text: string): string[] {
  const allowed = ["audit", "auth", "request", "requestId"];
  const calls: string[] = [];
  const problems: string[] = [];

  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      calledName(node.expression) === "withOperation"
    ) {
      calls.push("withOperation");

      const [handler] = node.arguments;

      if (
        handler === undefined ||
        !(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))
      ) {
        problems.push("withOperation is not given an inline handler");
      } else {
        const [context, ...others] = handler.parameters;

        const taken =
          context !== undefined && ts.isObjectBindingPattern(context.name)
            ? context.name.elements
                .map((element) => element.getText())
                .sort((a, b) => (a < b ? -1 : 1))
            : [];

        if (
          others.length > 0 ||
          JSON.stringify(taken) !== JSON.stringify(allowed)
        ) {
          problems.push(
            `the inline handler must take only ${allowed.join(", ")}`,
          );
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(WRAPPER, text));

  return calls.length === 1
    ? problems
    : [...problems, "the wrapper must call withOperation once"];
}
