import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  INTENTS,
  LINES,
  copyOfDatabase,
  effectsKit,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { policyServiceFor } from "../issue-1041/accounting-policy-harness";
import {
  EVIDENCE,
  RELEASES,
  callReleases,
  giftIn,
  included,
  keptBooks,
  listOf,
  release,
  releasesServiceFor,
  releasing,
  reviewOf,
  settle,
} from "../issue-1041/accounting-release-harness";
import {
  addFund,
  addMissionary,
  closeFund,
  mappingOf,
} from "../issue-1055/fund-mapping-harness";
import { MIGRATION as STATEMENT_MIGRATION } from "../issue-2681/al695-missionary-words-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  feeFund,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  LINES as ENTRY_LINES,
  entriesServiceFor,
  listEntries,
  plant,
  postFromSource,
  preview,
  readEntry,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { filesFrom } from "./books-files";
import { accountFor } from "./chart-of-accounts-harness";
import { STEPS_MIGRATION } from "./dispute-steps-harness";
import {
  decide,
  readTerms,
  termsKit,
  termsOf,
  termsServiceFor,
} from "./donor-terms-harness";
import {
  DISPUTE_FUND_MIGRATION,
  LOCKS_MIGRATION,
  MISSIONARY_MIGRATION,
  NO_WORDS_TO_A_FUND,
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  balanceOf,
  commitOf,
  decided,
  effectLinesOf,
  entryLinesOf,
  givingOf,
  graphFrom,
  missionBooks,
  settleTerms,
  statesOf,
  underSecondRules,
  wholeRelease,
} from "./missionary-gifts-harness";
import type { Graph } from "./missionary-gifts-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { countsOf, postedFor, released, sqlOf } from "./posted-gifts-harness";

const WITH = "with_donor_restrictions";

const WITHOUT = "without_donor_restrictions";

const NOT_ASKED = "not_applicable";

const CLEARING = "processor_clearing";

const INCOME = "contribution_income";

const NONE = { releases: 0, intents: 0, entries: 0 };

const STALE = { outcome: "stale" };

const DECIDED = { gifts_held_as_agent: "accepted_terms_decide" };

const debit = (fund: string, cents: number) => [
  CLEARING,
  fund,
  "debit",
  cents,
  NOT_ASKED,
  null,
];

