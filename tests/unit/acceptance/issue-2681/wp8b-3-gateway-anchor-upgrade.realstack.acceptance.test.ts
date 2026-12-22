import { readFileSync } from "node:fs";

import { Client } from "pg";
import { expect, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import { readRow, readText } from "./postgres-result";

const migration = "20261229010000_mail_gateway_anchors.sql";

async function inventory(db: Client) {
  const { rows } = await db.query(`WITH items(item) AS (
    SELECT 'relation '||c.oid::regclass||' '||c.relkind::text FROM pg_class c WHERE c.relnamespace IN ('authz'::regnamespace,'private'::regnamespace,'tenant_guard'::regnamespace,'public'::regnamespace)
    UNION ALL SELECT 'policy '||polrelid::regclass||' '||polname FROM pg_policy
    UNION ALL SELECT 'trigger '||tgrelid::regclass||' '||tgname FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT 'function '||p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace IN ('private'::regnamespace,'public'::regnamespace,'tenant_guard'::regnamespace)
    UNION ALL SELECT 'execute '||p.oid::regprocedure FROM pg_proc p,aclexplode(p.proacl) a WHERE a.grantee='tenant_guard'::regrole
    UNION ALL SELECT 'table '||c.oid::regclass||' '||a.privilege_type FROM pg_class c,aclexplode(c.relacl) a WHERE a.grantee='tenant_guard'::regrole
    UNION ALL SELECT 'column '||c.attrelid::regclass||'.'||c.attname||' '||a.privilege_type FROM pg_attribute c,aclexplode(c.attacl) a WHERE a.grantee='tenant_guard'::regrole
  ) SELECT item FROM items ORDER BY item`);

  return rows.map((r) => readText(readRow(r).item));
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the local database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

test.runIf(ADMIN_URL)(
  "the documented pre-cutover rollback restores the prior worker grants, policies and objects",
  async () => {
    const [header = ""] = readFileSync(
      `supabase/migrations/${migration}`,
      "utf-8",
    ).split(/^BEGIN;$/m);

    const commands = header
      .split("\n")
      .filter((line) => /^-- (?:DROP|REVOKE) /.test(line))
      .map((line) => line.slice(3))
      .join("\n");

    expect(commands).toContain("REVOKE ");
    const replay = await openMailReplay(ADMIN_URL, migration);
    const db = new Client({ connectionString: replay.url });

    try {
      await db.connect();
      const before = await inventory(db);
      expect(before).toContain("column staged_gifts.updated_at UPDATE");
      replay.apply(migration);
      await expect(inventory(db)).resolves.not.toEqual(before);
      await db.query(commands);
      await expect(inventory(db)).resolves.toEqual(before);
    } finally {
      await db.end();
      await replay.close();
    }
  },
  120_000,
);
