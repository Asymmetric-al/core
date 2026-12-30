import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { z } from "zod";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { git, resolveQualityBase } from "../lib/quality-base.mjs";

const repo = path.resolve(import.meta.dirname, "../..");

export const ALTERNATE_SCHEMA_ALLOWLIST = [
  {
    file: "tests/integration/api-contract/live-stack.ts",
    kind: "factory",
    name: "createClient",
    generic: "ProbeCatalog",
  },
  {
    file: "tests/unit/packages/api/file-route-fixture.ts",
    kind: "factory",
    name: "createServerClient",
    generic: "ObservedDatabase",
  },
] as const;

const siteSchema = z.strictObject({
  file: z.string(),
  scope: z.string(),
  line: z.number(),
  column: z.number(),
  kind: z.enum(["factory", "wrapper", "call", "assertion"]),
  name: z.string(),
  database: z.enum(["generated", "untyped", "other", "structural"]),
  generic: z.string().nullish(),
  reads: z.array(z.string()).optional(),
});

export type Site = z.infer<typeof siteSchema>;

type Database = Site["database"];

function scope(file: string) {
  if (/(?:^|\/)fixtures?\/|[-.]fixture\.[cm]?[jt]sx?$/.test(file)) {
    return "fixture";
  }

  if (/(?:^|\/)(?:tests?|__tests__|e2e)\/|\.(?:test|spec)\./.test(file)) {
    return "test";
  }

  if (/(?:^|\/)scripts\//.test(file)) {
    return "script";
  }

  return "production";
}

function moduleNames(file: string, text: string) {
  const { importedFiles } = ts.preProcessFile(text, true, true);
  const names = new Set(importedFiles.map(({ fileName }) => fileName));
  const offsets = new Set(importedFiles.map(({ pos }) => pos));
  const fromClauses = text.matchAll(/\bfrom[\s\u0085\u200B]*(?=["'/])/gu);

  for (const match of fromClauses) {
    if (offsets.has(match.index + match[0].length)) {
      continue;
    }

    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);

    for (const statement of source.statements) {
      if (
        (ts.isImportDeclaration(statement) ||
          ts.isExportDeclaration(statement)) &&
        statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        names.add(statement.moduleSpecifier.text);
      }
    }

    break;
  }

  return names;
}

function programFor(root: string, files: string[], changed?: Set<string>) {
  const options: ts.CompilerOptions = {
    allowJs: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.Preserve,
    strict: true,
    types: [],
    paths: {
      vitest: [path.join(repo, "node_modules/vitest")],
      "@supabase/ssr": [
        path.join(repo, "packages/auth/node_modules/@supabase/ssr"),
      ],
      "@supabase/supabase-js": [
        path.join(repo, "node_modules/@supabase/supabase-js"),
      ],
    },
  };

  const cache = ts.createModuleResolutionCache(
    root,
    ts.sys.useCaseSensitiveFileNames
      ? (name) => name
      : (name) => name.toLowerCase(),
    options,
  );

  const resolve = (name: string, file: string) => {
    const workspace = path.relative(root, file).split(path.sep).slice(0, 2);

    const target = name.startsWith("@/")
      ? path.join(root, ...workspace, name.slice(2))
      : name;

    return ts.resolveModuleName(target, file, options, ts.sys, cache);
  };

  const dependents = new Map<string, string[]>();
  const selected = new Set<string>();
  const clients = new Set<string>();

  for (const file of files) {
    const text = readFileSync(file, "utf-8");

    if (/\.\s*from\b|\brpc\b/.test(text)) {
      selected.add(file);
    }

    for (const fileName of moduleNames(file, text)) {
      if (fileName.startsWith("@supabase/")) {
        clients.add(file);
      }

      if (
        !fileName.startsWith(".") &&
        !fileName.startsWith("@asym/") &&
        !fileName.startsWith("@/")
      ) {
        continue;
      }

      const imported = resolve(fileName, file).resolvedModule?.resolvedFileName;

      if (imported) {
        const users = dependents.get(imported) ?? [];
        users.push(file);
        dependents.set(imported, users);
      }
    }
  }

  for (const file of clients) {
    selected.add(file);

    for (const importer of dependents.get(file) ?? []) {
      clients.add(importer);
    }
  }

  if (changed) {
    for (const file of changed) {
      for (const importer of dependents.get(file) ?? []) {
        changed.add(importer);
      }
    }

    for (const file of selected) {
      if (!changed.has(file)) {
        selected.delete(file);
      }
    }
  }

  const host = ts.createCompilerHost(options);
  const load = host.getSourceFile.bind(host);
  host.resolveModuleNameLiterals = (imports, file) =>
    imports.map(({ text }) => resolve(text, file));

  host.getSourceFile = (file, ...args) => {
    const external =
      file.includes("/node_modules/") &&
      !/\/(?:@supabase|@supabase-labs\/tanstack-db|typescript\/lib|vitest|@vitest\/mocker)\//.test(
        file,
      );

    return external ? undefined : load(file, ...args);
  };

  const program = ts.createProgram([...selected], options, host);

  return { program, selected };
}

function isReference(type: ts.Type): type is ts.TypeReference {
  return (
    Boolean(type.flags & ts.TypeFlags.Object) &&
    "objectFlags" in type &&
    typeof type.objectFlags === "number" &&
    Boolean(type.objectFlags & ts.ObjectFlags.Reference)
  );
}

function unwrappedParent(node: ts.Node) {
  let { parent } = node;

  while (ts.isParenthesizedExpression(parent)) {
    ({ parent } = parent);
  }

  return parent;
}

function isDynamicType(type: ts.Type) {
  return Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));
}

