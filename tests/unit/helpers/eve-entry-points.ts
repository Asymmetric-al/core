import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { z } from "zod";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const EXTENSIONS = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];

const PRODUCT_SOURCE = [
  ...EXTENSIONS.flatMap((end) => [
    `:(glob)apps/**/*.${end}`,
    `:(glob)packages/**/*.${end}`,
  ]),
  ...[
    "apps/*/public",
    "apps/*/tests",
    "packages/*/tests",
    "packages/*/dist",
  ].map((folder) => `:(exclude,glob)${folder}/**`),
  ...[
    "**/*.test.*",
    "**/*.spec.*",
    "**/*.d.*",
    "packages/database/types/*.generated.ts",
  ].map((file) => `:(exclude,glob)${file}`),
];

const EVE_PATH = /(?:^|[/._-])eve(?:[/._-]|$)/u;

const PAYLOAD_CONFIG = "@payload-config";
const SPECIFIER = String.raw`["'](?:(?:@asym/|@/|\.{1,2}/|eve/)[^"'\s]+|${PAYLOAD_CONFIG}|\.{1,2})["']`;
const FRAMEWORK = String.raw`(?:from|import|require)\s*\(?\s*["']eve["']`;
const EVE_ROW = String.raw`["'\x60.](?:\w+_)?eve_\w+|["'\x60]\w+_eve["'\x60]`;
const EXPORT_ALL = String.raw`export\s+\*`;
const USE_SERVER = String.raw`["']use server["']`;

const EVERY_EXPORT = "export *";
const DEFAULT_EXPORT = "export default";
const ON_IMPORT = "on import";
const UNNAMED = new Set([EVERY_EXPORT, DEFAULT_EXPORT, ON_IMPORT]);

const matches = (pattern: string) => new RegExp(`^(?:${pattern})$`, "u");
const contains = (pattern: string) => new RegExp(pattern, "u");

const IS_SPECIFIER = matches(SPECIFIER);
const IS_FRAMEWORK = matches(FRAMEWORK);
const IS_EVE_ROW = matches(EVE_ROW);
const IS_EXPORT_ALL = matches(EXPORT_ALL);
const IS_USE_SERVER = matches(USE_SERVER);

const ENTRY =
  /^apps\/[^/]+\/(?:src\/)?(?:app\/(?:.*\/)?(?:route|page|layout|template|default|loading|error|not-found|global-error|global-not-found|forbidden|unauthorized|manifest|robots|sitemap|(?:apple-)?icon\d*|(?:opengraph|twitter)-image\d*)|proxy|middleware|instrumentation(?:-client)?)\.[cm]?[jt]sx?$/u;

const packageJson = z.object({
  name: z.string(),
  exports: z.record(z.string(), z.unknown()).optional(),
});

const exportConditions = z.record(z.string(), z.unknown());

function git(args: readonly string[], pathspecs: readonly string[]) {
  const { status, stdout, stderr } = spawnSync(
    "git",
    [...args, "--", ...pathspecs],
    { cwd: ROOT, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
  );

  if (status !== 0) {
    throw new Error(`git ${args[0]} exited with ${status}: ${stderr}`);
  }

  return stdout;
}

const listed = (pathspecs: readonly string[]) =>
  git(["ls-files", "-z", "-co", "--exclude-standard"], pathspecs)
    .split("\0")
    .filter((file) => file !== "");

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf-8");

function exportTarget(value: unknown): string | null {
  const file = z.string().safeParse(value);

  if (file.success) {
    return file.data;
  }

  const conditions = exportConditions.safeParse(value);

  return conditions.success
    ? exportTarget(
        conditions.data.default ??
          conditions.data.import ??
          Object.values(conditions.data)[0],
      )
    : null;
}

function moduleResolver(files: ReadonlySet<string>) {
  const packages = new Map(
    listed([":(glob)packages/*/package.json"]).map((file) => {
      const { name, exports = {} } = packageJson.parse(JSON.parse(read(file)));

      return [name, { folder: path.dirname(file), exports }] as const;
    }),
  );

  const existing = (candidate: string) => {
    const base = path.normalize(candidate);

    return [
      base,
      ...EXTENSIONS.map((end) => `${base}.${end}`),
      ...EXTENSIONS.map((end) => `${base}/index.${end}`),
      base.replace(/\.js$/u, ".ts"),
      base.replace(/\.js$/u, ".tsx"),
    ].find((file) => files.has(file));
  };

  return (from: string, specifier: string) => {
    if (specifier.startsWith(".")) {
      return existing(path.join(path.dirname(from), specifier));
    }

    const workspace = from.split("/").slice(0, 2).join("/");

    if (specifier === PAYLOAD_CONFIG) {
      return existing(`${workspace}/payload.config`);
    }

    if (specifier.startsWith("@/")) {
      return (
        existing(`${workspace}/${specifier.slice(2)}`) ??
        existing(`${workspace}/src/${specifier.slice(2)}`)
      );
    }

    const [scope, name, ...rest] = specifier.split("/");
    const target = packages.get(`${scope}/${name}`);

    if (!target) {
      return null;
    }

    const subpath = [".", ...rest].join("/");

    for (const [pattern, value] of Object.entries(target.exports)) {
      const [before, after] = pattern.split("*");

      const matched =
        after === undefined
          ? pattern === subpath && ""
          : subpath.startsWith(before ?? "") &&
            subpath.endsWith(after) &&
            subpath.slice(before?.length, subpath.length - after.length);

      const file = exportTarget(value);

      if (matched !== false && file !== null) {
        const resolved = existing(
          `${target.folder}/${file.replaceAll("*", matched)}`,
        );

        if (resolved) {
          return resolved;
        }
      }
    }

    return existing(`${target.folder}/${rest.join("/")}`);
  };
}

const quoted = (text: string) =>
  (text.match(/["'][^"'\s]+["']/gu) ?? []).map((name) => name.slice(1, -1));

const wordsOf = (text: string) => new Set(text.match(/[\w$]+/gu));

const hasModifier = (statement: ts.Statement, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(statement) &&
  (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === kind);

const boundNames = (name: ts.BindingName): string[] =>
  ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) =>
        ts.isBindingElement(element) ? boundNames(element.name) : [],
      );

