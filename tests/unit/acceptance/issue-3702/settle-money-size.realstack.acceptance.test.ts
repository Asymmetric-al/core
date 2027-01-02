import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  INTENTS,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import { settle } from "../issue-1041/accounting-release-harness";
import { dayIn, giftOn, releaseRefunds } from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { disputeTold } from "./dispute-books-harness";
import {
  ARRIVED,
  GIVEN,
  chargeOf,
  disputeMoved,
  payoutBooks,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";
import { released } from "./posted-gifts-harness";
import { behindTheGuards } from "./restore-check-harness";
import {
  ENDED,
  aboveTheGift,
  asCost,
  costAccount,
  moneyOf,
  onlyMoney,
  previewedMoney,
  sendMoney,
  settlingMoney,
} from "./settle-money-harness";

const DONATIONS = "public.donations";

const GIFTS = "public.posted_gifts";

const GIFT_LINES = "public.posted_gift_lines";

const CHANGES = "public.posted_gift_entries";

const DISPUTES = "public.gift_disputes";

const STEPS = "private.gift_dispute_steps";

const COMPONENTS = "private.settlement_components";

const ENTRIES = "private.accounting_entries";

const LINES = "private.accounting_entry_lines";

const TABLES = [
  DONATIONS,
  GIFTS,
  GIFT_LINES,
  CHANGES,
  DISPUTES,
  STEPS,
  COMPONENTS,
  INTENTS,
  ENTRIES,
  LINES,
];

const DISPUTED = 20_000;

const NEVER_POSTED = 5000;

const CAME_AND_WENT = 5000;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "#3702 books in Asym: unexplained money in an organization with twenty thousand disputes",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function lostGift({ org, water }: PayoutBooks) {
      const gift = await giftOn(db, org, GIVEN, [
        { amount: 10_000, fund: water },
      ]);

      await released(db, org, {}, month(-1));

      const dispute = await disputeTold(db, org, gift, {
        status: "needs_response",
        cents: 10_000,
        on: ARRIVED,
      });

      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 10_000,
        on: ENDED,
        id: dispute,
      });

      await releaseRefunds(db, org);

      return { gift, dispute };
    }

    async function manyLike({
      gift,
      dispute,
    }: Awaited<ReturnType<typeof lostGift>>) {
      const named = (what: string) => `md5('${what}' || n)::uuid`;

      const like = (field: string) => `md5(${field}::text || n)::uuid`;

      const copies = (
        table: string,
        which: string,
        fields: string,
        count = DISPUTED,
      ) => `
        INSERT INTO ${table}
        SELECT made.*
          FROM ${table} AS t
         CROSS JOIN generate_series(1, ${count}) AS n
         CROSS JOIN LATERAL jsonb_populate_record(t, jsonb_build_object(${fields})) AS made
         WHERE ${which}`;

      const itsIntents = `SELECT i.id FROM ${INTENTS} AS i
        JOIN ${DISPUTES} AS d ON d.id = i.gift_dispute_id WHERE d.dispute_id = '${dispute}'`;

      const itsEntries = `SELECT e.id FROM ${ENTRIES} AS e WHERE e.posting_intent_id IN (${itsIntents})`;

      const charge = `t.type = 'charge' AND t.payment_intent_id = '${gift.stage.pi}'`;

      await behindTheGuards(
        db,
        TABLES,
        [
          `ALTER TABLE ${DISPUTES} ALTER COLUMN reserved_cents DROP EXPRESSION`,
          copies(
            LINES,
            `t.entry_id IN (${itsEntries})`,
            `'entry_id', ${like("t.entry_id")}`,
          ),
          copies(
            ENTRIES,
            `t.id IN (${itsEntries})`,
            `'id', ${like("t.id")}, 'posting_intent_id', ${like("t.posting_intent_id")},
             'command_id', ${like("t.command_id")}`,
          ),
          copies(
            INTENTS,
            `t.id IN (${itsIntents})`,
            `'id', ${like("t.id")}, 'command_id', ${like("t.command_id")},
             'posted_gift_id', ${named("gift")}, 'gift_dispute_id', ${named("dispute")},
             'source_fact_id', private.accounting_dispute_fact_id(
               ${named("dispute")}, t.source_revision::int)`,
          ),
          copies(
            DONATIONS,
            `t.id = '${gift.stage.donation}'`,
            `'id', ${named("open")}, 'stripe_payment_intent_id', 'pi_open' || n,
             'stripe_charge_id', 'ch_open' || n`,
            NEVER_POSTED,
          ),
          copies(
            DONATIONS,
            `t.id = '${gift.stage.donation}'`,
            `'id', ${named("gone")}, 'stripe_payment_intent_id', 'pi_gone' || n,
             'stripe_charge_id', 'ch_gone' || n, 'status', 'failed'`,
            CAME_AND_WENT,
          ),
          copies(
            DONATIONS,
            `t.id = '${gift.stage.donation}'`,
            `'id', ${named("donation")}, 'stripe_payment_intent_id', 'pi_size' || n,
             'stripe_charge_id', 'ch_size' || n`,
          ),
          copies(
            GIFTS,
            `t.id = '${gift.gift}'`,
            `'id', ${named("gift")}, 'donation_id', ${named("donation")},
             'staged_gift_id', ${named("staged")}, 'source_occurrence_key', 'size' || n`,
          ),
          copies(
            GIFT_LINES,
            `t.posted_gift_id = '${gift.gift}'`,
            `'id', ${named("line")}, 'posted_gift_id', ${named("gift")}`,
          ),
          copies(
            CHANGES,
            `t.posted_gift_id = '${gift.gift}'`,
            `'id', ${named("change")}, 'posted_gift_id', ${named("gift")},
             'posted_gift_line_id', ${named("line")},
             'source_key', 'dp_size' || n || '/' || ${named("line")}`,
          ),
          copies(
            STEPS,
            `t.gift_dispute_id = (SELECT d.id FROM ${DISPUTES} AS d WHERE d.dispute_id = '${dispute}')`,
            `'gift_dispute_id', ${named("dispute")},
             'line_shares', jsonb_build_object(${named("line")}, 10000)`,
          ),
          copies(
            DISPUTES,
            `t.dispute_id = '${dispute}'`,
            `'id', ${named("dispute")}, 'donation_id', ${named("donation")},
             'dispute_id', 'dp_size' || n`,
          ),
          copies(
            COMPONENTS,
            charge,
            `'component_id', 'txn_open' || n, 'source_id', 'ch_open' || n,
             'payment_intent_id', 'pi_open' || n, 'provider_created_at', '${dayIn(-9, 5)}T12:00:00Z'`,
            NEVER_POSTED,
          ),
          copies(
            COMPONENTS,
            charge,
            `'component_id', 'txn_back' || n, 'source_id', 're_open' || n,
             'payment_intent_id', 'pi_open' || n, 'type', 'refund', 'reporting_category', 'refund',
             'amount', -t.amount, 'fee', 0, 'net', -t.amount`,
            NEVER_POSTED,
          ),
          copies(
            COMPONENTS,
            charge,
            `'component_id', 'txn_came' || n, 'source_id', 'ch_gone' || n,
             'payment_intent_id', 'pi_gone' || n`,
            CAME_AND_WENT,
          ),
          copies(
            COMPONENTS,
            charge,
            `'component_id', 'txn_went' || n, 'source_id', 're_gone' || n,
             'payment_intent_id', 'pi_gone' || n, 'type', 'refund', 'reporting_category', 'refund',
             'amount', -t.amount, 'fee', 0, 'net', -t.amount`,
            CAME_AND_WENT,
          ),
          copies(
            COMPONENTS,
            `t.source_id = '${dispute}'`,
            `'component_id', 'txn_lost' || n, 'source_id', 'dp_size' || n,
             'payment_intent_id', 'pi_size' || n`,
          ),
          copies(
            COMPONENTS,
            charge,
            `'component_id', 'txn_size' || n, 'source_id', 'ch_size' || n,
             'payment_intent_id', 'pi_size' || n`,
          ),
          ...TABLES.map((table) => `ANALYZE ${table}`),
        ].join(";\n"),
      );
    }

    it(
      "is listed, previewed and settled in the time that a signed-in person gets",
      () =>
        inTx(db, async () => {
          const books = await payoutBooks(db);
          const { org, water } = books;
          const { processor } = await aboveTheGift(db, books);
          const money = await onlyMoney(db, org);
          const model = await lostGift(books);
          await processor.counts(
            chargeOf(model.gift, GIVEN, 10_000, 0, 2),
            disputeMoved(model.gift, model.dispute, ARRIVED, 10_000),
          );

          const asked = asCost(money, await costAccount(db, org), water);
          await settle(db);
          await manyLike(model);
          await db.query("SET LOCAL statement_timeout = '8s'");
          const started = performance.now();

          await expect(moneyOf(db, org)).resolves.toMatchObject({
            outcome: "found",
            decide: { count: 1, amount: -4000 },
            open: { count: 0 },
            settled: { count: 0 },
          });

          const listed = performance.now();
          const preview = await previewedMoney(db, org, asked);
          expect(preview).toMatchObject({ outcome: "found", refusals: [] });
          const previewed = performance.now();

          await expect(
            sendMoney(db, org, settlingMoney(org, asked, preview)),
          ).resolves.toMatchObject({ outcome: "applied" });

          const sent = performance.now();
          await settle(db);
          const settled = performance.now();
          process.stdout.write(
            `${DISPUTED} disputes: list ${Math.round(listed - started)} ms, preview ${Math.round(previewed - listed)} ms, settle ${Math.round(sent - previewed)} ms, commit checks ${Math.round(settled - sent)} ms\n`,
          );
        }),
      300_000,
    );
  },
);