function isExplicitQueryAssertion(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    Boolean(node.typeArguments) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ["returns", "overrideTypes", "single", "maybeSingle"].includes(
      node.expression.name.text,
    )
  );
}

function sdk(node: ts.Node | undefined) {
  return (
    node &&
    /\/@supabase\/(?:supabase-js|ssr|postgrest-js)\//.test(
      node.getSourceFile().fileName,
    )
  );
}

function parts(type: ts.Type) {
  return type.isUnion() ? type.types : [type];
}

function bindingName(node: ts.Node): string {
  if (
    ts.isFunctionTypeNode(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isArrowFunction(node)
  ) {
    return bindingName(node.parent);
  }

  return (ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isVariableDeclaration(node) ||
    ts.isPropertyAssignment(node)) &&
    node.name
    ? node.name.getText()
    : "";
}

function isVitestMock(type: ts.Type) {
  return (
    type.aliasSymbol?.name === "Mock" &&
    type.aliasSymbol.declarations?.some((declaration) =>
      /\/node_modules\/(?:vitest|@vitest\/spy)\//.test(
        declaration.getSourceFile().fileName,
      ),
    )
  );
}

function creationName(declaration: ts.Node) {
  const name = bindingName(declaration);

  if (sdk(declaration)) {
    return [
      "createClient",
      "createBrowserClient",
      "createServerClient",
      "SupabaseClient",
    ].includes(name)
      ? name
      : null;
  }

  return declaration.getSourceFile().isDeclarationFile ? null : name;
}

