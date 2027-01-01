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
  dayIn,
  giftOn,
  noonOf,
  refundBooks,
  refundReview,
  releasingRefunds,
} from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, LINES as ENTRY_LINES } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { addFund } from "./chart-of-accounts-harness";
import { RECEIVABLE } from "./dispute-books-harness";
import {
  STEPS_IN_TURN,
  madeDisputes,
  madeLateTakes,
  numbersFrom,
} from "./dispute-histories";
import type { DisputeHistory } from "./dispute-histories";
import { givingKit } from "./openings-harness";
import { CONDITIONAL, given, released } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";

const GIVEN = dayIn(-3, 10);

const HISTORIES = 36;

const LATE_TAKES = 8;

const isStep = ({ dispute }: { dispute?: unknown }) => Boolean(dispute);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the books agree with Giving after any run of refunds and disputes",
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

    async function toldAll(
      org: Books,
      { stage }: Gift,
      told: DisputeHistory["told"],
    ) {
      const names = new Map<number, string>();
      const kit = givingKit(db);

      for (const { of, name, status, cents, monthsBack, day } of told) {
        const at = noonOf(dayIn(-monthsBack, day));

        const { id } = await kit[of](org, stage, {
          status,
          cents,
          at,
          created: at,
          id: names.get(name),
        });

        names.set(name, id);
      }
    }

    const changedGifts = async (org: Books) => {
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
        org.tenant,
      ]);

      const { rows } = await db.query(
        `SELECT private.accounting_posted_gifts_changed($1, $2, p.preparation, $3)::int AS n
           FROM private.accounting_native_preparations AS p
          WHERE p.tenant_id = $1 AND p.legal_entity_id = $2
          ORDER BY p.preparation DESC LIMIT 1`,
        [org.tenant, org.entity, month(1)],
      );

      return readRow(rows[0]).n;
    };

    async function releasedAll(org: Books, seed: number) {
      const pick = numbersFrom(seed);
      let made = 0;

      for (;;) {
        const first = await refundReview(db, org);
        const months = listOf(first.months);

        const listed = listOf(first.refunds).filter(
          ({ state }) => state !== "excluded",
        );

        const changed = await changedGifts(org);

        expect({
          stepsNobodyIsToldOf: changed === 0 ? listed.filter(isStep) : [],
          sentToAnEmptyList: changed !== 0 && listed.length === 0,
        }).toStrictEqual({ stepsNobodyIsToldOf: [], sentToAnEmptyList: false });

        const asked = months[pick(Math.max(months.length, 1))];

        if (!asked) {
          return { made, left: listOf(first.refunds) };
        }

        const review = await refundReview(db, org, {
          p_period_start: readText(asked.period_start),
        });

        await expect(
          release(db, org, releasingRefunds(org, review)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await settle(db);
        made += 1;
      }
    }

    const rowsOf = async (sql: string, args: unknown[]) => {
      await role(db, null);

      return readRows((await db.query(sql, args)).rows);
    };

    const inGiving = (org: Books) =>
      rowsOf(
        `SELECT l.id, (l.amount + COALESCE(sum(e.amount_delta_cents), 0))::int AS cents
           FROM public.posted_gift_lines AS l
           LEFT JOIN public.posted_gift_entries AS e
             ON e.tenant_id = l.tenant_id AND e.posted_gift_line_id = l.id
          WHERE l.tenant_id = $1
          GROUP BY l.id, l.amount
          ORDER BY l.id`,
        [org.tenant],
      );

    const inTheBooks = (org: Books) =>
      rowsOf(
        `SELECT u.posted_gift_line_id AS id,
                sum(COALESCE(l.credit_amount, -l.debit_amount))::int AS cents
           FROM ${INTENTS} AS i
           JOIN private.accounting_coverage_units AS u
             ON u.tenant_id = i.tenant_id AND u.posting_intent_id = i.id
           JOIN ${ENTRIES} AS e ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
           JOIN ${ENTRY_LINES} AS l
             ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
            AND l.ordinal = u.covered_by_ordinal
          WHERE i.tenant_id = $1 AND l.account_role <> '${RECEIVABLE}'
          GROUP BY u.posted_gift_line_id
          ORDER BY u.posted_gift_line_id`,
        [org.tenant],
      );

    const owedAndHeld = (org: Books) =>
      rowsOf(
        `WITH opened AS (
           SELECT DISTINCT ON (s.gift_dispute_id) s.gift_dispute_id, s.kind, s.gift_cents
             FROM private.gift_dispute_steps AS s
            WHERE s.tenant_id = $1
            ORDER BY s.gift_dispute_id, s.step DESC
         ), booked AS (
           SELECT i.gift_dispute_id,
                  sum(COALESCE(l.debit_amount, -l.credit_amount)) AS cents
             FROM ${INTENTS} AS i
             JOIN ${ENTRIES} AS e ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
             JOIN ${ENTRY_LINES} AS l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
            WHERE i.tenant_id = $1 AND l.account_role = '${RECEIVABLE}'
            GROUP BY i.gift_dispute_id
         )
         SELECT o.gift_dispute_id AS dispute, COALESCE(b.cents, 0)::int AS booked,
                CASE WHEN o.kind = 'opened' THEN o.gift_cents ELSE 0 END::int AS still_open
           FROM opened AS o LEFT JOIN booked AS b USING (gift_dispute_id)
          WHERE COALESCE(b.cents, 0)
                  <> CASE WHEN o.kind = 'opened' THEN o.gift_cents ELSE 0 END`,
        [org.tenant],
      );

    const stepsInTurn = async (org: Books) =>
      (
        await rowsOf(
          `SELECT b.kind || ', ' || s.kind AS turn
             FROM private.gift_dispute_steps AS s
             JOIN private.gift_dispute_steps AS b
               ON b.tenant_id = s.tenant_id
              AND b.gift_dispute_id = s.gift_dispute_id
              AND b.step = s.step - 1
            WHERE s.tenant_id = $1`,
          [org.tenant],
        )
      ).map(({ turn }) => readText(turn));

    const unbalancedFunds = (org: Books) =>
      rowsOf(
        `SELECT l.fund_id, sum(COALESCE(l.debit_amount, -l.credit_amount))::int AS cents
           FROM ${ENTRY_LINES} AS l
          WHERE l.tenant_id = $1
          GROUP BY l.fund_id
         HAVING sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0`,
        [org.tenant],
      );

    const booksOfTheGift = (org: Books) =>
      rowsOf(
        `SELECT i.source_event AS event, i.source_fact_id AS fact, l.account_role AS account,
                l.fund_id AS fund, sum(COALESCE(l.debit_amount, -l.credit_amount))::int AS cents
           FROM ${INTENTS} AS i
           JOIN ${ENTRIES} AS e ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
           JOIN ${ENTRY_LINES} AS l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
          WHERE i.tenant_id = $1
          GROUP BY 1, 2, 3, 4
          ORDER BY 1, 2, 3, 4`,
        [org.tenant],
      );

    it(
      "in whichever month a person releases first",
      () =>
        inTx(db, async () => {
          const org = await refundBooks(db);

          const funds = [
            org.fund,
            await addFund(db, org),
            await addFund(db, org),
          ];

          let releases = 0;
          let steps = 0;
          const turns = new Set<string>();

          const histories = [
            ...madeDisputes(HISTORIES),
            ...madeLateTakes(LATE_TAKES),
          ];

          for (const [place, history] of histories.entries()) {
            await role(db, null);
            await db.query("SAVEPOINT history");
            await given(
              db,
              history.kind === "conditional"
                ? { 1: CONDITIONAL, 2: CONDITIONAL, 3: CONDITIONAL }
                : {},
            );

            const gift = await giftOn(
              db,
              org,
              GIVEN,
              history.lines.map((amount, at) => ({ amount, fund: funds[at] })),
            );

            await released(db, org, {}, month(-3));
            await toldAll(org, gift, history.told);

            for (const turn of await stepsInTurn(org)) {
              turns.add(turn);
            }

            const words = JSON.stringify(history);
            const ends: unknown[] = [];

            for (const seed of [place + 1, place + 1001]) {
              await role(db, null);
              await db.query("SAVEPOINT walk");
              const { made, left } = await releasedAll(org, seed);
              releases += made;
              expect(
                left.filter(({ state }) => state !== "excluded"),
                words,
              ).toStrictEqual([]);
              await expect(inTheBooks(org), words).resolves.toStrictEqual(
                await inGiving(org),
              );
              await expect(owedAndHeld(org), words).resolves.toStrictEqual([]);
              await expect(unbalancedFunds(org), words).resolves.toStrictEqual(
                [],
              );
              await expect(faultsIn(db, org), words).resolves.toStrictEqual([]);
              await expect(changedGifts(org), words).resolves.toBe(0);
              const books = await booksOfTheGift(org);
              steps += books.length;
              ends.push(books);
              await role(db, null);
              await db.query("ROLLBACK TO SAVEPOINT walk");
            }

            expect(ends[0], words).toStrictEqual(ends[1]);
            await db.query("ROLLBACK TO SAVEPOINT history");
          }

          expect([...turns].toSorted()).toStrictEqual(STEPS_IN_TURN);
          expect(releases).toBeGreaterThan(histories.length * 2);
          expect(steps).toBeGreaterThan(histories.length * 8);
        }),
      600_000,
    );
  },
);