function declaredNames(statement: ts.Statement) {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap(({ name }) =>
      boundNames(name),
    );
  }

  return (ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isModuleDeclaration(statement)) &&
    statement.name
    ? [statement.name.text]
    : [];
}

function importedNames({ importClause }: ts.ImportDeclaration) {
  if (importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) {
    return [];
  }

  const { name, namedBindings } = importClause ?? {};

  const named =
    namedBindings && ts.isNamedImports(namedBindings)
      ? namedBindings.elements.filter(({ isTypeOnly }) => !isTypeOnly)
      : [namedBindings];

  return [{ name }, ...named].flatMap((binding) => binding?.name?.text ?? []);
}

const exportedAs = (name: string) =>
  name === "default" ? DEFAULT_EXPORT : name;

function passedOn(
  { exportClause, isTypeOnly, moduleSpecifier }: ts.ExportDeclaration,
  opensEve: (specifier: string) => boolean,
  reaching: ReadonlySet<string>,
) {
  const fromEve =
    moduleSpecifier !== undefined &&
    ts.isStringLiteral(moduleSpecifier) &&
    opensEve(moduleSpecifier.text);

  if (isTypeOnly) {
    return [];
  }

  if (!exportClause) {
    return fromEve ? [EVERY_EXPORT] : [];
  }

  if (ts.isNamespaceExport(exportClause)) {
    return fromEve ? [exportedAs(exportClause.name.text)] : [];
  }

  return exportClause.elements
    .filter(
      (element) =>
        !element.isTypeOnly &&
        (fromEve || reaching.has((element.propertyName ?? element.name).text)),
    )
    .map(({ name }) => exportedAs(name.text));
}

function exportsOf(statement: ts.Statement) {
  if (ts.isExpressionStatement(statement)) {
    return [ON_IMPORT];
  }

  if (
    ts.isExportAssignment(statement) ||
    hasModifier(statement, ts.SyntaxKind.DefaultKeyword)
  ) {
    return [DEFAULT_EXPORT];
  }

  return hasModifier(statement, ts.SyntaxKind.ExportKeyword)
    ? declaredNames(statement)
    : [];
}

function eveExports(
  file: string,
  opensEve: (specifier: string) => boolean,
  known: readonly string[],
) {
  const { statements } = ts.createSourceFile(
    file,
    read(file),
    ts.ScriptTarget.Latest,
    true,
  );

  const reaching = new Set([
    ...known,
    ...statements
      .filter(ts.isImportDeclaration)
      .filter(({ moduleSpecifier }) =>
        quoted(moduleSpecifier.getText()).some(opensEve),
      )
      .flatMap(importedNames),
  ]);

  const declared = statements
    .filter(
      (statement) =>
        !ts.isImportDeclaration(statement) &&
        !ts.isExportDeclaration(statement),
    )
    .map((statement) => {
      const body = statement.getText();

      return {
        statement,
        words: wordsOf(body),
        opens: contains(EVE_ROW).test(body) || quoted(body).some(opensEve),
      };
    });

  const reaches = ({ opens, words }: (typeof declared)[number]) =>
    opens || [...words].some((word) => reaching.has(word));

  let size = -1;

  while (size !== reaching.size) {
    size = reaching.size;

    for (const candidate of declared.filter(reaches)) {
      for (const name of declaredNames(candidate.statement)) {
        reaching.add(name);
      }
    }
  }

  return [
    ...new Set([
      ...declared
        .filter(reaches)
        .flatMap(({ statement }) => exportsOf(statement)),
      ...statements
        .filter(ts.isExportDeclaration)
        .flatMap((statement) => passedOn(statement, opensEve, reaching)),
    ]),
  ].sort();
}

