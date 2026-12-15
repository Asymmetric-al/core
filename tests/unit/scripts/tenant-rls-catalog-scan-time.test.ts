import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { afterAll, assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  TENANT_RLS_CATALOG_SQL,
  queryTenantRlsCatalog,
  runTenantRlsCatalogGate,
} from "../../../scripts/verify/tenant-rls-catalog.mjs";

const temporary = mkdtempSync(path.join(tmpdir(), "catalog-gate-jit-"));

afterAll(() => rmSync(temporary, { recursive: true, force: true }));

const root = fileURLToPath(new URL("../../..", import.meta.url));
const NAME = "TENANT_RLS_CATALOG_SQL";
const DEFINER = "scripts/verify/tenant-rls-catalog.mjs";

const TEXT_READERS = new Set([
  "tests/unit/acceptance/issue-2253/static.acceptance.test.ts",
  "tests/unit/scripts/tenant-rls-catalog-scan-time.test.ts",
  "tests/unit/scripts/tenant-rls-catalog.test.ts",
]);

const DATABASE_MODULE =
  /^(?:pg|pg-.+|postgres|@supabase\/.+|@neondatabase\/.+|@vercel\/postgres)$|(?:^|\/)psql(?:\.mjs)?$/;

const PSQL_PROGRAM = /(?:^|\/)psql$/;
const BUILDS_THE_STATEMENT = `const CATALOG_STATEMENT = ${NAME}.replace("\\n", "\\nset local jit = off;\\n");`;
const printer = ts.createPrinter({ removeComments: true });

const SOURCE_FILES = [
  "*.ts",
  "*.tsx",
  "*.mts",
  "*.cts",
  "*.js",
  "*.jsx",
  "*.mjs",
  "*.cjs",
];

type Source = { file: string; text: string };

function sourcesNaming(name: string): Source[] {
  return execFileSync(
    "git",
    [
      "grep",
      "-l",
      "-F",
      "-z",
      "--untracked",
      "-e",
      name,
      "--",
      ...SOURCE_FILES,
    ],
    { cwd: root, encoding: "utf-8" },
  )
    .split("\0")
    .filter(Boolean)
    .map((file) => ({
      file,
      text: readFileSync(path.join(root, file), "utf-8"),
    }));
}

function parsed({ file, text }: Source): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function namesTheQuery(node: ts.Node): boolean {
  if (ts.isIdentifier(node)) {
    return node.text === NAME;
  }

  return (
    (ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isRegularExpressionLiteral(node) ||
      ts.isJsxText(node)) &&
    node.text.includes(NAME)
  );
}

function linesNaming(
  source: Source,
  allowed: (node: ts.Node, tree: ts.SourceFile) => boolean = () => false,
): string[] {
  const tree = parsed(source);
  const lines = source.text.split("\n");
  const found = new Set<number>();

  const visit = (node: ts.Node): void => {
    if (namesTheQuery(node) && !allowed(node, tree)) {
      found.add(lineOf(tree, node));
    }

    ts.forEachChild(node, visit);
  };

  visit(tree);

  return [...found]
    .sort((a, b) => a - b)
    .map((line) => `${source.file}:${line} ${lines[line - 1]?.trim()}`);
}

function printedStatement(text: string): string {
  const tree = parsed({ file: "statement.mjs", text });
  const [statement] = tree.statements;

  return statement
    ? printer.printNode(ts.EmitHint.Unspecified, statement, tree)
    : "";
}

function isExport(node: ts.Node): boolean {
  return (
    ts.isExportDeclaration(node) ||
    ts.isExportAssignment(node) ||
    (ts.canHaveModifiers(node) &&
      (ts.getModifiers(node) ?? []).some(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
      ))
  );
}

function allowedInTheDefiner(node: ts.Node, tree: ts.SourceFile): boolean {
  let statement = node;

  while (statement.parent !== undefined && statement.parent !== tree) {
    statement = statement.parent;
  }

  if (
    ts.isVariableStatement(statement) &&
    isExport(statement) &&
    (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
  ) {
    const [declaration, ...more] = statement.declarationList.declarations;

    return more.length === 0 && declaration?.name === node;
  }

  return (
    printer.printNode(ts.EmitHint.Unspecified, statement, tree) ===
    printedStatement(BUILDS_THE_STATEMENT)
  );
}

function isQueryCall(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) {
    return false;
  }

  const callee = node.expression;

  return (
    (ts.isPropertyAccessExpression(callee) && callee.name.text === "query") ||
    (ts.isElementAccessExpression(callee) &&
      ts.isStringLiteralLike(callee.argumentExpression) &&
      callee.argumentExpression.text === "query")
  );
}

