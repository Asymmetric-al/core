import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  INTENTS,
  copyWithTermsOwner,
  effectsKit,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  listOf,
  release,
  settle,
} from "../issue-1041/accounting-release-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { EITHER } from "../issue-1090/correction-policy-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  LINES as ENTRY_LINES,
} from "../issue-3702/accounting-entries-harness";
import {
  hardClose,
  month,
  softClose,
  tenantAdmin,
} from "../issue-3702/accounting-periods-harness";
import { confirmNativePolicy } from "../issue-3702/native-books-harness";
import { BANK, carried, changeOfGift } from "../issue-3702/openings-harness";
import {
  AGENT,
  CONDITIONAL,
  given,
  released,
} from "../issue-3702/posted-gifts-harness";
import {
  approvedAt,
  booked,
  bookedFor,
  booksWithAnOpening,
  dayIn,
  giftOn,
  plantLaterEntry,
  recordedAt,
  refundBooks,
  refundFailed,
  refundReview,
  refunded,
  releaseRefunds,
  releasingRefunds,
  standingOf,
  stateOf,
  statesIn,
  waitsFor,
} from "./refunds-harness";
import type { Effect, Gift } from "./refunds-harness";
import { bookedInGivingsOrder, madeHistories } from "./refund-histories";
import type { History } from "./refund-histories";

const GIVEN = dayIn(-3, 10);

const TERMS: Record<History["kind"], JsonObject> = {
  income: {},
  conditional: CONDITIONAL,
  agent: AGENT,
};

