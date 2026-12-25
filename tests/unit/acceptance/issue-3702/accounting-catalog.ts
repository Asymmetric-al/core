import { randomBytes } from "node:crypto";

import { Client } from "pg";

import { readRows, readText } from "../issue-2681/postgres-result";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { isAccountingName, sqlWordsOf } from "./accounting-names";

const SCHEMAS = "('public','private','tenant_guard','authz','platform')";

const OBJECTS = `
SELECT n.nspname || '.' || c.relname AS label, c.relname AS name
  FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
 WHERE n.nspname IN ${SCHEMAS} AND c.relkind IN ('r','p','v','m','S')
UNION ALL
SELECT n.nspname || '.' || t.typname, t.typname
  FROM pg_catalog.pg_type AS t JOIN pg_catalog.pg_namespace AS n ON n.oid = t.typnamespace
 WHERE n.nspname IN ${SCHEMAS} AND t.typtype IN ('d','e')
UNION ALL
SELECT p.oid::pg_catalog.regprocedure::text, p.proname
  FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
 WHERE n.nspname IN ${SCHEMAS}`;

const DEFINITIONS = `
SELECT 'function ' || p.oid::pg_catalog.regprocedure::text AS label, p.proname AS owner,
       pg_catalog.pg_get_functiondef(p.oid) AS definition
  FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
 WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.prokind IN ('f','p')
UNION ALL
SELECT 'trigger ' || t.tgname || ' on ' || c.oid::pg_catalog.regclass::text, c.relname,
       pg_catalog.pg_get_triggerdef(t.oid)
  FROM pg_catalog.pg_trigger AS t JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
 WHERE NOT t.tgisinternal
UNION ALL
SELECT 'view ' || c.oid::pg_catalog.regclass::text, c.relname, pg_catalog.pg_get_viewdef(c.oid)
  FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('v','m') AND n.nspname NOT IN ('pg_catalog','information_schema')
UNION ALL
SELECT 'policy ' || p.polname || ' on ' || c.oid::pg_catalog.regclass::text, c.relname,
       concat_ws(' ', pg_catalog.pg_get_expr(p.polqual, p.polrelid), pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid))
  FROM pg_catalog.pg_policy AS p JOIN pg_catalog.pg_class AS c ON c.oid = p.polrelid
UNION ALL
SELECT 'constraint ' || k.conname || ' on ' || c.oid::pg_catalog.regclass::text, c.relname,
       pg_catalog.pg_get_constraintdef(k.oid)
  FROM pg_catalog.pg_constraint AS k JOIN pg_catalog.pg_class AS c ON c.oid = k.conrelid
UNION ALL
SELECT 'default of ' || c.oid::pg_catalog.regclass::text || '.' || a.attname, c.relname,
       pg_catalog.pg_get_expr(d.adbin, d.adrelid)
  FROM pg_catalog.pg_attrdef AS d
  JOIN pg_catalog.pg_class AS c ON c.oid = d.adrelid
  JOIN pg_catalog.pg_attribute AS a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
UNION ALL
SELECT 'index ' || i.oid::pg_catalog.regclass::text, c.relname, pg_catalog.pg_get_indexdef(i.oid)
  FROM pg_catalog.pg_index AS x
  JOIN pg_catalog.pg_class AS i ON i.oid = x.indexrelid
  JOIN pg_catalog.pg_class AS c ON c.oid = x.indrelid
 WHERE x.indexprs IS NOT NULL OR x.indpred IS NOT NULL`;

const BOOKS_TABLES = `
WITH RECURSIVE books(id) AS (
  SELECT 'public.accounting_roots'::pg_catalog.regclass::oid
  UNION
  SELECT k.conrelid
    FROM pg_catalog.pg_constraint AS k JOIN books AS b ON b.id = k.confrelid
   WHERE k.contype = 'f'
)
SELECT c.oid::pg_catalog.regclass::text AS label, c.relname AS name
  FROM books AS b JOIN pg_catalog.pg_class AS c ON c.oid = b.id`;

const rowsOf = async (db: Client, sql: string) =>
  readRows((await db.query(sql)).rows);

export const accountingObjects = async (db: Client) =>
  (await rowsOf(db, OBJECTS))
    .map(({ label, name }) => ({
      label: readText(label),
      name: readText(name),
    }))
    .filter(({ name }) => isAccountingName(name));

export const definitionsIn = async (db: Client) =>
  (await rowsOf(db, DEFINITIONS)).map(({ label, owner, definition }) => ({
    label: readText(label),
    owner: readText(owner),
    words: sqlWordsOf(readText(definition)),
  }));

export async function reachingAccounting(db: Client) {
  const names = new Set(
    (await accountingObjects(db)).map(({ name }) => name.toLowerCase()),
  );

  return (await definitionsIn(db))
    .filter(({ owner }) => !isAccountingName(owner))
    .flatMap(({ label, words }) => {
      const named = [...words].filter((word) => names.has(word)).toSorted();

      return named.length > 0 ? [`${label} names ${named.join(", ")}`] : [];
    })
    .toSorted();
}

export const booksTablesWithoutAnAccountingName = async (db: Client) =>
  (await rowsOf(db, BOOKS_TABLES))
    .filter(({ name }) => !isAccountingName(readText(name)))
    .map(({ label }) => readText(label))
    .toSorted();

export async function withCopy(run: (db: Client) => Promise<void>) {
  const copy = await copyOfDatabase();
  const db = new Client({ connectionString: copy.url });

  try {
    await db.connect();
    await run(db);
  } finally {
    await db.end();
    await copy.drop();
  }
}

export const unusedName = () => `planted_${randomBytes(4).toString("hex")}`;

export async function plantTrigger(db: Client, table: string) {
  const name = unusedName();
  await db.query(`
    CREATE FUNCTION private.${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $planted$
    BEGIN
      PERFORM 1 FROM public.accounting_roots LIMIT 1;
      RETURN NULL;
    END;
    $planted$;
    CREATE TRIGGER ${name} AFTER INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION private.${name}();`);

  return name;
}
