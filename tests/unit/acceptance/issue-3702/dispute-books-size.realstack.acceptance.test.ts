import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  INTENTS,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  listOf,
  release,
  settle,
} from "../issue-1041/accounting-release-harness";
import {
  booked,
  dayIn,
  refundBooks,
  refundReview,
  releaseRefunds,
  releasingRefunds,
} from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { disputeTold } from "./dispute-books-harness";
import { behindTheGuards } from "./restore-check-harness";

const GIFTS = "public.posted_gifts";

const GIFT_LINES = "public.posted_gift_lines";

const CHANGES = "public.posted_gift_entries";

const DISPUTES = "public.gift_disputes";

const STEPS = "private.gift_dispute_steps";

const TABLES = [GIFTS, GIFT_LINES, CHANGES, DISPUTES, STEPS, INTENTS];

const DISPUTED = 50_000;

const PAGE = 100;

const REVIEW_MS = 2000;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the disputes of an organization with a hundred thousand steps",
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

    async function lostGift(org: Books) {
      const gift = await booked(db, org, dayIn(-3, 10));

      const id = await disputeTold(db, org, gift, {
        status: "needs_response",
        cents: 10_000,
        on: dayIn(-2, 12),
      });

      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 10_000,
        on: dayIn(-2, 20),
        id,
      });

      return { gift: gift.gift, id };
    }

    async function manyLike({ gift, id }: { gift: string; id: string }) {
      const named = (what: string) => `md5('${what}' || n)::uuid`;

      const copies = (table: string, which: string, fields: string) => `
        INSERT INTO ${table}
        SELECT made.*
          FROM ${table} AS t
         CROSS JOIN generate_series(1, ${DISPUTED}) AS n
         CROSS JOIN LATERAL jsonb_populate_record(t, jsonb_build_object(${fields})) AS made
         WHERE ${which}`;

      await behindTheGuards(
        db,
        TABLES,
        [
          `ALTER TABLE ${DISPUTES} ALTER COLUMN reserved_cents DROP EXPRESSION`,
          copies(
            GIFTS,
            `t.id = '${gift}'`,
            `'id', ${named("gift")}, 'donation_id', ${named("donation")},
             'staged_gift_id', ${named("staged")}, 'source_occurrence_key', 'size' || n`,
          ),
          copies(
            GIFT_LINES,
            `t.posted_gift_id = '${gift}'`,
            `'id', ${named("line")}, 'posted_gift_id', ${named("gift")}`,
          ),
          copies(
            CHANGES,
            `t.posted_gift_id = '${gift}'`,
            `'id', ${named("change")}, 'posted_gift_id', ${named("gift")},
             'posted_gift_line_id', ${named("line")},
             'source_key', 'dp_size' || n || '/' || ${named("line")}`,
          ),
          copies(
            DISPUTES,
            `t.dispute_id = '${id}'`,
            `'id', ${named("dispute")}, 'donation_id', ${named("donation")},
             'dispute_id', 'dp_size' || n`,
          ),
          copies(
            STEPS,
            `t.gift_dispute_id = (SELECT d.id FROM ${DISPUTES} AS d WHERE d.dispute_id = '${id}')`,
            `'gift_dispute_id', ${named("dispute")},
             'line_shares', jsonb_build_object(${named("line")}, 10000)`,
          ),
          copies(
            INTENTS,
            `t.posted_gift_id = '${gift}' AND t.gift_dispute_id IS NOT NULL`,
            `'id', md5(t.id::text || n)::uuid, 'command_id', md5(t.id::text || 'c' || n)::uuid,
             'posted_gift_id', ${named("gift")}, 'gift_dispute_id', ${named("dispute")},
             'source_fact_id', private.accounting_dispute_fact_id(
               ${named("dispute")}, t.source_revision::int)`,
          ),
          ...TABLES.map((table) => `ANALYZE ${table}`),
        ].join(";\n"),
      );
    }

    it(
      "reviews and releases a page of them within the time a signed-in person gets",
      () =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const model = await lostGift(org);
          await releaseRefunds(db, org);

          for (let made = 0; made < PAGE / 2; made += 1) {
            await lostGift(org);
          }

          await settle(db);
          await manyLike(model);
          await db.query("SET LOCAL statement_timeout = '8s'");
          const started = performance.now();
          const review = await refundReview(db, org);
          const reviewed = performance.now();
          expect(
            listOf(review.refunds).filter(({ state }) => state === "in"),
          ).toHaveLength(PAGE);
          await expect(
            release(db, org, releasingRefunds(org, review)),
          ).resolves.toMatchObject({ outcome: "applied" });
          const called = performance.now();
          await settle(db);
          const settled = performance.now();
          process.stdout.write(
            `${DISPUTED * 2} steps: review ${Math.round(reviewed - started)} ms, release ${Math.round(called - reviewed)} ms, commit checks ${Math.round(settled - called)} ms\n`,
          );
          expect(reviewed - started).toBeLessThan(REVIEW_MS);
          await expect(refundReview(db, org)).resolves.toMatchObject({
            refunds: [],
          });
        }),
      300_000,
    );

    it("uses the dispute days without reconstructing refund dates for a loss", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        await lostGift(org);
        await settle(db);
        await db.query("SET LOCAL track_functions = 'pl'");

        const review = await refundReview(db, org);
        expect(review.refunds).toMatchObject([
          {
            event: "dispute_opened",
            happened_on: dayIn(-2, 12),
            amount: 10_000,
          },
          { event: "dispute_lost", happened_on: dayIn(-2, 20), amount: 10_000 },
        ]);

        const { rows } = await db.query(
          `SELECT calls FROM pg_catalog.pg_stat_xact_user_functions
            WHERE schemaname = 'private' AND funcname = 'gift_change_happened_at'
              AND calls > 0`,
        );

        expect(rows).toStrictEqual([]);
      }));
  },
);
