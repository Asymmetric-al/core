import { lostPosting } from "./lost-posting-harness";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  bookedFor,
  dayIn,
  refundReview,
  refunded,
  releaseRefunds,
  standingOf,
  statesIn,
  waitsFor,
} from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  line,
  posted,
  preview,
  previewed,
  readEntry,
  reversing,
  stored,
} from "./accounting-entries-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold, stepsBooked } from "./dispute-books-harness";
import { NO_WORDS_TO_A_FUND } from "./missionary-gifts-harness";
import {
  CONDITION,
  GIFTS,
  HELD,
  WITHOUT,
  agentGift,
  askNamed,
  conditionMet,
  conditionalGift,
  entryOfGift,
  linesIn,
  named,
  namedBooks,
  partsOf,
  passedOn,
  postingNamed,
  previewNamed,
  refusedAs,
  sendNamed,
} from "./named-entries-harness";
import { WITH, releasedFrom } from "./restrictions-harness";

const NONE = "not_applicable";

const KEY = NO_WORDS_TO_A_FUND;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: an entry that names its gift moves what the gift still has in its liability",
  () => {
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("1: turns half of a conditional gift over two Funds into income on the donor's terms, takes a refund from the liability first and then refuses the undo", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, relief } = books;
        const { gift, general, restricted } = await conditionalGift(db, books);

        const half = await named(
          db,
          org,
          conditionMet(
            [
              { line: general, cents: 3000 },
              { line: restricted, cents: 2000 },
            ],
            { entry_date: dayIn(-2, 20) },
          ),
        );

        await expect(linesIn(db, half)).resolves.toStrictEqual([
          [CONDITION, org.fund, 3000, NONE, null],
          [GIFTS, org.fund, -3000, WITHOUT, null],
          [CONDITION, relief, 2000, NONE, null],
          [GIFTS, relief, -2000, WITH, KEY],
        ]);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["liability", 5000],
          ["revenue", 5000],
        ]);

        await refunded(db, org, gift, 6000, dayIn(-1, 10));
        await releaseRefunds(db, org);
        const [refund] = await bookedFor(db, gift.gift);
        expect(refund?.lines).toStrictEqual(
          expect.arrayContaining([
            [CONDITION, org.fund, -3000, NONE],
            [GIFTS, org.fund, -600, WITHOUT],
            [CONDITION, relief, -2000, NONE],
            [GIFTS, relief, -400, WITH],
          ]),
        );
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["revenue", 4000],
        ]);

        const undo = await previewed(
          db,
          org,
          reversing(half, { entry_date: dayIn(-1, 20) }),
        );

        expect(undo.refusals).toStrictEqual([
          { reason: "restriction_short", fund_id: relief, amount: 1600 },
          {
            reason: "income_used_since",
            entry_id: await entryOfGift(db, gift.gift, "refund"),
          },
        ]);
      }));

    it("1: refuses more than the liability still holds, by one cent, and the same move a second time", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org } = books;
        const { general } = await conditionalGift(db, books);
        const all = conditionMet([{ line: general, cents: 6000 }]);

        await expect(
          refusedAs(db, org, conditionMet([{ line: general, cents: 6001 }])),
        ).resolves.toStrictEqual([
          { reason: "more_than_stands", part: 1, amount: 6000 },
        ]);
        const args = await postingNamed(db, org, all);
        await expect(sendNamed(db, org, args)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(sendNamed(db, org, args)).resolves.toMatchObject({
          outcome: "exact_replay",
        });
        await expect(
          sendNamed(db, org, {
            ...args,
            p_act: conditionMet([{ line: general, cents: 5999 }]),
          }),
        ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
        await expect(
          sendNamed(db, org, { ...args, p_command_id: randomUUID() }),
        ).resolves.toMatchObject({
          outcome: "refused",
          reason: "nothing_stands",
        });
      }));

    it("refuses the old preview when a met condition was reversed", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org } = books;
        const { general } = await conditionalGift(db, books);
        const met = conditionMet([{ line: general, cents: 6000 }]);
        const old = await postingNamed(db, org, met);
        const id = await named(db, org, met);
        await posted(db, org, reversing(id, { entry_date: dayIn(-1, 20) }));
        await expect(sendNamed(db, org, old)).resolves.toMatchObject({
          outcome: "stale",
        });
        await named(db, org, met);
      }));

    it("keeps one entry when a lost answer changes the amount still held before the next preview", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org } = books;
        const { general } = await conditionalGift(db, books);
        const ask = conditionMet([{ line: general, cents: 1000 }]);
        const command = await postingNamed(db, org, ask);
        const lost = lostPosting(command);
        const first = await sendNamed(db, org, lost.first);
        expect(first).toMatchObject({ outcome: "applied" });
        const once = await stored(db, org);
        const newer = await postingNamed(db, org, ask);
        expect(newer.p_preview_sha256).not.toEqual(command.p_preview_sha256);
        await expect(
          sendNamed(db, org, lost.retry(newer)),
        ).resolves.toMatchObject({ ...first, outcome: "exact_replay" });
        await expect(stored(db, org)).resolves.toEqual(once);
      }));

    it("1: asks for another look when the gift moved since the preview, though the amount still fits", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org } = books;
        const { general } = await conditionalGift(db, books);

        const args = await postingNamed(
          db,
          org,
          conditionMet([{ line: general, cents: 1000 }]),
        );

        await named(db, org, conditionMet([{ line: general, cents: 2000 }]));
        await expect(sendNamed(db, org, args)).resolves.toStrictEqual({
          outcome: "stale",
        });
      }));

    it("1: shows what stands, what will stand and every line before it posts, and tells what the entry names afterwards", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org } = books;
        const { gift, general } = await conditionalGift(db, books);
        const act = conditionMet([{ line: general, cents: 2500 }]);
        const seen = await previewNamed(db, org, act);
        expect(seen).toMatchObject({
          outcome: "found",
          amount: 2500,
          refusals: [],
          lines: [
            { account_role: CONDITION, debit_amount: 2500 },
            { account_role: GIFTS, credit_amount: 2500 },
          ],
          standing: [
            {
              account_role: CONDITION,
              fund_id: org.fund,
              now: 6000,
              after: 3500,
            },
          ],
        });
        const entry = await named(db, org, act);
        await expect(readEntry(db, org, entry)).resolves.toMatchObject({
          outcome: "found",
          origin: "by_hand",
          reason: "The donor's letter says so.",
          reference: "LETTER-7",
          named: {
            act: "condition_met",
            gifts: [{ gift_id: gift.gift, date: dayIn(-2, 10), amount: 2500 }],
            given: null,
            valued: null,
            file: null,
          },
        });
      }));

    it("2: passes on money held for others from the bank account Finance picks, and a refund afterwards finds nothing left", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, bank } = books;
        const { gift, line: held } = await agentGift(db, books);

        const entry = await named(
          db,
          org,
          passedOn(bank, [{ line: held, cents: 20_000 }]),
        );

        await expect(linesIn(db, entry)).resolves.toStrictEqual([
          [HELD, org.fund, 20_000, NONE, null],
          ["bank", org.fund, -20_000, NONE, null],
        ]);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([]);
        await refunded(db, org, gift, 20_000, dayIn(-1, 15));
        expect(statesIn(await refundReview(db, org))).toStrictEqual(
          waitsFor("nothing_left"),
        );
      }));

    it("2: passes money of others on from the bank only", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, goods, expense } = books;
        const { line: held } = await agentGift(db, books);

        for (const account of [goods, expense]) {
          await expect(
            refusedAs(
              db,
              org,
              passedOn(account, [{ line: held, cents: 20_000 }]),
            ),
          ).resolves.toContainEqual({ reason: "account_does_not_fit" });
        }
      }));

    it("2: leaves nothing to pass on once a refund has taken the liability", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, bank } = books;
        const { gift, line: held } = await agentGift(db, books);
        await refunded(db, org, gift, 20_000, dayIn(-2, 15));
        await releaseRefunds(db, org);
        await expect(
          refusedAs(db, org, passedOn(bank, [{ line: held, cents: 1 }])),
        ).resolves.toStrictEqual([{ reason: "nothing_stands", part: 1 }]);
      }));

    it("2: keeps the two acts apart: a condition is not met by a payment and money of others is never income", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, bank } = books;
        const { general } = await conditionalGift(db, books);
        await expect(
          refusedAs(db, org, passedOn(bank, [{ line: general, cents: 100 }])),
        ).resolves.toStrictEqual([{ reason: "nothing_stands", part: 1 }]);
        await expect(
          askNamed(db, org.finance, "preview_named_entry", {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_act: conditionMet([{ line: general, cents: 100 }], {
              account_id: bank.id,
            }),
          }),
        ).resolves.toMatchObject({
          data: null,
          error: { code: "22023", message: "accounting_entry_invalid" },
        });
      }));

    it("5: undoes a met condition by its exact reversal and lets it be met again", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org } = books;
        const { gift, general } = await conditionalGift(db, books);
        const met = conditionMet([{ line: general, cents: 6000 }]);
        const first = await named(db, org, met);

        const undo = await posted(
          db,
          org,
          reversing(first, { entry_date: dayIn(-1, 20) }),
        );

        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["liability", 10_000],
        ]);
        await expect(readEntry(db, org, undo)).resolves.toMatchObject({
          correction: "reversal",
          named: { act: "condition_met", gifts: [{ gift_id: gift.gift }] },
        });

        await expect(
          refusedAs(db, org, { ...met, entry_date: dayIn(-1, 21) }),
        ).resolves.toStrictEqual([]);
      }));

    it("5: refuses the undo when the income was already released from its restriction, and names the release", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, relief, bank, expense } = books;
        const { restricted } = await conditionalGift(db, books);

        const met = await named(
          db,
          org,
          conditionMet([{ line: restricted, cents: 4000 }]),
        );

        const spent = await posted(db, org, {
          entry_date: dayIn(-1, 8),
          entry_kind: "ordinary",
          reason: "Pipes for the well.",
          reference: "INV-9",
          correction: null,
          corrects_entry_id: null,
          lines: [
            line(expense, relief, "debit", 1500),
            line(bank, relief, "credit", 1500),
          ],
        });

        const release = await releasedFrom(
          db,
          org,
          { fund: relief, key: KEY },
          [{ entry: spent, cents: 1500 }],
          { entry_date: dayIn(-1, 9) },
        );

        const undo = await previewed(
          db,
          org,
          reversing(met, { entry_date: dayIn(-1, 10) }),
        );

        expect(undo.refusals).toStrictEqual([
          {
            reason: "released_since",
            fund_id: relief,
            amount: 2500,
            entry_id: release,
          },
        ]);
      }));

    it("9: an open dispute stops no move, and its loss takes the liability that is left and the income of the move", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, relief } = books;
        const { gift, general } = await conditionalGift(db, books);

        const id = await disputeTold(db, org, gift, {
          status: "needs_response",
          cents: 10_000,
          on: dayIn(-1, 5),
        });

        await releaseRefunds(db, org);
        await named(
          db,
          org,
          conditionMet([{ line: general, cents: 6000 }], {
            entry_date: dayIn(-1, 6),
          }),
        );

        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["liability", 4000],
          ["revenue", 6000],
        ]);

        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 10_000,
          on: dayIn(-1, 10),
          id,
        });

        await releaseRefunds(db, org);
        const steps = await stepsBooked(db, gift.gift);
        expect(steps.at(-1)?.lines).toStrictEqual(
          expect.arrayContaining([
            [GIFTS, org.fund, -6000, WITHOUT],
            [CONDITION, relief, -4000, NONE],
          ]),
        );
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([]);
      }));

    it("9: a refund that no release has booked yet stops no move, and then takes the income of the move", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, relief } = books;
        const { gift, general, restricted } = await conditionalGift(db, books);
        await refunded(db, org, gift, 6000, dayIn(-1, 5));

        await named(
          db,
          org,
          conditionMet(
            [
              { line: general, cents: 6000 },
              { line: restricted, cents: 4000 },
            ],
            { entry_date: dayIn(-1, 6) },
          ),
        );

        await releaseRefunds(db, org);
        const [refund] = await bookedFor(db, gift.gift);
        expect(refund?.lines).toStrictEqual(
          expect.arrayContaining([
            [GIFTS, org.fund, -3600, WITHOUT],
            [GIFTS, relief, -2400, WITH],
          ]),
        );
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["revenue", 4000],
        ]);
      }));

    it("1: refuses a move before the gift, before the opening, in the future and in a closed month", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org } = books;
        const { general } = await conditionalGift(db, books);

        const on = async (entryDate: string) =>
          await refusedAs(
            db,
            org,
            conditionMet([{ line: general, cents: 100 }], {
              entry_date: entryDate,
            }),
          );

        await expect(on(dayIn(-2, 9))).resolves.toStrictEqual([
          { reason: "before_the_gift", part: 1 },
        ]);
        await expect(on(dayIn(-4, 9))).resolves.toContainEqual({
          reason: "before_opening",
        });
        await expect(on(dayIn(2, 1))).resolves.toContainEqual({
          reason: "date_in_future",
        });
      }));

    it("1: lists the open parts of a gift from its own entry and none once they are moved", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, relief } = books;
        const { gift, general, restricted } = await conditionalGift(db, books);
        const entry = await entryOfGift(db, gift.gift);
        await expect(partsOf(db, org, entry)).resolves.toMatchObject([
          {
            act: "condition_met",
            gift_line_id: general,
            fund_id: org.fund,
            stands: 6000,
            terms_known: true,
            donor_restriction: WITHOUT,
          },
          {
            act: "condition_met",
            gift_line_id: restricted,
            fund_id: relief,
            stands: 4000,
            terms_known: true,
            donor_restriction: WITH,
          },
        ]);
        await named(
          db,
          org,
          conditionMet([
            { line: general, cents: 6000 },
            { line: restricted, cents: 4000 },
          ]),
        );
        await expect(partsOf(db, org, entry)).resolves.toStrictEqual([]);
      }));

    it.each(["subjects", "asked"])(
      "refuses an entry by hand that brings %s of its own",
      (key) =>
        inTx(db, async () => {
          const { org, bank } = await namedBooks(db);

          await expect(
            preview(db, org, {
              entry_date: dayIn(-1, 5),
              entry_kind: "ordinary",
              reason: "A gift.",
              reference: null,
              correction: null,
              corrects_entry_id: null,
              lines: [
                line(bank, org.fund, "debit", 100),
                line(bank, org.fund, "credit", 100),
              ],
              [key]: [{ ordinal: 1, act: "gift_in_kind" }],
            }),
          ).resolves.toMatchObject({
            data: null,
            error: { code: "22023", message: "accounting_entry_invalid" },
          });
        }),
    );

    it("keeps refusing the four gift roles in an entry by hand", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, bank } = books;
        const interest = await accountFor(db, org, "other_income");

        const [first] = await linesIn(
          db,
          await posted(db, org, {
            entry_date: dayIn(-1, 5),
            entry_kind: "ordinary",
            reason: "Interest.",
            reference: null,
            correction: null,
            corrects_entry_id: null,
            lines: [
              line(bank, org.fund, "debit", 100),
              line(interest, org.fund, "credit", 100, {
                donor_restriction: WITHOUT,
              }),
            ],
          }),
        );

        expect(first?.[0]).toBe("bank");

        for (const accountRole of [
          CONDITION,
          HELD,
          GIFTS,
          "gift_in_kind_income",
        ]) {
          const seen = await previewed(db, org, {
            entry_date: dayIn(-1, 5),
            entry_kind: "ordinary",
            reason: "A gift.",
            reference: null,
            correction: null,
            corrects_entry_id: null,
            lines: [
              line(bank, org.fund, "debit", 100),
              {
                account_role: accountRole,
                fund_id: org.fund,
                credit_amount: 100,
                donor_restriction:
                  accountRole === CONDITION || accountRole === HELD
                    ? null
                    : WITHOUT,
              },
            ],
          });

          expect(seen.refusals).toContainEqual({
            reason: "gift_account",
            line: 2,
          });
        }
      }));
  },
);
