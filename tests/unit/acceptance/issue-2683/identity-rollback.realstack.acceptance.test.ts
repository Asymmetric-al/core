import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { login, value } from "./identity-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  migrationBody,
} from "../issue-2674/harness";
import { inTx } from "../issue-2681/wp8a-rest1-harness";
import { copyOfDatabase } from "../shared/database-copy";

const oldestFirst = [
  "20270357366835_al2683_identity_ledgers.sql",
  "20270357366836_al2683_erase_person.sql",
  "20270357366837_al2683_close_account.sql",
  "20270357366838_al2683_lock_login.sql",
  "20270357366839_al2683_identity_image_keys.sql",
];

const down = (file: string) =>
  migrationBody(`supabase/migrations/rollback_${file}`);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2683 rollback keeps used identity evidence",
  () => {
    let db: Client;
    let drop = async () => {};

    beforeAll(async () => {
      const copy = await copyOfDatabase();
      ({ drop } = copy);
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 90_000);

    afterAll(async () => {
      await db?.end();
      await drop();
    }, 90_000);

    it("can reverse an unused installation and bring the five migrations back", () =>
      inTx(db, async () => {
        for (const file of oldestFirst.toReversed()) {
          await db.query(down(file));
        }

        await expect(
          value(db, "to_regclass('private.identity_obligations')"),
        ).resolves.toBeNull();
        await expect(
          value(
            db,
            "md5(prosrc) FROM pg_proc WHERE oid = 'private.lock_recurring_cohort(uuid,uuid,uuid,boolean)'::regprocedure",
          ),
        ).resolves.toBe("f04c91f471dc0c6ac63062ecc56412f3");

        for (const file of oldestFirst) {
          await db.query(migrationBody(`supabase/migrations/${file}`));
        }

        await expect(
          value(db, "to_regclass('private.identity_obligations') IS NOT NULL"),
        ).resolves.toBe(true);
        await expect(
          value(
            db,
            "has_function_privilege('authenticated','public.erase_person(uuid,uuid,uuid,text)','EXECUTE')",
          ),
        ).resolves.toBe(false);
      }));

    it.each([
      [
        "identity_ledgers",
        "SELECT private.owe_login($1,'ban_login','lock',gen_random_uuid())",
        "A person was erased or an account closed",
      ],
      [
        "close_account",
        "INSERT INTO private.account_closures(user_id,outcome) VALUES ($1,'{}')",
        "An account was closed",
      ],
      [
        "lock_login",
        "INSERT INTO private.login_locks(user_id,operator_id,reason) VALUES ($1,gen_random_uuid(),'Test lock')",
        "A login was locked",
      ],
    ])("refuses to reverse %s with records", (name, insert, message) =>
      inTx(db, async () => {
        const person = await login(db);
        await db.query(insert, [person.id]);

        const guarded = oldestFirst.find((file) =>
          file.endsWith(`_${name}.sql`),
        );

        if (!guarded) {
          throw new Error(`No rollback for ${name}`);
        }

        for (const file of oldestFirst.toReversed()) {
          if (file === guarded) {
            break;
          }

          await db.query(down(file));
        }

        await expect(db.query(down(guarded))).rejects.toThrow(message);
      }),
    );
  },
);
