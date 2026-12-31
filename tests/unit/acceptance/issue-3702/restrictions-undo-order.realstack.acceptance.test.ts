import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { settle } from "../issue-1041/accounting-release-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, undoing } from "./books-files";
import { sqlOf } from "./posted-gifts-harness";

const RESTRICTIONS = "20270357366801_al3702_restrictions.sql";

const OPENING = "20270357366802_al3702_opening_ends_by_date.sql";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the order in which donor restrictions are undone",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function migrate(files: readonly string[]) {
      for (const file of files) {
        await settle(db);
        await db.query(sqlOf(file));
        await db.query("RESET search_path");
      }
    }

    const definitions = async () =>
      readRows(
        (
          await db.query(
            `SELECT p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS body
               FROM pg_proc AS p
              WHERE p.pronamespace::regnamespace::text IN ('private', 'tenant_guard', 'public')
                AND p.proname ~ 'native_|accounting|restriction'
              ORDER BY 1`,
          )
        ).rows,
      );

    it("refuses to undo them under the opening question about the last day, and goes back and forward in the right order", () =>
      inTx(db, async () => {
        const now = await definitions();
        const since = filesFrom(RESTRICTIONS);
        await migrate(undoing(filesFrom(OPENING)).slice(0, -1));

        await db.query("SAVEPOINT early");
        await expect(
          db.query(sqlOf(`rollback_${RESTRICTIONS}`)),
        ).rejects.toMatchObject({
          code: "55000",
          message: "al3702: roll back 20270357366802 first",
        });
        await db.query("ROLLBACK TO SAVEPOINT early");

        await migrate(undoing([RESTRICTIONS, OPENING]));
        await expect(definitions()).resolves.not.toEqual(now);
        await migrate(since);
        await expect(definitions()).resolves.toEqual(now);
      }));
  },
);