const isEve = (file: string) => EVE_PATH.test(file);

function signals() {
  const found = git(
    [
      "grep",
      "-z",
      "-n",
      "-o",
      "-I",
      "--untracked",
      "-P",
      ...[SPECIFIER, FRAMEWORK, EVE_ROW, EXPORT_ALL, USE_SERVER].flatMap(
        (pattern) => ["-e", pattern],
      ),
    ],
    PRODUCT_SOURCE,
  );

  const byFile = new Map<string, string[]>();

  for (const line of found.split("\n")) {
    const [file = "", , match = ""] = line.split("\0");

    if (match !== "") {
      byFile.set(file, [...(byFile.get(file) ?? []), match]);
    }
  }

  return byFile;
}

function filesNaming(names: readonly string[]) {
  if (names.length === 0) {
    return new Set<string>();
  }

  const patterns = names.flatMap((name) => ["-e", name]);

  return new Set(
    git(
      ["grep", "-z", "-l", "-I", "--untracked", "-w", "-F", ...patterns],
      PRODUCT_SOURCE,
    ).split("\0"),
  );
}

export function eveEntryPoints() {
  const files = listed(PRODUCT_SOURCE);
  const resolve = moduleResolver(new Set(files));

  const opensEve = (file: string, specifier: string) =>
    isEve(specifier) || isEve(resolve(file, specifier) ?? "");

  const modules = new Map(
    [...signals()].map(([file, found]) => {
      const specifiers = found
        .filter((match) => IS_SPECIFIER.test(match))
        .map((match) => match.slice(1, -1));

      return [
        file,
        {
          imports: specifiers.flatMap(
            (specifier) => resolve(file, specifier) ?? [],
          ),
          opensEve:
            specifiers.some((specifier) => opensEve(file, specifier)) ||
            found.some(
              (match) => IS_FRAMEWORK.test(match) || IS_EVE_ROW.test(match),
            ),
          passesOn: found.some((match) => IS_EXPORT_ALL.test(match)),
          serverActions: found.some((match) => IS_USE_SERVER.test(match)),
        },
      ] as const;
    }),
  );

  const doors = new Map<string, readonly string[]>(
    [...modules].flatMap(([file, module]) =>
      !isEve(file) && module.opensEve ? [[file, []] as const] : [],
    ),
  );

  const passesUnnamed = (file: string | null | undefined) =>
    (doors.get(file ?? "") ?? []).some((name) => UNNAMED.has(name));

  const namedExports = () =>
    [...doors].flatMap(([file, names]) =>
      ENTRY.test(file) ? [] : names.filter((name) => !UNNAMED.has(name)),
    );

  let size = -1;

  while (size !== [...doors.values()].flat().length) {
    size = [...doors.values()].flat().length;

    for (const file of doors.keys()) {
      doors.set(
        file,
        eveExports(
          file,
          (specifier) =>
            opensEve(file, specifier) ||
            passesUnnamed(resolve(file, specifier)),
          namedExports(),
        ),
      );
    }
  }

  const users = filesNaming(namedExports());

  const usesEve = (file: string) => {
    const { imports = [], passesOn = false } = modules.get(file) ?? {};

    return (
      isEve(file) ||
      (!doors.has(file) &&
        (users.has(file) ||
          imports.some(
            (target) =>
              passesUnnamed(target) ||
              (passesOn && (doors.get(target) ?? []).length > 0),
          )))
    );
  };

  const reachesEve = (entry: string) => {
    if (doors.has(entry)) {
      return true;
    }

    const seen = new Set([entry]);

    for (const file of seen) {
      if (usesEve(file)) {
        return true;
      }

      for (const target of modules.get(file)?.imports ?? []) {
        if (!(doors.has(file) && isEve(target))) {
          seen.add(target);
        }
      }
    }

    return false;
  };

  const entries = files.filter(
    (file) => ENTRY.test(file) || modules.get(file)?.serverActions === true,
  );

  return {
    scanned: entries,
    doors: Object.fromEntries(doors),
    entries: entries.filter(reachesEve).sort(),
  };
}