function isModuleName(node: ts.StringLiteralLike): boolean {
  const parent = node.parent;

  return (
    ((ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
      parent.moduleSpecifier === node) ||
    ts.isExternalModuleReference(parent) ||
    (ts.isCallExpression(parent) &&
      parent.arguments[0] === node &&
      (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(parent.expression) &&
          parent.expression.text === "require")))
  );
}

function readerSends(reader: Source): string[] {
  const source = parsed(reader);
  const found: string[] = [];

  const visit = (node: ts.Node): void => {
    let what: string | undefined;

    if (isQueryCall(node)) {
      what = "a query call";
    } else if (isExport(node)) {
      what = "an export";
    } else if (
      ts.isStringLiteralLike(node) &&
      ((isModuleName(node) && DATABASE_MODULE.test(node.text)) ||
        PSQL_PROGRAM.test(node.text))
    ) {
      what = `a database client, "${node.text}"`;
    }

    if (what !== undefined) {
      found.push(`${reader.file}:${lineOf(source, node)} ${what}`);
    }

    ts.forEachChild(node, visit);
  };

  visit(source);

  return found;
}

function offencesIn(sources: Source[]): string[] {
  return sources.flatMap((source) => {
    if (TEXT_READERS.has(source.file)) {
      return readerSends(source);
    }

    return source.file === DEFINER
      ? linesNaming(source, allowedInTheDefiner)
      : linesNaming(source);
  });
}

function catalogStatement(): string {
  const [marker, ...query] = TENANT_RLS_CATALOG_SQL.split("\n");

  return [marker, "set local jit = off;", ...query].join("\n");
}

function psqlCalls(): string[][] {
  const calls = path.join(temporary, "calls.jsonl");
  const psql = path.join(temporary, "psql.cjs");
  writeFileSync(
    psql,
    `#!/usr/bin/env node
require("node:fs").appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");
console.log("{}");
`,
  );
  chmodSync(psql, 0o755);
  expect(() =>
    runTenantRlsCatalogGate({
      databaseUrl: "postgresql://postgres:postgres@127.0.0.1:5432/gate",
      psqlBin: psql,
    }),
  ).toThrow(/snapshot has no/);

  return readFileSync(calls, "utf-8")
    .trim()
    .split("\n")
    .map((line) => z.array(z.string()).parse(JSON.parse(line)));
}

