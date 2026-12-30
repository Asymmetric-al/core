import type { Client } from "pg";

import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { role, staff } from "../issue-2681/wp8a-rest2a-harness";
import { accountingObjects, plantTrigger } from "./accounting-catalog";
import { entryBooks } from "./accounting-entries-harness";
import { setTaxTimeZone, startSetup } from "./native-books-harness";

export interface Entity {
  tenant: string;
  entity: string;
}

export type Ready = (entity: Entity) => Promise<void>;

export type Plant = (db: Client) => Promise<void>;

export interface Journey {
  title: string;
  plant: Plant;
  refusal?: RegExp;
  expected: object;
  run: (db: Client, ready: Ready) => Promise<object>;
}

type PlantedTrigger =
  Parameters<typeof plantTrigger> extends [Client, ...infer Rest]
    ? Rest
    : never;

const ROLES = "PUBLIC, anon, authenticated, service_role, tenant_guard";

const takingAway = (kind: string, name: string, id: string) =>
  `pg_catalog.format('REVOKE ALL ON ${kind} %s FROM ${ROLES}; ALTER ${kind} %s RENAME TO %I', ${name}, ${name}, 'gone_' || ${id})`;

const TAKING_AWAY = `
SELECT ${takingAway("FUNCTION", "p.oid::pg_catalog.regprocedure", "p.oid")} AS change
  FROM pg_catalog.pg_proc AS p
 WHERE p.oid::pg_catalog.regprocedure::text = ANY($1::text[])
UNION ALL
SELECT pg_catalog.format(
         'ALTER TABLE %s RENAME TO %I; REVOKE ALL ON TABLE %I.%I FROM ${ROLES}',
         c.oid::pg_catalog.regclass, 'gone_' || c.oid, n.nspname, 'gone_' || c.oid)
  FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r','p','v','m') AND n.nspname || '.' || c.relname = ANY($1::text[])
UNION ALL
SELECT ${takingAway("SEQUENCE", "c.oid::pg_catalog.regclass", "c.oid")}
  FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
 WHERE c.relkind = 'S' AND n.nspname || '.' || c.relname = ANY($1::text[])
UNION ALL
SELECT ${takingAway("TYPE", "t.oid::pg_catalog.regtype", "t.oid")}
  FROM pg_catalog.pg_type AS t JOIN pg_catalog.pg_namespace AS n ON n.oid = t.typnamespace
 WHERE t.typtype IN ('d','e') AND n.nspname || '.' || t.typname = ANY($1::text[])`;

const CATALOG = `
SELECT c.oid::pg_catalog.regclass::text || ' ' || coalesce(c.relacl::text, '') AS line
  FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
 WHERE n.nspname IN ('public','private','tenant_guard') AND c.relkind IN ('r','p','v')
UNION ALL
SELECT p.oid::pg_catalog.regprocedure::text || ' ' || coalesce(p.proacl::text, '') || pg_catalog.md5(p.prosrc)
  FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
 WHERE n.nspname IN ('public','private','tenant_guard')
UNION ALL
SELECT 'trigger ' || t.tgname || ' on ' || t.tgrelid::pg_catalog.regclass::text
  FROM pg_catalog.pg_trigger AS t WHERE NOT t.tgisinternal
ORDER BY 1`;

export const catalogOf = async (db: Client) =>
  readRows((await db.query(CATALOG)).rows).map(({ line }) => readText(line));

export async function takeAccountingAway(db: Client) {
  await role(db, null);
  const objects = (await accountingObjects(db)).map(({ label }) => label);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  const { rows } = await db.query(TAKING_AWAY, [objects]);
  const changes = readRows(rows).map(({ change }) => readText(change));
  await db.query(changes.join(";\n"));
  await db.query("SET CONSTRAINTS ALL DEFERRED");
  const left = (await accountingObjects(db)).map(({ label }) => label);

  if (objects.length === 0 || left.length > 0) {
    throw new Error(`Expected accounting to be gone, found ${left.join(", ")}`);
  }
}

export async function endOfTransaction(db: Client) {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
}

export async function openBooks(db: Client, { tenant, entity }: Entity) {
  const finance = await staff(db, { tenant }, "finance");
  await grantAllEntities(db, finance);
  await startSetup(db, tenant, entity, finance);
  await setTaxTimeZone(db, entity, "UTC");

  return await entryBooks(db, { tenant, entity, finance });
}

export async function rolledBack<Answer>(
  db: Client,
  run: () => Promise<Answer>,
) {
  await db.query("BEGIN");

  try {
    return await run();
  } finally {
    await db.query("ROLLBACK");
  }
}

export const emptyAnswers = (answers: string) =>
  [...answers.matchAll(/^ "(\w+)": (?:\[\]|\{\}|null|""),?$/gmu)].map(
    ([, name]) => name,
  );

const CHANGING: readonly (readonly [RegExp, string])[] = [
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, "<id>"],
  [
    /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)?/gu,
    "<time>",
  ],
  [/\b[0-9a-f]{64}\b/gu, "<digest>"],
  [/\b(?:pi|re|dp|in|sub)_[0-9a-f]{20,}/gu, "<provider id>"],
  [/\bGiver[0-9a-f]{8}\b/gu, "Giver"],
];

export function comparable(answers: string) {
  let text = answers;

  for (const [pattern, word] of CHANGING) {
    text = text.replaceAll(pattern, word);
  }

  return text;
}

export const onWriteOf =
  (...trigger: PlantedTrigger): Plant =>
  async (db) => {
    await plantTrigger(db, ...trigger);
  };

const FIRST_STEP = {
  plpgsql: [
    /\nBEGIN\n/u,
    "\nBEGIN\n  PERFORM 1 FROM public.accounting_roots;\n",
  ],
  sql: [/\$function\$/u, "$function$SELECT 1 FROM public.accounting_roots;\n"],
} as const;

export const inReader =
  (signature: string, language: keyof typeof FIRST_STEP = "plpgsql"): Plant =>
  async (db) => {
    const { source } = readRow(
      (
        await db.query(
          "SELECT pg_catalog.pg_get_functiondef($1::pg_catalog.regprocedure) AS source",
          [signature],
        )
      ).rows[0],
    );

    const [first, step] = FIRST_STEP[language];
    const before = readText(source);
    const planted = before.replace(first, () => step);

    if (planted === before) {
      throw new Error(`Expected ${signature} to take the planted step`);
    }

    await db.query(planted);
  };
