import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { login, value } from "./identity-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  migrationBody,
} from "../issue-2674/harness";
import { inTx } from "../issue-2681/wp8a-rest1-harness";
import { copyOfDatabase } from "../shared/database-copy";
import {
  FINGERPRINT_SQL,
  buildFingerprint,
  diffFingerprints,
} from "../../../../scripts/release/schema-fingerprint.mjs";

const oldestFirst = [
  "20270357366910_al2683_identity_ledgers.sql",
  "20270357366911_al2683_erase_person.sql",
  "20270357366912_al2683_close_account.sql",
  "20270357366913_al2683_lock_login.sql",
  "20270357366914_al2683_identity_image_keys.sql",
  "20270357366943_al2687_worker_clearance.sql",
  "20270357366944_al2687_sealed_care_read_audit.sql",
  "20270357366945_al2687_care_readers.sql",
  "20270357366946_al2687_country_risk.sql",
  "20270357366947_al2687_country_risk_lowering.sql",
];

const journalNewestFirst = [
  "20270357366953_al2683_journal_identity_replay.sql",
  "20270357366952_al2683_journal_identity_records.sql",
];

const fingerprintRows = z
  .tuple([z.object({ coalesce: z.string() })])
  .transform(([row]) =>
    z
      .array(z.tuple([z.string(), z.string().nullable()]))
      .parse(JSON.parse(row.coalesce)),
  );

async function fingerprint(db: Client) {
  await db.query("SET LOCAL search_path = ''");

  return buildFingerprint(
    fingerprintRows.parse((await db.query(FINGERPRINT_SQL)).rows),
  );
}

const bodyDigest = async (db: Client, signature: string) =>
  await value(db, "md5(prosrc) FROM pg_proc WHERE oid = $1::regprocedure", [
    signature,
  ]);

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

    it("can reverse an unused installation and bring them back unchanged with the journal on top", () =>
      inTx(db, async () => {
        const installed = await fingerprint(db);

        for (const file of [
          ...journalNewestFirst,
          ...oldestFirst.toReversed(),
        ]) {
          await db.query(down(file));
        }

        await expect(
          value(db, "to_regclass('private.identity_obligations')"),
        ).resolves.toBeNull();

        for (const [signature, digest] of [
          [
            "private.lock_recurring_cohort(uuid,uuid,uuid,boolean)",
            "f04c91f471dc0c6ac63062ecc56412f3",
          ],
          ["platform.require_operator()", "f0535ef4b29f676f47f976f9cba47070"],
          [
            "private.lock_platform_operator_row(uuid)",
            "4814072dad3ceb6ad59977acaae69a44",
          ],
          [
            "tenant_guard.begin_eve_operator_command(uuid)",
            "0cf1ff4d3423839bfbdd7f1e7556b5fe",
          ],
          [
            "authz.caller_is_verified_operator()",
            "0cd5af22b8f5b47c551f10993b345908",
          ],
        ] as const) {
          await expect(bodyDigest(db, signature), signature).resolves.toBe(
            digest,
          );
        }

        for (const file of [
          ...oldestFirst,
          ...journalNewestFirst.toReversed(),
        ]) {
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
        expect(
          diffFingerprints(installed, await fingerprint(db)),
        ).toMatchObject({
          equal: true,
          missing: [],
          unexpected: [],
          changed: [],
        });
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

        for (const file of [
          ...journalNewestFirst,
          ...oldestFirst.toReversed(),
        ]) {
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
