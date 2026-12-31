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
});
