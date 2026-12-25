import { randomBytes } from "node:crypto";

import type { Client } from "pg";

import { readRows, readText } from "../issue-2681/postgres-result";
import { isAccountingName, sqlWordsOf } from "./accounting-names";

const SCHEMAS = "('public','private','tenant_guard','authz','platform')";

const OBJECTS = `
SELECT n.nspname || '.' || c.relname AS label, c.relname AS name, 'pg_class' AS catalog, c.oid::text AS id
  FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
 WHERE n.nspname IN ${SCHEMAS} AND c.relkind IN ('r','p','v','m','S')
UNION ALL
SELECT n.nspname || '.' || t.typname, t.typname, 'pg_type', t.oid::text
  FROM pg_catalog.pg_type AS t JOIN pg_catalog.pg_namespace AS n ON n.oid = t.typnamespace
 WHERE n.nspname IN ${SCHEMAS} AND t.typtype IN ('d','e')
UNION ALL
SELECT p.oid::pg_catalog.regprocedure::text, p.proname, 'pg_proc', p.oid::text
  FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
 WHERE n.nspname IN ${SCHEMAS}`;

const DEPENDENTS = `
WITH RECURSIVE own(catalog, id) AS (
  SELECT ('pg_catalog.' || g.catalog)::pg_catalog.regclass::oid, g.id
    FROM unnest($1::text[], $2::oid[]) AS g(catalog, id)
  UNION
  SELECT 'pg_catalog.pg_type'::pg_catalog.regclass::oid, t.oid
    FROM own AS o JOIN pg_catalog.pg_type AS t
      ON (o.catalog = 'pg_catalog.pg_class'::pg_catalog.regclass AND t.typrelid = o.id)
      OR (o.catalog = 'pg_catalog.pg_type'::pg_catalog.regclass AND t.typelem = o.id AND t.typcategory = 'A')
)
SELECT DISTINCT pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid) AS label,
       pg_catalog.pg_describe_object(d.refclassid, d.refobjid, 0) AS used,
       coalesce(CASE d.classid
         WHEN 'pg_catalog.pg_class'::pg_catalog.regclass THEN (
           SELECT coalesce(t.relname, c.relname)
             FROM pg_catalog.pg_class AS c
             LEFT JOIN pg_catalog.pg_index AS x ON x.indexrelid = c.oid
             LEFT JOIN pg_catalog.pg_class AS t ON t.oid = x.indrelid
            WHERE c.oid = d.objid)
         WHEN 'pg_catalog.pg_type'::pg_catalog.regclass THEN (
           SELECT coalesce(e.typname, t.typname)
             FROM pg_catalog.pg_type AS t LEFT JOIN pg_catalog.pg_type AS e ON e.oid = t.typelem
            WHERE t.oid = d.objid)
         WHEN 'pg_catalog.pg_proc'::pg_catalog.regclass THEN (
           SELECT p.proname FROM pg_catalog.pg_proc AS p WHERE p.oid = d.objid)
         WHEN 'pg_catalog.pg_constraint'::pg_catalog.regclass THEN (
           SELECT coalesce(c.relname, t.typname)
             FROM pg_catalog.pg_constraint AS k
             LEFT JOIN pg_catalog.pg_class AS c ON c.oid = k.conrelid
             LEFT JOIN pg_catalog.pg_type AS t ON t.oid = k.contypid
            WHERE k.oid = d.objid)
         ELSE (
           SELECT c.relname
             FROM (SELECT t.tgrelid FROM pg_catalog.pg_trigger AS t
                    WHERE d.classid = 'pg_catalog.pg_trigger'::pg_catalog.regclass AND t.oid = d.objid
                   UNION ALL
                   SELECT a.adrelid FROM pg_catalog.pg_attrdef AS a
                    WHERE d.classid = 'pg_catalog.pg_attrdef'::pg_catalog.regclass AND a.oid = d.objid
                   UNION ALL
                   SELECT r.ev_class FROM pg_catalog.pg_rewrite AS r
                    WHERE d.classid = 'pg_catalog.pg_rewrite'::pg_catalog.regclass AND r.oid = d.objid
                   UNION ALL
                   SELECT p.polrelid FROM pg_catalog.pg_policy AS p
                    WHERE d.classid = 'pg_catalog.pg_policy'::pg_catalog.regclass AND p.oid = d.objid) AS part(id)
             JOIN pg_catalog.pg_class AS c ON c.oid = part.id)
       END, '') AS owner
  FROM pg_catalog.pg_depend AS d
  JOIN own AS o ON o.catalog = d.refclassid AND o.id = d.refobjid
 WHERE d.deptype <> 'i'`;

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

const LOCK = /'(accounting_[a-z_]+):(?!\s)/gu;

const rowsOf = async (db: Client, sql: string) =>
  readRows((await db.query(sql)).rows);

export const accountingObjects = async (db: Client) =>
  (await rowsOf(db, OBJECTS))
    .map(({ label, name, catalog, id }) => ({
      label: readText(label),
      name: readText(name),
      catalog: readText(catalog),
      id: readText(id),
    }))
    .filter(({ name }) => isAccountingName(name));

export const definitionsIn = async (db: Client) =>
  (await rowsOf(db, DEFINITIONS)).map(({ label, owner, definition }) => ({
    label: readText(label),
    owner: readText(owner),
    text: readText(definition),
    words: sqlWordsOf(readText(definition)),
  }));

export const accountingLocks = async (db: Client) =>
  new Set(
    (await definitionsIn(db))
      .filter(({ owner }) => isAccountingName(owner))
      .flatMap(({ text }) =>
        [...text.matchAll(LOCK)].map(([, name = ""]) => name),
      ),
  );

export async function dependingOnAccounting(db: Client) {
  const objects = await accountingObjects(db);

  const { rows } = await db.query(DEPENDENTS, [
    objects.map(({ catalog }) => catalog),
    objects.map(({ id }) => id),
  ]);

  return readRows(rows)
    .filter(({ owner }) => !isAccountingName(readText(owner)))
    .map(({ label, used }) => `${readText(label)} uses ${readText(used)}`)
    .toSorted();
}

export async function reachingAccounting(db: Client) {
  const names = new Set([
    ...(await accountingObjects(db)).map(({ name }) => name.toLowerCase()),
    ...(await accountingLocks(db)),
  ]);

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

export const unusedName = () => `planted_${randomBytes(4).toString("hex")}`;

const READING = {
  "by its name": "PERFORM 1 FROM public.accounting_roots LIMIT 1;",
  "by a name built at run time":
    "EXECUTE 'SELECT 1 FROM public.accounting_' || 'roots LIMIT 1';",
} as const;

const RUNNING = {
  "at once": ["TRIGGER", ""],
  "at the end of the transaction": [
    "CONSTRAINT TRIGGER",
    "DEFERRABLE INITIALLY DEFERRED",
  ],
} as const;

export async function plantTrigger(
  db: Client,
  table: string,
  reading: keyof typeof READING = "by its name",
  running: keyof typeof RUNNING = "at once",
) {
  const name = unusedName();
  const [kind, timing] = RUNNING[running];
  await db.query(`
    CREATE FUNCTION private.${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $planted$
    BEGIN
      ${READING[reading]}
      RETURN NULL;
    END;
    $planted$;
    CREATE ${kind} ${name} AFTER INSERT OR UPDATE ON ${table} ${timing} FOR EACH ROW EXECUTE FUNCTION private.${name}();`);

  return name;
}
