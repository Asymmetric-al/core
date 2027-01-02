import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { catalogOf } from "../issue-1133/support-assignment-harness";
import { migrationBody } from "../issue-2674/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRows } from "../issue-2681/postgres-result";
import { filesFrom, redoing, undoing } from "../issue-1133/field-files";

const FILES = filesFrom("20270357366787_al1141_command_id_scope.sql");

const OWN = FILES.filter((name) => /_al114[12]_/u.test(name));

const sqlOf = (name: string) => migrationBody(`supabase/migrations/${name}`);

async function stateOf(db: Client) {
  const catalog = await catalogOf(db);

  const { rows } = await db.query(
    `SELECT policyname, permissive, roles::text, cmd, qual, with_check
       FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'crm_command_logs'
      ORDER BY policyname`,
  );

  return { catalog, commandLogPolicies: readRows(rows) };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1141 the migrations", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  it("go back one at a time and forward again, and each step has the exact catalog it had before", async () => {
    await inTx(db, async () => {
      await db.query("SET LOCAL search_path = ''");
      const seen = [await stateOf(db)];

      for (const name of undoing(FILES)) {
        await db.query(sqlOf(name));
        const now = await stateOf(db);
        expect(now, `${name} changes something`).not.toEqual(seen.at(-1));
        seen.push(now);
      }

      for (const name of FILES) {
        seen.pop();

        for (const file of redoing([name])) {
          await db.query(sqlOf(file));
        }

        await expect(stateOf(db), name).resolves.toEqual(seen.at(-1));
      }
    });
  });

  it("keep the shared answer while a later migration still asks for it", async () => {
    await inTx(db, async () => {
      const before = await catalogOf(db);
      await expect(
        attempt(
          db,
          sqlOf("rollback_20270357366787_al1141_command_id_scope.sql"),
        ),
      ).resolves.toMatchObject({ ok: false, code: "55000" });
      await expect(catalogOf(db)).resolves.toEqual(before);
    });
  });

  it.each(OWN)(
    "%s stops when it already ran, and so does its rollback",
    async (name) => {
      await inTx(db, async () => {
        await expect(attempt(db, sqlOf(name))).resolves.toMatchObject({
          ok: false,
        });

        for (const back of undoing(FILES.slice(FILES.indexOf(name)))) {
          await db.query(sqlOf(back));
        }

        await expect(
          attempt(db, sqlOf(`rollback_${name}`)),
        ).resolves.toMatchObject({ ok: false });
      });
    },
  );
});
