import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readBack } from "../../packages/api/accounting/auditor-export-reader";
import {
  INTENTS,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import type { PayoutFacts } from "../issue-1080/settlement-kit";
import {
  booked,
  dayIn,
  giftOn,
  refundBooks,
  refundFailed,
  refunded,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import {
  changed,
  chargeOn,
  feeBooks,
  readAgain as readFeesAgain,
  readFees,
  releaseCosts,
} from "../issue-1099/fees-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES } from "./accounting-entries-harness";
import { act, month, tenantAdmin } from "./accounting-periods-harness";
import { made } from "./auditor-export-harness";
import { disputeTold } from "./dispute-books-harness";
import type { DisputeStatus } from "./dispute-books-harness";
import { closed, closedForGood, fillSlots } from "./hard-close-harness";
import { rowsIn } from "./openings-harness";
import {
  readAgain,
  settledPayout,
  sharing,
  stepOf,
  takingBack,
} from "./payouts-by-hand-harness";
import {
  ARRIVED,
  BACK,
  GIVEN,
  LEFT,
  atTheBank,
  bookedMovements,
  chargeOf,
  onItsWay,
  onePayout,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releasePayouts,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";
import { yearEndsWith } from "./year-end-harness";

type Row = Record<string, string>;

const MANY_FEES = 5000;

const FEES_OF_A_PAGE = 1000;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: which entry gives back what another one booked",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function closing(org: Books, last: number) {
      await yearEndsWith(db, org, month(last));
      await closedForGood(
        db,
        org,
        ...Array.from({ length: last + 4 }, (_, index) => month(index - 3)),
      );
    }

    async function entriesOf(org: Books, last = -1) {
      const { zip } = await made(db, org, month(last - 11));
      const rows = readBack(zip).files["entries.csv"] ?? [];

      return new Map(rows.map((row) => [row.entry_id ?? "", row]));
    }

    const linksOf = (entries: ReadonlyMap<string, Row>) => {
      const eventOf = (id: string) => entries.get(id)?.source_event ?? id;

      return [...entries.values()].flatMap((row) =>
        row.returns_entry_id === "" && row.returned_by_entry_id === ""
          ? []
          : [
              [
                row.source_event,
                eventOf(row.returns_entry_id ?? "missing"),
                (row.returned_by_entry_id ?? "missing")
                  .split(" ")
                  .map((id) => eventOf(id))
                  .join(" "),
              ],
            ],
      );
    };

    async function onItsWayIn(books: PayoutBooks) {
      const one = await onePayout(db, books, {}, [
        dayIn(-2, 10),
        dayIn(-2, 14),
        dayIn(-2, 16),
      ]);

      await bookedMovements(db, books.org, month(-2));
      await releasePayouts(db, books.org, { p_month_start: month(-2) });

      return one;
    }

    async function reversing(
      books: PayoutBooks,
      processor: ReturnType<typeof processorFor>,
      paid: PayoutFacts,
      amount: number,
      date = BACK,
    ) {
      const { org, water, operating } = books;

      const reversal = paidOn(date, date, amount, { original_payout: paid.id });

      await processor.pays(reversal, []);
      await processor.says(paid, { reversed_by: reversal.id });

      if (amount === -paid.amount) {
        await releasePayouts(db, org);
      } else {
        const review = await payoutReview(db, org, {
          p_month_start: month(-1),
        });

        const fact = readText(
          rowsIn(review.payouts).find(
            ({ payout_id: id, event }) =>
              id === reversal.id && event === "payout_left",
          )?.fact_id,
        );

        await settledPayout(
          db,
          org,
          sharing(fact, { [water]: amount + 3000, [operating]: -3000 }),
        );
      }

      return reversal.id;
    }

    async function entryIds(org: Books, event: string) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT e.id, i.source_fact_id AS fact
           FROM ${ENTRIES} AS e
           JOIN ${INTENTS} AS i ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
          WHERE e.tenant_id = $1 AND i.source_event = $2
          ORDER BY e.entry_date, e.posted_at, e.id`,
        [org.tenant, event],
      );

      return readRows(rows).map(({ id }) => readText(id));
    }

    it("tells two refunds of the same amount apart when one of them fails", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, dayIn(-1, 5));
        const failing = await refunded(db, org, gift, 4000, dayIn(-1, 10));
        await releaseRefunds(db, org);
        const [first = ""] = await entryIds(org, "refund");
        await refunded(db, org, gift, 4000, dayIn(-1, 10));
        await releaseRefunds(db, org);
        const both = await entryIds(org, "refund");
        await refundFailed(db, org, gift, 4000, dayIn(-1, 15), failing);
        await releaseRefunds(db, org);
        const [returned = ""] = await entryIds(org, "refund_returned");
        await closing(org, -1);

        const entries = await entriesOf(org);
        expect(both).toHaveLength(2);
        expect(both).toContain(first);
        expect(
          both.map((id) => entries.get(id)?.returned_by_entry_id),
        ).toStrictEqual(both.map((id) => (id === first ? returned : "")));
        expect(entries.get(returned)).toMatchObject({
          returns_entry_id: first,
          returned_by_entry_id: "",
          corrects_entry_id: "",
        });
      }));

    it.each<[string, [DisputeStatus, number][], string[][]]>([
      [
        "a dispute that was won",
        [
          ["needs_response", 12],
          ["won", 20],
        ],
        [
          ["dispute_opened", "", "dispute_won"],
          ["dispute_won", "dispute_opened", ""],
        ],
      ],
      [
        "a dispute that was called off",
        [
          ["needs_response", 12],
          ["prevented", 20],
        ],
        [
          ["dispute_opened", "", "dispute_called_off"],
          ["dispute_called_off", "dispute_opened", ""],
        ],
      ],
      [
        "a dispute that was won after it was lost",
        [
          ["needs_response", 12],
          ["lost", 16],
          ["won", 20],
        ],
        [
          ["dispute_lost", "", "dispute_won_after_loss"],
          ["dispute_won_after_loss", "dispute_lost", ""],
        ],
      ],
    ])("names both entries of %s", (_, steps, links) =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, dayIn(-1, 5));
        let id: string | undefined;

        for (const [status, on] of steps) {
          id = await disputeTold(db, org, gift, {
            status,
            cents: 10_000,
            on: dayIn(-1, on),
            id,
          });
          await releaseRefunds(db, org);
        }

        await closing(org, -1);
        expect(linksOf(await entriesOf(org))).toStrictEqual(links);
      }),
    );

    it.each([
      ["on its way", onItsWay, [LEFT, BACK]],
      ["at the bank", atTheBank, [LEFT, ARRIVED, BACK]],
    ])(
      "names both entries of a payout that came back when it was %s",
      (_, start, days) =>
        inTx(db, async () => {
          const books = await payoutBooks(db);
          const { paid, processor } = await start(db, books);
          await processor.takesBack(paid, BACK);
          await releasePayouts(db, books.org);
          await closing(books.org, -1);
          const entries = await entriesOf(books.org);

          expect(
            [...entries.values()].flatMap((row) =>
              row.source_kind === "payout" ? row.entry_date : [],
            ),
          ).toStrictEqual(days);
          expect(linksOf(entries)).toStrictEqual([
            ["payout_left", "", "payout_returned"],
            ["payout_returned", "payout_left", ""],
          ]);
        }),
    );

    it.each([
      ["of the same amount", -9700],
      ["of another amount, which a person booked", -9000],
    ])("names both entries of a payout and a reversal %s", (_, amount) =>
      inTx(db, async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { paid, processor } = await atTheBank(db, books);
        const reversal = await reversing(books, processor, paid, amount);
        await closing(org, -1);
        const entries = await entriesOf(org);

        expect(linksOf(entries)).toStrictEqual([
          ["payout_left", "", "payout_left"],
          ["payout_left", "payout_left", ""],
        ]);
        expect(
          [...entries.values()].flatMap((row) =>
            row.returns_entry_id === "" ? [] : row.source_id,
          ),
        ).toStrictEqual([reversal]);
      }),
    );

    it("names every entry that gives back a payout of a person: the step taken back twice", () =>
      inTx(db, async () => {
        const books = await payoutBooks(db);
        const { org, water, operating, meals } = books;

        const gift = await giftOn(db, org, GIVEN, [
          { amount: 6000, fund: water },
          { amount: 4000, fund: operating },
        ]);

        const late = await giftOn(db, org, GIVEN, [
          { amount: 2000, fund: water },
        ]);

        const listed = chargeOf(gift, GIVEN, 10_000, 300);
        const paid = paidOn(LEFT, ARRIVED, 11_700);
        const processor = processorFor(db, org);
        await processor.pays(paid, [listed]);
        await processor.counts(chargeOf(late, GIVEN, 2000, 0, 1));
        await bookedMovements(db, org);
        const { fact } = await stepOf(db, org, paid.id);

        const wrong = sharing(fact, {
          [water]: 6000,
          [operating]: 3700,
          [meals]: 2000,
        });

        await settledPayout(db, org, wrong);
        await settledPayout(db, org, takingBack(fact));
        await settledPayout(db, org, wrong);
        await settledPayout(db, org, takingBack(fact));
        await readAgain(db, org, paid.id);
        await closing(org, -1);
        const entries = await entriesOf(org);
        const left = await entryIds(org, "payout_left");
        const back = await entryIds(org, "payout_taken_back");

        expect(left).toHaveLength(2);
        expect(back).toHaveLength(2);

        expect(
          new Set(left.map((id) => entries.get(id)?.returned_by_entry_id)),
        ).toStrictEqual(new Set(back));
        expect(
          new Set(back.map((id) => entries.get(id)?.returns_entry_id)),
        ).toStrictEqual(new Set(left));
      }));

    it("names both entries of a fee that was given back", () =>
      inTx(db, async () => {
        const org = await feeBooks(db);
        const fee = chargeOn(dayIn(-1, 5), 10_000, 320);
        const other = chargeOn(dayIn(-1, 5), 10_000, 320, {}, 1);
        await readFees(db, org, [fee, other]);
        await releaseCosts(db, org);
        await readFeesAgain(db, org, changed(fee, 100));
        await releaseCosts(db, org);
        await closing(org, -1);

        const entries = [...(await entriesOf(org)).values()];

        const [given = {}, ...more] = entries.filter(
          ({ source_event: event }) => event === "processor_cost_returned",
        );

        expect(more).toStrictEqual([]);

        expect(
          entries.map((row) => [
            row.source_event,
            row.source_id,
            row.returned_by_entry_id,
          ]),
        ).toStrictEqual(
          entries.map((row) => [
            row.source_event,
            row.source_id,
            row.source_event === "processor_cost" && row.source_id === fee.id
              ? given.entry_id
              : "",
          ]),
        );
        expect(
          entries.find(({ entry_id: id }) => id === given.returns_entry_id),
        ).toMatchObject({ source_event: "processor_cost", source_id: fee.id });
      }));

    it.each([
      {
        what: "a charge that was given back before isn't named again",
        says: [320, 0, 100, 0],
        returns: ["", "1", "", "3"],
        returnedBy: ["2", "", "4", ""],
      },
      {
        what: "a fee that rose twice names both charges, the first one first",
        says: [320, 350, 0],
        returns: ["", "", "1 2"],
        returnedBy: ["3", "3", ""],
      },
      {
        what: "two returns of one charge both name it",
        says: [320, 200, 0],
        returns: ["", "1", "1"],
        returnedBy: ["2 3", "", ""],
      },
      {
        what: "a zero that nobody released ends nothing",
        says: [320, 0, 100, 0],
        notReleased: 0,
        returns: ["", "1", "1"],
        returnedBy: ["2 3", "", ""],
      },
      {
        what: "a credit of the processor gives back no charge",
        says: [-100, 0, -50],
        returns: ["", "", ""],
        returnedBy: ["", "", ""],
      },
    ])(
      "a fee that falls: $what",
      ({ says: [start = 0, ...later], notReleased, returns, returnedBy }) =>
        inTx(db, async () => {
          const org = await feeBooks(db);
          const fee = chargeOn(dayIn(-1, 5), 10_000, 0);
          const other = chargeOn(dayIn(-1, 5), 10_000, 320, {}, 1);

          await readFees(db, org, [changed(fee, start), other]);
          await releaseCosts(db, org);

          for (const [step, cents] of later.entries()) {
            await readFeesAgain(
              db,
              org,
              changed(fee, cents),
              changed(other, 0),
            );

            if (step !== notReleased) {
              await releaseCosts(db, org);
            }
          }

          await closing(org, -1);

          const entries = [...(await entriesOf(org)).values()].filter(
            ({ source_id: id }) => id === fee.id,
          );

          const placesOf = (ids: string | undefined) =>
            ids === ""
              ? ""
              : ids
                  ?.split(" ")
                  .map((id) => entries.findIndex((row) => row.entry_id === id))
                  .map((index) => index + 1)
                  .join(" ");

          expect(
            entries.map((row) => placesOf(row.returns_entry_id)),
          ).toStrictEqual(returns);
          expect(
            entries.map((row) => placesOf(row.returned_by_entry_id)),
          ).toStrictEqual(returnedBy);
        }),
    );

    it("pairs a page of fees within the limit of a request, also when it holds one of the two alone and before the database has counted the entries", () =>
      inTx(db, async () => {
        const org = await feeBooks(db);
        const fee = chargeOn(dayIn(-1, 5), 10_000, 320);
        await readFees(db, org, [fee]);
        await releaseCosts(db, org);
        await readFeesAgain(db, org, changed(fee, 0));
        await releaseCosts(db, org);

        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          `CREATE TEMP TABLE fees ON COMMIT DROP AS
           SELECT i.id AS intent, e.id AS entry, n, gen_random_uuid() AS new_intent,
                  gen_random_uuid() AS new_entry
             FROM ${INTENTS} AS i
             JOIN ${ENTRIES} AS e
               ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id,
                  generate_series(1, $2::int) AS n
            WHERE i.tenant_id = $1`,
          [org.tenant, MANY_FEES],
        );
        await db.query(
          `INSERT INTO ${INTENTS}
           SELECT (jsonb_populate_record(i, jsonb_build_object(
                    'id', f.new_intent, 'component_id', 'fee_' || f.n,
                    'source_fact_id', gen_random_uuid(), 'command_id', f.new_intent))).*
             FROM ${INTENTS} AS i JOIN fees AS f ON f.intent = i.id
            WHERE i.tenant_id = $1`,
          [org.tenant],
        );
        await db.query(
          `INSERT INTO ${ENTRIES}
           SELECT (jsonb_populate_record(e, jsonb_build_object(
                    'id', f.new_entry, 'posting_intent_id', f.new_intent,
                    'command_id', f.new_entry))).*
             FROM ${ENTRIES} AS e JOIN fees AS f ON f.entry = e.id
            WHERE e.tenant_id = $1`,
          [org.tenant],
        );
        await db.query("SET LOCAL session_replication_role = origin");
        await db.query(
          `WITH gone AS (DELETE FROM pg_statistic WHERE starelid = ANY ($1::regclass[]))
           UPDATE pg_class SET reltuples = -1, relpages = 0, relallvisible = 0
            WHERE oid = ANY ($1::regclass[])
               OR oid IN (SELECT indexrelid FROM pg_index WHERE indrelid = ANY ($1::regclass[]))`,
          [[INTENTS, ENTRIES]],
        );
        await db.query("SET LOCAL statement_timeout = '8s'");

        const { rows } = await db.query(
          `SELECT asked.events, count(*)::int AS pairs,
                  count(DISTINCT r.entry_id)::int AS returns
             FROM (VALUES ('both', ARRAY['processor_cost', 'processor_cost_returned']),
                          ('charges alone', ARRAY['processor_cost']),
                          ('returns alone', ARRAY['processor_cost_returned'])
                  ) AS asked(events, kinds)
            CROSS JOIN LATERAL (
              SELECT e.legal_entity_id, e.native_preparation, array_agg(f.new_entry) AS page
                FROM fees AS f
                JOIN ${ENTRIES} AS e ON e.tenant_id = $1 AND e.id = f.entry
                JOIN ${INTENTS} AS i ON i.tenant_id = $1 AND i.id = f.intent
               WHERE f.n <= $2::int AND i.source_event = ANY (asked.kinds)
               GROUP BY e.legal_entity_id, e.native_preparation
            ) AS b
            CROSS JOIN LATERAL private.accounting_entry_returns(
                    $1, b.legal_entity_id, b.native_preparation, b.page) AS r
            GROUP BY asked.events
            ORDER BY asked.events`,
          [org.tenant, FEES_OF_A_PAGE],
        );

        expect(rows).toStrictEqual(
          ["both", "charges alone", "returns alone"].map((events) => ({
            events,
            pairs: FEES_OF_A_PAGE,
            returns: FEES_OF_A_PAGE,
          })),
        );
      }));

    it("names the charges of a fee in the order they were posted, also when the later one has the earlier day", () =>
      inTx(db, async () => {
        const org = await feeBooks(db);
        const who = await tenantAdmin(db, org);
        const fee = chargeOn(dayIn(-2, 5), 10_000, 320);
        await yearEndsWith(db, org, month(-1));
        await closedForGood(db, org, month(-3), month(-2));
        await readFees(db, org, [fee]);
        await releaseCosts(
          db,
          org,
          { p_month_start: month(-2), p_treatment: "first_open_month" },
          {},
          who,
        );
        const [first = ""] = await entryIds(org, "processor_cost");
        await expect(
          act(db, org, "reopen_to_soft_closed", month(-2), who),
        ).resolves.toMatchObject({ outcome: "applied" });
        await readFeesAgain(db, org, changed(fee, 350));
        await releaseCosts(db, org, {}, {}, who);
        await readFeesAgain(db, org, changed(fee, 0));
        await releaseCosts(db, org, {}, {}, who);
        const charges = await entryIds(org, "processor_cost");
        const [returned = ""] = await entryIds(org, "processor_cost_returned");
        await closed(db, org, month(-2));
        await closedForGood(db, org, month(-1));
        const entries = await entriesOf(org);

        expect(charges).toStrictEqual([expect.any(String), first]);
        expect(entries.get(returned)?.returns_entry_id).toBe(
          charges.toReversed().join(" "),
        );
      }));

    it.each([
      [
        "a payout that came back",
        "payout_returned",
        async (books: PayoutBooks) => {
          const { paid, processor } = await onItsWayIn(books);
          await processor.takesBack(paid, dayIn(-1, 3));
          await releasePayouts(db, books.org);
          await closing(books.org, -2);
        },
      ],
      [
        "a payout that a person reversed",
        "payout_left",
        async (books: PayoutBooks) => {
          const { paid, processor } = await onItsWayIn(books);
          await reversing(books, processor, paid, -9000, dayIn(-1, 3));
          await closing(books.org, -2);
        },
      ],
      [
        "a fee that was given back",
        "processor_cost_returned",
        async ({ org }: PayoutBooks) => {
          const fee = chargeOn(dayIn(-2, 5), 10_000, 320);
          await readFees(db, org, [fee]);
          await releaseCosts(db, org);
          await closing(org, -2);
          await readFeesAgain(db, org, changed(fee, 100));
          const who = await tenantAdmin(db, org);
          await releaseCosts(
            db,
            org,
            { p_month_start: month(-2), p_treatment: "first_open_month" },
            {},
            who,
          );
          await act(db, org, "reopen_to_soft_closed", month(-2), who);
          await closed(db, org, month(-2));
        },
      ],
    ])("names the entry of a later year for %s", (_, event, happened) =>
      inTx(db, async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        await happened(books);
        const later = (await entryIds(org, event)).at(-1);
        const entries = await entriesOf(org, -2);

        expect(entries.has(later ?? "")).toBe(false);
        expect(
          [...entries.values()].flatMap((row) =>
            row.returned_by_entry_id === ""
              ? []
              : [[row.source_event, row.returned_by_entry_id]],
          ),
        ).toStrictEqual([
          [
            event === "processor_cost_returned"
              ? "processor_cost"
              : "payout_left",
            later,
          ],
        ]);
      }),
    );

    it("names what a later year gave back before the close, and nothing after it", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, dayIn(-2, 5));

        const refunds = [
          await refunded(db, org, gift, 4000, dayIn(-2, 10)),
          await refunded(db, org, gift, 3000, dayIn(-2, 11)),
        ] as const;

        await releaseRefunds(db, org);
        const [first = "", second = ""] = await entryIds(org, "refund");
        await refundFailed(db, org, gift, 4000, dayIn(-1, 3), refunds[0]);
        await releaseRefunds(db, org);
        const [before = ""] = await entryIds(org, "refund_returned");
        const who = await tenantAdmin(db, org);
        await closing(org, -2);
        const kept = await made(db, org, month(-13), { who });
        await refundFailed(db, org, gift, 3000, dayIn(-1, 4), refunds[1]);
        await releaseRefunds(db, org);
        await expect(entryIds(org, "refund_returned")).resolves.toHaveLength(2);
        const again = await made(db, org, month(-13), { who });
        const entries = await entriesOf(org, -2);

        expect(entries.get(first)?.returned_by_entry_id).toBe(before);
        expect(entries.get(second)?.returned_by_entry_id).toBe("");
        expect(entries.has(before)).toBe(false);
        expect(again.sha256).toBe(kept.sha256);
      }));
  },
);
