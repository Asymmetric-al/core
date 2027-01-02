import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { bankRow } from "../issue-1086/bank-evidence-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import {
  bookedFor,
  booksWithAnOpening,
  dayIn,
  giftOn,
  pageOf,
  refunded,
  releaseRefunds,
  standingOf,
} from "../issue-1091/refunds-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { LINES } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import {
  bankId,
  begun,
  day,
  deskOn,
  imported,
  lastDay,
  match,
  settle,
  together,
} from "./bank-reconciliation-harness";
import { askForTwo, findingOf } from "./hard-close-harness";
import {
  NO_WORDS_TO_A_FUND,
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
  givingOf,
  missionBooks,
} from "./missionary-gifts-harness";
import {
  CONDITION,
  GIFTS,
  HELD,
  ON_CONDITION,
  RESTRICTED_ON_CONDITION,
  WITHOUT,
  agentGift,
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
import { BANK, carried } from "./openings-harness";
import { released } from "./posted-gifts-harness";
import { WITH } from "./restrictions-harness";

const NONE = "not_applicable";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: whom a named entry concerns, and who answers for it",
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

    const towardIn = async (entry: string) => {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT missionary_id AS toward FROM ${LINES} WHERE entry_id = $1 ORDER BY ordinal`,
        [entry],
      );

      return readRows(rows).map(({ toward }) => toward);
    };

    it("7: keeps a gift toward a missionary in the Fund and assignment of its own entry, also after the missionary moved, and writes nothing into Giving", () =>
      inTx(db, async () => {
        const { org, program, ada, ben } = await missionBooks(db);

        const gift = await giftOn(db, org, dayIn(-2, 10), [
          { amount: 10_000, missionary: ada },
        ]);

        await decided(
          db,
          org,
          program,
          NO_WORDS_TO_MISSIONARIES,
          RESTRICTED_ON_CONDITION,
        );

        await released(db, org, {}, month(-2));
        const other = await addFund(db, org, "Field work in Africa");
        await assigned(db, org, { [ada]: other, [ben]: program });
        const entry = await entryOfGift(db, gift.gift);
        const [part] = await partsOf(db, org, entry);

        expect(part).toMatchObject({
          fund_id: program,
          stands: 10_000,
          toward_missionary: true,
          terms_known: true,
          donor_restriction: WITH,
          restriction_key: NO_WORDS_TO_MISSIONARIES,
        });

        const before = await givingOf(db, org.tenant);
        const line = readText(part?.gift_line_id);

        const met = await named(
          db,
          org,
          conditionMet([{ line, cents: 5000 }], { entry_date: dayIn(-1, 5) }),
        );

        await expect(linesIn(db, met)).resolves.toStrictEqual([
          [CONDITION, program, 5000, NONE, null],
          [GIFTS, program, -5000, WITH, NO_WORDS_TO_MISSIONARIES],
        ]);

        await expect(towardIn(met)).resolves.toStrictEqual([ada, ada]);
        await expect(givingOf(db, org.tenant)).resolves.toStrictEqual(before);

        await expect(
          refusedAs(db, org, conditionMet([{ line, cents: 5001 }])),
        ).resolves.toStrictEqual([
          { reason: "more_than_stands", part: 1, amount: 5000 },
        ]);

        await confirmCorrections(db, org, FIRST_OPEN);
        await refunded(db, org, gift, 6000, dayIn(-1, 10));
        await releaseRefunds(db, org);
        const [refund] = await bookedFor(db, gift.gift);

        expect(refund?.lines).toStrictEqual(
          expect.arrayContaining([
            [CONDITION, program, -5000, NONE],
            [GIFTS, program, -1000, WITH],
          ]),
        );
      }));

    it("11: asks for a second person from the same amount on as an entry by hand", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org } = books;
        const { general } = await conditionalGift(db, books, dayIn(-1, 3));
        const act = conditionMet([{ line: general, cents: 5000 }]);
        await askForTwo(db, org.tenant, "one_approver", 5000);
        await expect(refusedAs(db, org, act)).resolves.toStrictEqual([]);
        const asked = await postingNamed(db, org, act);
        await askForTwo(db, org.tenant, "one_approver", 4999);
        const two = [{ reason: "second_person_needed" }];
        await expect(refusedAs(db, org, act)).resolves.toStrictEqual(two);

        await expect(sendNamed(db, org, asked)).resolves.toStrictEqual({
          outcome: "refused",
          reason: "second_person_needed",
          refusals: two,
        });
      }));

    it("5: knows a gift of the opening that is named by its donation", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(
          db,
          async ({ fund }, id) => [
            carried(BANK, fund, 10_000),
            carried("2300", fund, -10_000, { gift_id: await pageOf(db, id) }),
          ],
        );

        await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, ON_CONDITION);
        await named(db, org, conditionMet([{ opening: 2, cents: 4000 }]));

        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["liability", 6000],
          ["revenue", 4000],
        ]);

        await refunded(db, org, gift, 7000, dayIn(-1, 10));
        await releaseRefunds(db, org);
        const [refund] = await bookedFor(db, gift.gift);

        expect(refund?.lines).toStrictEqual(
          expect.arrayContaining([
            [CONDITION, org.fund, -6000, NONE],
            [GIFTS, org.fund, -1000, WITHOUT],
          ]),
        );
      }));

    it("2: keeps the bank account of the month open while money of others left the bank without an entry", () =>
      inTx(db, async () => {
        const books = await namedBooks(db);
        const { org, relief } = books;
        const fund = await addFund(db, org, "Held for a partner church");
        const { line } = await agentGift(db, books, { fund });
        const { bank, ledger } = await deskOn(db, org, org.fund, relief);

        await imported(db, { org, bank }, [
          bankRow(day(-2, 22), -20_000, "To the partner church"),
        ]);

        const work = await begun(db, org, bank, {
          end_date: lastDay(-2),
          closing_balance: -20_000,
        });

        await expect(settle(db, org, work, "finish")).resolves.toMatchObject({
          outcome: "refused",
        });

        await expect(
          findingOf(db, org, month(-2), "bank_accounts"),
        ).resolves.toMatchObject({ state: "open" });

        const paid = await named(
          db,
          org,
          passedOn(ledger, [{ line, cents: 20_000 }], {
            entry_date: dayIn(-2, 22),
          }),
        );

        await expect(linesIn(db, paid)).resolves.toStrictEqual([
          [HELD, fund, 20_000, NONE, null],
          ["bank", fund, -20_000, NONE, null],
        ]);

        await match(db, org, work, [
          together(
            [await bankId(db, org, work, "To the partner church")],
            [{ entry: paid, ordinal: 2 }],
          ),
        ]);

        await expect(settle(db, org, work, "finish")).resolves.toMatchObject({
          outcome: "applied",
        });

        await expect(
          findingOf(db, org, month(-2), "bank_accounts"),
        ).resolves.toMatchObject({ state: "clear" });
      }));

    it("shows in the preview only that a part is toward a missionary", () =>
      inTx(db, async () => {
        const { org, program, ada } = await missionBooks(db);

        const gift = await giftOn(db, org, dayIn(-1, 3), [
          { amount: 7500, missionary: ada },
        ]);

        await decided(
          db,
          org,
          program,
          NO_WORDS_TO_MISSIONARIES,
          RESTRICTED_ON_CONDITION,
        );

        await released(db, org);
        const entry = await entryOfGift(db, gift.gift);
        const [part] = await partsOf(db, org, entry);

        const seen = await previewNamed(
          db,
          org,
          conditionMet([{ line: readText(part?.gift_line_id), cents: 7500 }]),
        );

        const text = JSON.stringify(seen);
        expect(text).not.toContain(ada);
        expect(text).not.toContain("Ada Field");
        expect(text).toContain('"toward_missionary":true');
      }));
  },
);