describe("AL-2675: the catalog gate's scan time", () => {
  it.skipIf(process.platform === "win32")(
    "plans the unchanged catalog query with JIT off for its own transaction only, the marker still first",
    () => {
      const calls = psqlCalls();
      expect(calls).toHaveLength(1);
      const args = calls[0];
      assert.isDefined(args);
      expect(args.filter((arg) => arg === "-c")).toHaveLength(1);
      const sent = args[args.indexOf("-c") + 1]!;
      const [marker, ...query] = TENANT_RLS_CATALOG_SQL.split("\n");
      expect(marker).toBe("-- tenant-rls-catalog-gate:v1");
      expect(sent).toBe([marker, "set local jit = off;", ...query].join("\n"));
    },
  );

  it("tests both names before it reads the body for the plain name, and both arms end in the same full pattern, in both recursions", () => {
    const plain = "'^[a-z_][a-z0-9_]*$'";
    const body = "(rp.prosrc || coalesce(pg_get_function_sqlbody(rp.oid), ''))";

    const literal = (text: string) =>
      text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const construction = new RegExp(
      `${literal(
        `case when q.proname ~ ${plain} and qn.nspname ~ ${plain} then case when ${body} !~* q.proname then false else `,
      )}(${literal(`${body} ~* (`)}.+?\\)) end else \\1 end`,
      "g",
    );

    const flat = TENANT_RLS_CATALOG_SQL.replaceAll(/\s+/g, " ");
    expect(flat.match(construction) ?? []).toHaveLength(2);
  });

  it("sends the gate's statement through node-postgres and gives back the catalog query's result, not the SET's", async () => {
    const sent: unknown[] = [];
    const setResult = { command: "SET", rows: [] };
    const queryResult = { command: "SELECT", rows: [["{}"]] };

    const client = {
      query: async (config: unknown) => {
        sent.push(config);

        return [setResult, queryResult];
      },
    };

    await expect(
      queryTenantRlsCatalog(client, { rowMode: "array" }),
    ).resolves.toBe(queryResult);
    await expect(queryTenantRlsCatalog(client)).resolves.toBe(queryResult);
    expect(sent).toEqual([
      { text: catalogStatement(), rowMode: "array" },
      { text: catalogStatement() },
    ]);
    const singleResult = { query: async () => queryResult };
    await expect(queryTenantRlsCatalog(singleResult)).rejects.toThrow(
      /two results/,
    );
  });

  it("refuses two results that are not the SET's and then the query's, by their commands", async () => {
    const set = { command: "SET", rows: [] };
    const select = { command: "SELECT", rows: [["{}"]] };
    const insert = { command: "INSERT", rows: [] };

    const answers: { command?: string; rows: unknown[] }[][] = [
      [select, select],
      [set, set],
      [select, set],
      [set, insert],
      [{ rows: [] }, select],
    ];

    const accepted: unknown[] = [];

    for (const answer of answers) {
      await queryTenantRlsCatalog({ query: async () => answer }).then(
        () => accepted.push(answer.map((result) => result.command)),
        (error: unknown) => expect(String(error)).toMatch(/two results/),
      );
    }

    expect(accepted).toEqual([]);
  });

  it("lets no source file in the repository send the catalog query except through that statement, reading only the files that name it", () => {
    const sources = sourcesNaming(NAME);
    expect(sources.map((source) => source.file)).toContain(DEFINER);
    expect(offencesIn(sources)).toEqual([]);
  });

  it("refuses a text reader that sends or shares the query in any shape, since a reader reads the text and sends nothing", () => {
    const reader = "tests/unit/scripts/tenant-rls-catalog.test.ts";
    const module = "../../../scripts/verify/tenant-rls-catalog.mjs";

    const rewrites = [
      `import { ${NAME} as q } from "${module}";\nawait db.query(q);`,
      `export { ${NAME} as catalog } from "${module}";`,
      `await db.query(\`\${${NAME}}\`);`,
      `await db.query(\n  ${NAME},\n);`,
      `await db.query(m.${NAME});`,
      `await db["query"](${NAME});`,
      `import pg from "pg";\nconst sql = ${NAME};`,
      `spawnSync("psql", ["-c", ${NAME}]);`,
    ];

    expect(
      rewrites.filter(
        (text) => offencesIn([{ file: reader, text }]).length === 0,
      ),
    ).toEqual([]);
  });

  it("reads the code after an inline comment, and drops only what is comment", () => {
    const elsewhere = "tests/unit/elsewhere.test.ts";

    const hidden = [
      { file: elsewhere, text: `/* a note */ await db.query(${NAME});` },
      {
        file: elsewhere,
        text: `/* a note */ import { ${NAME} as q } from "x";`,
      },
      {
        file: DEFINER,
        text: `export const ${NAME} = \`-- marker\`;\n/* a note */ await db.query(${NAME});`,
      },
    ];

    expect(
      hidden.filter((source) => offencesIn([source]).length === 0),
    ).toEqual([]);
    expect(
      offencesIn([
        {
          file: elsewhere,
          text: `/**\n * ${NAME} in prose\n */\n// and ${NAME} here\nconst x = 1; /* ${NAME} */`,
        },
      ]),
    ).toEqual([]);
  });

  it("lets the definer name the query only in its declaration and in the one statement that builds the gate's statement, by its whole text", () => {
    const declares = `export const ${NAME} = \`-- tenant-rls-catalog-gate:v1\nselect 1\`;`;
    const builds = `const CATALOG_STATEMENT = ${NAME}.replace(\n  "\\n",\n  "\\nset local jit = off;\\n",\n);`;
    expect(
      offencesIn([{ file: DEFINER, text: `${declares}\n${builds}` }]),
    ).toEqual([]);

    const rewrites = [
      `${declares}\n${builds.replace("off", "on")}`,
      `${declares}\n${builds}\n${NAME}.replace(/[\\s\\S]*/, (sql) => (pool.query(sql), sql));`,
      `${declares}\n${builds}\nexport const bare = await db.query(\n  ${NAME}.replace("\\n", "\\n"),\n);`,
    ];

    expect(
      rewrites.filter(
        (text) => offencesIn([{ file: DEFINER, text }]).length === 0,
      ),
    ).toEqual([]);
  });
});
