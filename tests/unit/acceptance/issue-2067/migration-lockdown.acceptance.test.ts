/**
 * Acceptance tests for GitHub issue #2067 addendum 4 — the migration is locked
 * down (criterion 5, static half) and nothing is exposed or committed that
 * shouldn't be (criterion 4).
 * Addendum 4 (Blake-approved 2026-10-20 10:31 PM PT):
 * {@link https://github.com/Asymmetric-al/core/issues/2067#issuecomment-6308840307}
 *
 * Reads the forward migration(s) under supabase/migrations/ that create the
 * `document_cutover` schema and checks the SQL text. The same properties are
 * proved on a real database (owner, effective privileges, 42501 for anon and
 * authenticated, default privileges, forced RLS) by
 * ./reader-role.integration.acceptance.test.ts.
 *
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";

import { REPO_ROOT } from "./command-harness";
import {
  DOCUMENT_CUTOVER_FUNCTIONS,
  NUMERIC_RESULT_TYPES,
} from "./document-cutover-contract";
import { committedExposedSchemas } from "./fake-supabase";
import { PHASE_18_PROTOTYPE_DOCUMENT_TABLES } from "../../../../packages/api/src/document-cutover";

const MIGRATIONS_DIR = path.join(REPO_ROOT, "supabase", "migrations");

function capture(match: RegExpExecArray, index: number) {
  const value = match[index];
  assert.isDefined(value);

  return value;
}

const READER = "document_cutover_reader";
const REVOKED_ROLES = ["public", "anon", "authenticated", "service_role"];

// Ruling 10 option (b) (Samson, 2026-10-20 11:15 PM PT): the per-schema
// default-privilege revokes stay for the named roles only. A per-schema
// `REVOKE ... FROM PUBLIC` is a no-op in Postgres; PUBLIC is handled by the
// explicit per-function revokes instead.
const DEFAULT_PRIVILEGE_ROLES = ["anon", "authenticated", "service_role"];

const BOOTSTRAP_SQL = path.join(
  REPO_ROOT,
  "scripts",
  "sql",
  "supabase-compat-bootstrap.sql",
);

/** `bigint` / `table (a bigint, b bigint)` -> column types; null if not parseable. */
function resultColumns(
  returnsClause: string,
): { name: string; type: string }[] | null {
  const clause = returnsClause.trim().toLowerCase();

  if (/^setof\b/.test(clause)) {
    return null;
  }

  const table =
    /^table\s*\(([\s\S]*?)\)\s*(language|stable|immutable|volatile|security|set|strict|parallel|cost|leakproof|called|returns|$)/.exec(
      clause,
    );

  if (table) {
    return capture(table, 1)
      .split(",")
      .map((column) => {
        const [name, ...type] = column.trim().replaceAll('"', "").split(/\s+/);

        return { name: name ?? "", type: type.join(" ") };
      });
  }

  const scalar =
    /^([a-z_][a-z0-9_ ]*?)(\s+(language|stable|immutable|volatile|security|set|strict|parallel|cost|leakproof|called|returns)\b|$)/.exec(
      clause,
    );

  return scalar ? [{ name: "", type: capture(scalar, 1).trim() }] : null;
}

function argumentList(args: string): { name: string; type: string }[] {
  if (!args.trim()) {
    return [];
  }

  return args.split(",").map((arg) => {
    const parts = arg
      .trim()
      .toLowerCase()
      .replaceAll('"', "")
      .replace(/\s+default\s+[\s\S]*$/, "")
      .replace(/^in\s+/, "")
      .split(/\s+/);

    const first = parts[0];
    assert.isDefined(first);

    return parts.length > 1
      ? { name: first, type: parts.slice(1).join(" ") }
      : { name: "", type: first };
  });
}

interface MigrationFunction {
  file: string;
  name: string;
  /** Raw argument list between the parentheses. */
  args: string;
  /** Text between `returns` and `as $tag$` (return clause plus options). */
  returnsClause: string;
  attributes: string;
  body: string;
}

function stripComments(sql: string): string {
  return sql.replaceAll(/--[^\n]*/g, " ").replaceAll(/\/\*[\s\S]*?\*\//g, " ");
}

function documentCutoverMigrations(): { file: string; sql: string }[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d{14}_.*\.sql$/.test(name))
    .sort()
    .map((file) => ({
      file,
      sql: readFileSync(path.join(MIGRATIONS_DIR, file), "utf-8"),
    }))
    .filter(({ sql }) =>
      /create\s+schema\s+(if\s+not\s+exists\s+)?"?document_cutover"?/i.test(
        stripComments(sql),
      ),
    );
}

