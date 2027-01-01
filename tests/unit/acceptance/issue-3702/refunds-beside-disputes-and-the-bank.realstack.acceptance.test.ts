import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import {
  mapFunds,
  settle as settleCommitChecks,
} from "../issue-1041/accounting-release-harness";
import { bankRow } from "../issue-1086/bank-evidence-harness";
import {
  UNNAMED,
  bookedFor,
  dayIn,
  giftOn,
  noonOf,
  refundBooks,
  refundFailed,
  refundReview,
  refunded,
  releaseRefunds,
  standingOf,
  stateOf,
  waitsFor,
} from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import { readInteger, readRow } from "../issue-2681/postgres-result";
import { feeFund } from "../issue-2681/wp8a-p2r2a-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { posted, spending } from "./accounting-entries-harness";
import { month, opensIn } from "./accounting-periods-harness";
import {
  bankId,
  begun,
  deskOn,
  imported,
  lastDay,
  listed,
  match,
  moved,
  settle,
  shown,
  together,
} from "./bank-reconciliation-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { PLAIN, RESTRICTED } from "./donor-terms-harness";
import { NO_WORDS_TO_A_FUND, decided } from "./missionary-gifts-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { APPLIED, CHANGED } from "./openings-disputes-harness";
import { givingKit, open, saved, secondsAt } from "./openings-harness";
import { released } from "./posted-gifts-harness";
import { heldIn, releasedFrom } from "./restrictions-harness";
import { settleKit } from "./settle-message-harness";