function analyze(program: ts.Program, root: string) {
  const checker = program.getTypeChecker();

  function origin(type: ts.Type, key: string, invoked = false) {
    const field = type.getProperty(key);
    const method = field && checker.getTypeOfSymbol(field).getNonNullableType();

    if (method && isVitestMock(method)) {
      return null;
    }

    const signature = method?.getCallSignatures()[0];

    if (!signature || !sdk(signature.declaration)) {
      const declaration = signature?.declaration;

      if (
        (declaration &&
          (ts.isMethodSignature(declaration) ||
            ts.isFunctionTypeNode(declaration)) &&
          !declaration.getSourceFile().isDeclarationFile) ||
        (method &&
          method.flags & ts.TypeFlags.Any &&
          (invoked ||
            (type.aliasSymbol &&
              type.getProperty("rpc") &&
              type.getProperty("from"))))
      ) {
        return "structural";
      }

      return null;
    }

    const result = signature.getReturnType();

    const schema = isReference(result)
      ? checker.getTypeArguments(result)[1]
      : undefined;

    return schema &&
      schema.flags &
        (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)
      ? "untyped"
      : undefined;
  }

  function clientType(type: ts.Type): Database | undefined {
    const symbol = type.getSymbol();

    if (
      !isReference(type) ||
      symbol?.name !== "SupabaseClient" ||
      !sdk(symbol.valueDeclaration)
    ) {
      return origin(type, "rpc") ?? origin(type, "from") ?? undefined;
    }

    const [db] = checker.getTypeArguments(type);

    if (!db || db.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
      return "untyped";
    }

    const declaration = db.getSymbol()?.declarations?.[0];
    const source = declaration?.getSourceFile().fileName;

    const owner =
      declaration && ts.isTypeLiteralNode(declaration)
        ? declaration.parent
        : declaration;

    return source &&
      owner &&
      (ts.isTypeAliasDeclaration(owner) || ts.isInterfaceDeclaration(owner)) &&
      owner.name.text === "Database" &&
      path.relative(root, source).replaceAll("\\", "/") ===
        "packages/database/types/supabase.generated.ts"
      ? "generated"
      : "other";
  }

  function returned(type: ts.Type): Database | undefined {
    for (const part of parts(checker.getAwaitedType(type) ?? type)) {
      const db = clientType(part);

      if (db) {
        return db;
      }

      for (const key of [
        "client",
        "supabase",
        "sessionClient",
        "adminClient",
        "db",
      ]) {
        const field = part.getProperty(key);

        if (field) {
          const nested = parts(checker.getTypeOfSymbol(field))
            .map(clientType)
            .find(Boolean);

          if (nested) {
            return nested;
          }
        }
      }
    }

    return undefined;
  }

  function isVitestAssertion(node: ts.Expression) {
    if (!ts.isPropertyAccessExpression(node)) {
      return false;
    }

    let receiver = node.expression;

    while (
      ts.isPropertyAccessExpression(receiver) &&
      ["not", "resolves", "rejects"].includes(receiver.name.text)
    ) {
      receiver = receiver.expression;
    }

    if (
      !ts.isCallExpression(receiver) ||
      !ts.isIdentifier(receiver.expression)
    ) {
      return false;
    }

    const [binding] =
      checker.getSymbolAtLocation(receiver.expression)?.declarations ?? [];

    return (
      binding &&
      ts.isImportSpecifier(binding) &&
      (binding.propertyName ?? binding.name).text === "expect" &&
      ts.isStringLiteral(binding.parent.parent.parent.moduleSpecifier) &&
      binding.parent.parent.parent.moduleSpecifier.text === "vitest"
    );
  }

  function creation(node: ts.CallExpression | ts.NewExpression) {
    if (isVitestAssertion(node.expression)) {
      return null;
    }

    const callee = checker
      .getTypeAtLocation(node.expression)
      .getNonNullableType();

    if (isVitestMock(callee)) {
      return null;
    }

    const candidates = ts.isNewExpression(node)
      ? callee.getConstructSignatures()
      : callee.getCallSignatures();

    if (
      candidates.length &&
      candidates.every(
        ({ declaration }) => declaration && !creationName(declaration),
      )
    ) {
      return null;
    }

    const [first] = candidates;

    const direct =
      ts.isCallExpression(node) &&
      !callee.isUnion() &&
      candidates.length === 1 &&
      !first?.typeParameters
        ? first
        : undefined;

    const declaration = (direct ?? checker.getResolvedSignature(node))
      ?.declaration;

    if (!declaration) {
      return null;
    }

    const name = creationName(declaration);

    if (!name) {
      return null;
    }

    const database = returned(
      direct ? direct.getReturnType() : checker.getTypeAtLocation(node),
    );

    if (!database) {
      return null;
    }

    if (sdk(declaration)) {
      return {
        kind: "factory",
        name,
        database,
        generic: node.typeArguments?.[0]?.getText() ?? null,
      } as const;
    }

    return { kind: "call", name, database } as const;
  }

  function wrapper(node: ts.FunctionLikeDeclaration) {
    const signature = checker.getSignatureFromDeclaration(node);

    if (!signature) {
      return null;
    }

    const database = returned(checker.getReturnTypeOfSignature(signature));
    const name = bindingName(node) || bindingName(node.parent);

    if (database && name) {
      return { kind: "wrapper", name, database } as const;
    }

    return null;
  }

  function query(call: ts.CallExpression) {
    if (!ts.isPropertyAccessExpression(call.expression)) {
      return null;
    }

    const method = call.expression.name.text;
    let receiver: ts.Expression = call.expression.expression;

    while (
      ts.isParenthesizedExpression(receiver) ||
      ts.isAssertionExpression(receiver)
    ) {
      receiver = receiver.expression;
    }

    const database =
      origin(
        checker.getTypeAtLocation(receiver).getNonNullableType(),
        method,
        true,
      ) ??
      (receiver === call.expression.expression
        ? undefined
        : origin(
            checker
              .getTypeAtLocation(call.expression.expression)
              .getNonNullableType(),
            method,
            true,
          ));

    if (!database || !call.arguments.length) {
      return null;
    }

    const source = call.getSourceFile();
    const { line } = source.getLineAndCharacterOfPosition(call.getStart());
    const target = call.arguments[0];

    const relation =
      target && ts.isStringLiteralLike(target) ? target.text : "*";

    return {
      database,
      read: `${path.relative(root, source.fileName).replaceAll("\\", "/")}:${line + 1} ${method}(${relation})`,
    };
  }

  const calls = new Map<ts.SourceFile, Map<string, ts.CallExpression[]>>();

  function callsOf(fn: ts.SignatureDeclaration) {
    const file = fn.getSourceFile();
    const name = bindingName(fn);

    if (!name) {
      return [];
    }

    let index = calls.get(file);

    if (!index) {
      const byName = new Map<string, ts.CallExpression[]>();

      const collect = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
          const key = node.expression.text;
          const group = byName.get(key) ?? [];
          group.push(node);
          byName.set(key, group);
        }

        ts.forEachChild(node, collect);
      };

      collect(file);
      calls.set(file, byName);
      index = byName;
    }

    return (index.get(name) ?? []).filter(
      (call) => checker.getResolvedSignature(call)?.declaration === fn,
    );
  }

  function readsOf(value: ts.Node) {
    const reads = new Set<string>();
    const seen = new Map<ts.Node, Set<number | undefined>>();
    let structural = false;

    function trace(node?: ts.Node, slot?: number) {
      if (!node) {
        return;
      }

      const visited = seen.get(node);

      if (visited?.has(slot)) {
        return;
      }

      if (visited) {
        visited.add(slot);
      } else {
        seen.set(node, new Set([slot]));
      }

      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);

        if (symbol) {
          trace(
            (symbol.flags & ts.SymbolFlags.Alias
              ? checker.getAliasedSymbol(symbol)
              : symbol
            ).valueDeclaration,
            slot,
          );
        }
      } else if (ts.isBindingElement(node)) {
        const name = (node.propertyName ?? node.name).getText();

        if (ts.isArrayBindingPattern(node.parent)) {
          trace(node.parent.parent, node.parent.elements.indexOf(node));
        } else if (name !== "error") {
          trace(node.parent.parent, slot);
        }
      } else if (ts.isVariableDeclaration(node)) {
        trace(
          ts.isForOfStatement(node.parent.parent)
            ? node.parent.parent.expression
            : node.initializer,
          slot,
        );
      } else if (ts.isParameter(node)) {
        const callback = node.parent;
        const call = callback.parent;

        if (
          ts.isCallExpression(call) &&
          ts.isPropertyAccessExpression(call.expression) &&
          callback.parameters[0] === node
        ) {
          trace(call.expression.expression);
        } else if (
          ts.isFunctionDeclaration(callback) ||
          ts.isArrowFunction(callback)
        ) {
          for (const site of callsOf(callback)) {
            trace(site.arguments[callback.parameters.indexOf(node)], slot);
          }
        }
      } else if (ts.isPropertyAccessExpression(node)) {
        if (node.name.text !== "error") {
          trace(node.expression, slot);
        }
      } else if (ts.isElementAccessExpression(node)) {
        trace(
          node.expression,
          ts.isNumericLiteral(node.argumentExpression)
            ? Number(node.argumentExpression.text)
            : slot,
        );
      } else if (
        ts.isParenthesizedExpression(node) ||
        ts.isAwaitExpression(node)
      ) {
        trace(node.expression, slot);
      } else if (
        ts.isAssertionExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isSatisfiesExpression(node)
      ) {
        if (node === value || isDynamicType(checker.getTypeAtLocation(node))) {
          trace(node.expression, slot);
        }
      } else if (ts.isBinaryExpression(node)) {
        trace(node.left, slot);
        trace(node.right, slot);
      } else if (ts.isConditionalExpression(node)) {
        trace(node.whenTrue, slot);
        trace(node.whenFalse, slot);
      } else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
        trace(node.body, slot);
      } else if (ts.isBlock(node)) {
        const visit = (child: ts.Node) => {
          if (ts.isReturnStatement(child)) {
            trace(child.expression, slot);
          } else if (!ts.isFunctionLike(child)) {
            ts.forEachChild(child, visit);
          }
        };

        visit(node);
      } else if (ts.isObjectLiteralExpression(node)) {
        for (const prop of node.properties) {
          if (
            ts.isPropertyAssignment(prop) &&
            (node.parent === value || prop.name.getText() === "data")
          ) {
            trace(prop.initializer, slot);
          } else if (
            ts.isShorthandPropertyAssignment(prop) &&
            (node.parent === value || prop.name.text === "data")
          ) {
            trace(
              checker.getShorthandAssignmentValueSymbol(prop)?.valueDeclaration,
              slot,
            );
          }
        }
      } else if (ts.isArrayLiteralExpression(node)) {
        if (slot === undefined) {
          for (const element of node.elements) {
            trace(element);
          }
        } else {
          trace(node.elements[slot]);
        }
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression;

        if (
          ts.isIdentifier(callee) &&
          ["readAllPages", "String", "Number"].includes(callee.text)
        ) {
          trace(node.arguments[0]);
        } else if (ts.isPropertyAccessExpression(callee)) {
          if (callee.name.text === "from" || callee.name.text === "rpc") {
            const read = query(node);

            if (read) {
              reads.add(read.read);
              structural ||= read.database === "structural";
            }
          } else if (callee.getText() === "Promise.all") {
            trace(node.arguments[0], slot);
          } else if (node === value || !isExplicitQueryAssertion(node)) {
            trace(callee.expression, slot);
          }
        } else {
          const implementation =
            checker.getSymbolAtLocation(callee)?.valueDeclaration;

          if (implementation && ts.isParameter(implementation)) {
            trace(implementation);
          } else if (
            implementation &&
            ts.isVariableDeclaration(implementation) &&
            ts.isForOfStatement(implementation.parent.parent)
          ) {
            trace(node.arguments[0]);
          }

          const fn = checker.getResolvedSignature(node)?.declaration;

          if (
            fn &&
            (ts.isFunctionDeclaration(fn) ||
              ts.isArrowFunction(fn) ||
              ts.isFunctionExpression(fn)) &&
            fn.body
          ) {
            trace(fn.body, slot);
          }
        }
      }
    }

    trace(value);

    return { reads: [...reads].sort(), structural };
  }

  function assertion(node: ts.Node) {
    if (
      ts.isAssertionExpression(node) &&
      isDynamicType(checker.getTypeAtLocation(node))
    ) {
      const parent = unwrappedParent(node);

      if (
        ts.isAssertionExpression(parent) ||
        ts.isSatisfiesExpression(parent)
      ) {
        return null;
      }
    }

    let name: string;

    if (ts.isAsExpression(node)) {
      name = `as ${node.type.getText()}`;
    } else if (ts.isTypeAssertionExpression(node)) {
      name = `<${node.type.getText()}>`;
    } else if (ts.isSatisfiesExpression(node)) {
      name = `satisfies ${node.type.getText()}`;
    } else if (ts.isNonNullExpression(node)) {
      name = "!";
    } else if (
      isExplicitQueryAssertion(node) &&
      node.typeArguments &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      name = `${node.expression.name.text}<${node.typeArguments.map((arg) => arg.getText()).join(", ")}>`;
    } else {
      return null;
    }

    const { reads, structural } = readsOf(node);

    if (reads.length) {
      return {
        kind: "assertion",
        name: name.replaceAll(/\s+/g, " "),
        database: structural ? "structural" : "untyped",
        reads,
      } as const;
    }

    return null;
  }

  return { creation, wrapper, assertion };
}