const goneFrom = (kind: History["kind"], cents: number): Effect[] => [
  {
    accountRole:
      kind === "agent" ? "agent_gift_liability" : "conditional_gift_liability",
    side: "debit",
    cents,
  },
  {
    accountRole:
      kind === "agent" ? "processor_clearing" : "contribution_income",
    side: "credit",
    cents,
  },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1091: the changes of one gift go into the books in Giving's order",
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

    const lines = (
      conditional: number,
      income: number,
      { fund }: Pick<Books, "fund">,
    ) => [
      ...(conditional
        ? [["conditional_gift_liability", fund, conditional, "not_applicable"]]
        : []),
      ...(income
        ? [["contribution_income", fund, income, "without_donor_restrictions"]]
        : []),
      ["processor_clearing", fund, -conditional - income, "not_applicable"],
    ];

    const offered = async (org: Books, extra: JsonObject = {}) =>
      listOf((await refundReview(db, org, extra)).months).map(
        ({ period_start, refunds }) => [period_start, refunds],
      );

    it("offers no later refund while an earlier one of the gift and its failure still have to go in (row 31)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        const first = await refunded(db, org, gift, 10_000, dayIn(-2, 20));
        await refundFailed(db, org, gift, 10_000, dayIn(-1, 5), first);
        await refunded(db, org, gift, 10_000, dayIn(-1, 12));

        for (const asked of [null, month(-1)]) {
          const place = { p_period_start: asked };
          await expect(offered(org, place)).resolves.toStrictEqual([
            [month(-2), 1],
          ]);
          await expect(stateOf(db, org, place)).resolves.toStrictEqual([
            ["refund", "in", null, dayIn(-2, 20)],
            ...waitsFor("refund_not_released", "refund_returned"),
            ...waitsFor("another_refund_first"),
          ]);
        }

        await releaseRefunds(db, org);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund_returned", "in", null, dayIn(-1, 5)],
          ["refund", "in", null, dayIn(-1, 12)],
        ]);
        await releaseRefunds(db, org);
        await expect(stateOf(db, org)).resolves.toStrictEqual([]);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([]);
      }));

    async function openedWithAPromisedPart() {
      await given(db, { 1: CONDITIONAL });

      return await booksWithAnOpening(db, (books, id) => [
        carried(BANK, books.fund, 3000),
        carried("2300", books.fund, -3000, { gift_id: id }),
      ]);
    }

    it("takes the part with a condition by the first refund, not by the one released first (row 32)", () =>
      inTx(db, async () => {
        const { org, gift } = await openedWithAPromisedPart();
        await refunded(db, org, gift, 5000, dayIn(-2, 20));
        await refunded(db, org, gift, 2000, dayIn(-1, 12));
        await expect(
          offered(org, { p_period_start: month(-1) }),
        ).resolves.toStrictEqual([[month(-2), 1]]);
        await releaseRefunds(db, org, { p_period_start: month(-1) });
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toStrictEqual([
          {
            event: "refund",
            date: dayIn(-2, 20),
            lines: lines(-3000, -2000, org),
          },
          { event: "refund", date: dayIn(-1, 12), lines: lines(0, -2000, org) },
        ]);
      }));

    it("waits for a failed refund that puts back the part with a condition (row 33)", () =>
      inTx(db, async () => {
        const { org, gift } = await openedWithAPromisedPart();
        const first = await refunded(db, org, gift, 5000, dayIn(-3, 20));
        await releaseRefunds(db, org);
        await refundFailed(db, org, gift, 5000, dayIn(-2, 20), first);
        await refunded(db, org, gift, 2000, dayIn(-1, 12));
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund_returned", "in", null, dayIn(-2, 20)],
          ...waitsFor("another_refund_first"),
        ]);
        await releaseRefunds(db, org);
        await releaseRefunds(db, org);
        const entries = await bookedFor(db, gift.gift);
        expect(entries.at(-1)?.lines).toStrictEqual(lines(-2000, 0, org));
      }));

    it("waits for all the earlier ones, also when one of them is in the same month (row 34)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await refunded(db, org, gift, 1000, dayIn(-1, 5));
        await refunded(db, org, gift, 2000, dayIn(-2, 20));
        await refunded(db, org, gift, 3000, dayIn(-1, 12));
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund", "in", null, dayIn(-1, 5)],
          ...waitsFor("another_refund_first"),
          ...waitsFor("another_refund_first"),
        ]);
      }));

    it("waits for one that needs a choice of its month (row 35)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db, EITHER);
        const gift = await booked(db, org, GIVEN);
        await refunded(db, org, gift, 3000, dayIn(-3, 20));
        await refunded(db, org, gift, 2000, dayIn(-2, 12));
        await softClose(db, org, month(-3));
        await hardClose(db, org, month(-3));
        const review = await refundReview(db, org);
        expect(review).toMatchObject({ months: [], review_sha256: null });
        expect(statesIn(review)).toStrictEqual([
          ["refund", "choose", "several_ways", null],
          ...waitsFor("another_refund_first"),
        ]);
        const [asked] = listOf(review.refunds);
        const admin = await tenantAdmin(db, org);

        const chosen = {
          p_refunds: [
            {
              refund_id: readText(asked?.refund_id),
              treatment: "first_open_month",
            },
          ],
        };

        await expect(stateOf(db, org, chosen, admin)).resolves.toStrictEqual([
          ["refund", "in", null, month(-2)],
          ["refund", "in", null, dayIn(-2, 12)],
        ]);
      }));

    it("doesn't wait for one whose day nobody knows (row 36)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await changeOfGift(
          db,
          gift.gift,
          "refund_reversal",
          -3000,
          `${dayIn(-2, 20)}T12:00:00Z`,
        );
        await refunded(db, org, gift, 2000, dayIn(-1, 12));
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ...waitsFor("refund_day_not_known"),
          ["refund", "in", null, dayIn(-1, 12)],
        ]);
      }));

    it("doesn't wait for the failure of a refund that the opening holds (row 37)", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(db);
        const early = await refunded(db, org, gift, 5000, dayIn(-4, 20));
        const at = await approvedAt(db, org.tenant);
        await recordedAt(
          db,
          gift.gift,
          "refund_reversal",
          `'${at}'::timestamptz - interval '1 millisecond'`,
        );
        await refundFailed(db, org, gift, 5000, dayIn(-2, 20), early);
        await refunded(db, org, gift, 2000, dayIn(-1, 12));
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ...waitsFor("returned_after_the_opening", "refund_returned"),
          ["refund", "in", null, dayIn(-1, 12)],
        ]);
      }));

    async function heldForOthers(org: Books, cents: number, passedOn: number) {
      await given(db, { 1: AGENT });
      const gift = await booked(db, org, GIVEN, [{ amount: cents }]);
      await plantLaterEntry(db, gift.gift, goneFrom("agent", passedOn));

      return gift;
    }

    async function booksThatHoldForOthers() {
      const org = await refundBooks(db);
      await confirmNativePolicy(db, org, {
        gifts_held_as_agent: "accepted_terms_decide",
      });

      return org;
    }

    it("doesn't wait for one with nothing left, nor for its failure, and says why that one has nothing to put back (row 38)", () =>
      inTx(db, async () => {
        const org = await booksThatHoldForOthers();
        const gift = await heldForOthers(org, 20_000, 16_000);
        const first = await refunded(db, org, gift, 5000, dayIn(-2, 12));
        await refundFailed(db, org, gift, 5000, dayIn(-2, 20), first);
        await refunded(db, org, gift, 3000, dayIn(-1, 12));
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ...waitsFor("nothing_left"),
          ...waitsFor("refund_not_in_the_books", "refund_returned"),
          ["refund", "in", null, dayIn(-1, 12)],
        ]);
      }));

    it("lets a refund that a failed one makes room for go before the refunds after it (row 39)", () =>
      inTx(db, async () => {
        const org = await booksThatHoldForOthers();
        const gift = await heldForOthers(org, 20_000, 16_000);
        const first = await refunded(db, org, gift, 3000, dayIn(-3, 20));
        await releaseRefunds(db, org);
        await refunded(db, org, gift, 3500, dayIn(-2, 12));
        await refundFailed(db, org, gift, 3000, dayIn(-2, 20), first);
        await refunded(db, org, gift, 500, dayIn(-2, 22));
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ...waitsFor("another_refund_first"),
          ["refund_returned", "in", null, dayIn(-2, 20)],
          ...waitsFor("another_refund_first"),
        ]);
        await releaseRefunds(db, org);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund", "in", null, dayIn(-2, 12)],
          ["refund", "in", null, dayIn(-2, 22)],
        ]);
      }));

    it("goes by the order in which Giving wrote them, whatever their transactions began", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        const first = await refunded(db, org, gift, 10_000, dayIn(-2, 12));
        await releaseRefunds(db, org);
        await refundFailed(db, org, gift, 10_000, dayIn(-1, 5), first);
        await recordedAt(
          db,
          gift.gift,
          "refund_reinstatement",
          "now() + interval '1 second'",
        );
        await refunded(db, org, gift, 10_000, dayIn(-1, 12));
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund_returned", "in", null, dayIn(-1, 5)],
          ["refund", "in", null, dayIn(-1, 12)],
        ]);
        const [returned] = listOf((await refundReview(db, org)).refunds);
        await expect(
          stateOf(db, org, {
            p_after_refund_id: readText(returned?.refund_id),
          }),
        ).resolves.toStrictEqual(waitsFor("another_refund_first"));
      }));

    it("keeps the failure of a released refund behind a refund that waits for a correction of its gift (row 40)", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(db);
        const first = await refunded(db, org, gift, 3000, dayIn(-2, 12));
        await releaseRefunds(db, org);
        await refunded(db, org, gift, 2000, dayIn(-1, 12));
        const kit = effectsKit(db);
        await kit.directCorrections(org.admin);
        await kit.correct(org.admin, gift.gift, "fund_correction", {
          fundId: await addFund(db, org, "Clean water"),
        });
        await refundFailed(db, org, gift, 3000, dayIn(-1, 15), first);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ...waitsFor("gift_correction"),
          ...waitsFor("another_refund_first", "refund_returned"),
        ]);
      }));

    it("offers a refund after more changes of its gift than one part of the list shows (row 41)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);

        for (let made = 0; made < 101; made += 1) {
          await changeOfGift(
            db,
            gift.gift,
            "refund_reversal",
            -10,
            `${dayIn(-2, 20)}T12:00:00Z`,
          );
        }

        await refunded(db, org, gift, 2000, dayIn(-1, 12));
        const part = listOf((await refundReview(db, org)).refunds);
        expect(part).toHaveLength(100);
        await expect(
          stateOf(db, org, {
            p_after_refund_id: readText(part.at(-1)?.refund_id),
          }),
        ).resolves.toStrictEqual([
          ...waitsFor("refund_day_not_known"),
          ["refund", "in", null, dayIn(-1, 12)],
        ]);
      }));

    async function bookedGifts(org: Books, histories: readonly History[]) {
      const made = new Map<History, Gift>();

      for (const kind of ["income", "conditional", "agent"] as const) {
        await given(db, { 1: TERMS[kind] });

        for (const history of histories.filter((one) => one.kind === kind)) {
          made.set(
            history,
            await giftOn(db, org, GIVEN, [{ amount: history.total }]),
          );
        }

        await released(db, org, {}, month(-3));
      }

      const gifts = histories.flatMap((history) => {
        const gift = made.get(history);

        return gift ? [[gift, history] as const] : [];
      });

      for (const [{ gift }, { kind, gone }] of gifts) {
        if (gone > 0) {
          await plantLaterEntry(db, gift, goneFrom(kind, gone));
        }
      }

      return gifts;
    }

    async function changed(org: Books, gift: Gift, { changes }: History) {
      const names: string[] = [];

      for (const { event, cents, of, monthsBack, day } of changes) {
        const date = dayIn(-monthsBack, day);

        if (event === "refund") {
          names.push(await refunded(db, org, gift, cents, date));
        } else {
          names.push("");
          await refundFailed(db, org, gift, cents, date, names[of] ?? "");
        }
      }
    }

    async function takenFrom(gift: string) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT i.source_event AS event,
                COALESCE(sum(COALESCE(l.credit_amount, -l.debit_amount)) FILTER (
                  WHERE l.account_role LIKE '%_gift_liability'), 0)::int AS owed,
                COALESCE(sum(COALESCE(l.credit_amount, -l.debit_amount)) FILTER (
                  WHERE l.account_role = 'contribution_income'), 0)::int AS income
           FROM ${INTENTS} AS i
           JOIN ${ENTRIES} AS e ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
           JOIN ${ENTRY_LINES} AS l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
          WHERE i.posted_gift_id = $1 AND i.source_event LIKE 'refund%'
          GROUP BY i.id, i.source_event`,
        [gift],
      );

      return readRows(rows)
        .map(({ event, owed, income }) => JSON.stringify([event, owed, income]))
        .toSorted((one, other) => one.localeCompare(other));
    }

    interface Walked {
      ends: { books: string[][]; left: unknown[] }[];
      miscounted: unknown[];
      choices: number;
      known: Set<string>;
    }

    async function everyWay(
      org: Books,
      gifts: readonly string[],
      walked: Walked,
    ) {
      const first = await refundReview(db, org);
      const months = listOf(first.months);
      const books: string[][] = [];

      for (const gift of gifts) {
        books.push(await takenFrom(gift));
      }

      const here = JSON.stringify([books, listOf(first.refunds)]);

      if (walked.known.has(here)) {
        return;
      }

      walked.known.add(here);

      if (months.length === 0) {
        walked.ends.push({
          books,
          left: listOf(first.refunds).map(({ reason }) => reason),
        });

        return;
      }

      walked.choices += months.length - 1;

      for (const { period_start: asked, refunds } of months) {
        const review =
          asked === first.period_start
            ? first
            : await refundReview(db, org, {
                p_period_start: asked === null ? null : readText(asked),
              });

        const states = statesIn(review);

        if (states.filter(([, state]) => state === "in").length !== refunds) {
          walked.miscounted.push([asked, refunds, states]);
        }

        await db.query("SAVEPOINT way");
        await expect(
          release(db, org, releasingRefunds(org, review)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await settle(db);
        await everyWay(org, gifts, walked);
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT way");
        await db.query("RELEASE SAVEPOINT way");
      }
    }

    it(
      "ends with the books of Giving's order, whichever month a person releases first, and leaves out nothing that can go in",
      () =>
        inTx(db, async () => {
          const org = await booksThatHoldForOthers();
          const gifts = await bookedGifts(org, madeHistories(40));
          const inPairs = 6;
          let choices = 0;

          const groups = [
            ...Array.from({ length: inPairs / 2 }, (_, at) =>
              gifts.slice(at * 2, at * 2 + 2),
            ),
            ...gifts.slice(inPairs).map((one) => [one]),
          ];

          for (const group of groups) {
            await db.query("SAVEPOINT planted");

            for (const [gift, history] of group) {
              await changed(org, gift, history);
            }

            const walked: Walked = {
              ends: [],
              miscounted: [],
              choices: 0,
              known: new Set(),
            };

            await everyWay(
              org,
              group.map(([{ gift }]) => gift),
              walked,
            );
            const histories = group.map(([, history]) => history);
            expect(walked.miscounted).toStrictEqual([]);
            expect(
              walked.ends.map(({ books }) => books),
              JSON.stringify(histories),
            ).toStrictEqual([histories.map(bookedInGivingsOrder)]);
            expect(["nothing_left", "refund_not_in_the_books"]).toStrictEqual(
              expect.arrayContaining(walked.ends.flatMap(({ left }) => left)),
            );
            choices += walked.choices;
            await role(db, null);
            await db.query("ROLLBACK TO SAVEPOINT planted");
            await db.query("RELEASE SAVEPOINT planted");
          }

          expect(choices).toBeGreaterThan(4);
        }),
      180_000,
    );
  },
);
