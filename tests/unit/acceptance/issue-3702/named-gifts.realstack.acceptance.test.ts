import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  line,
  posted,
  previewed,
  readEntry,
  reversing,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import {
  NO_WORDS_TO_A_FUND,
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
} from "./missionary-gifts-harness";
import {
  GIFTS,
  FOR_OTHERS,
  HELD,
  OWN,
  RESTRICTED,
  WITHOUT,
  askNamed,
  choicesOf,
  fromHistory,
  givesGoods,
  importedGift,
  inKind,
  linesIn,
  named,
  namedBooks,
  ownIn,
  postingNamed,
  previewNamed,
  refusedAs,
  sendNamed,
  settleNamed,
} from "./named-entries-harness";
import type { NamedBooks } from "./named-entries-harness";
import {
  FOR_A_PURPOSE,
  answered,
  lineKey,
  onlyLine,
  placed,
} from "./placed-gifts-harness";
import {
  callOpenings,
  kept,
  openingOrg,
  rowsIn,
  uploaded,
} from "./openings-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { released } from "./posted-gifts-harness";
import { behindTheGuards } from "./restore-check-harness";
import {
  mayOnlyLook,
  WITH,
  centsHeld,
  decideTerms,
  releasedFrom,
} from "./restrictions-harness";

const NONE = "not_applicable";

const IN_KIND = "gift_in_kind_income";

const PROGRAM = {
  expense_function: "program",
  activity_region: "united_states",
};

