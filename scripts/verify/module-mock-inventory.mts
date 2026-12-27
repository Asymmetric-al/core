import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import ts from "typescript";
import { z } from "zod";

import { formatSource } from "../lib/format-source.mts";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const repo = path.resolve(import.meta.dirname, "../..");

const record = "tooling/quality/module-mock-inventory.json";

export type MockCategory = "core-internal" | "external-boundary" | "dynamic";

export type MockEntry = {
  file: string;
  line: number;
  column: number;
  workspace: string;
  kind: "module-mock" | "namespace-spy";
  method: string;
  specifier: string;
  category: MockCategory;
};

export type MockInventory = {
  summary: {
    total: number;
    moduleMocks: number;
    namespaceSpies: number;
    byCategory: Record<MockCategory, number>;
    byWorkspace: Record<string, number>;
    byExternalSpecifier: Record<string, number>;
  };
  entries: MockEntry[];
};

const MOCK_METHODS = new Set(["mock", "doMock", "unstable_mockModule"]);

const SPY_METHOD = "spyOn";

const MOCK_SOURCE_MARKERS = [...MOCK_METHODS, SPY_METHOD, "\\u"];

const MOCK_RECEIVERS = new Set(["vi", "vitest", "jest"]);

const PATH_SPECIFIER = /^(?:\.\.?(?:[/\\]|$)|[/\\]|[A-Za-z]:|file:)/;

const TEST_FILE_PATTERN =
  /^(?:(?:tests|(?:apps|packages)\/[^/]+\/tests)\/.*\.[cm]?[jt]sx?|(?:.*\/)?__mocks__\/.*\.[cm]?[jt]sx?|packages\/auth\/.*\.test\.ts)$/s;

export function scannedTestFiles(files: readonly string[]) {
  return files.filter((file) => TEST_FILE_PATTERN.test(file)).sort();
}

const gitEnvironment = {
  NODE_ENV: process.env.NODE_ENV,
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  ),
};

export type TrackedLink = { file: string; kind: "link" | "submodule" };

const LINK_KINDS = new Map<string, TrackedLink["kind"]>([
  ["120000", "link"],
  ["160000", "submodule"],
]);

export function readTrackedListing(listing: string) {
  const files: string[] = [];
  const links: TrackedLink[] = [];

  for (const entry of listing.split("\0")) {
    const tab = entry.indexOf("\t");

    if (tab !== -1) {
      const file = entry.slice(tab + 1);
      const kind = LINK_KINDS.get(entry.slice(0, entry.indexOf(" ")));

      if (kind === undefined) {
        files.push(file);
      } else {
        links.push({ file, kind });
      }
    }
  }

  return { files: scannedTestFiles(files), links };
}

function trackedListing(root: string) {
  return readTrackedListing(
    execFileSync(
      "git",
      [
        "ls-files",
        "-s",
        "-z",
        "--",
        "tests",
        "packages",
        "apps",
        ":(glob)**/__mocks__/**",
        ":(glob)**/__mocks__",
      ],
      {
        cwd: root,
        encoding: "utf-8",
        env: gitEnvironment,
        maxBuffer: 64 * 1024 * 1024,
      },
    ),
  );
}

export function trackedTestFiles(root: string) {
  return trackedListing(root).files.filter((file) =>
    existsSync(path.join(root, file)),
  );
}

export function trackedLinks(root: string) {
  return trackedListing(root).links;
}

function workspaceOf(file: string) {
  const parts = file.split("/");

  if (parts[0] === "tests") {
    return "tests";
  }

  if (parts.length >= 2 && (parts[0] === "apps" || parts[0] === "packages")) {
    return `${parts[0]}/${parts[1]}`;
  }

  return parts[0] ?? "root";
}

const rootManifestSchema = z.object({ workspaces: z.array(z.string()) });

const workspaceManifestSchema = z.object({ name: z.string().optional() });