export function scanInventory(
  root: string,
  files: string[],
  changed?: Set<string>,
) {
  const { program, selected } = programFor(
    root,
    files.map((file) => path.resolve(root, file).replaceAll("\\", "/")),
    changed,
  );

  const sites: Site[] = [];
  const { creation, wrapper, assertion } = analyze(program, root);

  for (const file of files) {
    const absolute = path.resolve(root, file).replaceAll("\\", "/");

    if (!selected.has(absolute)) {
      continue;
    }

    const source = program.getSourceFile(absolute);

    if (!source) {
      throw new Error(`Missing inventory source ${file}`);
    }

    const inspect = (node: ts.Node) => {
      let entry;

      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        entry = creation(node);
      } else if (
        ts.isFunctionDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
          ts.isVariableDeclaration(node.parent))
      ) {
        entry = wrapper(node);
      }

      entry ??= assertion(node);

      if (entry) {
        const { line, character } = source.getLineAndCharacterOfPosition(
          node.getStart(),
        );

        sites.push({
          file,
          scope: scope(file),
          line: line + 1,
          column: character + 1,
          ...entry,
        });
      }

      ts.forEachChild(node, inspect);
    };

    inspect(source);
  }

  return {
    sites,
    inspected: selected.size,
    instantiations: program.getInstantiationCount(),
  };
}