function allSql(): string {
  return documentCutoverMigrations()
    .map(({ sql }) => stripComments(sql))
    .join("\n;\n");
}

const FUNCTION_RE =
  /create\s+(?:or\s+replace\s+)?function\s+"?document_cutover"?\s*\.\s*"?([a-z_][a-z0-9_]*)"?\s*\(([\s\S]*?)\)\s*returns\b([\s\S]*?)\bas\s+(\$[a-z_]*\$)([\s\S]*?)\4([^;]*);/gi;

function migrationFunctions(): MigrationFunction[] {
  const out: MigrationFunction[] = [];

  for (const { file, sql } of documentCutoverMigrations()) {
    for (const match of stripComments(sql).matchAll(FUNCTION_RE)) {
      out.push({
        file,
        name: capture(match, 1).toLowerCase(),
        args: match[2] ?? "",
        returnsClause: match[3] ?? "",
        attributes: `${match[3] ?? ""} ${match[6] ?? ""}`,
        body: match[5] ?? "",
      });
    }
  }

  return out;
}

/** Top-level statements with function bodies removed, lower-cased, whitespace collapsed. */
function statements(): string[] {
  return allSql()
    .replaceAll(/(\$[a-z_]*\$)[\s\S]*?\1/gi, "$$body$$")
    .split(";")
    .map((statement) => statement.replaceAll(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean);
}

function granteeList(statement: string, keyword: "to" | "from"): string[] {
  const match = new RegExp(
    `\\s${keyword}\\s+(.+?)(\\s+(cascade|restrict|granted by .*))?$`,
  ).exec(statement);

  return (match?.[1] ?? "")
    .split(",")
    .map((role) => role.replaceAll('"', "").trim());
}

function functionsCovered(
  statement: string,
  verb: "revoke" | "grant",
): "all" | Set<string> {
  if (
    new RegExp(
      `^${verb}\\s.*\\son\\s+all\\s+(functions|routines)\\s+in\\s+schema\\s+"?document_cutover"?\\s`,
    ).test(statement)
  ) {
    return "all";
  }

  const names = new Set<string>();

  if (
    new RegExp(`^${verb}\\s.*\\son\\s+(function|routine)s?\\s`).test(statement)
  ) {
    for (const match of statement.matchAll(
      /"?document_cutover"?\s*\.\s*"?([a-z_][a-z0-9_]*)"?/g,
    )) {
      names.add(capture(match, 1));
    }
  }

  return names;
}

function requireMigration(): void {
  expect(
    documentCutoverMigrations().map(({ file }) => file),
    "addendum 4 item 1: no forward migration under supabase/migrations/ creates schema document_cutover",
  ).not.toEqual([]);
}

describe("issue #2067 addendum 4 — criterion 4: no schema exposure and no secret in the repo", () => {
  it("criterion 4: supabase/config.toml still exposes exactly public and graphql_public (document_cutover is not exposed)", () => {
    expect(committedExposedSchemas()).toEqual(["public", "graphql_public"]);
  });

  it("criterion 4: the repo contains no password for document_cutover_reader (no ALTER ROLE ... PASSWORD '<literal>', no connection string with an inline password)", () => {
    const files = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: REPO_ROOT, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
    )
      .split("\0")
      .filter(Boolean)
      .filter((file) => !/(^|\/)node_modules\//.test(file));

    const passwordLiteral =
      /document_cutover_reader[^;\n]*\bpassword\s+'(?!<[^'>]*>')[^']+'/i;

    const inlineUriPassword =
      /postgres(?:ql)?:\/\/document_cutover_reader(?:\.[a-z0-9]+)?:(?![<$[{])[^@\s'"`]+@/i;

    const hits: string[] = [];

    for (const file of files) {
      const full = path.join(REPO_ROOT, file);
      let size: number;

      try {
        const stat = statSync(full);

        if (!stat.isFile()) {
          continue;
        }

        size = stat.size;
      } catch {
        continue;
      }

      if (size > 2 * 1024 * 1024) {
        continue;
      }

      const text = readFileSync(full, "utf-8");

      if (!text.includes("document_cutover_reader")) {
        continue;
      }

      text.split("\n").forEach((line, index) => {
        if (passwordLiteral.test(line) || inlineUriPassword.test(line)) {
          hits.push(`${file}:${index + 1}`);
        }
      });
    }

    expect(hits).toEqual([]);
  });
});

describe("issue #2067 addendum 4 — criterion 5: the migration is locked down (static SQL)", () => {
  it("addendum 4 item 1: a forward migration creates schema document_cutover with read functions", () => {
    requireMigration();
    expect(migrationFunctions().length).toBeGreaterThan(0);
  });

  it("addendum 4 item 1: the functions cover the user census (auth.users), the schema version (supabase_migrations.schema_migrations), Storage (storage.objects) and every prototype detector table", () => {
    requireMigration();

    const bodies = migrationFunctions()
      .map(({ body }) => body.toLowerCase())
      .join("\n");

    const relations = [
      "auth.users",
      "supabase_migrations.schema_migrations",
      "storage.objects",
      ...PHASE_18_PROTOTYPE_DOCUMENT_TABLES.map((table) => `public.${table}`),
    ];

    // A table counts as covered when a body names it qualified
    // (`public.pdf_templates`) or, for a whitelisted dynamic census
    // (`format('select ... from public.%I', p_table)`), as a literal.
    const missing = relations.filter((relation) => {
      const [schema, table] = relation.split(".");
      assert.isDefined(schema);
      assert.isDefined(table);

      const qualified = new RegExp(
        `"?${schema}"?\\s*\\.\\s*"?${table}"?\\b`,
      ).test(bodies);

      const literal =
        schema === "public" && new RegExp(`'${table}'`).test(bodies);

      return !qualified && !literal;
    });

    expect(missing).toEqual([]);
  });

  it("criterion 5: every document_cutover function is SECURITY DEFINER", () => {
    requireMigration();

    const bad = migrationFunctions()
      .filter(({ attributes }) => !/security\s+definer/i.test(attributes))
      .map(({ name }) => name);

    expect(bad).toEqual([]);
  });

  it("criterion 5: every document_cutover function sets search_path = ''", () => {
    requireMigration();

    const bad = migrationFunctions()
      .filter(
        ({ attributes }) =>
          !/\bset\s+search_path\s*(=|to)\s*''/i.test(attributes),
      )
      .map(({ name }) => name);

    expect(bad).toEqual([]);
  });

  it("criterion 5: every document_cutover function sets row_security = off", () => {
    requireMigration();

    const bad = migrationFunctions()
      .filter(
        ({ attributes }) =>
          !/\bset\s+row_security\s*(=|to)\s*'?off'?/i.test(attributes),
      )
      .map(({ name }) => name);

    expect(bad).toEqual([]);
  });

  it("criterion 5: no document_cutover function body writes (no DML, DDL, GRANT, COPY, sequence or config writes)", () => {
    requireMigration();

    const write =
      /\b(insert\s+into|update\s+[a-z_".]+\s+set|delete\s+from|truncate|merge\s+into|create\s|alter\s|drop\s|grant\s|revoke\s|copy\s|nextval\s*\(|setval\s*\(|set_config\s*\(|pg_advisory|lo_import|lo_unlink)/i;

    const bad = migrationFunctions()
      .filter(({ body }) => write.test(body))
      .map(({ name }) => name);

    expect(bad).toEqual([]);
  });

  it("criterion 5: no document_cutover function is handed to an owner other than postgres", () => {
    requireMigration();

    const bad = statements().filter(
      (statement) =>
        /^alter\s+(function|routine|schema)\s+"?document_cutover"?/.test(
          statement,
        ) &&
        /\sowner\s+to\s/.test(statement) &&
        !/\sowner\s+to\s+"?postgres"?$/.test(statement),
    );

    expect(bad).toEqual([]);
  });

  it("criterion 5: the schema-version function returns versions only and never the statements column", () => {
    requireMigration();

    const versionFunctions = migrationFunctions().filter(({ body }) =>
      /schema_migrations/i.test(body),
    );

    expect(versionFunctions.length).toBeGreaterThan(0);

    for (const fn of versionFunctions) {
      expect(fn.body, fn.name).not.toMatch(/\bstatements\b/i);
      expect(fn.body, fn.name).not.toMatch(/select\s+(distinct\s+)?\*|\.\*/i);
      expect(fn.attributes, fn.name).not.toMatch(/\bstatements\b/i);
      expect(fn.attributes, fn.name).not.toMatch(
        /returns\s+setof\s+"?supabase_migrations/i,
      );
    }
  });

  it.each(REVOKED_ROLES)(
    "criterion 5 / ruling 10: REVOKE ALL (or USAGE) on schema document_cutover from %s",
    (role) => {
      requireMigration();

      const revoked = statements().some(
        (statement) =>
          /^revoke\s+(all(\s+privileges)?|([a-z]+\s*,\s*)*usage(\s*,\s*[a-z]+)*)\s+on\s+schema\s+"?document_cutover"?\s+from\s/.test(
            statement,
          ) && granteeList(statement, "from").includes(role),
      );

      expect(revoked).toBe(true);
    },
  );

  it.each(REVOKED_ROLES)(
    "criterion 5 / ruling 10: every document_cutover function has an explicit REVOKE EXECUTE (or ALL) ON FUNCTION document_cutover.<name> FROM %s after it is created",
    (role) => {
      requireMigration();
      const all = statements();
      const created = new Map<string, number>();
      all.forEach((statement, index) => {
        const match =
          /^create\s+(or\s+replace\s+)?function\s+"?document_cutover"?\s*\.\s*"?([a-z_][a-z0-9_]*)"?/.exec(
            statement,
          );

        if (match && !created.has(capture(match, 2))) {
          created.set(capture(match, 2), index);
        }
      });
      const covered = new Set<string>();
      all.forEach((statement, index) => {
        if (
          !/^revoke\s+(all(\s+privileges)?|execute)\s+on\s+(function|routine)s?\s/.test(
            statement,
          ) ||
          !granteeList(statement, "from").includes(role)
        ) {
          return;
        }

        // Explicit per-function form only (ruling 10 (b)): `ON ALL FUNCTIONS
        // IN SCHEMA` is not matched by this regex.
        const scope = functionsCovered(statement, "revoke");

        if (scope === "all") {
          return;
        }

        for (const name of scope) {
          if (index > (created.get(name) ?? Infinity)) {
            covered.add(name);
          }
        }
      });
      const names = migrationFunctions().map(({ name }) => name);
      expect(names.length).toBeGreaterThan(0);
      expect(names.filter((name) => !covered.has(name))).toEqual([]);
    },
  );

  it("ruling 10: GRANT EXECUTE on document_cutover functions goes only to document_cutover_reader", () => {
    requireMigration();

    const bad = statements().filter(
      (statement) =>
        /^grant\s/.test(statement) &&
        /\son\s+(all\s+)?(function|routine)s?\s/.test(statement) &&
        /document_cutover(?!_reader)/.test(
          statement.split(/\sto\s/)[0] ?? "",
        ) &&
        granteeList(statement, "to").some((role) => role !== READER),
    );

    expect(bad).toEqual([]);
  });

  it("ruling 10: no GRANT on schema document_cutover (USAGE or otherwise) to any role but document_cutover_reader", () => {
    requireMigration();

    const bad = statements().filter(
      (statement) =>
        /^grant\s[^;]*\son\s+schema\s+[^;]*"?document_cutover"?(\s|,)/.test(
          `${statement} `,
        ) && granteeList(statement, "to").some((role) => role !== READER),
    );

    expect(bad).toEqual([]);
  });

  it("criterion 5: no GRANT on document_cutover objects to PUBLIC, anon, authenticated or service_role", () => {
    requireMigration();

    const bad = statements().filter(
      (statement) =>
        /^grant\s/.test(statement) &&
        /document_cutover(?!_reader)/.test(
          statement.split(/\sto\s/)[0] ?? "",
        ) &&
        granteeList(statement, "to").some((role) =>
          REVOKED_ROLES.includes(role),
        ),
    );

    expect(bad).toEqual([]);
  });

  it("criterion 5: document_cutover_reader is created NOLOGIN, with no password, superuser, bypassrls, createrole or createdb", () => {
    requireMigration();
    // Searched in the full SQL, DO blocks included: roles are cluster-wide,
    // so an idempotent migration creates the role inside a DO block.
    const fullSql = allSql().replaceAll(/\s+/g, " ").toLowerCase();

    const create = new RegExp(
      `create\\s+role\\s+"?${READER}"?(\\s[^;]*)?(?=;|\\s*end\\b)`,
    ).exec(fullSql)?.[0];

    expect(create, "no CREATE ROLE document_cutover_reader").toBeDefined();
    expect(create).toMatch(/\bnologin\b/);
    expect(create).not.toMatch(/(^|\s)login\b/);
    expect(create).not.toMatch(/\bpassword\b/);
    expect(create).not.toMatch(
      /(^|\s)(superuser|bypassrls|createrole|createdb|replication)\b/,
    );

    const alters = [
      ...fullSql.matchAll(
        new RegExp(`alter\\s+(role|user)\\s+"?${READER}"?\\s[^;]*`, "g"),
      ),
    ].map((match) => match[0]);

    for (const alter of alters) {
      expect(alter).not.toMatch(/(^|\s)(login|password|superuser|bypassrls)\b/);
    }
  });

  it("criterion 5: document_cutover_reader holds only USAGE on schema document_cutover and EXECUTE on its functions (no table, sequence, Storage or role grants)", () => {
    requireMigration();

    const toReader = statements().filter(
      (statement) =>
        /^grant\s/.test(statement) &&
        granteeList(statement, "to").includes(READER),
    );

    const allowed = new Set(
      toReader.filter((statement) => {
        const covered = functionsCovered(statement, "grant");

        return (
          /^grant\s+usage\s+on\s+schema\s+"?document_cutover"?\s+to\s/.test(
            statement,
          ) ||
          (/^grant\s+execute\s+on\s/.test(statement) &&
            covered !== undefined &&
            (covered === "all" || covered.size > 0) &&
            !/\son\s+(table|sequence|all\s+tables|all\s+sequences)\b/.test(
              statement,
            ))
        );
      }),
    );

    expect(toReader.filter((statement) => !allowed.has(statement))).toEqual([]);
    expect(
      toReader.some((statement) =>
        /^grant\s+usage\s+on\s+schema/.test(statement),
      ),
    ).toBe(true);
    const names = migrationFunctions().map(({ name }) => name);
    const executable = new Set<string>();

    for (const statement of toReader) {
      if (!/^grant\s+execute\s/.test(statement)) {
        continue;
      }

      const scope = functionsCovered(statement, "grant");

      if (scope === "all") {
        names.forEach((name) => {
          executable.add(name);
        });
      } else {
        scope.forEach((name) => {
          executable.add(name);
        });
      }
    }

    expect(names.filter((name) => !executable.has(name))).toEqual([]);
  });

  it.each(DEFAULT_PRIVILEGE_ROLES)(
    "criterion 5 / ruling 10 (b): ALTER DEFAULT PRIVILEGES in schema document_cutover revokes from %s",
    (role) => {
      requireMigration();

      const hardened = statements().some(
        (statement) =>
          /^alter\s+default\s+privileges\s+(for\s+(role|user)\s+[^ ]+\s+)?in\s+schema\s+"?document_cutover"?\s+revoke\s/.test(
            statement,
          ) && granteeList(statement, "from").includes(role),
      );

      expect(hardened).toBe(true);
    },
  );
});

describe("issue #2067 addendum 4 — rulings 2 and 11: the functions match the pinned contract and return counts only (static SQL)", () => {
  it("ruling 2: the migration defines exactly the contract's document_cutover functions, by name", () => {
    requireMigration();
    expect(
      [...new Set(migrationFunctions().map(({ name }) => name))].sort(),
    ).toEqual(DOCUMENT_CUTOVER_FUNCTIONS.map(({ name }) => name).sort());
  });

  it.each(DOCUMENT_CUTOVER_FUNCTIONS.map((fn) => [fn.name, fn] as const))(
    "ruling 2: document_cutover.%s has the contract's arguments and result columns",
    (_name, contract) => {
      requireMigration();

      const fn = migrationFunctions().find(
        ({ name }) => name === contract.name,
      );

      expect(
        fn,
        `no document_cutover.${contract.name} in the migration`,
      ).toBeDefined();
      expect(argumentList(fn?.args ?? "")).toEqual(
        contract.args.map((arg) => ({ name: arg.name, type: arg.type })),
      );
      const columns = resultColumns(fn?.returnsClause ?? "");
      expect(columns, fn?.returnsClause).not.toBeNull();

      const scalar = contract.columns.length === 1;
      const actual = scalar ? columns?.map(({ type }) => type) : columns;

      const expected = scalar
        ? ["bigint"]
        : contract.columns.map((column) => ({
            name: column.name,
            type: column.type,
          }));

      expect(actual).toEqual(expected);
    },
  );

  it("ruling 11: every document_cutover function returns numeric columns only (no SETOF, record, text, uuid, json or table rows)", () => {
    requireMigration();

    const bad = migrationFunctions()
      .map((fn) => ({ fn, columns: resultColumns(fn.returnsClause) }))
      .filter(
        ({ columns }) =>
          columns === null ||
          columns.length === 0 ||
          columns.some(({ type }) => !NUMERIC_RESULT_TYPES.has(type)),
      )
      .map(
        ({ fn }) =>
          `${fn.name}: returns ${fn.returnsClause.trim().split(/\s+language\b/i)[0]}`,
      );

    expect(bad).toEqual([]);
  });
});

describe("issue #2067 addendum 4 — ruling 9: the reader role is created idempotently and never dropped", () => {
  it("ruling 9: no file under supabase/ (migrations, rollbacks, seeds) drops document_cutover_reader", () => {
    const hits: string[] = [];

    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);

        if (statSync(full).isDirectory()) {
          walk(full);
          continue;
        }

        if (!name.endsWith(".sql")) {
          continue;
        }

        const sql = stripComments(readFileSync(full, "utf-8"));

        if (
          new RegExp(
            `drop\\s+(role|user)\\s+(if\\s+exists\\s+)?[^;]*\\b${READER}\\b`,
            "i",
          ).test(sql) ||
          new RegExp(`drop\\s+owned\\s+by\\s+[^;]*\\b${READER}\\b`, "i").test(
            sql,
          )
        ) {
          hits.push(path.relative(REPO_ROOT, full));
        }
      }
    };

    walk(path.join(REPO_ROOT, "supabase"));
    expect(hits).toEqual([]);
  });

  it("ruling 9: CREATE ROLE document_cutover_reader appears only inside a DO block guarded by NOT EXISTS on pg_roles / pg_authid", () => {
    requireMigration();
    const sql = allSql();

    const creates = [
      ...sql.matchAll(new RegExp(`create\\s+role\\s+"?${READER}"?`, "gi")),
    ];

    expect(creates.length).toBeGreaterThan(0);

    const blocks = [...sql.matchAll(/\bdo\s+(\$[a-z_]*\$)([\s\S]*?)\1/gi)].map(
      (match) => capture(match, 2).replaceAll(/\s+/g, " ").toLowerCase(),
    );

    const guarded = blocks.filter((body) =>
      new RegExp(
        `if\\s+not\\s+exists\\s*\\(\\s*select\\s[^)]*\\bfrom\\s+(pg_catalog\\.)?(pg_roles|pg_authid)\\b[^)]*rolname\\s*=\\s*'${READER}'[^)]*\\)\\s*then\\s+create\\s+role\\s+"?${READER}"?`,
      ).test(body),
    );

    const insideBlocks = blocks.reduce(
      (total, body) =>
        total +
        [...body.matchAll(new RegExp(`create\\s+role\\s+"?${READER}"?`, "g"))]
          .length,
      0,
    );

    expect(insideBlocks, "a CREATE ROLE outside a DO block").toBe(
      creates.length,
    );
    expect(guarded).toHaveLength(insideBlocks);
  });
});

describe("issue #2067 addendum 4 — ruling 7: the CI Integration compat bootstrap provides the Supabase roles and schema", () => {
  const bootstrap = () =>
    stripComments(readFileSync(BOOTSTRAP_SQL, "utf-8")).toLowerCase();

  it.each(["anon", "authenticated", "service_role", "authenticator"])(
    "ruling 7: scripts/sql/supabase-compat-bootstrap.sql creates role %s",
    (role) => {
      expect(bootstrap()).toMatch(
        new RegExp(`create\\s+role\\s+"?${role}"?(\\s|;)`),
      );
    },
  );

  it("ruling 7: scripts/sql/supabase-compat-bootstrap.sql creates schema supabase_migrations with schema_migrations (version)", () => {
    const sql = bootstrap();
    expect(sql).toMatch(
      /create\s+schema\s+(if\s+not\s+exists\s+)?"?supabase_migrations"?/,
    );
    expect(sql).toMatch(
      /create\s+table\s+(if\s+not\s+exists\s+)?"?supabase_migrations"?\s*\.\s*"?schema_migrations"?\s*\([^;]*\bversion\b/,
    );
  });
});
