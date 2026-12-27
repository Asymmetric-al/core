import ts from "typescript";
import { z } from "zod";

import { collectRetiredTwentyRuntimeViolationsFromSource } from "../../../../scripts/verify/data-boundary-check.mjs";
import {
  calledName,
  DOMAIN,
  importsOf,
  operationCalls,
  parse,
  phase30Files,
  resolve,
  WRAPPER,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";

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
  const allowed = ["audit", "auth", "request", "requestId", "sessionClient"];

  const calls = operationCalls(
    parse(WRAPPER, text),
    new Set(["withOperation"]),
  );

  const problems = calls.flatMap(({ handler }) => {
    if (handler === undefined) {
      return ["withOperation is not given an inline handler"];
    }

    const [context, ...others] = handler.parameters;

    const taken =
      context !== undefined && ts.isObjectBindingPattern(context.name)
        ? context.name.elements
            .map((element) => element.getText())
            .sort((a, b) => (a < b ? -1 : 1))
        : [];

    return others.length > 0 ||
      JSON.stringify(taken) !== JSON.stringify(allowed)
      ? [`the inline handler must take only ${allowed.join(", ")}`]
      : [];
  });

  return calls.length === 1
    ? problems
    : [...problems, "the wrapper must call withOperation once"];
}