export function inventory(root: string, files: string[]): Site[] {
  return scanInventory(root, files).sites;
}

function allowlistKey(entry: {
  file: string;
  kind: string;
  name: string;
  generic?: string | null;
}) {
  return `${entry.file}\0${entry.kind}\0${entry.name}\0${entry.generic ?? ""}`;
}

export function verifyInventorySites(
  sites: Site[],
  options: { full?: boolean } = {},
) {
  const full = options.full ?? true;
  const violations: string[] = [];

  const remainingAllowed = new Map<string, number>();

  for (const entry of ALTERNATE_SCHEMA_ALLOWLIST) {
    const key = allowlistKey(entry);
    remainingAllowed.set(key, (remainingAllowed.get(key) ?? 0) + 1);
  }

  for (const raw of sites) {
    const site = siteSchema.parse(raw);
    const location = `${site.file}:${site.line}:${site.column}`;

    if (site.kind === "assertion") {
      violations.push(
        `${location} database read assertion is banned (${site.name})`,
      );
      continue;
    }

    if (site.database === "untyped") {
      violations.push(
        `${location} untyped Supabase ${site.kind} (${site.name}); pass Database`,
      );
      continue;
    }

    if (site.scope === "production" && site.database !== "generated") {
      violations.push(
        `${location} non-generated production Supabase ${site.kind} (${site.name}, database=${site.database})`,
      );
      continue;
    }

    if (site.database === "other") {
      const key = allowlistKey(site);
      const left = remainingAllowed.get(key) ?? 0;

      if (left > 0) {
        remainingAllowed.set(key, left - 1);
      } else {
        violations.push(
          `${location} unexpected alternate-schema Supabase ${site.kind} (${site.name}, generic=${site.generic ?? "none"})`,
        );
      }
    }
  }

  if (full) {
    for (const entry of ALTERNATE_SCHEMA_ALLOWLIST) {
      if ((remainingAllowed.get(allowlistKey(entry)) ?? 0) > 0) {
        violations.push(
          `stale ALTERNATE_SCHEMA_ALLOWLIST entry: ${entry.file} ${entry.kind} ${entry.name}<${entry.generic}>`,
        );
      }
    }
  }

  if (violations.length > 0) {
    throw new Error(
      `Supabase client contract failed (${violations.length} violation(s)):\n${violations.map((line) => `  - ${line}`).join("\n")}`,
    );
  }
}

