import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  endClean,
  IN_MIGRATE_JOB,
} from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-3702: the facts behind the ledger", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  it("distinguishes a returned refund from the original without counting a revision twice", async () => {
    const { rows } = await db.query(
      `SELECT private.accounting_refund_fact_id(gift, 're_test/1', 'refund_reversal')
              = private.accounting_refund_fact_id(gift, 're_test/2', 'refund_reversal') AS same_refund,
              private.accounting_refund_fact_id(gift, 're_test/1', 'refund_reversal')
              <> private.accounting_refund_fact_id(gift, 're_test/1', 'refund_reinstatement') AS different_return
         FROM (SELECT gen_random_uuid() AS gift) g`,
    );

    expect(rows).toEqual([{ same_refund: true, different_return: true }]);
  });

  it("preserves the original Fund through transfers and removes the prefix only on its return", async () => {
    const { rows } = await db.query(
      `WITH funds AS (SELECT gen_random_uuid() AS a, gen_random_uuid() AS b, gen_random_uuid() AS c),
       moves AS (
         SELECT *, private.native_moved_restriction(a, 'no_words_saved', b) AS key FROM funds
       )
       SELECT key = 'fund:' || a::text || ':no_words_saved' AS tagged,
              private.native_moved_restriction(b, key, c) = key AS preserved,
              private.native_moved_restriction(b, key, a) = 'no_words_saved' AS returned,
              private.native_moved_restriction(a, 'opening:4', b) = 'opening:4' AS opening
         FROM moves`,
    );

    expect(rows).toEqual([
      { tagged: true, preserved: true, returned: true, opening: true },
    ]);
  });
});
