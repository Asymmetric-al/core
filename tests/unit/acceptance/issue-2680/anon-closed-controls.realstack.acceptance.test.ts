import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, asRole } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const CURRENCY_COLUMNS =
  "code, exponent, stripe_charge_exponent, stripe_payout_exponent, stripe_charge_multiple, stripe_payout_multiple";

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 4b NA-06 controls: what anon keeps, under the role",
  () => {
    let db: Client;
    let as: ReturnType<typeof asRole>;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
      await db.query("begin");
      as = asRole(db, {});
    });

    afterAll(async () => {
      await db?.query("rollback").catch(() => undefined);
      await db?.end();
    });

    it("anon reads currency_metadata's six columns", async () => {
      const read = await as(
        "anon",
        {},
        `select ${CURRENCY_COLUMNS} from public.currency_metadata where code = 'usd'`,
      );

      expect(read.code, read.message).toBeNull();
      expect(read.rows).toEqual([
        expect.objectContaining({ code: "usd", exponent: 2 }),
      ]);
    });

    it("anon writes none of currency_metadata", async () => {
      for (const sql of [
        "insert into public.currency_metadata (code, exponent, stripe_charge_exponent, stripe_payout_exponent, stripe_charge_multiple, stripe_payout_multiple) values ('zzz', 0, 0, 0, 1, 1)",
        "update public.currency_metadata set exponent = exponent where false",
        "delete from public.currency_metadata where false",
      ]) {
        const write = await as("anon", {}, sql);
        expect(write.code, `${sql}: ${write.message}`).toBe("42501");
      }
    });

    it.each([
      "select * from public.resolve_verified_host('no-such-host.example')",
      "select * from public.resolve_home_host('no-such-host.example')",
      "select * from public.checkout_giving_config('no-such-host.example', '{}'::jsonb, null, null)",
      "select * from public.checkout_giving_config_with_terms('no-such-host.example', '{}'::jsonb, null, null)",
    ])(
      "each anonymous function guest checkout calls still answers anon: %s",
      async (sql) => {
        const call = await as("anon", {}, sql);
        expect(call.code, call.message).toBeNull();
        expect(call.rows).toEqual([]);
      },
    );
  },
);