const GIVEN = dayIn(-2, 10);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1091: refunds in the books beside disputes and bank statements",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const lost = async (
      org: Books,
      { stage }: Gift,
      cents: number,
      date: string,
    ) =>
      await givingKit(db).dispute(org, stage, {
        status: "lost",
        cents,
        at: noonOf(date),
        created: noonOf(date),
      });

    async function settledBooks() {
      const org = await refundBooks(db);
      const gift = await giftOn(db, org, GIVEN);
      await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, {
        p_donor_restriction: PLAIN.donor_restriction,
        p_support_condition: PLAIN.support_condition,
        p_held_as: PLAIN.held_as,
      });
      await released(db, org, {}, month(-2));

      return { org, gift };
    }

    async function leftInGiving(gift: string) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT ((SELECT sum(l.amount) FROM public.posted_gift_lines AS l
                    WHERE l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id)
                 + COALESCE(sum(e.amount_delta_cents), 0))::int AS left,
                COALESCE((SELECT sum(d.gift_cents) FROM public.gift_disputes AS d
                           WHERE d.donation_id = g.donation_id AND d.loss_posted), 0)::int AS lost
           FROM public.posted_gifts AS g
           LEFT JOIN public.posted_gift_entries AS e
             ON e.tenant_id = g.tenant_id AND e.posted_gift_id = g.id
          WHERE g.id = $1 GROUP BY g.id`,
        [gift],
      );

      const { left, lost: taken } = readRow(rows[0]);

      return { left: readInteger(left), lost: readInteger(taken) };
    }

    async function giftsChanged(org: Books) {
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
        org.tenant,
      ]);

      const { rows } = await db.query(
        `SELECT private.accounting_posted_gifts_changed($1, $2, p.preparation, $3)::int AS n
           FROM private.accounting_native_preparations AS p
          WHERE p.legal_entity_id = $2 ORDER BY p.preparation DESC LIMIT 1`,
        [org.tenant, org.entity, month(1)],
      );

      return readInteger(readRow(rows[0]).n);
    }

    describe("a dispute above the gift", () => {
      it.each([true, false])(
        "books the refund, its return and the loss that takes the returned money too, and stands as Giving does before and after the dispute is won (refund released before the loss: %s)",
        (releasedFirst) =>
          inTx(db, async () => {
            const { org, gift } = await settledBooks();
            const id = await refunded(db, org, gift, 3500, dayIn(-1, 5));

            if (releasedFirst) {
              await releaseRefunds(db, org);
            }

            const dispute = await lost(org, gift, 15_000, dayIn(-1, 10));
            await expect(leftInGiving(gift.gift)).resolves.toStrictEqual({
              left: 0,
              lost: 6500,
            });
            await refundFailed(db, org, gift, 3500, dayIn(-1, 15), id);

            if (!releasedFirst) {
              await releaseRefunds(db, org);
            }

            await releaseRefunds(db, org);

            const change = (cents: number) => [
              [
                "contribution_income",
                org.fund,
                cents,
                "without_donor_restrictions",
              ],
              ["processor_clearing", org.fund, -cents, "not_applicable"],
            ];

            await expect(bookedFor(db, gift.gift)).resolves.toStrictEqual([
              { event: "refund", date: dayIn(-1, 5), lines: change(-3500) },
              {
                event: "refund_returned",
                date: dayIn(-1, 15),
                lines: change(3500),
              },
            ]);
            await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual(
              [],
            );
            await expect(leftInGiving(gift.gift)).resolves.toStrictEqual({
              left: 0,
              lost: 10_000,
            });
            await expect(giftsChanged(org)).resolves.toBe(0);
            await expect(stateOf(db, org)).resolves.toStrictEqual([]);

            await givingKit(db).dispute(org, gift.stage, {
              status: "won",
              cents: 15_000,
              at: noonOf(dayIn(-1, 20)),
              created: noonOf(dayIn(-1, 10)),
              id: dispute.id,
            });
            await expect(leftInGiving(gift.gift)).resolves.toMatchObject({
              left: 10_000,
            });
            await expect(giftsChanged(org)).resolves.toBe(1);
            await releaseRefunds(db, org);
            await expect(giftsChanged(org)).resolves.toBe(0);
            await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual(
              [["revenue", 10_000]],
            );
          }),
      );

      it("treats the card fee like any other line: its own Fund gives and gets back", () =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const fees = await feeFund(db, org);

          const gift = await giftOn(db, org, GIVEN, [
            { amount: 10_000, fund: org.fund },
            { amount: 300, fund: fees, fee: true },
          ]);

          await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, {
            p_donor_restriction: PLAIN.donor_restriction,
            p_support_condition: PLAIN.support_condition,
            p_held_as: PLAIN.held_as,
          });
          await released(db, org, {}, month(-2));
          const id = await refunded(db, org, gift, 5150, dayIn(-2, 15));
          await releaseRefunds(db, org);
          await lost(org, gift, 10_300, dayIn(-2, 18));
          await refundFailed(db, org, gift, 5150, dayIn(-2, 20), id);
          await releaseRefunds(db, org);

          const both = (sign: 1 | -1) => [
            [
              "contribution_income",
              org.fund,
              5000 * sign,
              "without_donor_restrictions",
            ],
            [
              "contribution_income",
              fees,
              150 * sign,
              "without_donor_restrictions",
            ],
            ["processor_clearing", org.fund, -5000 * sign, "not_applicable"],
            ["processor_clearing", fees, -150 * sign, "not_applicable"],
          ];

          const booked = await bookedFor(db, gift.gift);
          expect(booked.map(({ event }) => event)).toStrictEqual([
            "refund",
            "refund_returned",
          ]);
          expect(booked.map(({ lines }) => new Set(lines))).toStrictEqual([
            new Set(both(-1)),
            new Set(both(1)),
          ]);
          await expect(leftInGiving(gift.gift)).resolves.toStrictEqual({
            left: 0,
            lost: 10_300,
          });
          await expect(giftsChanged(org)).resolves.toBe(0);
          await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual(
            [],
          );
        }));
    });

    describe("a restriction", () => {
      it("falls short by the refund and the loss together, and by the same when the refund fails and the dispute takes that money too", () =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const gift = await giftOn(db, org, dayIn(-1, 5));
          await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, {
            p_donor_restriction: RESTRICTED.donor_restriction,
            p_support_condition: RESTRICTED.support_condition,
            p_held_as: RESTRICTED.held_as,
            p_ends_by: "purpose",
          });
          await released(db, org, {}, month(-1));
          const wells = { fund: org.fund, key: NO_WORDS_TO_A_FUND };

          const cost = await posted(db, org, {
            entry_date: month(0),
            entry_kind: "ordinary",
            reason: "A well.",
            reference: null,
            correction: null,
            corrects_entry_id: null,
            lines: spending(
              {
                bank: await accountFor(db, org, "bank"),
                expense: await accountFor(db, org, "expense"),
              },
              org.fund,
              8000,
            ),
          });

          await releasedFrom(db, org, wells, [{ entry: cost, cents: 8000 }]);
          const id = await refunded(db, org, gift, 4000, dayIn(-1, 10));
          await lost(org, gift, 15_000, dayIn(-1, 12));
          await expect(refundReview(db, org)).resolves.toMatchObject({
            shortfalls: [{ fund_id: org.fund, amount: 8000 }],
          });
          await releaseRefunds(db, org);
          await expect(heldIn(db, org, wells)).resolves.toMatchObject({
            held: -8000,
          });
          await expect(giftsChanged(org)).resolves.toBe(0);
          await refundFailed(db, org, gift, 4000, dayIn(-1, 15), id);
          await expect(refundReview(db, org)).resolves.toMatchObject({
            shortfalls: [],
          });
          await releaseRefunds(db, org);
          await expect(heldIn(db, org, wells)).resolves.toMatchObject({
            held: -8000,
          });
          await expect(leftInGiving(gift.gift)).resolves.toStrictEqual({
            left: 0,
            lost: 10_000,
          });
        }));
    });

    describe("a bank statement", () => {
      it("matches the entry of the bank account and not a refund of the same day and amount, and stays finished when refunds go into its month", () =>
        inTx(db, async () => {
          const { org, gift } = await settledBooks();
          const books = await deskOn(db, org, org.fund, org.fund);
          const id = await refunded(db, org, gift, 3500, dayIn(-2, 15));
          await releaseRefunds(db, org);

          const printing = await moved(
            db,
            books,
            org.fund,
            dayIn(-2, 15),
            -3500,
          );

          await settleCommitChecks(db);
          await imported(db, books, [
            bankRow(dayIn(-2, 15), -3500, "Printing"),
          ]);

          const statement = await begun(db, org, books.bank, {
            end_date: lastDay(-2),
            closing_balance: -3500,
          });

          await expect(
            listed(db, org, statement, "books"),
          ).resolves.toMatchObject([{ entry_id: printing, amount: -3500 }]);
          await expect(
            match(db, org, statement, [
              together(
                [await bankId(db, org, statement, "Printing")],
                [{ entry: printing }],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            settle(db, org, statement, "finish"),
          ).resolves.toMatchObject(APPLIED);

          await refundFailed(db, org, gift, 3500, dayIn(-2, 20), id);
          await releaseRefunds(db, org);
          await refunded(db, org, gift, 2000, dayIn(-2, 25));
          await releaseRefunds(db, org);
          await expect(
            bookedFor(db, gift.gift).then((all) => all.map((one) => one.date)),
          ).resolves.toStrictEqual([
            dayIn(-2, 15),
            dayIn(-2, 20),
            dayIn(-2, 25),
          ]);

          const fees = await feeFund(db, org);

          const withFee = await giftOn(db, org, dayIn(-2, 26), [
            { amount: 10_000, fund: org.fund },
            { amount: 300, fund: fees, fee: true },
          ]);

          await released(db, org, {}, month(-2));
          await refunded(db, org, withFee, 10_300, dayIn(-2, 27));
          await releaseRefunds(db, org);
          await expect(standingOf(db, org, withFee.gift)).resolves.toEqual([]);
          await expect(shown(db, org, statement)).resolves.toMatchObject({
            state: "finished",
            figures: { book_balance: -3500, books_off: 0, refusals: [] },
          });
        }));
    });

    describe("a withdrawal of a dispute that starts no hold", () => {
      async function openingWith(taken: string) {
        const org = await givingKit(db).books({
          confirmed: false,
          ready: true,
        });

        await grantAllEntities(db, org.admin);
        await saved(db, org, []);
        await confirmNativePolicy(db, org);
        const gift = await giftOn(db, org, dayIn(-4, 5));
        const refund = await refunded(db, org, gift, 4000, dayIn(-4, 10));

        const tell = async (status: string, date: string, more = {}) =>
          await settleKit(db).dispute(
            { A: org, pi: gift.stage.pi },
            {
              id: `dp_${gift.gift.replaceAll("-", "")}`,
              amount: 15_000,
              created: secondsAt(noonOf(dayIn(-4, 12))),
              status,
              ...more,
            } satisfies JsonObject,
            secondsAt(noonOf(date)),
          );

        await tell("needs_response", dayIn(-4, 12), {
          balance_transactions: [
            {
              id: "txn_taken",
              amount: -15_000,
              created: secondsAt(noonOf(taken)),
            },
          ],
        });
        await tell("prevented", dayIn(-4, 14));
        await saved(db, org, UNNAMED(org), {
          answers: opensIn(month(-3)),
          attested: true,
        });
        const { data } = await open(db, org);

        return { org, gift, refund, answer: readRow(data) };
      }

      it("stops an opening that it comes after, although the refund and the hold are from before it", () =>
        inTx(db, async () => {
          const { answer } = await openingWith(dayIn(-3, 5));
          expect(answer).toMatchObject(CHANGED);
        }));

      it("lets an opening after it hold the refund, which then gets no release, and holds back its later return", () =>
        inTx(db, async () => {
          const { org, gift, refund, answer } = await openingWith(
            dayIn(-4, 13),
          );

          expect(answer).toMatchObject(APPLIED);
          await mapFunds(db, org);
          await confirmCorrections(db, org, FIRST_OPEN);
          await expect(refundReview(db, org)).resolves.toMatchObject({
            refunds: [],
            in_the_opening: 1,
          });
          await refundFailed(db, org, gift, 4000, dayIn(-1, 5), refund);
          await expect(stateOf(db, org)).resolves.toStrictEqual(
            waitsFor("returned_after_the_opening", "refund_returned"),
          );
          await expect(bookedFor(db, gift.gift)).resolves.toStrictEqual([]);
        }));
    });
  },
);
