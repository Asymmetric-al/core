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
import { filesFrom, undoing } from "../issue-1133/field-files";

const FILES = filesFrom("20270357366787_al1141_command_id_scope.sql");

const sqlOf = (name: string) => migrationBody(`supabase/migrations/${name}`);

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
      const seen = [await catalogOf(db)];

      for (const name of undoing(FILES)) {
        await db.query(sqlOf(name));
        const now = await catalogOf(db);
        expect(now, `${name} changes something`).not.toEqual(seen.at(-1));
        seen.push(now);
      }

      for (const name of FILES) {
        seen.pop();
        await db.query(sqlOf(name));
        await expect(catalogOf(db), name).resolves.toEqual(seen.at(-1));
      }
    });
  });

  it.each(FILES.filter((name) => /_al114[12]_/u.test(name)))(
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