const sourceFile = /\.[cm]?[jt]sx?$/;

function sharedInput(file: string) {
  const name = path.posix.basename(file);

  return (
    [
      "bun.lock",
      "package.json",
      "supabase-client-inventory.mts",
      "quality-base.mjs",
    ].includes(name) ||
    /^tsconfig.*\.json$/.test(name) ||
    /(?:^|\/)types\//.test(file) ||
    /(?:\.(?:d|generated)|(?:^|[.-])types)\.[cm]?tsx?$/.test(name)
  );
}

function localChangedFiles(
  root: string,
  tracked: Set<string>,
): Set<string> | undefined {
  try {
    const base = z
      .string()
      .min(1)
      .parse(
        resolveQualityBase(root, {
          requested: undefined,
          pushedFrom: undefined,
          eventSha: undefined,
          requireBase: true,
        }),
      );

    const diffPaths = git(root, [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      base,
      "--",
    ]).split("\0");

    const untrackedPaths = git(root, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
    ]).split("\0");

    const changed = new Set<string>();

    for (const file of [...diffPaths, ...untrackedPaths]) {
      if (file === "") {
        continue;
      }

      if (sharedInput(file) || (sourceFile.test(file) && !tracked.has(file))) {
        return undefined;
      }

      if (tracked.has(file)) {
        changed.add(path.resolve(root, file).replaceAll("\\", "/"));
      }
    }

    return changed;
  } catch {
    return undefined;
  }
}

