import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { refundReviewRow } from "../../../../packages/api/src/admin/accounting/refund-releases-rows";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { settle } from "../issue-1041/accounting-release-harness";
import {
  addFund,
  addMissionary,
  setFundOpen,
} from "../issue-1055/fund-mapping-harness";
import {
  noonOf,
  postedAfterTheApproval,
  refundReview,
  releaseRefunds,
  stateOf,
  statesIn,
  waitsFor,
} from "../issue-1091/refunds-harness";
import type { Line } from "../issue-1091/refunds-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  feeFund,
  inTx,
  outcomeOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  RECEIVABLE,
  balancesOf,
  disputeTold,
  owedByTheProvider,
  stepsBooked,
} from "./dispute-books-harness";
import type { DisputeStatus } from "./dispute-books-harness";
import {
  AFTER,
  BEFORE,
  GIVEN_ON,
  LATER,
  askedFor,
  bookFaults,
  booksOpenedWith,
} from "./disputes-at-the-opening-harness";
import { termsOf } from "./donor-terms-harness";
import {
  ENDS_WITH_ITS_PURPOSE,
  NORTH,
  restrictedTo,
} from "./gifts-before-the-opening-harness";
import {
  NO_WORDS_TO_A_FUND,
  assigned,
  decided,
} from "./missionary-gifts-harness";
import { BANK, NET_ASSETS, carried, givingKit } from "./openings-harness";
import { answered, placedIn } from "./placed-gifts-harness";

const FREE = "without_donor_restrictions";

