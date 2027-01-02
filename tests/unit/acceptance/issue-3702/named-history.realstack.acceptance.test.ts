import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  booksWithAnOpening,
  dayIn,
  standingOf,
} from "../issue-1091/refunds-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  entryOf,
  posted,
  previewed,
  reversing,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { filesFrom, undoing } from "./books-files";
import type { Org } from "./chart-of-accounts-harness";
import { DECISIONS, decide, termsOf } from "./donor-terms-harness";
import { closedForGood } from "./hard-close-harness";
import { ledgerDefinitions } from "./ledger-definitions";
import {
  NO_WORDS_TO_A_FUND,
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
} from "./missionary-gifts-harness";
import {
  CONDITION,
  FOR_OTHERS,
  GIFTS,
  HELD,
  NAMED_MIGRATION,
  ON_CONDITION,
  OWN,
  RESTRICTED,
  RESTRICTED_ON_CONDITION,
  WITHOUT,
  askNamed,
  choicesOf,
  conditionMet,
  fromHistory,
  givesGoods,
  importedGift,
  inKind,
  linesIn,
  named,
  namedBooks,
  openLine,
  openingEntryOf,
  ownIn,
  partsOf,
  passedOn,
  previewNamed,
  refusedAs,
  settleNamed,
} from "./named-entries-harness";
import { confirmNativePolicy } from "./native-books-harness";
import {
  BANK,
  carried,
  giftMovedTo,
  rowsIn,
  workerFund,
} from "./openings-harness";
import { sqlOf } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";
import { WITH, centsHeld } from "./restrictions-harness";

const NONE = "not_applicable";

const IN_KIND = "gift_in_kind_income";

const DAY = dayIn(-2, 3);

const PROGRAM = {
  expense_function: "program",
  activity_region: "united_states",
};

