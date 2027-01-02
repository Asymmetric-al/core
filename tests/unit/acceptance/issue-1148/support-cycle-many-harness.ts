import type { Client } from "pg";

import { effectsKit } from "../issue-1041/accounting-effects-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { approvedExpense } from "../issue-1212/claim-payment-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import {
  behindTheGuards,
  chargeOf,
  dayIn,
  giftOn,
  processorFor,
  refundOf,
  refunded,
} from "./support-cycle-gifts";
import {
  cyclesFor,
  flush,
  startEntity,
  supportAccount,
} from "./support-cycle-harness";

const ASSIGNMENTS = "private.field_support_assignments";

const ACCOUNT = "private.field_accounts";

const FUNDS = "public.funds";

const SOURCES = "private.field_support_sources";

const DONATIONS = "public.donations";

const STAGED = "public.staged_gifts";

const GIVEN = "public.posted_gifts";

const GIVEN_LINES = "public.posted_gift_lines";

const CHANGES = "public.posted_gift_entries";

const REFUNDED = "private.gift_refunds";

const MESSAGES = "public.stripe_connect_events";

const MONEY = "private.settlement_components";

const ITEMS = "private.field_account_occurrences";

const ENTRIES = "private.field_account_entries";

const COVERAGE = "private.field_account_coverage";

const PROVIDER_DAYS = "private.field_account_provider_dates";

const CLAIMS = "private.expense_claims";

const CLAIMED = "private.expense_claim_items";

const APPROVED = "private.approved_expense_snapshots";

const OWED = "private.reimbursement_obligations";

export const PLACES = "private.field_account_ingestion";

export const CLOSED_ITEMS = "private.field_account_close_items";

const CLOSED_LINES = "private.field_account_close_lines";

const SHOWN_AT_ONCE = 51;

const DONATION = `(SELECT g.donation_id FROM ${GIVEN} AS g WHERE g.id = $1)`;

const PAYMENT = `(SELECT d.stripe_payment_intent_id FROM ${DONATIONS} AS d WHERE d.id = ${DONATION})`;

const REFUND = `(SELECT r.refund_id FROM ${REFUNDED} AS r WHERE r.donation_id = ${DONATION})`;

const TOLD_OF = "t.raw_payload #>> '{data,object,id}'";

const like = (field: string) => `md5(t.${field}::text || n)::uuid`;

const named = (field: string) => `t.${field} || 'x' || n`;

const refundEvidence = `
  'first_event_id', ${like("first_event_id")}, 'last_event_id', ${like("last_event_id")},
  'signed_success_event_id', ${like("signed_success_event_id")},
  'total_success_event_id', ${like("total_success_event_id")},
  'earliest_failure_event_id', ${like("earliest_failure_event_id")},
  'success_witness_ids', CASE WHEN t.success_witness_ids IS NOT NULL THEN
    ARRAY(SELECT md5(w.id::text || n)::uuid FROM unnest(t.success_witness_ids) AS w(id)) END`;

const copiedMessage = `jsonb_set(
  CASE WHEN t.raw_payload #>> '{data,object,payment_intent}' IS NULL THEN t.raw_payload
       ELSE jsonb_set(t.raw_payload, '{data,object,payment_intent}',
                      to_jsonb((t.raw_payload #>> '{data,object,payment_intent}') || 'x' || n)) END,
  '{data,object,id}', to_jsonb((${TOLD_OF}) || 'x' || n))`;

const ofGift = `'posted_gift_id', ${like("posted_gift_id")}, 'posted_gift_line_id', ${like("posted_gift_line_id")}`;

const ofItem = `${ofGift}, 'occurrence_id', ${like("occurrence_id")}`;

const copies = (table: string, fields: string, last: number) => `
  INSERT INTO ${table}
  SELECT made.*
    FROM ${table} AS t
   CROSS JOIN generate_series(2, ${last}) AS n
   CROSS JOIN LATERAL jsonb_populate_record(t, jsonb_build_object(${fields})) AS made`;