const NONE = "not_applicable";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the Funds of a dispute that the opening balances hold",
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

    const withTheRealTerms = async () => {
      const real = new Client({ connectionString: ADMIN_URL });
      await real.connect();

      try {
        const { rows } = await real.query(
          "SELECT pg_get_functiondef('private.accounting_gift_line_terms(uuid,uuid)'::regprocedure) AS owner",
        );

        await db.query(readText(readRow(rows[0]).owner));
      } finally {
        await real.end();
      }
    };

    const byHand = async (sql: string, args: unknown[]) => {
      await role(db, null);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(sql, args);
      await db.query("SET LOCAL session_replication_role = origin");
    };

    const openFund = async (org: Books, name: string) => {
      const fund = await addFund(db, org, name);
      await setFundOpen(db, fund, true);
      await givingKit(db).rows(
        "UPDATE public.funds SET public_visibility = 'listed' WHERE id = $1",
        [fund],
      );

      return fund;
    };

    const inTheBooks = async (org: Books) =>
      (await balancesOf(db, org)).filter(
        ([account]) =>
          account === "contribution_income" || account === "processor_clearing",
      );

    describe("more than one dispute of a gift", () => {
      const FIRST = "dp_a0000000000000000000000000000001";

      const SECOND = "dp_b0000000000000000000000000000002";

      const twice = async (
        cents: readonly [number, number],
        [own, other, fee]: readonly [number, number, number] = [
          3333, 6567, 100,
        ],
      ) =>
        await booksOpenedWith(db, async (org) => {
          const relief = await openFund(org, "Relief");
          const cover = await feeFund(db, org);

          const { stage, gift } = await givingKit(db).posted(
            org,
            noonOf(GIVEN_ON),
            [
              { amount: own, fund: org.fund },
              { amount: other, fund: relief },
              { amount: fee, fund: cover, fee: true },
            ],
          );

          for (const [index, id] of [FIRST, SECOND].entries()) {
            await disputeTold(
              db,
              org,
              { stage },
              {
                status: "needs_response",
                cents: cents[index] ?? 0,
                on: BEFORE,
                id,
              },
            );
          }

          return {
            lines: await askedFor(db, org, { gift_id: gift }),
            stage,
            gift,
            funds: [org.fund, relief, cover],
          };
        });

      it("shares the lines of the opening, and each loss clears its own part to the cent", () =>
        inTx(db, async () => {
          const { org, stage, gift, funds, lines } = await twice([1111, 566]);

          expect(
            lines
              .filter(({ balance }) => balance > 0)
              .map(({ fund_id: fund, balance }) => [fund, balance]),
          ).toStrictEqual(
            expect.arrayContaining([
              [funds[0], 559],
              [funds[1], 1101],
              [funds[2], 17],
            ]),
          );

          const lost = async (id: string, cents: number, on: string) => {
            await disputeTold(
              db,
              org,
              { stage },
              { status: "lost", cents, on, id },
            );
            await releaseRefunds(db, org);
          };

          await lost(SECOND, 566, AFTER);
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([
            [RECEIVABLE, funds[1], -730, NONE],
            [RECEIVABLE, funds[0], -370, NONE],
            [RECEIVABLE, funds[2], -11, NONE],
          ]);
          await lost(FIRST, 1111, LATER);
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
          await expect(stepsBooked(db, gift)).resolves.toHaveLength(2);
          await expect(inTheBooks(org)).resolves.toStrictEqual([
            ["contribution_income", funds[1], -1101, FREE],
            ["contribution_income", funds[0], -559, FREE],
            ["contribution_income", funds[2], -17, FREE],
          ]);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        }));

      it("leaves no cent in a Fund when every Fund has the same part", () =>
        inTx(db, async () => {
          const { org, stage, funds } = await twice(
            [1000, 2000],
            [3000, 3000, 3000],
          );

          for (const [id, cents, on] of [
            [FIRST, 1000, AFTER],
            [SECOND, 2000, LATER],
          ] as const) {
            await disputeTold(
              db,
              org,
              { stage },
              { status: "won", cents, on, id },
            );
          }

          const review = await refundReview(db, org);
          expect(statesIn(review)).toHaveLength(2);
          await releaseRefunds(db, org, {
            p_period_start: `${AFTER.slice(0, 8)}01`,
          });
          const owed = await owedByTheProvider(db, org);
          expect(
            owed.map((line) => Number(line[2])).toSorted((a, b) => a - b),
          ).toStrictEqual([-667, -667, -666]);
          expect(owed.map((line) => String(line[1])).toSorted()).toStrictEqual(
            [...funds].toSorted(),
          );
          await releaseRefunds(db, org);
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        }));

      it.each<[string, [DisputeStatus, DisputeStatus]]>([
        ["the first is lost and the second won", ["lost", "won"]],
        ["the first is won and the second lost", ["won", "lost"]],
        ["both are won", ["won", "won"]],
      ])("leaves nothing with the provider when %s", (_, [first, second]) =>
        inTx(db, async () => {
          const { org, stage } = await twice([6000, 4000]);
          await disputeTold(
            db,
            org,
            { stage },
            { status: second, cents: 4000, on: AFTER, id: SECOND },
          );
          await disputeTold(
            db,
            org,
            { stage },
            { status: first, cents: 6000, on: LATER, id: FIRST },
          );
          await releaseRefunds(db, org);

          if ((await stateOf(db, org)).length > 0) {
            await releaseRefunds(db, org);
          }

          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);

          const lost =
            (first === "lost" ? 6000 : 0) + (second === "lost" ? 4000 : 0);

          const sum = async (account: string) =>
            (await balancesOf(db, org))
              .filter((line) => line[0] === account)
              .reduce((total, line) => total + Number(line[2]), 0);

          await expect(sum("contribution_income")).resolves.toBe(0 - lost);
          await expect(sum("processor_clearing")).resolves.toBe(lost - 10_000);
        }),
      );
    });

    describe("a gift that wasn't posted at the opening", () => {
      type Stage = Awaited<ReturnType<ReturnType<typeof givingKit>["given"]>>;

      const waiting = async (
        lines: (
          org: Books,
          funds: Map<string, string>,
        ) => Line[] | Promise<Line[]>,
        {
          carriedIn,
          change,
          asks = true,
          restricted = false,
        }: {
          carriedIn?: (org: Books, funds: Map<string, string>) => string;
          change?: (org: Books, stage: Stage) => Promise<void>;
          asks?: boolean;
          restricted?: boolean;
        } = {},
      ) =>
        await booksOpenedWith(
          db,
          async (org) => {
            const relief = await openFund(org, "Relief");
            const field = await openFund(org, "Field");

            const funds = new Map([
              ["Relief", relief],
              ["Field", field],
            ]);

            const giving = givingKit(db);

            const stage = await giving.given(
              org,
              noonOf(GIVEN_ON),
              await lines(org, funds),
            );

            await change?.(org, stage);

            const id = await disputeTold(
              db,
              org,
              { stage },
              { status: "needs_response", cents: 10_000, on: BEFORE },
            );

            const name = { gift_reference: stage.donation };

            if (!asks) {
              await settle(db);
              await byHand(
                "UPDATE public.staged_gift_allocations SET amount = amount - 1 WHERE staged_gift_id = $1",
                [stage.stageId],
              );
            }

            const fund = carriedIn?.(org, funds) ?? org.fund;

            return {
              lines: [
                carried(BANK, fund, 20_000),
                carried("1120", fund, 10_000, name),
                carried(NET_ASSETS, fund, restricted ? -20_000 : -30_000),
                ...(restricted
                  ? [await restrictedTo(db, org, NORTH, 10_000, fund)]
                  : []),
              ],
              stage,
              id,
              relief,
              field,
            };
          },
          { mapped: true },
        );

      const postNow = async (org: Books, stage: Stage) => {
        const giving = givingKit(db);
        await giving.clearHolds(org.admin, stage.stageId);
        const { posted_gift_id: gift } = await giving.approve(stage);
        await postedAfterTheApproval(db, org, gift);

        return gift;
      };

      const splitInto = async (
        org: Books,
        stage: Stage,
        parts: { fund_id: string; amount: number }[],
      ) => {
        outcomeOf(
          await asCaller(
            db,
            org.admin,
            "select public.review_staged_gift_allocations($1,$2,$3::jsonb,$4::timestamptz,$5) as r",
            [
              org.tenant,
              stage.stageId,
              JSON.stringify(parts),
              await givingKit(db).revisionOfStage(stage),
              "The donor's letter names another fund",
            ],
          ),
        );
        await role(db, null);
      };

      it("follows the gift when staff change its split: the win puts the money in its own Funds", () =>
        inTx(db, async () => {
          const { org, stage, id, relief } = await waiting(
            ({ fund }, funds) => [
              { amount: 6000, fund },
              { amount: 4000, fund: funds.get("Relief") },
            ],
            {
              change: (books, staged) =>
                splitInto(books, staged, [
                  { fund_id: books.fund, amount: 10_000 },
                ]),
            },
          );

          await splitInto(org, stage, [
            { fund_id: org.fund, amount: 6000 },
            { fund_id: relief, amount: 4000 },
          ]);
          await disputeTold(
            db,
            org,
            { stage },
            { status: "won", cents: 10_000, on: AFTER, id },
          );
          const gift = await postNow(org, stage);
          const review = refundReviewRow.parse(await refundReview(db, org));

          expect(review.refunds).toMatchObject([
            {
              event: "dispute_won",
              state: "in",
              dispute: {
                moves: [
                  {
                    fromFundId: org.fund,
                    fundId: relief,
                    fundName: "Relief",
                    amount: 4000,
                  },
                ],
              },
            },
          ]);
          await releaseRefunds(db, org);
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
          await expect(inTheBooks(org)).resolves.toStrictEqual([
            ["contribution_income", org.fund, -4000, FREE],
            ["contribution_income", relief, 4000, FREE],
            ["processor_clearing", org.fund, -6000, NONE],
            ["processor_clearing", relief, -4000, NONE],
          ]);
          await expect(stepsBooked(db, gift)).resolves.toHaveLength(1);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        }));

      it("holds a win when moving it between Funds would need the donor's restriction in the opening", () =>
        inTx(db, async () => {
          const { org, stage, id, relief } = await waiting(
            ({ fund }, funds) => [
              { amount: 6000, fund },
              { amount: 4000, fund: funds.get("Relief") },
            ],
            {
              restricted: true,
              change: (books, staged) =>
                splitInto(books, staged, [
                  { fund_id: books.fund, amount: 10_000 },
                ]),
            },
          );

          await splitInto(org, stage, [
            { fund_id: org.fund, amount: 6000 },
            { fund_id: relief, amount: 4000 },
          ]);
          await disputeTold(
            db,
            org,
            { stage },
            { status: "won", cents: 10_000, on: AFTER, id },
          );
          await postNow(org, stage);
          await db.query(
            `SELECT set_config('fixture.terms', '{"2": {"restriction": "with_donor_restrictions"}}', true)`,
          );

          for (const fund of [org.fund, relief]) {
            await decided(
              db,
              org,
              fund,
              NO_WORDS_TO_A_FUND,
              ENDS_WITH_ITS_PURPOSE,
            );
          }

          await expect(stateOf(db, org)).resolves.toStrictEqual(
            waitsFor("opening_restriction_unknown", "dispute_won"),
          );
          await expect(inTheBooks(org)).resolves.toStrictEqual([]);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        }));

      it("waits until Finance says for each line that staff placed whether the donor's words let the money go there", () =>
        inTx(db, async () => {
          await withTheRealTerms();

          const { org, stage, id, relief } = await waiting(({ fund }) => [
            { amount: 10_000, fund },
          ]);

          await splitInto(org, stage, [
            { fund_id: org.fund, amount: 6000 },
            { fund_id: relief, amount: 4000 },
          ]);
          await disputeTold(
            db,
            org,
            { stage },
            { status: "won", cents: 10_000, on: AFTER, id },
          );
          await postNow(org, stage);
          await expect(stateOf(db, org)).resolves.toStrictEqual(
            waitsFor("gift_with_undecided_terms", "dispute_won"),
          );

          const { sets, other_waiting: unknown } = await termsOf(db, org);
          expect(sets.flatMap((set) => set.waiting)).toStrictEqual([]);
          expect(unknown).toStrictEqual([]);

          for (const [fund, amount] of [
            [org.fund, 6000],
            [relief, 4000],
          ] as const) {
            const asked = await placedIn(db, org, fund);
            expect(asked).toMatchObject([{ amount, decisions: [] }]);
            await answered(
              db,
              org,
              fund,
              asked.map(({ terms_key: key }) => readText(key)),
            );
          }

          await releaseRefunds(db, org);
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
          await expect(inTheBooks(org)).resolves.toStrictEqual([
            ["contribution_income", org.fund, -4000, FREE],
            ["contribution_income", relief, 4000, FREE],
            ["processor_clearing", org.fund, -6000, NONE],
            ["processor_clearing", relief, -4000, NONE],
          ]);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        }));

      it("keeps a gift to a missionary in the Fund that was chosen for them before", () =>
        inTx(db, async () => {
          let ada = "";

          const { org, stage, id, field, relief } = await waiting(
            async (books) => {
              ada = await addMissionary(db, books, "Ada of the hills");

              return [{ amount: 10_000, missionary: ada }];
            },
            { asks: false, carriedIn: (_, funds) => funds.get("Field") ?? "" },
          );

          await assigned(db, org, { [ada]: field });
          await assigned(db, org, { [ada]: relief });
          await byHand(
            "UPDATE public.staged_gift_allocations SET amount = amount + 1 WHERE staged_gift_id = $1",
            [stage.stageId],
          );
          await disputeTold(
            db,
            org,
            { stage },
            { status: "won", cents: 10_000, on: AFTER, id },
          );
          await postNow(org, stage);
          await releaseRefunds(db, org);
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
          await expect(inTheBooks(org)).resolves.toStrictEqual([
            ["processor_clearing", field, -10_000, NONE],
          ]);
        }));

      it("moves a gift to a missionary out of a Fund that a person chose when Core knew no split", () =>
        inTx(db, async () => {
          let ada = "";

          const { org, stage, id, field } = await waiting(
            async (books) => {
              ada = await addMissionary(db, books, "Ada of the hills");

              return [{ amount: 10_000, missionary: ada }];
            },
            { asks: false },
          );

          await assigned(db, org, { [ada]: field });
          await byHand(
            "UPDATE public.staged_gift_allocations SET amount = amount + 1 WHERE staged_gift_id = $1",
            [stage.stageId],
          );
          await disputeTold(
            db,
            org,
            { stage },
            { status: "won", cents: 10_000, on: AFTER, id },
          );
          const gift = await postNow(org, stage);
          await expect(refundReview(db, org)).resolves.toMatchObject({
            refunds: [
              { dispute: { moves: [{ fund_id: field, fund_name: "Field" }] } },
            ],
          });
          await releaseRefunds(db, org);
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
          await expect(stepsBooked(db, gift)).resolves.toStrictEqual([
            {
              event: "dispute_won",
              date: AFTER,
              lines: [
                [RECEIVABLE, org.fund, 10_000, NONE],
                ["processor_clearing", field, -10_000, NONE],
                ["contribution_income", org.fund, -10_000, FREE],
                ["contribution_income", field, 10_000, FREE],
              ],
            },
          ]);

          await role(db, null);

          const { rows } = await db.query(
            `SELECT l.missionary_id AS missionary FROM private.accounting_entry_lines AS l
              WHERE l.tenant_id = $1 AND l.account_role = 'contribution_income'
                AND l.fund_id = $2`,
            [org.tenant, field],
          );

          expect(rows).toStrictEqual([{ missionary: ada }]);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        }));
    });
  },
);