const missing = (fund_id: string, terms_key = NO_WORDS_TO_A_FUND) => ({
  reason: "fund_terms_missing",
  fund_id,
  terms_key,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a gift from another system is booked as Giving would have booked it",
  () => {
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    const fundsListed = async (org: Org) =>
      rowsIn((await choicesOf(db, org, {})).gifts).flatMap(({ funds }) =>
        rowsIn(funds).map(({ fund_id, terms_key, terms_decided }) => [
          fund_id,
          terms_key,
          terms_decided,
        ]),
      );

    const undoOf = async (org: Org, entry: string) =>
      (
        await previewed(
          db,
          org,
          reversing(entry, { entry_date: dayIn(-1, 20) }),
        )
      ).refusals;

    const agents = async (org: Org, choices: JsonObject = {}) => {
      await confirmNativePolicy(db, org, {
        gifts_held_as_agent: "accepted_terms_decide",
        ...choices,
      });
    };

    it("goes back and forward with ordinary entries but never erases donor terms or named goods", () =>
      inTx(db, async () => {
        const later = filesFrom(NAMED_MIGRATION).slice(1);
        const down = sqlOf(`rollback_${NAMED_MIGRATION}`);
        await db.query(undoing(later).map(sqlOf).join("\n"));
        const books = await namedBooks(db);
        const { org, relief: general } = books;
        const rent = await posted(db, org, entryOf({ ...books, general }));
        await settleNamed(db);
        const lines = await linesIn(db, rent);
        const before = await ledgerDefinitions(db);
        await db.query(down);
        await expect(linesIn(db, rent)).resolves.toStrictEqual(lines);
        await db.query(sqlOf(NAMED_MIGRATION));
        await expect(ledgerDefinitions(db)).resolves.toStrictEqual(before);
        await ownIn(db, org, general);
        await settleNamed(db);
        await expect(attempt(db, down)).resolves.toMatchObject({
          ok: false,
          message: "terms_decided_without_a_gift",
        });
        await named(db, org, inKind(books.expense, general, 1200, PROGRAM));
        await expect(attempt(db, down)).resolves.toMatchObject({
          ok: false,
          message: "named_entries_already_posted",
        });
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    it("books each line where the terms of its Fund put it: income, a restriction, a condition, money for others, a missionary's program", () =>
      inTx(db, async () => {
        const { org, relief, bank } = await namedBooks(db);
        await agents(org);
        const grants = await addFund(db, org, "Grants");
        const church = await addFund(db, org, "Held for a partner church");
        const program = await addFund(db, org, "Field work");
        const ada = await addMissionary(db, org, "Ada Field");
        await assigned(db, org, { [ada]: program });

        const gift = await importedGift(db, org, DAY, [
          { amount: 5000, fund: org.fund },
          { amount: 4000, fund: relief },
          { amount: 3000, fund: grants },
          { amount: 2000, fund: church },
          { amount: 1000, missionary: ada },
        ]);

        await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, OWN);
        await decided(db, org, relief, NO_WORDS_TO_A_FUND, RESTRICTED);
        await decided(db, org, grants, NO_WORDS_TO_A_FUND, ON_CONDITION);
        await decided(db, org, church, NO_WORDS_TO_A_FUND, FOR_OTHERS);
        await decided(db, org, program, NO_WORDS_TO_MISSIONARIES, RESTRICTED);

        const entry = await named(db, org, fromHistory(bank, [gift]));
        const lines = await linesIn(db, entry);

        expect(lines).toHaveLength(10);
        expect(lines).toStrictEqual(
          expect.arrayContaining([
            ["bank", org.fund, 5000, NONE, null],
            [GIFTS, org.fund, -5000, WITHOUT, null],
            ["bank", relief, 4000, NONE, null],
            [GIFTS, relief, -4000, WITH, NO_WORDS_TO_A_FUND],
            ["bank", grants, 3000, NONE, null],
            [CONDITION, grants, -3000, NONE, null],
            ["bank", church, 2000, NONE, null],
            [HELD, church, -2000, NONE, null],
            ["bank", program, 1000, NONE, null],
            [GIFTS, program, -1000, WITH, NO_WORDS_TO_MISSIONARIES],
          ]),
        );
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    it("names every Fund whose terms nobody decided, and books the gift once somebody did", () =>
      inTx(db, async () => {
        const { org, relief, bank } = await namedBooks(db);
        const program = await addFund(db, org, "Field work");
        const ada = await addMissionary(db, org, "Ada Field");
        await assigned(db, org, { [ada]: program });
        await ownIn(db, org, org.fund);

        const gift = await importedGift(db, org, DAY, [
          { amount: 5000, fund: org.fund },
          { amount: 4000, fund: relief },
          { amount: 1000, missionary: ada },
        ]);

        const act = fromHistory(bank, [gift]);

        const open = [
          missing(relief),
          missing(program, NO_WORDS_TO_MISSIONARIES),
        ];

        const { refusals } = await previewNamed(db, org, act);
        expect(refusals).toHaveLength(2);
        expect(refusals).toStrictEqual(expect.arrayContaining(open));
        await expect(fundsListed(org)).resolves.toStrictEqual(
          expect.arrayContaining([
            [org.fund, NO_WORDS_TO_A_FUND, true],
            [relief, NO_WORDS_TO_A_FUND, false],
            [program, NO_WORDS_TO_MISSIONARIES, false],
          ]),
        );

        await decided(db, org, relief, NO_WORDS_TO_A_FUND, RESTRICTED);
        await expect(refusedAs(db, org, act)).resolves.toStrictEqual([open[1]]);
        await decided(db, org, program, NO_WORDS_TO_MISSIONARIES, OWN);
        await expect(fundsListed(org)).resolves.toStrictEqual(
          expect.arrayContaining([
            [relief, NO_WORDS_TO_A_FUND, true],
            [program, NO_WORDS_TO_MISSIONARIES, true],
          ]),
        );
        await expect(refusedAs(db, org, act)).resolves.toStrictEqual([]);
      }));

    it("takes no answer about terms in the request", () =>
      inTx(db, async () => {
        const { org, bank } = await namedBooks(db);

        await expect(
          askNamed(db, org.finance, "preview_named_entry", {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_act: fromHistory(bank, [randomUUID()], {
              funds: [
                {
                  fund_id: org.fund,
                  donor_restriction: WITHOUT,
                  restriction_key: null,
                },
              ],
            }),
          }),
        ).resolves.toMatchObject({
          data: null,
          error: { code: "22023", message: "accounting_entry_invalid" },
        });
      }));

    it("meets the condition of such a gift later, under the terms it was booked with, and undoes the last step first", () =>
      inTx(db, async () => {
        const { org, relief, bank } = await namedBooks(db);

        const gift = await importedGift(db, org, DAY, [
          { amount: 4000, fund: relief },
        ]);

        await decided(
          db,
          org,
          relief,
          NO_WORDS_TO_A_FUND,
          RESTRICTED_ON_CONDITION,
        );

        const entry = await named(
          db,
          org,
          fromHistory(bank, [gift], { entry_date: dayIn(-2, 5) }),
        );

        await expect(partsOf(db, org, entry)).resolves.toMatchObject([
          {
            act: "condition_met",
            gift_date: DAY,
            fund_id: relief,
            stands: 4000,
            terms_known: true,
            donor_restriction: WITH,
            restriction_key: NO_WORDS_TO_A_FUND,
          },
        ]);
        const line = await openLine(db, org, entry);
        await decided(db, org, relief, NO_WORDS_TO_A_FUND, {
          ...OWN,
          p_expected_version: 1,
        });

        const met = await named(db, org, conditionMet([{ line, cents: 1500 }]));

        await expect(linesIn(db, met)).resolves.toStrictEqual([
          [CONDITION, relief, 1500, NONE, null],
          [GIFTS, relief, -1500, WITH, NO_WORDS_TO_A_FUND],
        ]);
        await expect(standingOf(db, org, gift)).resolves.toStrictEqual([
          ["liability", 2500],
          ["revenue", 1500],
        ]);
        await expect(undoOf(org, entry)).resolves.toStrictEqual([
          { reason: "gift_moved_since", entry_id: met },
        ]);

        await posted(db, org, reversing(met, { entry_date: dayIn(-1, 10) }));
        await expect(undoOf(org, entry)).resolves.toStrictEqual([]);
        await posted(db, org, reversing(entry, { entry_date: dayIn(-1, 11) }));
        await expect(standingOf(db, org, gift)).resolves.toStrictEqual([]);
        await expect(partsOf(db, org, entry)).resolves.toStrictEqual([]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    it("passes the money of such a gift on, and takes the entry of the gift back only before that", () =>
      inTx(db, async () => {
        const { org, bank } = await namedBooks(db);
        await agents(org);
        const church = await addFund(db, org, "Held for a partner church");

        const gift = await importedGift(db, org, DAY, [
          { amount: 9000, fund: church },
        ]);

        await decided(db, org, church, NO_WORDS_TO_A_FUND, FOR_OTHERS);
        const entry = await named(db, org, fromHistory(bank, [gift]));
        await expect(partsOf(db, org, entry)).resolves.toMatchObject([
          { act: "agent_money_passed_on", stands: 9000 },
        ]);
        const line = await openLine(db, org, entry);

        const on = await named(
          db,
          org,
          passedOn(bank, [{ line, cents: 9000 }], { entry_date: dayIn(-1, 8) }),
        );

        await expect(linesIn(db, on)).resolves.toStrictEqual([
          [HELD, church, 9000, NONE, null],
          ["bank", church, -9000, NONE, null],
        ]);
        await expect(undoOf(org, entry)).resolves.toStrictEqual([
          { reason: "gift_moved_since", entry_id: on },
        ]);
        await expect(
          refusedAs(db, org, passedOn(bank, [{ line, cents: 1 }])),
        ).resolves.toStrictEqual([{ reason: "nothing_stands", part: 1 }]);
      }));

    it("books a gift in kind of another system by the policy of its Fund: never against the bank, whole, and never beside money", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, relief, bank, goods, expense, equipment } = books;
        await givesGoods(db, relief);
        await ownIn(db, org, org.fund);
        await decided(db, org, relief, NO_WORDS_TO_A_FUND, RESTRICTED);

        const van = await importedGift(db, org, DAY, [
          { amount: 5000, fund: org.fund },
          { amount: 9000, fund: relief },
        ]);

        const money = await importedGift(db, org, DAY, [
          { amount: 700, fund: org.fund },
        ]);

        const listed = rowsIn((await choicesOf(db, org, {})).gifts);
        expect(
          Object.fromEntries(
            listed.map(({ gift_id, in_kind }) => [gift_id, in_kind]),
          ),
        ).toStrictEqual({ [van]: true, [money]: false });

        const unfit = [{ reason: "account_does_not_fit" }];
        await expect(
          refusedAs(db, org, fromHistory(bank, [van])),
        ).resolves.toStrictEqual(unfit);

        for (const act of [
          fromHistory(expense, [money], PROGRAM),
          fromHistory(equipment, [money]),
        ]) {
          await expect(refusedAs(db, org, act)).resolves.toStrictEqual(unfit);
        }

        await expect(
          refusedAs(db, org, fromHistory(goods, [van, money])),
        ).resolves.toStrictEqual([{ reason: "gift_in_kind_beside_money" }]);
        await expect(
          refusedAs(
            db,
            org,
            fromHistory(goods, [van], {
              fee: {
                amount: 100,
                fund_id: org.fund,
                account_id: expense.id,
                ...PROGRAM,
              },
            }),
          ),
        ).resolves.toStrictEqual([{ reason: "gift_in_kind_beside_money" }]);

        const asked = await refusedAs(db, org, fromHistory(expense, [van]));
        expect(rowsIn(asked).map(({ reason }) => reason)).toStrictEqual([
          "expense_function_needed",
          "activity_region_needed",
          "expense_function_needed",
          "activity_region_needed",
        ]);
        await expect(
          refusedAs(db, org, fromHistory(expense, [van], PROGRAM)),
        ).resolves.toStrictEqual([]);

        const entry = await named(db, org, fromHistory(equipment, [van]));
        const lines = await linesIn(db, entry);
        expect(lines).toHaveLength(4);
        expect(lines).toStrictEqual(
          expect.arrayContaining([
            ["property_and_equipment", org.fund, 5000, NONE, null],
            [IN_KIND, org.fund, -5000, WITHOUT, null],
            ["property_and_equipment", relief, 9000, NONE, null],
            [IN_KIND, relief, -9000, WITH, NO_WORDS_TO_A_FUND],
          ]),
        );
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    it.each([
      { terms: ON_CONDITION, liability: CONDITION },
      { terms: FOR_OTHERS, liability: HELD },
    ])(
      "requires an asset for goods with $liability even beside an outright gift",
      ({ terms, liability }) =>
        inTx(db, async () => {
          const { org, relief, expense, goods } = await namedBooks(db);
          await agents(org);
          await givesGoods(db, relief);
          await givesGoods(db, org.fund);
          await ownIn(db, org, org.fund);
          await decided(db, org, relief, NO_WORDS_TO_A_FUND, terms);

          const outright = await importedGift(db, org, DAY, [
            { fund: org.fund, amount: 1500 },
          ]);

          const held = await importedGift(db, org, DAY, [
            { fund: relief, amount: 6000 },
          ]);

          const mixed = await importedGift(db, org, DAY, [
            { fund: org.fund, amount: 3000 },
            { fund: relief, amount: 2000 },
          ]);

          for (const gifts of [
            [held],
            [mixed],
            [outright, held],
            [held, outright],
          ]) {
            await expect(
              refusedAs(db, org, fromHistory(expense, gifts, PROGRAM)),
            ).resolves.toStrictEqual([{ reason: "account_does_not_fit" }]);
          }

          const spent = await named(
            db,
            org,
            fromHistory(expense, [outright], PROGRAM),
          );

          await expect(linesIn(db, spent)).resolves.toStrictEqual([
            ["expense", org.fund, 1500, WITHOUT, null],
            [IN_KIND, org.fund, -1500, WITHOUT, null],
          ]);

          const kept = await named(db, org, fromHistory(goods, [mixed, held]));
          const lines = await linesIn(db, kept);
          expect(lines).toHaveLength(5);
          expect(lines).toStrictEqual(
            expect.arrayContaining([
              ["other_asset", org.fund, 3000, NONE, null],
              [IN_KIND, org.fund, -3000, WITHOUT, null],
              ["other_asset", relief, 8000, NONE, null],
              [liability, relief, -2000, NONE, null],
              [liability, relief, -6000, NONE, null],
            ]),
          );
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await closedForGood(db, org, month(-3), month(-2), month(-1));
        }),
    );

    it("uses the very asset that received goods held for someone else", () =>
      inTx(db, async () => {
        const { org, relief, goods, equipment } = await namedBooks(db);
        await agents(org);
        await givesGoods(db, relief);
        await decided(db, org, relief, NO_WORDS_TO_A_FUND, FOR_OTHERS);

        const gift = await importedGift(db, org, DAY, [
          { fund: relief, amount: 6000 },
        ]);

        const entry = await named(db, org, fromHistory(equipment, [gift]));
        const line = await openLine(db, org, entry);
        const part = [{ line, cents: 6000 }];
        await expect(
          refusedAs(db, org, passedOn(goods, part)),
        ).resolves.toStrictEqual([{ reason: "account_does_not_fit" }]);

        const sent = await named(db, org, passedOn(equipment, part));
        await expect(linesIn(db, sent)).resolves.toStrictEqual([
          [HELD, relief, 6000, NONE, null],
          ["property_and_equipment", relief, -6000, NONE, null],
        ]);
        await expect(standingOf(db, org, gift)).resolves.toStrictEqual([]);
        await posted(db, org, reversing(sent, { entry_date: dayIn(-1, 10) }));
        await posted(db, org, reversing(entry, { entry_date: dayIn(-1, 11) }));
        await named(db, org, fromHistory(goods, [gift]));
        await expect(
          refusedAs(db, org, passedOn(equipment, part)),
        ).resolves.toStrictEqual([{ reason: "account_does_not_fit" }]);
        await named(db, org, passedOn(goods, part));
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await closedForGood(db, org, month(-3), month(-2), month(-1));
      }));

    it("turns goods held on a condition into income of goods, and passes goods held for others on from the account that has them", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, relief, bank, goods, equipment, expense } = books;
        const church = await addFund(db, org, "A partner church");
        await confirmNativePolicy(db, org, {
          gifts_held_as_agent: "accepted_terms_decide",
        });

        for (const [fund, terms] of [
          [relief, RESTRICTED_ON_CONDITION],
          [church, FOR_OTHERS],
        ] as const) {
          await givesGoods(db, fund);
          await decided(db, org, fund, NO_WORDS_TO_A_FUND, terms);
        }

        const van = await importedGift(db, org, DAY, [
          { amount: 9000, fund: relief },
        ]);

        const beds = await importedGift(db, org, DAY, [
          { amount: 5000, fund: church },
        ]);

        const bookedVan = await named(db, org, fromHistory(equipment, [van]));
        const bookedBeds = await named(db, org, fromHistory(goods, [beds]));
        const [waits] = await partsOf(db, org, bookedVan);
        const [held] = await partsOf(db, org, bookedBeds);
        expect([waits, held]).toMatchObject([
          { act: "condition_met", in_kind: true, stands: 9000 },
          { act: "agent_money_passed_on", in_kind: true, stands: 5000 },
        ]);

        const met = await named(
          db,
          org,
          conditionMet([{ line: readText(waits?.gift_line_id), cents: 9000 }]),
        );

        await expect(linesIn(db, met)).resolves.toStrictEqual([
          [CONDITION, relief, 9000, NONE, null],
          [IN_KIND, relief, -9000, WITH, NO_WORDS_TO_A_FUND],
        ]);

        const passing = (account: { id: string }) =>
          passedOn(account, [
            { line: readText(held?.gift_line_id), cents: 5000 },
          ]);

        for (const account of [bank, expense]) {
          await expect(
            refusedAs(db, org, passing(account)),
          ).resolves.toContainEqual({ reason: "account_does_not_fit" });
        }

        const partner = await addFund(db, org, "Another partner church");
        await decided(db, org, partner, NO_WORDS_TO_A_FUND, FOR_OTHERS);

        const cash = await importedGift(db, org, DAY, [
          { amount: 700, fund: partner },
        ]);

        const [money] = await partsOf(
          db,
          org,
          await named(db, org, fromHistory(bank, [cash])),
        );

        await expect(
          refusedAs(
            db,
            org,
            passedOn(goods, [
              { line: readText(held?.gift_line_id), cents: 5000 },
              { line: readText(money?.gift_line_id), cents: 700 },
            ]),
          ),
        ).resolves.toContainEqual({ reason: "gift_in_kind_beside_money" });

        const passed = await named(db, org, passing(goods));
        await expect(linesIn(db, passed)).resolves.toStrictEqual([
          [HELD, church, 5000, NONE, null],
          ["other_asset", church, -5000, NONE, null],
        ]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);

        for (const entry of [met, passed]) {
          await posted(
            db,
            org,
            reversing(entry, { entry_date: dayIn(-1, 20) }),
          );
        }

        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    it("waits for the choices of the policy that Giving waits for", () =>
      inTx(db, async () => {
        const { org, bank } = await namedBooks(db);
        const church = await addFund(db, org, "Held for a partner church");
        const program = await addFund(db, org, "Field work");
        const ada = await addMissionary(db, org, "Ada Field");
        await assigned(db, org, { [ada]: program });
        await decided(db, org, church, NO_WORDS_TO_A_FUND, FOR_OTHERS);

        const held = await importedGift(db, org, DAY, [
          { amount: 9000, fund: church },
        ]);

        const support = await importedGift(db, org, dayIn(-2, 4), [
          { amount: 1000, missionary: ada },
        ]);

        await decided(db, org, program, NO_WORDS_TO_MISSIONARIES, OWN);
        const act = fromHistory(bank, [held, support]);

        await confirmNativePolicy(db, org, { donor_preference: "not_decided" });
        await expect(refusedAs(db, org, act)).resolves.toStrictEqual([
          { reason: "agent_choice_not_decided", gift_id: held },
          { reason: "preference_choice_not_decided", gift_id: support },
        ]);

        await agents(org);
        await expect(refusedAs(db, org, act)).resolves.toStrictEqual([]);
      }));

    it("asks the terms of the Fund that a line was moved to in Giving", () =>
      inTx(db, async () => {
        const { org, relief, bank } = await namedBooks(db);
        await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, OWN);

        const gift = await importedGift(db, org, DAY, [
          { amount: 4000, fund: org.fund },
        ]);

        await giftMovedTo(db, org.finance, gift, relief);
        const act = fromHistory(bank, [gift]);
        await expect(refusedAs(db, org, act)).resolves.toStrictEqual([
          missing(relief),
        ]);

        await decided(db, org, relief, NO_WORDS_TO_A_FUND, ON_CONDITION);
        const entry = await named(db, org, act);
        await expect(linesIn(db, entry)).resolves.toStrictEqual([
          ["bank", relief, 4000, NONE, null],
          [CONDITION, relief, -4000, NONE, null],
        ]);
        await expect(partsOf(db, org, entry)).resolves.toMatchObject([
          { fund_id: relief, stands: 4000, terms_known: true },
        ]);
      }));

    it("gives a Fund without any gift its first restriction from the question that Donor terms asks, and keeps the answer", () =>
      inTx(db, async () => {
        const { org, relief, goods } = await namedBooks(db);
        const wells = { fund: relief, key: NO_WORDS_TO_A_FUND };

        const pipes = inKind(goods, relief, 64_000, {
          donor_restriction: WITH,
          restriction_key: NO_WORDS_TO_A_FUND,
        });

        await expect(refusedAs(db, org, pipes)).resolves.toStrictEqual([
          { reason: "restriction_unknown", line: 2 },
        ]);
        await decided(db, org, relief, NO_WORDS_TO_A_FUND, RESTRICTED);
        await named(db, org, pipes);
        await expect(centsHeld(db, org, wells)).resolves.toBe(64_000);

        await decided(db, org, relief, NO_WORDS_TO_A_FUND, {
          ...RESTRICTED,
          p_expected_version: 1,
          p_ends_by: "never",
        });
        await role(db, null);

        const { rows } = await db.query(
          `SELECT version::int, read_from_line_id FROM ${DECISIONS}
            WHERE tenant_id = $1 ORDER BY version`,
          [org.tenant],
        );

        expect(rows).toStrictEqual([
          { version: 1, read_from_line_id: null },
          { version: 2, read_from_line_id: null },
        ]);
        expect((await termsOf(db, org)).sets).toMatchObject([
          {
            fund_id: relief,
            terms_key: NO_WORDS_TO_A_FUND,
            words: null,
            words_state: "none_saved",
            waiting: [],
            decisions: [{ version: 2, ends_by: "never" }, { version: 1 }],
          },
        ]);
      }));

    it("gives the condition of an opening gift its first restriction the same way", () =>
      inTx(db, async () => {
        const { org } = await booksWithAnOpening(db, async (books) => {
          const wells = await addFund(db, books, "Wells");

          return [
            carried(BANK, wells, 10_000),
            carried("2300", wells, -10_000, { gift_reference: "Card 12" }),
          ];
        });

        const [part] = await partsOf(db, org, await openingEntryOf(db, org));
        const wells = readText(readRow(part).fund_id);

        const act = conditionMet([
          { opening: 2, cents: 4000, terms: NO_WORDS_TO_A_FUND },
        ]);

        await expect(refusedAs(db, org, act)).resolves.toStrictEqual([
          { reason: "restriction_unknown", line: 2 },
        ]);
        await decided(db, org, wells, NO_WORDS_TO_A_FUND, RESTRICTED);
        const met = await named(db, org, act);
        await expect(linesIn(db, met)).resolves.toStrictEqual([
          [CONDITION, wells, 4000, NONE, null],
          [GIFTS, wells, -4000, WITH, NO_WORDS_TO_A_FUND],
        ]);
      }));

    it("takes no answer without a gift about words, about gifts toward missionaries, or for a Fund that isn't the organization's own", () =>
      inTx(db, async () => {
        const { org, relief } = await namedBooks(db);
        const near = await namedBooks(db);
        const own = await workerFund(db, org);

        const why = async (fund: string, key: string) =>
          readRow((await decide(db, org, { fund, key }, RESTRICTED)).data)
            .reason;

        await expect(why(relief, "a".repeat(64))).resolves.toBe(
          "terms_not_found",
        );
        await expect(why(relief, NO_WORDS_TO_MISSIONARIES)).resolves.toBe(
          "terms_not_found",
        );
        await expect(why(near.relief, NO_WORDS_TO_A_FUND)).resolves.toBe(
          "terms_not_found",
        );
        await expect(why(own, NO_WORDS_TO_A_FUND)).resolves.toBe(
          "fund_is_a_missionarys",
        );
        await role(db, null);

        const { rows } = await db.query(
          `INSERT INTO public.funds
             (tenant_id, legal_entity_id, name, fund_code, is_active, fund_kind, system_purpose)
           VALUES ($1, $2, 'Fees that donors covered', 'fees-covered', true, 'system', 'fee_cover')
           RETURNING id`,
          [org.tenant, org.entity],
        );

        await expect(
          why(readText(readRow(rows[0]).id), NO_WORDS_TO_A_FUND),
        ).resolves.toBe("terms_not_found");
      }));
  },
);
