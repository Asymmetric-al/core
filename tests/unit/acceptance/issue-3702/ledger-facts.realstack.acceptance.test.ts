import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  endClean,
  inTx,
  role,
  IN_MIGRATE_JOB,
} from "../issue-2681/wp8a-rest2a-harness";
import { restrictionBooks } from "./restrictions-harness";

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

  it("keeps a disputed line with its Fund and tracks revisions to processor costs separately", async () => {
    const { rows } = await db.query(
      `WITH ids AS (SELECT gen_random_uuid() AS line, gen_random_uuid() AS fund, gen_random_uuid() AS account),
       parts AS (
         SELECT *, private.accounting_dispute_parts(
           gen_random_uuid(), gen_random_uuid(),
           jsonb_build_array(jsonb_build_object('posted_gift_line_id', line, 'amount', 375)),
           jsonb_build_array(jsonb_build_object('posted_gift_line_id', line, 'fund_id', fund))
         ) AS dispute FROM ids
       )
       SELECT dispute #>> '{0,fund_id}' = fund::text AS original_fund,
              dispute #>> '{0,amount}' = '375' AS cents,
              dispute #>> '{0,account_role}' = 'processor_dispute_receivable' AS receivable,
              private.accounting_cost_fact_id(account, 'fee', 1)
              <> private.accounting_cost_fact_id(account, 'fee', 2) AS distinct_costs
         FROM parts`,
    );

    expect(rows).toEqual([
      {
        original_fund: true,
        cents: true,
        receivable: true,
        distinct_costs: true,
      },
    ]);
  });

  it("uses the balance for a payout with no attribution and does not guess from missing evidence", async () => {
    const { rows } = await db.query(
      `SELECT private.accounting_payout_goes_by_balance(account, 'po_test', 'not_attributable', 1) AS unattributed,
              NOT private.accounting_payout_goes_by_balance(account, 'po_test', 'exact', 1) AS exact,
              NOT private.accounting_payout_goes_by_balance(account, 'po_test', 'differs', 1) AS unmatched
         FROM (SELECT gen_random_uuid() AS account) a`,
    );

    expect(rows).toEqual([
      { unattributed: true, exact: true, unmatched: true },
    ]);
  });

  it("normalizes journal names without conflating distinct journals", async () => {
    const { rows } = await db.query(
      `SELECT private.accounting_journal_key(E'  Ａpril\\t  Gifts ') = 'april gifts' AS normalized,
              private.accounting_journal_key('April gifts') <> private.accounting_journal_key('April grant') AS distinct_names`,
    );

    expect(rows).toEqual([{ normalized: true, distinct_names: true }]);
  });

  it("separates excess dispute steps from movements and can look up the source", async () => {
    const { rows } = await db.query(
      `SELECT private.accounting_money_movement_id(account, 'txn_test')
              <> private.accounting_money_excess_id(account, 1) AS separate_sources,
              private.accounting_money_excess_id(account, 1)
              <> private.accounting_money_excess_id(account, 2) AS separate_steps,
              (SELECT indisvalid FROM pg_index
                WHERE indexrelid = 'private.settlement_components_source_idx'::regclass) AS ready
         FROM (SELECT gen_random_uuid() AS account) a`,
    );

    expect(rows).toEqual([
      { separate_sources: true, separate_steps: true, ready: true },
    ]);
  });

  it("rejects a loan whose borrower is the lender before any money moves", () =>
    inTx(db, async () => {
      const { org, general } = await restrictionBooks(db);

      await role(db, null);
      await expect(
        db.query(
          `INSERT INTO private.accounting_fund_loans
            (tenant_id, legal_entity_id, native_preparation, id, lender_id, borrower_id,
             reason, authorized_by, authorized_by_assignment_id, authorized_at, command_id)
           VALUES ($1, $2, 2, gen_random_uuid(), $3, $3, 'Cash for this month',
                   $4, $5, now(), gen_random_uuid())`,
          [
            org.tenant,
            org.entity,
            general,
            org.finance.user,
            org.finance.assignment,
          ],
        ),
      ).rejects.toMatchObject({
        code: "23514",
        constraint: "accounting_fund_loans_pair_check",
      });
    }));
});