const feeOf = (
  { org, expense }: NamedBooks,
  cents: number,
  extra: JsonObject = {},
): JsonObject => ({
  amount: cents,
  fund_id: org.fund,
  account_id: expense.id,
  ...PROGRAM,
  ...extra,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: gifts that no release books: in kind, and from another system",
  () => {
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("3: books a gift in kind that is used at once as an expense of its function, one that is kept as an asset, and one with a restriction", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, relief, expense, goods, equipment } = books;

        const used = await named(
          db,
          org,
          inKind(expense, org.fund, 12_500, PROGRAM),
        );

        await expect(linesIn(db, used)).resolves.toStrictEqual([
          ["expense", org.fund, 12_500, WITHOUT, null],
          [IN_KIND, org.fund, -12_500, WITHOUT, null],
        ]);
        await expect(
          named(db, org, inKind(equipment, org.fund, 900_000)).then((entry) =>
            linesIn(db, entry),
          ),
        ).resolves.toStrictEqual([
          ["property_and_equipment", org.fund, 900_000, NONE, null],
          [IN_KIND, org.fund, -900_000, WITHOUT, null],
        ]);

        const wells = await decideTerms(db, org, relief, "Wells", "purpose");

        const pipes = await named(
          db,
          org,
          inKind(goods, relief, 64_000, {
            donor_restriction: WITH,
            restriction_key: wells.key,
          }),
        );

        await expect(linesIn(db, pipes)).resolves.toStrictEqual([
          ["other_asset", relief, 64_000, NONE, null],
          [IN_KIND, relief, -64_000, WITH, wells.key],
        ]);
        await expect(centsHeld(db, org, wells)).resolves.toBe(64_000);

        const built = await posted(db, org, {
          entry_date: dayIn(-1, 8),
          entry_kind: "ordinary",
          reason: "Pipes laid.",
          reference: "SITE-2",
          correction: null,
          corrects_entry_id: null,
          lines: [
            line(expense, relief, "debit", 24_000),
            line(goods, relief, "credit", 24_000),
          ],
        });

        const release = await releasedFrom(
          db,
          org,
          wells,
          [{ entry: built, cents: 24_000 }],
          { entry_date: dayIn(-1, 9) },
        );

        const undo = await previewed(
          db,
          org,
          reversing(pipes, { entry_date: dayIn(-1, 10) }),
        );

        expect(undo.refusals).toStrictEqual([
          {
            reason: "released_since",
            fund_id: relief,
            amount: 40_000,
            entry_id: release,
          },
        ]);
      }));

    it("3: never books a gift in kind against the bank, and asks what was given, how it was valued, its function and its evidence", () =>
      inTx(db, async () => {
        const { org, relief, bank, expense, goods } = await namedBooks(db);
        const payable = await accountFor(db, org, "payable");

        for (const account of [bank, payable]) {
          await expect(
            refusedAs(db, org, inKind(account, org.fund, 100)),
          ).resolves.toContainEqual({ reason: "account_does_not_fit" });
        }

        await expect(
          refusedAs(
            db,
            org,
            inKind(goods, org.fund, 100, { given: " ", valued: null }),
          ),
        ).resolves.toStrictEqual([
          { reason: "given_missing" },
          { reason: "valued_missing" },
        ]);
        await expect(
          refusedAs(
            db,
            org,
            inKind(goods, org.fund, 100, {
              given: "x".repeat(501),
              valued: "one\ntwo",
            }),
          ),
        ).resolves.toStrictEqual([
          { reason: "given_too_long" },
          { reason: "valued_malformed" },
        ]);
        await expect(
          refusedAs(
            db,
            org,
            inKind(goods, org.fund, 100, { reference: null, file_id: null }),
          ),
        ).resolves.toStrictEqual([{ reason: "evidence_missing" }]);
        await expect(
          refusedAs(db, org, inKind(expense, org.fund, 100)),
        ).resolves.toStrictEqual([
          { reason: "expense_function_needed", line: 1 },
          { reason: "activity_region_needed", line: 1 },
        ]);
        await expect(
          refusedAs(
            db,
            org,
            inKind(goods, relief, 100, { donor_restriction: WITH }),
          ),
        ).resolves.toStrictEqual([
          { reason: "restriction_not_named", line: 2 },
        ]);
        await expect(
          refusedAs(
            db,
            org,
            inKind(goods, relief, 100, {
              donor_restriction: WITH,
              restriction_key: "a".repeat(64),
            }),
          ),
        ).resolves.toStrictEqual([{ reason: "restriction_unknown", line: 2 }]);

        for (const broken of [
          { amount: 0 },
          { amount: null },
          { amount: "12.50" },
          { gift_id: randomUUID() },
          { donor: "A name" },
          { missionary_id: randomUUID() },
        ]) {
          await expect(
            askNamed(db, org.finance, "preview_named_entry", {
              p_tenant_id: org.tenant,
              p_legal_entity_id: org.entity,
              p_act: inKind(goods, org.fund, 100, broken),
            }),
          ).resolves.toMatchObject({
            data: null,
            error: { code: "22023", message: "accounting_entry_invalid" },
          });
        }
      }));

    it("3: puts a gift in kind into no restriction of one placed gift or of gifts toward missionaries", () =>
      inTx(db, async () => {
        const { org, relief, goods } = await namedBooks(db);
        const ada = await addMissionary(db, org, "Ada Field");
        await assigned(db, org, { [ada]: relief });

        const { gift } = await placed(
          db,
          org,
          dayIn(-2, 5),
          [{ amount: 5000 }],
          [{ amount: 5000, fund: relief }],
        );

        const key = lineKey(await onlyLine(db, gift));
        await answered(db, org, relief, [key], FOR_A_PURPOSE);
        await giftOn(db, org, dayIn(-2, 6), [
          { amount: 5000, missionary: ada },
        ]);
        await decided(db, org, relief, NO_WORDS_TO_MISSIONARIES, RESTRICTED);
        await released(db, org, {}, month(-2));

        for (const restriction_key of [key, NO_WORDS_TO_MISSIONARIES]) {
          await expect(
            centsHeld(db, org, { fund: relief, key: restriction_key }),
          ).resolves.toBe(5000);
          await expect(
            refusedAs(
              db,
              org,
              inKind(goods, relief, 2000, {
                donor_restriction: WITH,
                restriction_key,
              }),
            ),
          ).resolves.toStrictEqual([
            { reason: "restriction_unknown", line: 2 },
          ]);
        }
      }));

    it("3: keeps the evidence file with the entry, opens it only for who may set up the books, and takes nobody else's file", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, goods } = books;
        const file = await uploaded(db, org.finance);

        const entry = await named(
          db,
          org,
          inKind(goods, org.fund, 100, { file_id: file, reference: null }),
        );

        await expect(readEntry(db, org, entry)).resolves.toMatchObject({
          named: {
            act: "gift_in_kind",
            given: "Two hundred blankets",
            valued: "The price of the same blankets in a shop that week",
            file: { file_id: file, content_type: "text/csv" },
            gifts: [],
          },
        });

        const opening = async () =>
          await callOpenings(db, org.finance, "open_opening_file", {
            p_file_id: file,
          });

        expect((await opening()).data).toMatchObject({ opened: true });
        await expect(
          refusedAs(db, org, inKind(goods, org.fund, 200, { file_id: file })),
        ).resolves.toStrictEqual([]);

        const { org: near } = await openingOrg(db);
        const theirs = await kept(db, near);
        const waiting = await uploaded(db, near.finance);
        const colleague = await staff(db, org, "finance");
        const notMine = await uploaded(db, colleague);

        for (const other of [theirs, waiting, notMine, randomUUID()]) {
          await expect(
            refusedAs(
              db,
              org,
              inKind(goods, org.fund, 200, { file_id: other }),
            ),
          ).resolves.toStrictEqual([{ reason: "file_unknown" }]);
        }

        await mayOnlyLook(db);
        await expect(readEntry(db, org, entry)).resolves.toMatchObject({
          named: { file: { file_id: file } },
        });
        await expect(opening()).resolves.toMatchObject({
          data: { opened: false },
        });
      }));

    it("4: books two gifts of another system in one entry that equals the deposit, with what that system kept as a cost of its own", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, relief, bank, expense } = books;
        const wells = NO_WORDS_TO_A_FUND;

        const small = await importedGift(db, org, dayIn(-2, 3), [
          { amount: 5000, fund: org.fund },
        ]);

        const split = await importedGift(db, org, dayIn(-2, 4), [
          { amount: 7000, fund: org.fund },
          { amount: 5000, fund: relief },
        ]);

        await ownIn(db, org, org.fund);
        await decided(db, org, relief, wells, RESTRICTED);

        const act = fromHistory(bank, [split, small], {
          fee: feeOf(books, 340),
        });

        const seen = await previewNamed(db, org, act);
        expect(seen).toMatchObject({ refusals: [], amount: 17_000 });
        const entry = await named(db, org, act);
        const lines = await linesIn(db, entry);
        expect(lines.filter(([, fund]) => fund === org.fund)).toStrictEqual([
          ["bank", org.fund, 11_660, NONE, null],
          ["expense", org.fund, 340, WITHOUT, null],
          [GIFTS, org.fund, -5000, WITHOUT, null],
          [GIFTS, org.fund, -7000, WITHOUT, null],
        ]);
        expect(lines.filter(([, fund]) => fund === relief)).toStrictEqual([
          ["bank", relief, 5000, NONE, null],
          [GIFTS, relief, -5000, WITH, wells],
        ]);
        expect(expense.id).not.toBe(bank.id);
        await expect(readEntry(db, org, entry)).resolves.toMatchObject({
          named: {
            act: "gift_from_history",
            gifts: [
              { gift_id: small, date: dayIn(-2, 3), amount: 5000 },
              { gift_id: split, date: dayIn(-2, 4), amount: 12_000 },
            ],
          },
        });
      }));

    it.each([
      { kind: "restricted", terms: RESTRICTED, income: GIFTS },
      { kind: "held for others", terms: FOR_OTHERS, income: HELD },
    ])(
      "keeps a $kind gift whole when General pays the fee of another system, including undo",
      ({ terms, income }) =>
        inTx(db, async () => {
          const books = await namedBooks(db);
          const { org, relief, bank } = books;
          await confirmNativePolicy(db, org, {
            gifts_held_as_agent: "accepted_terms_decide",
          });
          await decided(db, org, relief, NO_WORDS_TO_A_FUND, terms);

          const gift = await importedGift(db, org, dayIn(-2, 3), [
            { amount: 3333, fund: relief },
          ]);

          const asking = (fund: string) =>
            fromHistory(bank, [gift], {
              fee: feeOf(books, 333, { fund_id: fund }),
            });

          await expect(
            refusedAs(db, org, asking(relief)),
          ).resolves.toContainEqual({
            reason: "fee_fund_unavailable",
            fund_id: relief,
          });
          const entry = await named(db, org, asking(org.fund));
          const lines = await linesIn(db, entry);
          expect(lines).toHaveLength(4);
          expect(lines).toStrictEqual(
            expect.arrayContaining([
              ["bank", relief, 3333, NONE, null],
              [
                income,
                relief,
                -3333,
                income === HELD ? NONE : WITH,
                income === HELD ? null : NO_WORDS_TO_A_FUND,
              ],
              ["expense", org.fund, 333, WITHOUT, null],
              ["bank", org.fund, -333, NONE, null],
            ]),
          );

          const undo = await posted(
            db,
            org,
            reversing(entry, { entry_date: dayIn(-1, 20) }),
          );

          await expect(linesIn(db, undo)).resolves.toStrictEqual(
            lines.map(([account, fund, cents, restriction, key]) => [
              account,
              fund,
              -Number(cents),
              restriction,
              key,
            ]),
          );
        }),
    );

    it("keeps the odd cent in its Fund when the fee exceeds the gifts to General", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, relief, bank } = books;
        const third = await addFund(db, org, "Travel");
        await ownIn(db, org, org.fund, third);
        await decided(db, org, relief, NO_WORDS_TO_A_FUND, RESTRICTED);

        const one = await importedGift(db, org, dayIn(-2, 3), [
          { amount: 1, fund: relief },
        ]);

        const other = await importedGift(db, org, dayIn(-2, 4), [
          { amount: 111, fund: org.fund },
          { amount: 3333, fund: relief },
          { amount: 6555, fund: third },
        ]);

        const act = fromHistory(bank, [one, other], { fee: feeOf(books, 333) });
        const entry = await named(db, org, act);
        const lines = await linesIn(db, entry);
        expect(lines.filter(([roleName]) => roleName === "bank")).toStrictEqual(
          expect.arrayContaining([
            ["bank", relief, 3334, NONE, null],
            ["bank", third, 6555, NONE, null],
            ["bank", org.fund, -222, NONE, null],
          ]),
        );
        expect(lines).toHaveLength(8);
      }));

    it("refuses a fee in a closed Fund outside the gifts", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, bank, relief } = books;
        await ownIn(db, org, org.fund);

        const gift = await importedGift(db, org, dayIn(-2, 3), [
          { amount: 3333, fund: org.fund },
        ]);

        await role(db, null);
        await db.query("UPDATE public.funds SET is_active=false WHERE id=$1", [
          relief,
        ]);

        const asked = fromHistory(bank, [gift], {
          fee: feeOf(books, 333, { fund_id: relief }),
        });

        await expect(refusedAs(db, org, asked)).resolves.toContainEqual({
          reason: "fee_fund_unavailable",
          fund_id: relief,
        });
      }));

    it("4: books each gift of another system once, and again only after its entry was undone", () =>
      inTx(db, async () => {
        const { org, bank, goods } = await namedBooks(db);

        const gift = await importedGift(db, org, dayIn(-2, 3), [
          { amount: 5000, fund: org.fund },
        ]);

        await ownIn(db, org, org.fund);
        const act = fromHistory(bank, [gift]);
        const args = await postingNamed(db, org, act);
        const first = await named(db, org, act);
        await expect(sendNamed(db, org, args)).resolves.toStrictEqual({
          outcome: "refused",
          reason: "gift_already_booked",
          refusals: [
            { reason: "gift_already_booked", gift_id: gift, entry_id: first },
          ],
        });

        const undo = await posted(
          db,
          org,
          reversing(first, { entry_date: dayIn(-1, 20) }),
        );

        await named(db, org, {
          ...fromHistory(goods, [gift]),
          entry_date: dayIn(-1, 21),
        });

        const back = await previewed(
          db,
          org,
          reversing(undo, { entry_date: dayIn(-1, 22) }),
        );

        expect(back.refusals).toStrictEqual([
          { reason: "entry_undone_for_good" },
        ]);
      }));

    it("4: takes only gifts that no release and no opening holds, once somebody decided the terms of their Funds", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, relief, bank } = books;

        const { gift: online } = await giftOn(db, org, dayIn(-2, 6), [
          { amount: 5000 },
        ]);

        const early = await importedGift(db, org, dayIn(-6, 3), [
          { amount: 5000, fund: org.fund },
        ]);

        const late = await importedGift(db, org, dayIn(-1, 9), [
          { amount: 5000, fund: org.fund },
          { amount: 100, fund: relief },
        ]);

        await ownIn(db, org, org.fund);

        const why = async (gifts: string[], extra: JsonObject = {}) =>
          await refusedAs(db, org, fromHistory(bank, gifts, extra));

        await expect(why([online])).resolves.toStrictEqual([
          { reason: "gift_has_release", gift_id: online },
        ]);
        const vans = await addFund(db, org, "Vans");
        await givesGoods(db, vans);

        const card = await giftOn(db, org, dayIn(-2, 7), [
          { amount: 5000, fund: vans },
        ]);

        await expect(why([card.gift])).resolves.toStrictEqual([
          { reason: "gift_has_release", gift_id: card.gift },
        ]);
        await expect(why([early])).resolves.toStrictEqual([
          { reason: "gift_before_opening", gift_id: early },
        ]);
        const unknown = randomUUID();
        await expect(why([unknown])).resolves.toStrictEqual([
          { reason: "gift_unknown", gift_id: unknown },
        ]);
        await expect(why([late])).resolves.toStrictEqual([
          { reason: "before_the_gift", gift_id: late },
          {
            reason: "fund_terms_missing",
            fund_id: relief,
            terms_key: NO_WORDS_TO_A_FUND,
          },
        ]);
        await expect(
          why([late], {
            entry_date: dayIn(-1, 9),
            fee: feeOf(books, 5001),
          }),
        ).resolves.toStrictEqual([
          {
            reason: "fund_terms_missing",
            fund_id: relief,
            terms_key: NO_WORDS_TO_A_FUND,
          },
          { reason: "fee_above_gifts", fund_id: org.fund, amount: 5000 },
        ]);
        await expect(
          why([late], {
            entry_date: dayIn(-1, 9),
            fee: feeOf(books, 10, { account_id: bank.id }),
          }),
        ).resolves.toContainEqual({ reason: "fee_account_does_not_fit" });
      }));

    it("4: books no gift that was voided, is in another currency or whose Fund nobody settled, and lists the last two", () =>
      inTx(db, async () => {
        const { org, bank } = await namedBooks(db);
        const ada = await addMissionary(db, org, "Ada Field");

        const gone = await importedGift(db, org, dayIn(-2, 3), [
          { amount: 5000, fund: org.fund },
        ]);

        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
              entry_kind, amount_delta_cents, source_key)
           SELECT tenant_id, posted_gift_id, id, legal_entity_id, currency, 'void', -amount,
                  gen_random_uuid()
             FROM public.posted_gift_lines WHERE posted_gift_id = $1`,
          [gone],
        );

        const euros = await importedGift(db, org, dayIn(-2, 4), [
          { amount: 5000, fund: org.fund },
        ]);

        await settleNamed(db);
        await behindTheGuards(
          db,
          ["public.posted_gifts"],
          "UPDATE public.posted_gifts SET currency = 'eur' WHERE id = $1",
          [euros],
        );

        const unsettled = await importedGift(db, org, dayIn(-2, 5), [
          { amount: 5000, missionary: ada },
        ]);

        await expect(
          refusedAs(db, org, fromHistory(bank, [unsettled, euros, gone])),
        ).resolves.toStrictEqual([
          { reason: "gift_void", gift_id: gone },
          { reason: "gift_in_other_currency", gift_id: euros },
          { reason: "gift_fund_not_settled", gift_id: unsettled },
        ]);

        expect(
          rowsIn((await choicesOf(db, org, {})).gifts).map(
            ({ gift_id, state }) => [gift_id, state],
          ),
        ).toStrictEqual([
          [euros, "gift_in_other_currency"],
          [unsettled, "gift_recorded_outside_asym"],
        ]);
      }));

    it("4: lists the gifts that wait by day and amount, fifty at a time, and never toward whom", () =>
      inTx(db, async () => {
        const { org, bank, relief } = await namedBooks(db);
        const ada = await addMissionary(db, org, "Ada Field");
        await assigned(db, org, { [ada]: relief });

        const hidden = await importedGift(db, org, dayIn(-2, 2), [
          { amount: 3000, missionary: ada },
        ]);

        await importedGift(db, org, dayIn(-6, 2), [
          { amount: 1000, fund: org.fund },
        ]);
        const many: string[] = [];

        for (let day = 0; day < 51; day += 1) {
          many.push(
            await importedGift(db, org, dayIn(-1, 1 + (day % 20)), [
              { amount: 100 + day, fund: org.fund },
            ]),
          );
        }

        const first = await choicesOf(db, org, {});
        const listed = rowsIn(first.gifts);
        expect(listed).toHaveLength(50);
        expect(listed[0]).toStrictEqual({
          gift_id: hidden,
          date: dayIn(-2, 2),
          amount: 3000,
          state: "gift_recorded_outside_asym",
          entry_id: null,
          in_kind: false,
          requires_asset: false,
          funds: [
            {
              fund_id: relief,
              fund_name: "Clean water",
              amount: 3000,
              toward_missionary: true,
              terms_key: NO_WORDS_TO_MISSIONARIES,
              terms_decided: false,
              own_money: false,
            },
          ],
        });
        expect(first.next_gift_id).toBe(listed[49]?.gift_id);

        const second = await choicesOf(db, org, {
          after: String(first.next_gift_id),
        });

        expect(rowsIn(second.gifts)).toHaveLength(2);
        expect(second.next_gift_id).toBeNull();

        await decided(db, org, relief, NO_WORDS_TO_MISSIONARIES, OWN);
        const act = fromHistory(bank, [hidden]);
        const seen = await previewNamed(db, org, act);
        expect(JSON.stringify([first, seen])).not.toContain(ada);
        const entry = await named(db, org, act);
        await role(db, null);

        const { rows } = await db.query(
          `SELECT missionary_id FROM private.accounting_entry_lines
            WHERE entry_id = $1 AND account_role = 'contribution_income'`,
          [entry],
        );

        expect(rows).toStrictEqual([{ missionary_id: ada }]);
        expect(JSON.stringify(await readEntry(db, org, entry))).not.toContain(
          ada,
        );
        expect(
          rowsIn((await choicesOf(db, org, {})).gifts).map(
            ({ gift_id }) => gift_id,
          ),
        ).not.toContain(hidden);
      }));

    it("8: names no gift and no file of another organization, and answers only who may set up the books", () =>
      inTx(db, async () => {
        const { org, bank } = await namedBooks(db);
        const near = await namedBooks(db);

        const theirs = await importedGift(db, near.org, dayIn(-2, 3), [
          { amount: 5000, fund: near.org.fund },
        ]);

        await expect(
          refusedAs(db, org, fromHistory(bank, [theirs])),
        ).resolves.toStrictEqual([{ reason: "gift_unknown", gift_id: theirs }]);
        await expect(
          previewNamed(db, org, inKind(bank, org.fund, 100), near.org.finance),
        ).rejects.toThrow("42501");

        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          near.org.tenant,
        ]);

        await expect(
          attempt(
            db,
            "SELECT * FROM private.accounting_history_gifts($1, $2, 1, NULL, now()::date)",
            [org.tenant, org.entity],
          ),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_tenant_not_entered",
        });
      }));

    it("8: shows an entry to who may only look, and lets them choose, preview and post nothing", () =>
      inTx(db, async () => {
        const { org, goods } = await namedBooks(db);
        const act = inKind(goods, org.fund, 100);
        const entry = await named(db, org, act);
        const args = await postingNamed(db, org, act);
        await role(db, null);
        await db.query(
          `CREATE OR REPLACE FUNCTION authz.assignment_capabilities(p_assignment_id UUID)
           RETURNS TEXT[] LANGUAGE sql STABLE PARALLEL SAFE SET search_path TO ''
           AS $$ SELECT ARRAY['admin.dashboard.access', 'accounting.view'] $$`,
        );

        await expect(readEntry(db, org, entry)).resolves.toMatchObject({
          named: { act: "gift_in_kind" },
        });
        await expect(choicesOf(db, org, {})).rejects.toThrow("42501");
        await expect(previewNamed(db, org, act)).rejects.toThrow("42501");
        await expect(sendNamed(db, org, args)).rejects.toThrow("42501");
      }));
  },
);