const paidByCard = (last: number, refunds: number, fund = "t.fund_id") => `
  ${copies(DONATIONS, `'id', ${like("id")}, 'stripe_payment_intent_id', ${named("stripe_payment_intent_id")}`, last)}
   WHERE t.id = ${DONATION};
  ${copies(STAGED, `'id', ${like("id")}, 'donation_id', ${like("donation_id")}`, last)}
   WHERE t.donation_id = ${DONATION};
  ${copies(REFUNDED, `'donation_id', ${like("donation_id")}, 'refund_id', ${named("refund_id")}, ${refundEvidence}`, refunds)}
   WHERE t.donation_id = ${DONATION};
  ${copies(MESSAGES, `'id', ${like("id")}, 'stripe_event_id', ${named("stripe_event_id")}, 'raw_payload', ${copiedMessage}`, last)}
   WHERE ${TOLD_OF} = ${PAYMENT} OR (${TOLD_OF} = ${REFUND} AND n <= ${refunds});
  ${copies(MONEY, `'component_id', ${named("component_id")}, 'source_id', ${named("source_id")}, 'payment_intent_id', ${named("payment_intent_id")}`, last)}
   WHERE t.payment_intent_id = ${PAYMENT} AND (t.type = 'charge' OR n <= ${refunds});
  ${copies(GIVEN, `'id', ${like("id")}, 'donation_id', ${like("donation_id")}, 'staged_gift_id', ${like("staged_gift_id")}, 'source_occurrence_key', 'donation:' || ${like("donation_id")}`, last)}
   WHERE t.id = $1;
  ${copies(GIVEN_LINES, `'id', ${like("id")}, 'posted_gift_id', ${like("posted_gift_id")}, 'fund_id', ${fund}`, last)}
   WHERE t.posted_gift_id = $1;
  ${copies(CHANGES, `'id', ${like("id")}, ${ofGift}, 'source_key', replace(t.source_key, '/', 'x' || n || '/')`, refunds)}
   WHERE t.posted_gift_id = $1`;

const written = async (
  db: Client,
  tables: readonly string[],
  first: string,
  statements: string,
) => {
  await flush(db);
  await flush(db);

  for (const statement of statements.split(";\n")) {
    await behindTheGuards(db, [...tables], statement, [first]);
  }
};

export const owedBy = (count: number) => ({
  [CLAIMS]: count,
  [CLAIMED]: count,
  [APPROVED]: count,
  [OWED]: count,
});

export async function manyReimbursements(
  db: Client,
  org: Parameters<typeof approvedExpense>[1],
  count: number,
) {
  const { claimId } = await approvedExpense(db, org, { amountMinor: 100 });
  await written(
    db,
    Object.keys(owedBy(count)),
    claimId,
    `
    ${copies(CLAIMS, `'id', ${like("id")}, 'command_id', ${like("command_id")}`, count)}
     WHERE t.id = $1;
    ${copies(CLAIMED, `'claim_id', ${like("claim_id")}`, count)}
     WHERE t.claim_id = $1;
    ${copies(APPROVED, `'id', ${like("id")}, 'claim_id', ${like("claim_id")}, 'command_id', ${like("command_id")}`, count)}
     WHERE t.claim_id = $1;
    ${copies(OWED, `'id', ${like("id")}, 'approved_snapshot_id', ${like("approved_snapshot_id")}`, count)}
     WHERE t.approved_snapshot_id = (SELECT a.id FROM ${APPROVED} AS a WHERE a.claim_id = $1)`,
  );
}