export function workspacePackageNames(root: string): string[] {
  const manifest = rootManifestSchema.safeParse(
    JSON.parse(readFileSync(path.join(root, "package.json"), "utf-8")),
  );

  if (!manifest.success) {
    throw new Error(
      "Expected the root package.json workspaces to be a list of paths",
    );
  }

  const directories = manifest.data.workspaces.flatMap((pattern) => {
    const parent = pattern.endsWith("/*") ? pattern.slice(0, -2) : null;

    if (/[*?[\]{}!]/.test(parent ?? pattern)) {
      throw new Error(`Unsupported workspace pattern ${pattern}`);
    }

    if (parent === null) {
      return [pattern];
    }

    return readdirSync(path.join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`);
  });

  const names = directories
    .map((directory) => path.join(root, directory, "package.json"))
    .filter((file) => existsSync(file))
    .flatMap((file) => {
      const { name } = workspaceManifestSchema.parse(
        JSON.parse(readFileSync(file, "utf-8")),
      );

      return name === undefined ? [] : [name];
    });

  return [...new Set(names)].sort();
}

const corePackages = workspacePackageNames(repo);

function isCorePackage(target: string, packages: readonly string[]) {
  return (
    target.startsWith("@asym/") ||
    packages.some((name) => target === name || target.startsWith(`${name}/`))
  );
}

function withoutQueryOrFragment(specifier: string) {
  if (specifier.startsWith("#")) {
    return specifier;
  }

  const end = specifier.slice(1).search(/[#?]/);

  return end === -1 ? specifier : specifier.slice(0, end + 1);
}

export function classifySpecifier(
  specifier: string | null,
  packages: readonly string[] = corePackages,
): MockCategory {
  if (specifier === null) {
    return "dynamic";
  }

  const bare = withoutQueryOrFragment(specifier);

  const target = bare.startsWith("file:")
    ? bare.replaceAll(/%([\dA-Fa-f]{2})/g, (_escape, hex: string) =>
        String.fromCodePoint(Number.parseInt(hex, 16)),
      )
    : bare;

  const isPath = PATH_SPECIFIER.test(target);
  const slashed = target.replaceAll("\\", "/");

  const segments = (isPath ? path.posix.normalize(slashed) : slashed).split(
    "/",
  );

  if (
    !isPath &&
    segments.some((segment) => segment === "." || segment === "..")
  ) {
    return "core-internal";
  }

  const lastNodeModules = segments.lastIndexOf("node_modules");

  if (lastNodeModules !== -1) {
    return isCorePackage(
      segments.slice(lastNodeModules + 1).join("/"),
      packages,
    )
      ? "core-internal"
      : "external-boundary";
  }

  if (
    isPath ||
    target.startsWith("@/") ||
    target === "@payload-config" ||
    isCorePackage(target, packages)
  ) {
    return "core-internal";
  }

  return "external-boundary";
}

function unwrap(expr: ts.Expression): ts.Expression {
  let current = expr;

  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isExpressionWithTypeArguments(current)
  ) {
    current = current.expression;
  }

  return current;
}

function namespaceBinding(
  node: ts.Node,
): { name: string; specifier: string | null } | undefined {
  if (ts.isNamespaceImport(node)) {
    const { moduleSpecifier } = node.parent.parent;

    return {
      name: node.name.text,
      specifier: ts.isStringLiteral(moduleSpecifier)
        ? moduleSpecifier.text
        : null,
    };
  }

  if (
    !ts.isVariableDeclaration(node) ||
    !ts.isIdentifier(node.name) ||
    !node.initializer
  ) {
    return undefined;
  }

  const init = unwrap(node.initializer);
  const awaited = ts.isAwaitExpression(init) ? unwrap(init.expression) : init;

  if (
    !ts.isAwaitExpression(init) ||
    !ts.isCallExpression(awaited) ||
    awaited.expression.kind !== ts.SyntaxKind.ImportKeyword
  ) {
    return undefined;
  }

  const arg = awaited.arguments[0];
  const unwrappedArg = arg ? unwrap(arg) : null;

  return {
    name: node.name.text,
    specifier:
      unwrappedArg && ts.isStringLiteralLike(unwrappedArg)
        ? unwrappedArg.text
        : null,
  };
}

function bindingChecker(source: ts.SourceFile) {
  const options: ts.CompilerOptions = {
    allowJs: true,
    noLib: true,
    noResolve: true,
    types: [],
  };

  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    getSourceFile: (fileName) =>
      fileName === source.fileName ? source : undefined,
  };

  return ts
    .createProgram({ rootNames: [source.fileName], options, host })
    .getTypeChecker();
}

function sortedRecord(map: Map<string, number>): Record<string, number> {
  return Object.fromEntries(
    [...map.entries()].sort((left, right) => {
      if (right[1] !== left[1]) {
        return right[1] - left[1];
      }

      if (left[0] < right[0]) {
        return -1;
      }

      if (left[0] > right[0]) {
        return 1;
      }

      return 0;
    }),
  );
}

export function collectModuleMocks(
  root: string,
  files: string[],
): MockInventory {
  const entries: MockEntry[] = [];

  for (const file of files) {
    const absolute = path.resolve(root, file);
    const sourceText = readFileSync(absolute, "utf-8");

    if (!MOCK_SOURCE_MARKERS.some((marker) => sourceText.includes(marker))) {
      continue;
    }

    const source = ts.createSourceFile(
      file,
      sourceText,
      ts.ScriptTarget.Latest,
      true,
    );

    const namespaceNames = new Set<string>();

    const collectNamespaceNames = (node: ts.Node) => {
      const binding = namespaceBinding(node);

      if (binding) {
        namespaceNames.add(binding.name);
      }

      ts.forEachChild(node, collectNamespaceNames);
    };

    collectNamespaceNames(source);

    let checker: ts.TypeChecker | undefined;

    const resolveNamespace = (identifier: ts.Identifier) => {
      checker ??= bindingChecker(source);

      return checker
        .getSymbolAtLocation(identifier)
        ?.declarations?.map((declaration) => namespaceBinding(declaration))
        .find((binding) => binding !== undefined);
    };

    const visit = (node: ts.Node) => {
      const invocation =
        ts.isCallExpression(node) || ts.isNewExpression(node)
          ? node
          : undefined;

      const callee = invocation ? unwrap(invocation.expression) : undefined;

      if (invocation && callee && ts.isPropertyAccessExpression(callee)) {
        const args = invocation.arguments ?? [];
        const receiver = unwrap(callee.expression);
        const methodName = callee.name.text;

        if (ts.isIdentifier(receiver) && MOCK_RECEIVERS.has(receiver.text)) {
          if (MOCK_METHODS.has(methodName)) {
            const firstArg = args[0];
            const unwrappedArg = firstArg ? unwrap(firstArg) : null;
            let specifier: string | null = null;

            if (unwrappedArg && ts.isStringLiteralLike(unwrappedArg)) {
              specifier = unwrappedArg.text;
            } else if (
              unwrappedArg &&
              ts.isCallExpression(unwrappedArg) &&
              unwrappedArg.expression.kind === ts.SyntaxKind.ImportKeyword &&
              unwrappedArg.arguments[0]
            ) {
              const nestedArg = unwrap(unwrappedArg.arguments[0]);

              if (ts.isStringLiteralLike(nestedArg)) {
                specifier = nestedArg.text;
              }
            }

            const { line, character } = source.getLineAndCharacterOfPosition(
              node.getStart(source),
            );

            entries.push({
              file,
              line: line + 1,
              column: character + 1,
              workspace: workspaceOf(file),
              kind: "module-mock",
              method: `${receiver.text}.${methodName}`,
              specifier: specifier ?? "<dynamic>",
              category: classifySpecifier(specifier),
            });
          } else if (methodName === SPY_METHOD) {
            const firstArg = args[0];
            const unwrappedArg = firstArg ? unwrap(firstArg) : null;

            const binding =
              unwrappedArg &&
              ts.isIdentifier(unwrappedArg) &&
              namespaceNames.has(unwrappedArg.text)
                ? resolveNamespace(unwrappedArg)
                : undefined;

            if (binding) {
              const { line, character } = source.getLineAndCharacterOfPosition(
                node.getStart(source),
              );

              entries.push({
                file,
                line: line + 1,
                column: character + 1,
                workspace: workspaceOf(file),
                kind: "namespace-spy",
                method: `${receiver.text}.${methodName}`,
                specifier: binding.specifier ?? "<dynamic>",
                category: classifySpecifier(binding.specifier),
              });
            }
          }
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(source);
  }

  entries.sort((left, right) => {
    if (left.file !== right.file) {
      return left.file < right.file ? -1 : 1;
    }

    if (left.line !== right.line) {
      return left.line - right.line;
    }

    if (left.column !== right.column) {
      return left.column - right.column;
    }

    if (left.method !== right.method) {
      return left.method < right.method ? -1 : 1;
    }

    return 0;
  });

  const byCategory: Record<MockCategory, number> = {
    "core-internal": 0,
    "external-boundary": 0,
    dynamic: 0,
  };

  const byWorkspace = new Map<string, number>();
  const byExternalSpecifier = new Map<string, number>();
  let moduleMocks = 0;
  let namespaceSpies = 0;

  for (const entry of entries) {
    byCategory[entry.category] += 1;
    byWorkspace.set(
      entry.workspace,
      (byWorkspace.get(entry.workspace) ?? 0) + 1,
    );

    if (entry.kind === "module-mock") {
      moduleMocks += 1;
    } else {
      namespaceSpies += 1;
    }

    if (entry.category === "external-boundary") {
      byExternalSpecifier.set(
        entry.specifier,
        (byExternalSpecifier.get(entry.specifier) ?? 0) + 1,
      );
    }
  }

  return {
    summary: {
      total: entries.length,
      moduleMocks,
      namespaceSpies,
      byCategory,
      byWorkspace: sortedRecord(byWorkspace),
      byExternalSpecifier: sortedRecord(byExternalSpecifier),
    },
    entries,
  };
}

export function checkModuleMockInventory(
  current: MockInventory,
  recorded: string,
) {
  if (!isDeepStrictEqual(current, JSON.parse(recorded))) {
    throw new Error(
      "Module mock inventory differs from source. Review the diff after running with --write.",
    );
  }
}

export function moduleMockPolicyOffenders(inventory: MockInventory) {
  return inventory.entries.filter(
    (entry) =>
      entry.kind === "namespace-spy" || entry.category !== "external-boundary",
  );
}

const UNPRINTABLE = /[\u007F-\u009F\u2028\u2029]/gu;

function printable(text: string) {
  return JSON.stringify(text)
    .slice(1, -1)
    .replaceAll(
      UNPRINTABLE,
      (character) =>
        `\\u${(character.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
    );
}

export function moduleMockPolicyFailure(offenders: MockEntry[]) {
  return [
    ...offenders.map(
      (entry) =>
        `${printable(entry.file)}:${entry.line}:${entry.column} ${entry.method} ${printable(entry.specifier)} ${entry.category}`,
    ),
    "Design L6 of openspec/changes/archive/2026-12-19-adopt-ultracite-quality-toolchain/design.md lets a test mock only a real external boundary, so repair each mock of a Core-owned module, each mock whose target cannot be read and each namespace spy listed above (section 4.5).",
  ];
}

const NO_FILE_FAILURE =
  "The module mock gate read no file: git lists no tracked JavaScript or TypeScript file on disk under tests/, under each app's and package's tests/ folder or under any __mocks__/ folder, and none in packages/auth/**/*.test.ts, so the policy cannot show that no test mocks a Core module.";

export function moduleMockLinkFailure(links: readonly TrackedLink[]) {
  if (links.length === 0) {
    return [];
  }

  return [
    ...links.map(({ file, kind }) => `${printable(file)} tracked ${kind}`),
    "Vitest could run a test file reached through a tracked link or submodule listed above without the module mock gate reading it, so replace each with the files themselves (design L6, section 4.5).",
  ];
}

if (invokedDirectly(import.meta.url)) {
  const mode = process.argv[2] ?? "--check";

  if (
    !["--check", "--write", "--policy"].includes(mode) ||
    process.argv.length > 3
  ) {
    throw new Error("Expected --check, --write or --policy");
  }

  const files = trackedTestFiles(repo);
  const current = collectModuleMocks(repo, files);
  const target = path.join(repo, record);

  const offenders =
    mode === "--policy" ? moduleMockPolicyOffenders(current) : [];

  const links = mode === "--policy" ? trackedLinks(repo) : [];

  if (mode === "--write") {
    writeFileSync(
      target,
      await formatSource(target, JSON.stringify(current), "trusted"),
    );
  } else if (mode === "--check") {
    checkModuleMockInventory(current, readFileSync(target, "utf-8"));
  }

  const failure = [
    ...(mode === "--policy" && files.length === 0 ? [NO_FILE_FAILURE] : []),
    ...(offenders.length > 0 ? moduleMockPolicyFailure(offenders) : []),
    ...moduleMockLinkFailure(links),
  ];

  if (failure.length > 0) {
    console.error(failure.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(
      `Module mock inventory: ${current.summary.total} entries (${current.summary.moduleMocks} module mocks, ${current.summary.namespaceSpies} namespace spies; core-internal=${current.summary.byCategory["core-internal"]}, external-boundary=${current.summary.byCategory["external-boundary"]}, dynamic=${current.summary.byCategory.dynamic})`,
    );
  }
}