const income = (
  fund: string,
  cents: number,
  restriction: string,
  missionary: string | null = null,
) => [INCOME, fund, "credit", cents, restriction, missionary];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a gift toward a missionary reaches the books in the program Fund",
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

    const nothingStored = async (org: Books) =>
      await expect(countsOf(db, org.tenant)).resolves.toStrictEqual(NONE);

    describe("one release, compared with figures from paper", () => {
      it("books a gift to a Fund, one to a missionary, one split between both with fee cover, and one to two missionaries", () =>
        inTx(db, async () => {
          const mission = await missionBooks(db);
          const { org, program, ada, ben } = mission;
          const fee = await feeFund(db, org);
          const general = org.fund;

          const toFund = await giftIn(db, org, -1, [{ amount: 5000 }], 3);

          const toAda = await giftIn(
            db,
            org,
            -1,
            [{ amount: 7500, missionary: ada }],
            4,
          );

          const split = await giftIn(
            db,
            org,
            -1,
            [
              { amount: 3000 },
              { amount: 4500, missionary: ada },
              { amount: 240, fund: fee, fee: true },
            ],
            5,
          );

          const toBoth = await giftIn(
            db,
            org,
            -1,
            [
              { amount: 2000, missionary: ada },
              { amount: 3500, missionary: ben },
            ],
            6,
          );

          await settleTerms(db, mission);

          const review = await reviewOf(db, org);
          expect(included(review)).toStrictEqual([
            toFund,
            toAda,
            split,
            toBoth,
          ]);

          const sums = listOf(review.recorded).map((line) => [
            line.side,
            line.role,
            line.fund_id,
            line.amount,
            line.donor_restriction,
          ]);

          expect(sums).toHaveLength(6);
          expect(sums).toStrictEqual(
            expect.arrayContaining([
              ["debit", CLEARING, general, 8000, null],
              ["debit", CLEARING, program, 17_500, null],
              ["debit", CLEARING, fee, 240, null],
              ["credit", INCOME, general, 8000, WITHOUT],
              ["credit", INCOME, program, 17_500, WITH],
              ["credit", INCOME, fee, 240, WITHOUT],
            ]),
          );

          await released(db, org);

          const paper: [string, unknown[][]][] = [
            [toFund, [debit(general, 5000), income(general, 5000, WITHOUT)]],
            [toAda, [debit(program, 7500), income(program, 7500, WITH, ada)]],
            [
              split,
              [
                debit(general, 3000),
                debit(program, 4500),
                debit(fee, 240),
                income(general, 3000, WITHOUT),
                income(program, 4500, WITH, ada),
                income(fee, 240, WITHOUT),
              ],
            ],
            [
              toBoth,
              [
                debit(program, 5500),
                income(program, 2000, WITH, ada),
                income(program, 3500, WITH, ben),
              ],
            ],
          ];

          for (const [gift, lines] of paper) {
            await expect(entryLinesOf(db, gift)).resolves.toStrictEqual(lines);
          }

          await expect(effectLinesOf(db, toBoth)).resolves.toMatchObject([
            [CLEARING, program, "debit", 5500, null, null],
            [INCOME, program, "credit", 2000, WITH, ada],
            [INCOME, program, "credit", 3500, WITH, ben],
          ]);
        }));

      it("books a gift to the Fund of a missionary in the program Fund too, and names the missionary", () =>
        inTx(db, async () => {
          const mission = await missionBooks(db);
          const { org, program, ada } = mission;
          const own = await addFund(db, org, "Ada's own Fund", ada);
          await giftIn(db, org, -1, [{ amount: 900 }], 3);

          const gift = await giftIn(
            db,
            org,
            -1,
            [{ amount: 1200, fund: own }],
            4,
          );

          await settleTerms(db, mission);
          await released(db, org);
          await expect(entryLinesOf(db, gift)).resolves.toStrictEqual([
            debit(program, 1200),
            income(program, 1200, WITH, ada),
          ]);
        }));

      it.each([
        [
          "given with a condition",
          { p_support_condition: "conditional" },
          "conditional_gift_liability",
        ],
        [
          "held only as an agent",
          { p_held_as: "agent" },
          "agent_gift_liability",
        ],
      ])(
        "books money toward a missionary %s as a liability that names the missionary",
        (_, choice, liability) =>
          inTx(db, async () => {
            const { org, program, ada } = await missionBooks(db);
            await confirmNativePolicy(db, org, DECIDED);

            const gift = await giftIn(db, org, -1, [
              { amount: 4000, missionary: ada },
            ]);

            await decided(db, org, program, NO_WORDS_TO_MISSIONARIES, choice);
            await released(db, org);
            await expect(entryLinesOf(db, gift)).resolves.toStrictEqual([
              debit(program, 4000),
              [liability, program, "credit", 4000, NOT_ASKED, ada],
            ]);
          }),
      );
    });

    describe("the Fund comes from the confirmed mapping and from nothing else", () => {
      it("lets the gift wait while no mapping exists, while nobody chose a Fund, and after the Fund was closed, and releases the others", () =>
        inTx(db, async () => {
          const org = await keptBooks(db, { mapped: false });
          const program = await addFund(db, org, "Field work in Asia");
          const ada = await addMissionary(db, org, "Ada Field");
          const ben = await addMissionary(db, org, "Ben Field");
          const toFund = await giftIn(db, org, -1, [{ amount: 5000 }], 3);
          await giftIn(db, org, -1, [{ amount: 7500, missionary: ada }], 4);
          await decided(db, org, org.fund, NO_WORDS_TO_A_FUND);

          const none = await reviewOf(db, org);
          expect(none.blocks).toStrictEqual([
            { cause: "mapping", reason: "mapping_missing" },
          ]);
          await expect(statesOf(db, org)).resolves.toStrictEqual([
            ["held", null],
            ["waits", "fund_not_settled"],
          ]);

          await assigned(db, org, { [ben]: program });
          await expect(statesOf(db, org)).resolves.toStrictEqual([
            ["in", null],
            ["waits", "fund_not_settled"],
          ]);
          await released(db, org);
          await expect(postedFor(db, toFund)).resolves.toHaveLength(1);

          await assigned(db, org, { [ada]: program });
          await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
          await expect(statesOf(db, org)).resolves.toStrictEqual([
            ["in", null],
          ]);
          expect((await closeFund(db, org.admin, program)).ok).toBe(true);
          await expect(statesOf(db, org)).resolves.toStrictEqual([
            ["waits", "fund_not_settled"],
          ]);
        }));

      it("books nothing when the mapping changed after the review, also when the missionary keeps the Fund", () =>
        inTx(db, async () => {
          const mission = await missionBooks(db);
          const { org, program, ada, ben } = mission;
          const other = await addFund(db, org, "Field work in Africa");
          await giftIn(db, org, -1, [{ amount: 7500, missionary: ada }]);
          await giftIn(db, org, -1, [{ amount: 700 }], 3);
          await settleTerms(db, mission);

          for (const changes of [{ [ben]: other }, { [ada]: other }]) {
            const args = releasing(org, await reviewOf(db, org));
            await assigned(db, org, changes);
            await expect(release(db, org, args)).resolves.toStrictEqual(STALE);
            await nothingStored(org);
          }

          await expect(statesOf(db, org)).resolves.toStrictEqual([
            ["in", null],
            ["waits", "gift_with_undecided_terms"],
          ]);
          await assigned(db, org, { [ada]: program });
          expect(included(await reviewOf(db, org))).toHaveLength(2);
        }));

      it("leaves a posted line as it is when the missionary moves to another program Fund, and books the next gift there", () =>
        inTx(db, async () => {
          const mission = await missionBooks(db);
          const { org, program, ada } = mission;
          const other = await addFund(db, org, "Field work in Africa");

          const before = await giftIn(db, org, -1, [
            { amount: 7500, missionary: ada },
          ]);

          await giftIn(db, org, -1, [{ amount: 700 }], 3);
          await settleTerms(db, mission);
          await released(db, org);
          const booked = await entryLinesOf(db, before);
          await assigned(db, org, { [ada]: other });

          const after = await giftIn(
            db,
            org,
            -1,
            [{ amount: 1500, missionary: ada }],
            12,
          );

          await decided(db, org, other, NO_WORDS_TO_MISSIONARIES);
          await released(db, org, {}, month(-1));
          expect(booked).toStrictEqual([
            debit(program, 7500),
            income(program, 7500, WITH, ada),
          ]);
          await expect(entryLinesOf(db, before)).resolves.toStrictEqual(booked);
          await expect(entryLinesOf(db, after)).resolves.toStrictEqual([
            debit(other, 1500),
            income(other, 1500, WITHOUT, ada),
          ]);

          for (const table of [LINES, ENTRY_LINES]) {
            await expect(
              attempt(
                db,
                `UPDATE ${table} SET missionary_id = NULL WHERE tenant_id = $1`,
                [org.tenant],
              ),
            ).resolves.toMatchObject({ ok: false });
          }
        }));
    });

    describe("restricted or not is what the organization decided, never a guess", () => {
      it("waits until somebody decides for the program Fund, and takes no answer from the Fund's own gifts", () =>
        inTx(db, async () => {
          const { org, program, ada, ben } = await missionBooks(db);
          await giftIn(db, org, -1, [{ amount: 5000, fund: program }], 3);
          await giftIn(db, org, -1, [{ amount: 7500, missionary: ada }], 4);
          await giftIn(db, org, -1, [{ amount: 2500, missionary: ben }], 5);
          const undecided = ["waits", "gift_with_undecided_terms"];

          await expect(statesOf(db, org)).resolves.toStrictEqual([
            undecided,
            undecided,
            undecided,
          ]);
          await decided(db, org, program, NO_WORDS_TO_A_FUND);
          await expect(statesOf(db, org)).resolves.toStrictEqual([
            ["in", null],
            undecided,
            undecided,
          ]);
          await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
          await expect(statesOf(db, org)).resolves.toStrictEqual([
            ["in", null],
            ["in", null],
            ["in", null],
          ]);
        }));

      it("asks again for another program Fund", () =>
        inTx(db, async () => {
          const { org, program, ada, ben } = await missionBooks(db);
          const other = await addFund(db, org, "Field work in Africa");
          await assigned(db, org, { [ben]: other });
          await giftIn(db, org, -1, [{ amount: 7500, missionary: ada }], 4);
          await giftIn(db, org, -1, [{ amount: 2500, missionary: ben }], 5);
          await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
          await expect(statesOf(db, org)).resolves.toStrictEqual([
            ["in", null],
            ["waits", "gift_with_undecided_terms"],
          ]);
        }));

      it("books nothing when the decision changed after the review", () =>
        inTx(db, async () => {
          const { org, program, ada } = await missionBooks(db);
          await giftIn(db, org, -1, [{ amount: 7500, missionary: ada }]);
          await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
          const args = releasing(org, await reviewOf(db, org));
          await decided(db, org, program, NO_WORDS_TO_MISSIONARIES, {
            p_expected_version: 1,
            p_donor_restriction: WITH,
          });
          await expect(release(db, org, args)).resolves.toStrictEqual(STALE);
          await nothingStored(org);
        }));

      it("waits while the organization hasn't decided when a preference is a restriction, and only these gifts wait", () =>
        inTx(db, async () => {
          const mission = await missionBooks(db);
          const { org, ada } = mission;
          await giftIn(db, org, -1, [{ amount: 5000 }], 3);
          await giftIn(db, org, -1, [{ amount: 7500, missionary: ada }], 4);
          await settleTerms(db, mission);
          await confirmNativePolicy(db, org, {
            donor_preference: "not_decided",
          });
          await expect(statesOf(db, org)).resolves.toStrictEqual([
            ["in", null],
            ["waits", "preference_choice_not_decided"],
          ]);
          await confirmNativePolicy(db, org);
          expect(included(await reviewOf(db, org))).toHaveLength(2);
        }));

      it("waits under the rules an organization confirmed earlier, which say that these gifts aren't covered, and releases the others", () =>
        inTx(db, async () => {
          const mission = await missionBooks(db);
          const { org, ada } = mission;
          await underSecondRules(
            db,
            async () => await confirmNativePolicy(db, org, DECIDED),
          );
          await giftIn(db, org, -1, [{ amount: 5000 }], 3);
          await giftIn(db, org, -1, [{ amount: 7500, missionary: ada }], 4);
          await settleTerms(db, mission);
          await expect(statesOf(db, org)).resolves.toStrictEqual([
            ["in", null],
            ["waits", "gift_toward_missionary"],
          ]);
          await released(db, org);
          await confirmNativePolicy(db, org, DECIDED);
          expect(included(await reviewOf(db, org))).toHaveLength(1);
        }));

      it("keeps the decision on the words of a Fund that became a missionary's later", () =>
        inTx(db, async () => {
          const kit = termsKit(db);
          const { org, program, ada } = await missionBooks(db);
          const fund = await kit.fund(org);

          const gift = await giftIn(db, org, -1, [{ amount: 1050, fund }]);
          await giftIn(db, org, -1, [{ amount: 700, missionary: ada }], 3);
          await decided(db, org, fund, NO_WORDS_TO_A_FUND);
          await decided(db, org, program, NO_WORDS_TO_MISSIONARIES, {
            p_donor_restriction: WITH,
          });
          await kit.giveToWorker(fund, ada);
          await released(db, org);
          await expect(entryLinesOf(db, gift)).resolves.toStrictEqual([
            debit(program, 1050),
            income(program, 1050, WITHOUT, ada),
          ]);
        }));
    });

    describe("the terms that Finance decides", () => {
      const setsOf = async (org: Books) =>
        (await termsOf(db, org)).sets.map((set) => [
          set.fund_id,
          set.terms_key,
          set.words_state,
          set.waiting.map(({ gifts, amount }) => [gifts, amount]),
          set.decisions.length,
        ]);

      it("lists one set for each program Fund beside the Fund's own, with what waits under it", () =>
        inTx(db, async () => {
          const { org, program, ada, ben } = await missionBooks(db);
          const cleo = await addMissionary(db, org, "Cleo Field");
          await giftIn(db, org, -1, [{ amount: 5000, fund: program }], 3);
          await giftIn(
            db,
            org,
            -1,
            [
              { amount: 2000, missionary: ada },
              { amount: 3500, missionary: ben },
            ],
            4,
          );
          await giftIn(db, org, -1, [{ amount: 1000, missionary: ada }], 5);
          await giftIn(db, org, -1, [{ amount: 900, missionary: cleo }], 6);
          await expect(setsOf(org)).resolves.toStrictEqual([
            [program, NO_WORDS_TO_A_FUND, "none_saved", [[1, 5000]], 0],
            [program, NO_WORDS_TO_MISSIONARIES, "none_saved", [[2, 6500]], 0],
          ]);

          const { data } = await readTerms(db, org);
          expect(readRow(data)).toMatchObject({
            other_waiting: [],
            sets: [
              { toward_missionaries: false, fund_name: "Field work in Asia" },
              { toward_missionaries: true, fund_name: "Field work in Asia" },
            ],
          });
          expect(listOf((await mappingOf(db, org)).missionaries)).toStrictEqual(
            expect.arrayContaining([
              expect.objectContaining({
                id: cleo,
                waiting: [{ currency: "usd", gifts: 1, amount: 900 }],
              }),
            ]),
          );

          await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
          await released(db, org);
          await expect(setsOf(org)).resolves.toStrictEqual([
            [program, NO_WORDS_TO_A_FUND, "none_saved", [[1, 5000]], 0],
            [program, NO_WORDS_TO_MISSIONARIES, "none_saved", [], 1],
          ]);
        }));

      it("asks about a gift toward a missionary whose split staff changed by itself, in the Fund of the program", () =>
        inTx(db, async () => {
          const kit = termsKit(db);
          const { org, program, ada } = await missionBooks(db);

          const gift = await giftIn(db, org, -1, [
            { amount: 2000, missionary: ada },
          ]);

          await kit.changeLines(
            gift,
            `jsonb_set(purpose_snapshot,'{allocation,state}','"changed_in_review"')`,
          );
          await expect(termsOf(db, org)).resolves.toMatchObject({
            sets: [],
            other_waiting: [],
          });
          await expect(
            decided(db, org, program, NO_WORDS_TO_MISSIONARIES),
          ).rejects.toThrow("terms_not_found");
          await decided(
            db,
            org,
            program,
            `missionary:line:${await kit.lineId(gift, 1)}`,
          );
          await expect(statesOf(db, org)).resolves.toStrictEqual([
            ["in", null],
          ]);
        }));

      it("counts a gift whose Fund became a missionary's before anybody decided among those nobody can decide here, and shows no words", () =>
        inTx(db, async () => {
          const kit = termsKit(db);
          const { org, program, ada } = await missionBooks(db);
          const cleo = await addMissionary(db, org, "Cleo Field");
          const NAME = "Quiet Worker Family";

          const [undecided, settled, unmapped] = [
            await kit.fund(org, { name: NAME, note: NAME }),
            await kit.fund(org),
            await kit.fund(org),
          ];

          await kit.shownTerms(org, undecided);
          await kit.gift(org, [{ fund: undecided, amount: 1050 }]);
          await giftIn(db, org, -1, [{ amount: 700, fund: settled }], 3);
          await giftIn(db, org, -1, [{ amount: 900, fund: unmapped }], 4);
          await decided(db, org, settled, NO_WORDS_TO_A_FUND);
          await kit.giveToWorker(undecided, ada);
          await kit.giveToWorker(settled, ada);
          await kit.giveToWorker(unmapped, cleo);

          const { data } = await readTerms(db, org);
          expect(data).toMatchObject({
            sets: [{ fund_id: settled, waiting: [] }],
            other_waiting: [{ gifts: 1, amount: 1050 }],
          });
          expect(JSON.stringify(data)).not.toMatch(
            new RegExp(`${NAME}|${undecided}|${ada}`, "u"),
          );
          expect(
            (await statesOf(db, org)).filter(
              ([, reason]) => reason === "gift_with_undecided_terms",
            ),
          ).toHaveLength(1);
          await expect(
            attempt(
              db,
              "SELECT private.accounting_program_fund($1, $2, NULL, $3)",
              [org.tenant, org.entity, undecided],
            ),
          ).resolves.toMatchObject({ ok: true });
          expect(program).not.toBe(undecided);
        }));

      it("lets a gift wait whose frozen purpose names no missionary that exists, and never fails", () =>
        inTx(db, async () => {
          const kit = termsKit(db);
          const { org, ada } = await missionBooks(db);

          for (const [day, line] of [
            [3, { amount: 1000, missionary: ada }],
            [4, { amount: 2000 }],
          ] as const) {
            await kit.changeLines(
              await giftIn(db, org, -1, [line], day),
              `jsonb_set(purpose_snapshot,'{identity,missionary_id}','"Ada"')`,
            );
          }

          await expect(statesOf(db, org)).resolves.toStrictEqual([
            ["waits", "fund_not_settled"],
            ["waits", "fund_not_settled"],
          ]);
          await expect(termsOf(db, org)).resolves.toBeTruthy();
          await expect(mappingOf(db, org)).resolves.toBeTruthy();
        }));

      it("takes no decision for a Fund that serves no missionary, nor from another organization", () =>
        inTx(db, async () => {
          const { org, program, ada } = await missionBooks(db);
          const elsewhere = await missionBooks(db);
          await giftIn(db, org, -1, [{ amount: 2000, missionary: ada }]);

          const reasonOf = async (who: Books, fund: string) =>
            readRow(
              (
                await decide(db, who, {
                  fund,
                  key: NO_WORDS_TO_MISSIONARIES,
                })
              ).data,
            ).reason;

          await expect(reasonOf(org, org.fund)).resolves.toBe(
            "terms_not_found",
          );
          await expect(reasonOf(elsewhere.org, program)).resolves.toBe(
            "terms_not_found",
          );
          await expect(
            reasonOf(elsewhere.org, elsewhere.program),
          ).resolves.toBe("terms_not_found");
          await expect(
            decide(
              db,
              org,
              { fund: program, key: NO_WORDS_TO_MISSIONARIES },
              {},
              elsewhere.org.finance,
            ),
          ).resolves.toMatchObject({ error: { code: "42501" } });
          await expect(
            decide(db, org, { fund: program, key: "missionary:Ada" }),
          ).resolves.toMatchObject({ error: { code: "22023" } });
        }));
    });

    describe("the worker stays unnamed", () => {
      const NAME = "Quiet Worker Family";

      it("names no worker by name, code or identifier in the review, the release, an entry, the list, the terms, the audit rows or an error", () =>
        inTx(db, async () => {
          const org = await keptBooks(db);
          const program = await addFund(db, org, "Field work in Asia");

          const quiet = await addMissionary(db, org, NAME, {
            level: "restricted",
            alias: "Friend in Asia",
          });

          const own = await addFund(db, org, `Support of ${NAME}`, quiet);
          await assigned(db, org, { [quiet]: program });

          const { rows } = await db.query(
            `SELECT m.party_id, f.fund_code FROM public.missionaries AS m
               JOIN public.funds AS f ON f.missionary_id = m.id WHERE m.id = $1`,
            [quiet],
          );

          const { party_id: party, fund_code: code } = readRow(rows[0]);
          await giftIn(db, org, -1, [{ amount: 7500, missionary: quiet }], 3);

          const gift = await giftIn(
            db,
            org,
            -1,
            [{ amount: 1200, fund: own }],
            4,
          );

          const said: unknown[] = [
            await reviewOf(db, org),
            await readTerms(db, org),
            await decide(db, org, { fund: own, key: NO_WORDS_TO_MISSIONARIES }),
            await decide(db, org, { fund: own, key: NO_WORDS_TO_A_FUND }),
          ];

          await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
          said.push(await readTerms(db, org), await reviewOf(db, org));
          const id = await released(db, org);
          const [entry] = await postedFor(db, gift);
          const shown = await readEntry(db, org, readText(entry?.id));
          expect(listOf(shown.lines)).toMatchObject([
            {
              account_role: CLEARING,
              fund_name: "Field work in Asia",
              toward_missionary: false,
            },
            {
              account_role: INCOME,
              fund_name: "Field work in Asia",
              toward_missionary: true,
            },
          ]);

          const readRelease = (call: string, extra: JsonObject) =>
            callReleases(db, org.finance, call, {
              p_tenant_id: org.tenant,
              p_legal_entity_id: org.entity,
              ...extra,
            });

          said.push(
            shown,
            await listEntries(db, org),
            await readRelease("read_accounting_release", { p_release_id: id }),
            await readRelease("read_accounting_releases", {
              p_before_sequence: null,
            }),
          );

          await role(db, null);

          const audits = await db.query(
            `SELECT to_jsonb(a) AS r FROM public.audit_logs AS a
              WHERE tenant_id = $1 AND action LIKE 'accounting_%'`,
            [org.tenant],
          );

          expect(audits.rows.length).toBeGreaterThan(4);
          said.push(audits.rows);

          const text = JSON.stringify(said);

          for (const secret of [NAME, "Friend in Asia", quiet, own]) {
            expect(text).not.toContain(secret);
          }

          expect(text).not.toContain(readText(party));
          expect(text).not.toContain(readText(code));
        }));

      it("shows a program Fund that became a missionary's without its name, and takes no decision for it", () =>
        inTx(db, async () => {
          const { org, program, ada } = await missionBooks(db);
          await giftIn(db, org, -1, [{ amount: 7500, missionary: ada }]);
          await decided(db, org, program, NO_WORDS_TO_MISSIONARIES, {
            p_reason: `Asked about ${NAME}`,
          });
          await termsKit(db).giveToWorker(program, ada);
          const { data } = await readTerms(db, org);
          expect(data).toMatchObject({
            sets: [
              {
                fund_name: null,
                fund_state: "missionary",
                decisions: [{ reason: null }],
              },
            ],
          });
          expect(JSON.stringify(data)).not.toMatch(/Field work|Quiet/u);
          await expect(
            decide(
              db,
              org,
              { fund: program, key: NO_WORDS_TO_MISSIONARIES },
              { p_expected_version: 1, p_held_as: "agent" },
            ),
          ).resolves.toMatchObject({
            data: { reason: "fund_is_a_missionarys" },
          });
        }));
    });

    describe("Giving stays as it is", () => {
      it("changes no gift, receipt, Fund or balance of a missionary while a gift waits, is decided, released or moved in the mapping", () =>
        inTx(db, async () => {
          const mission = await missionBooks(db);
          const { org, ada } = mission;
          const other = await addFund(db, org, "Field work in Africa");
          await giftIn(db, org, -1, [{ amount: 5000 }], 3);
          await giftIn(db, org, -1, [{ amount: 7500, missionary: ada }], 4);
          const before = await givingOf(db, org.tenant);
          await expect(balanceOf(db, ada)).resolves.toBe(7500);
          await reviewOf(db, org);
          await settleTerms(db, mission);
          await released(db, org);
          await assigned(db, org, { [ada]: other });
          await expect(balanceOf(db, ada)).resolves.toBe(7500);
          await expect(givingOf(db, org.tenant)).resolves.toStrictEqual(before);
        }));

      it("never makes a gift to a missionary wait for the books", () =>
        inTx(db, async () => {
          const kit = effectsKit(db);
          const org = await kit.books({ confirmed: false, ready: false });
          const ada = await addMissionary(db, org, "Ada Field");

          await expect(
            kit.gift(org, [{ amount: 7500, missionary: ada }]),
          ).resolves.toBeTruthy();
          await expect(balanceOf(db, ada)).resolves.toBe(7500);
        }));
    });

    describe("what the database proves at commit", () => {
      const only = (rows: JsonObject[]) => {
        const [row] = rows;

        if (!row) {
          throw new Error("Expected a row");
        }

        return row;
      };

      const edited = (
        rows: JsonObject[],
        edit: (row: JsonObject) => JsonObject,
      ) => rows.map((row) => (row.missionary_id === null ? row : edit(row)));

      const digestOf = async (text: string) => {
        const { rows } = await db.query(
          "SELECT encode(sha256(convert_to($1, 'UTF8')), 'hex') AS digest",
          [text],
        );

        return readText(readRow(rows[0]).digest);
      };

      const withItsDigests = async (graph: Graph) => {
        let text = JSON.stringify(graph);

        for (const [table, name, digest] of [
          [INTENTS, "intent_content", "intent_sha256"],
          [INTENTS, "effect_content", "effect_sha256"],
          [INTENTS, "coverage_content", "coverage_sha256"],
          [RELEASES, "review_content", "review_sha256"],
          [RELEASES, "mapping_coverage_content", "mapping_coverage_sha256"],
          [ENTRIES, "content", "content_sha256"],
          [EVIDENCE, "content", "content_sha256"],
        ] as const) {
          const row = only(graphFrom(text)[table]);
          text = text.replaceAll(
            readText(row[digest]),
            await digestOf(readText(row[name])),
          );
        }

        return graphFrom(text);
      };

      const swapped = (graph: Graph, from: string, to: string) =>
        graphFrom(JSON.stringify(graph).replaceAll(from, to));

      async function graphOf() {
        const mission = await missionBooks(db);
        const { org, program, ada } = mission;
        await giftIn(db, org, -1, [{ amount: 7500, missionary: ada }]);
        await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);

        return { ...mission, graph: await wholeRelease(db, org) };
      }

      it("takes the same rows again when nothing about them changed", () =>
        inTx(db, async () => {
          const { graph } = await graphOf();
          await expect(commitOf(db, graph)).resolves.toBe("committed");
        }));

      it.each<[string, string, string | null]>([
        ["no missionary", "accounting_release_not_posted", null],
        ["another missionary", "accounting_release_not_posted", "ben"],
      ])("refuses an entry whose line names %s", (_, refusal, instead) =>
        inTx(db, async () => {
          const { graph, ada, ben } = await graphOf();
          const named = instead === "ben" ? ben : null;

          const entry = only(graph[ENTRIES]);

          const planted = await withItsDigests({
            ...graph,
            [ENTRY_LINES]: edited(graph[ENTRY_LINES], (row) => ({
              ...row,
              missionary_id: named,
            })),
            [ENTRIES]: [
              {
                ...entry,
                content: readText(entry.content).replace(
                  `"missionary_id": "${ada}"`,
                  `"missionary_id": ${JSON.stringify(named)}`,
                ),
              },
            ],
          });

          await expect(commitOf(db, planted)).resolves.toBe(refusal);
        }),
      );

      it("refuses an effect that names another missionary than its gift, also one with the same program Fund", () =>
        inTx(db, async () => {
          const { graph, ada, ben } = await graphOf();

          await expect(
            commitOf(db, await withItsDigests(swapped(graph, ada, ben))),
          ).resolves.toBe("accounting_effect_incomplete");
        }));

      it("refuses a Fund that the mapping of the release doesn't give the missionary", () =>
        inTx(db, async () => {
          const { graph, org, program } = await graphOf();

          await expect(
            commitOf(
              db,
              await withItsDigests(swapped(graph, program, org.fund)),
            ),
          ).resolves.toBe("accounting_release_incomplete");
        }));

      it("refuses a missionary on a debit, on fee cover and on an opening", () =>
        inTx(db, async () => {
          const { graph, org, program, ada } = await graphOf();

          await expect(
            commitOf(db, {
              ...graph,
              [LINES]: graph[LINES].map((row) => ({
                ...row,
                missionary_id: ada,
              })),
            }),
          ).resolves.toContain("accounting_effect_lines_missionary_check");

          const bank = await accountFor(db, org, "bank");

          const owed = await accountFor(db, org, "conditional_gift_liability");

          const opening = await plant(db, org, {
            origin: "opening",
            lines: [
              { account: bank, fund: program, debit: 500 },
              { account: owed, fund: program, credit: 500, missionary: ada },
            ],
          });

          expect(opening).toMatchObject({
            ok: false,
            message: "accounting_entry_role_refused",
          });
        }));
    });

    it("reads the same through the service: the terms, the review, the rules and the entry", () =>
      inTx(db, async () => {
        const { org, program, ada } = await missionBooks(db);

        const gift = await giftIn(db, org, -1, [
          { amount: 7500, missionary: ada },
        ]);

        const scope = { legalEntityId: org.entity };

        await expect(
          termsServiceFor(db, org.finance).getDonorTerms(scope),
        ).resolves.toMatchObject({
          outcome: "found",
          terms: {
            sets: [
              {
                fundId: program,
                termsKey: NO_WORDS_TO_MISSIONARIES,
                towardMissionaries: true,
                wordsState: "none_saved",
              },
            ],
          },
        });
        await expect(
          releasesServiceFor(db, org.finance).getReleaseReview(scope),
        ).resolves.toMatchObject({
          outcome: "found",
          review: { gifts: [{ reason: "gift_with_undecided_terms" }] },
        });
        await expect(
          termsServiceFor(db, org.finance).decideDonorTerms({
            ...scope,
            fundId: program,
            termsKey: NO_WORDS_TO_MISSIONARIES,
            expectedVersion: 0,
            donorRestriction: WITH,
            supportCondition: "unconditional",
            heldAs: "own",
            reason: "Our board decided this.",
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          policyServiceFor(db, org.finance).getPostingSetup(scope),
        ).resolves.toMatchObject({
          outcome: "found",
          setup: { proposed: { rulesVersion: 6 } },
        });
        await released(db, org);
        const [entry] = await postedFor(db, gift);
        await expect(
          entriesServiceFor(db, org.finance).getEntry({
            ...scope,
            entryId: readText(entry?.id),
          }),
        ).resolves.toMatchObject({
          outcome: "found",
          entry: {
            lines: [{ towardMissionary: false }, { towardMissionary: true }],
          },
        });
      }));

    it.each<[string, JsonObject, string | null]>([
      ["a gift without words", {}, NO_WORDS_TO_MISSIONARIES],
      [
        "a gift to the Fund of a missionary",
        { identity: { kind: "fund", fund_kind: "missionary" } },
        NO_WORDS_TO_MISSIONARIES,
      ],
      [
        "words that a later checkout shows",
        { donor_terms: { state: "captured", digest: "a".repeat(64) } },
        `missionary:${"a".repeat(64)}`,
      ],
      [
        "a monthly gift from the words of its sign-up",
        {
          monthly_signup_terms: {
            state: "found",
            donor_terms: { state: "captured", digest: "b".repeat(64) },
          },
        },
        `missionary:${"b".repeat(64)}`,
      ],
      [
        "a monthly gift that fits no line of its sign-up",
        { monthly_signup_terms: { state: "line_not_identified" } },
        null,
      ],
      [
        "a split that staff changed",
        { allocation: { state: "changed_in_review" } },
        null,
      ],
      [
        "a gift to a Fund",
        { identity: { kind: "fund", fund_kind: "project" } },
        NO_WORDS_TO_A_FUND,
      ],
    ])("keeps %s in a set of its own", async (_, saved, key) => {
      const { rows } = await db.query(
        "SELECT terms_key FROM private.accounting_line_terms($1::jsonb)",
        [
          JSON.stringify({
            identity: { kind: "ministry_assignment", missionary_id: "m" },
            allocation: { state: "as_intake" },
            donor_terms: { state: "not_captured" },
            monthly_signup_terms: "not_applicable",
            ...saved,
          }),
        ],
      );

      expect(rows).toStrictEqual([{ terms_key: key }]);
    });

    it("takes no missionary in an entry by hand", () =>
      inTx(db, async () => {
        const { org, program, ada } = await missionBooks(db);
        const bank = await accountFor(db, org, "bank");
        const other = await accountFor(db, org, "other_asset");

        const entry = {
          entry_date: month(-1),
          entry_kind: "ordinary",
          reason: "Moved by hand.",
          reference: null,
          correction: null,
          corrects_entry_id: null,
          lines: [
            {
              account_id: other.id,
              fund_id: program,
              debit_amount: 100,
              missionary_id: ada,
            },
            { account_id: bank.id, fund_id: program, credit_amount: 100 },
          ],
        };

        await expect(preview(db, org, entry)).resolves.toMatchObject({
          error: { code: "22023" },
        });
        await expect(
          postFromSource(db, org, "opening", entry, org.finance),
        ).resolves.toMatchObject({ code: "22023" });
      }));

    it("releases no gift of another organization, and shows it none", () =>
      inTx(db, async () => {
        const mission = await missionBooks(db);
        const elsewhere = await missionBooks(db);
        const { org, ada } = mission;
        await giftIn(db, org, -1, [{ amount: 7500, missionary: ada }]);
        await giftIn(db, org, -1, [{ amount: 700 }], 3);
        await settleTerms(db, mission);
        const review = await reviewOf(db, org);
        await expect(
          release(db, elsewhere.org, releasing(elsewhere.org, review)),
        ).resolves.toStrictEqual({ outcome: "not_found" });
        await expect(
          release(db, org, releasing(org, review), elsewhere.org.finance),
        ).resolves.toStrictEqual({ error: "42501" });
        await nothingStored(org);
        await nothingStored(elsewhere.org);
      }));

    describe("the migration", () => {
      const files = [
        MISSIONARY_MIGRATION,
        STATEMENT_MIGRATION,
        DISPUTE_FUND_MIGRATION,
        LOCKS_MIGRATION,
        ...filesFrom(STEPS_MIGRATION),
      ];

      const up = files.map(sqlOf).join("\n");

      const down = files
        .toReversed()
        .map((name) => sqlOf(`rollback_${name}`))
        .join("\n");

      const definitions = async () =>
        readRows(
          (
            await db.query(
              `SELECT p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS body,
                      p.proowner::regrole::text AS owner, obj_description(p.oid) AS said,
                      ARRAY(SELECT a::text FROM unnest(p.proacl) AS a ORDER BY a::text COLLATE "C") AS acl
                 FROM pg_proc AS p
                WHERE p.pronamespace::regnamespace::text IN ('private', 'tenant_guard', 'public')
                  AND p.proname ~ 'native_|accounting'
               UNION ALL
               SELECT c.conrelid::regclass || '.' || c.conname, pg_get_constraintdef(c.oid), NULL, NULL, NULL
                 FROM pg_constraint AS c
                WHERE c.conrelid::regclass::text ~ '^private.accounting_'
               UNION ALL
               SELECT a.attrelid::regclass || '.' || a.attname, format_type(a.atttypid, a.atttypmod), NULL,
                      col_description(a.attrelid, a.attnum),
                      ARRAY(SELECT g::text FROM unnest(a.attacl) AS g ORDER BY g::text COLLATE "C")
                 FROM pg_attribute AS a
                WHERE a.attnum > 0 AND NOT a.attisdropped
                  AND a.attrelid::regclass::text ~ '^private.accounting_'
               UNION ALL
               SELECT 'grants on ' || c.oid::regclass, NULL, c.relowner::regrole::text, NULL,
                      ARRAY(SELECT g::text FROM unnest(c.relacl) AS g ORDER BY g::text COLLATE "C")
                 FROM pg_class AS c
                WHERE c.oid::regclass::text ~ '^private.accounting_'
                ORDER BY 1, 2`,
            )
          ).rows,
        );

      it("goes back and forward while nothing is booked", () =>
        inTx(db, async () => {
          await db.query("SET LOCAL search_path = ''");
          const now = await definitions();
          await db.query(down);
          const before = JSON.stringify(await definitions());
          expect(before).toContain("native_entry.v3");
          expect(before).not.toMatch(
            /native_entry\.v4|accounting_program_fund|accounting_fund_is_for|missionary:/u,
          );
          await db.query(up);
          await expect(definitions()).resolves.toEqual(now);
        }));

      it("keeps what was decided before for a Fund, and refuses to go back once a gift toward a missionary was decided or booked", () =>
        inTx(db, async () => {
          const missionary = sqlOf(MISSIONARY_MIGRATION);
          const undo = sqlOf(`rollback_${MISSIONARY_MIGRATION}`);

          await db.query(down);
          const org = await keptBooks(db);
          await giftIn(db, org, -1);
          await decided(db, org, org.fund, NO_WORDS_TO_A_FUND);
          await settle(db);
          await db.query(missionary);
          expect(included(await reviewOf(db, org))).toHaveLength(1);

          const { program, ada, org: mission } = await missionBooks(db);
          await giftIn(db, mission, -1, [{ amount: 100, missionary: ada }]);
          await decided(db, mission, program, NO_WORDS_TO_MISSIONARIES);
          await settle(db);
          await expect(attempt(db, undo)).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message:
              "the books hold gifts, entries or decisions on gifts toward missionaries; repair forward instead",
          });
          await released(db, mission);
          await expect(attempt(db, missionary)).resolves.toMatchObject({
            ok: false,
          });
        }));
    });
  },
);