export function monthOfCardGifts({
  accounts,
  gifts,
  refunds,
  forNobody,
  refundsForNobody,
}: {
  readonly accounts: number;
  readonly gifts: number;
  readonly refunds: number;
  readonly forNobody: number;
  readonly refundsForNobody: number;
}) {
  const items = gifts + refunds;
  const allGifts = gifts + forNobody;
  const allRefunds = refunds + refundsForNobody;

  const held = {
    [DONATIONS]: allGifts,
    [STAGED]: allGifts,
    [GIVEN]: allGifts,
    [GIVEN_LINES]: allGifts,
    [CHANGES]: allRefunds,
    [REFUNDED]: allRefunds,
    [MESSAGES]: allGifts + allRefunds,
    [MONEY]: allGifts + allRefunds,
    [ITEMS]: items,
    [ENTRIES]: 2 * items,
    [COVERAGE]: items,
    [PROVIDER_DAYS]: refunds,
    [PLACES]: items,
    [CLOSED_ITEMS]: items,
  };

  const opened = {
    [ASSIGNMENTS]: accounts,
    [ACCOUNT]: accounts,
    [SOURCES]: accounts,
    [CLOSED_LINES]: accounts,
  };

  const likeOneOfThem = (field: string) =>
    `CASE n % ${accounts} WHEN 0 THEN t.${field} ELSE md5(t.${field}::text || 1 + n % ${accounts})::uuid END`;

  const toOpen = `
    ${copies(ASSIGNMENTS, `'id', ${like("id")}, 'label', 'Account ' || n, 'command_id', ${like("command_id")}`, accounts)}
     WHERE t.id = $1;
    ${copies(ACCOUNT, `'id', ${like("id")}, 'support_assignment_id', ${like("support_assignment_id")}`, accounts)}
     WHERE t.support_assignment_id = $1;
    INSERT INTO ${FUNDS} (id, tenant_id, legal_entity_id, name, fund_code, currency, fund_kind, restriction_class)
    SELECT ${like("id")}, t.tenant_id, t.legal_entity_id, 'Fund ' || n, 'f' || n, t.currency, t.fund_kind, t.restriction_class
      FROM ${FUNDS} AS t CROSS JOIN generate_series(2, ${accounts}) AS n
     WHERE t.id = (SELECT s.fund_id FROM ${SOURCES} AS s WHERE s.support_assignment_id = $1);
    ${copies(SOURCES, `'id', ${like("id")}, 'fund_id', ${like("fund_id")}, 'support_assignment_id', ${like("support_assignment_id")}, 'command_id', ${like("command_id")}`, accounts)}
     WHERE t.support_assignment_id = $1`;

  const toCount = `
    ${copies(ITEMS, `'id', ${like("id")}, 'posted_gift_id', ${like("posted_gift_id")}`, gifts)}
     WHERE t.posted_gift_id = $1 AND (t.kind = 'gift' OR n <= ${refunds});
    ${copies(ENTRIES, `'id', ${like("id")}, 'field_account_id', ${likeOneOfThem("field_account_id")}, ${ofItem}`, gifts)}
     WHERE t.posted_gift_id = $1 AND (abs(t.amount_minor) = 100 OR n <= ${refunds});
    ${copies(COVERAGE, `'source_id', ${like("source_id")}, ${ofItem}`, gifts)}
     WHERE t.posted_gift_id = $1 AND (t.source_kind = 'line' OR n <= ${refunds});
    ${copies(PROVIDER_DAYS, `'posted_gift_id', ${like("posted_gift_id")}, 'occurrence_id', ${like("occurrence_id")}, 'provider_source', ${named("provider_source")}`, refunds)}
     WHERE t.posted_gift_id = $1`;

  const many = (db: Client, first: string, statements: string) =>
    written(
      db,
      [FUNDS, ...Object.keys(opened), ...Object.keys(held)],
      first,
      statements,
    );

  return {
    held,
    opened,
    readAgainByTheBase: {
      [GIVEN]: refunds,
      [REFUNDED]: refunds,
      [MESSAGES]: 2 * refunds,
      [SOURCES]: 2 * SHOWN_AT_ONCE,
    },
    items,
    balance: gifts * 100 - refunds * 10,
    leftForNobody: forNobody * 50 - refundsForNobody * 5,
    posted: async (db: Client) => {
      const org = await effectsKit(db).books({
        ready: false,
        confirmed: false,
      });

      const from = month(-4);

      const ana = await supportAccount(db, org, "Ana and Bo", {
        openedOn: from,
      });

      await startEntity(db, org, { from });
      const nobody = await addFund(db, org, "For nobody yet");
      const processor = processorFor(db, org);

      const byCard = async (fund: string, amount: number, back: number) => {
        const paidOn = dayIn(-4, 5);
        const refundedOn = dayIn(-4, 9);
        const paid = await giftOn(db, org, paidOn, [{ amount, fund }]);
        const refund = await refunded(db, org, paid, back, refundedOn);
        await processor.counts(
          chargeOf(paid, paidOn, amount, 0),
          refundOf(paid, refund, refundedOn, back),
        );

        return paid.gift;
      };

      const first = await byCard(ana.fund, 100, 10);
      const other = await byCard(nobody, 50, 5);
      await many(db, ana.assignment, toOpen);
      await many(
        db,
        first,
        paidByCard(gifts, refunds, likeOneOfThem("fund_id")),
      );
      await many(db, other, paidByCard(forNobody, refundsForNobody));

      return {
        org,
        ana,
        cycles: cyclesFor(db, org),
        count: () => many(db, first, toCount),
      };
    },
  };
}
