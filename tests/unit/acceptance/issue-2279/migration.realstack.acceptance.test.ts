import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const files = readdirSync("supabase/migrations")
  .filter((file) => /^\d{14}_.*\.sql$/.test(file))
  .sort();

function migration(suffix: string) {
  const name = files.find((file) => file.endsWith(suffix));

  if (!name) {
    throw new Error(`Missing migration ${suffix}`);
  }

  return name;
}

const up = migration("_al2279_partner_kinds.sql");
const down = `rollback_${up}`;
const spine = migration("_al570_party_kind.sql");
const joiners = files.find((file) => file.endsWith("_al620_name_joiners.sql"));

describe.skipIf(!ADMIN_URL)("AL-2279 migration on a private database", () => {
  const database = `acc2279_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString: ADMIN_URL });
  let db: Client;
  let url: string;

  function apply(names: string[], bootstrap = false) {
    const { connection, env } = psqlConnection(url);

    const input = names
      .map((name) => {
        const include = `\\i supabase/migrations/${name}\n`;

        return name.endsWith("_foundation_1_schema.sql")
          ? `begin;\n${include}commit;\n`
          : `${include}reset role; discard all;\n`;
      })
      .join("");

    const result = spawnSync(
      process.env.PSQL_BIN || "psql",
      [connection, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"],
      {
        env,
        encoding: "utf-8",
        input:
          (bootstrap ? "\\i scripts/sql/supabase-compat-bootstrap.sql\n" : "") +
          input,
        stdio: ["pipe", "ignore", "pipe"],
        timeout: 150_000,
        maxBuffer: 8_000_000,
      },
    );

    expect(result.status, result.stderr.slice(-1000)).toBe(0);
  }

  async function catalog() {
    const { rows } = await db.query<{
      obj_description: string | null;
      pg_get_functiondef: string;
      proacl: string[] | null;
      proowner: number;
    }>(`
      select pg_get_functiondef(p.oid), p.proowner, p.proacl, obj_description(p.oid, 'pg_proc')
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname in ('private','tenant_guard','public') and p.prokind='f'
       order by p.oid::regprocedure::text collate "C"`);

    return rows;
  }

  async function compareOrders(
    nameMigration: string,
    original: Awaited<ReturnType<typeof catalog>>,
    installed: Awaited<ReturnType<typeof catalog>>,
  ) {
    apply([nameMigration]);
    const combined = await catalog();
    apply([down, `rollback_${nameMigration}`]);
    await expect(catalog()).resolves.toEqual(original);
    apply([nameMigration, up]);
    await expect(catalog()).resolves.toEqual(combined);
    apply([`rollback_${nameMigration}`]);
    await expect(catalog()).resolves.toEqual(installed);
  }

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`create database ${database} template template0`);
    const target = new URL(ADMIN_URL);
    target.pathname = `/${database}`;
    url = target.toString();
    db = new Client({ connectionString: url });
    await db.connect();
    apply(
      files.filter((name) => name < up && name !== joiners),
      true,
    );
  }, 180_000);

  afterAll(async () => {
    await db?.end();
    await admin.query(`drop database if exists ${database} with (force)`);
    await admin.end();
  });

  it("restores the same definitions, grants, owners and comments in either migration order", async () => {
    const original = await catalog();
    apply([up]);
    const installed = await catalog();
    apply([down]);
    await expect(catalog()).resolves.toEqual(original);
    apply([up]);
    await expect(catalog()).resolves.toEqual(installed);

    if (joiners) {
      await compareOrders(joiners, original, installed);
    }

    const dependency = await db.query(`
      select a.attname from pg_depend d join pg_attribute a
        on a.attrelid=d.refobjid and a.attnum=d.refobjsubid
      where d.classid='pg_proc'::regclass and d.refclassid='pg_class'::regclass
        and d.objid='private.crm_match_kind(public.donors)'::regprocedure
        and a.attrelid='public.parties'::regclass and a.attname='party_kind'`);

    expect(dependency.rows).toEqual([{ attname: "party_kind" }]);
    expect(() => apply([`rollback_${spine}`])).toThrow(
      /crm_match_kind.*depends on column party_kind/i,
    );
  }, 90_000);
});