export function repositoryInventory(
  root: string,
  changed: boolean,
  env: Partial<NodeJS.ProcessEnv>,
) {
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "-c",
      "-o",
      "--exclude-standard",
      "-z",
      "--",
      "packages",
      "apps",
      "scripts",
      "tests",
    ],
    { cwd: root, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((file) => sourceFile.test(file))
    .sort();

  const changedFiles =
    changed && !env.CI && !env.GITHUB_ACTIONS
      ? localChangedFiles(root, new Set(files))
      : undefined;

  return {
    ...scanInventory(root, files, changedFiles),
    total: files.length,
    partial: Boolean(changedFiles),
  };
}

if (invokedDirectly(import.meta.url)) {
  const mode = process.argv[2] ?? "--check";
  const changed = process.argv[3] === "--changed";

  if (mode !== "--check" || process.argv.length > (changed ? 4 : 3)) {
    throw new Error("Expected --check optionally followed by --changed");
  }

  const { sites, inspected, total, partial } = repositoryInventory(
    repo,
    changed,
    process.env,
  );

  if (changed) {
    console.log(
      partial
        ? `Local client check: inspected ${inspected} source(s) affected by local changes. CI checks the whole tree.`
        : "Changed-file client check unavailable. Ran the full check.",
    );
  }

  verifyInventorySites(sites, { full: !partial });

  console.log(
    `Supabase client check: ${sites.length} site(s) verified across ${partial ? inspected : total} source(s)`,
  );
}
