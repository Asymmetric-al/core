import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import {
  TERMS_OWNER,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { listOf, release } from "../issue-1041/accounting-release-harness";
import type { PayoutFacts } from "../issue-1080/settlement-kit";
import {
  giftOn,
  graphOfRelease,
  releaseRefunds,
  rowsOf,
  withItsDigests,
} from "../issue-1091/refunds-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { filesFrom, undoing } from "./books-files";
import { ledgerDefinitions } from "./ledger-definitions";
import { commitOf, graphFrom } from "./missionary-gifts-harness";
import type { Graph } from "./missionary-gifts-harness";
import { replacePayoutValues } from "./payout-replacements";
import type { PayoutChange } from "./payout-replacements";
import {
  ARRIVED,
  BACK,
  BY_BALANCE_MIGRATION,
  GIVEN,
  LEFT,
  bookedSteps,
  chargeOf,
  givenBack,
  money,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releasePayouts,
  releasingPayouts,
  standing,
  stepsIn,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";
import { released, sqlOf } from "./posted-gifts-harness";

const BALANCES = "private.accounting_payout_balances";

const COUNTED = "private.accounting_payout_counted";

const REFUSED = "accounting_effect_incomplete";

const APPLIED = { outcome: "applied" };

const byHand = (
  left: string,
  amount: number,
  over: Partial<PayoutFacts> = {},
) =>
  paidOn(left, left, amount, {
    automatic: false,
    reconciliation_status: "not_applicable",
    status: "in_transit",
    ...over,
  });

async function twoGifts(db: Client, { org, water, meals }: PayoutBooks) {
  const gifts = [
    await giftOn(db, org, GIVEN, [{ amount: 10_000, fund: water }]),
    await giftOn(db, org, GIVEN, [{ amount: 20_000, fund: meals }]),
  ] as const;

  const processor = processorFor(db, org);
  await processor.counts(
    chargeOf(gifts[0], GIVEN, 10_000, 0),
    chargeOf(gifts[1], GIVEN, 20_000, 0, 1),
  );
  await released(db, org, {}, month(-1));

  return { gifts, processor };
}

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: what the database proves of a payout that names no gifts",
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

    describe("at the commit", () => {
      beforeEach(async () => {
        await db.query("BEGIN");
      });

      afterEach(async () => {
        await db.query("ROLLBACK");
      });

      type Planned = {
        graph: Graph;
        balances: JsonObject[];
        counted: JsonObject[];
      };

      const newIn = async (org: Books, table: string, known: string) =>
        (await rowsOf(db, table, org.tenant)).filter(
          (row) => !known.includes(JSON.stringify(row)),
        );

      async function planned(org: Books): Promise<Planned> {
        const known = JSON.stringify([
          await rowsOf(db, BALANCES, org.tenant),
          await rowsOf(db, COUNTED, org.tenant),
        ]);

        let balances: JsonObject[] = [];
        let counted: JsonObject[] = [];

        const graph = await graphOfRelease(db, org, async () => {
          const id = await releasePayouts(db, org);
          balances = await newIn(org, BALANCES, known);
          counted = await newIn(org, COUNTED, known);

          return id;
        });

        return { graph, balances, counted };
      }

      const committed = async ({ graph, balances, counted }: Planned) =>
        await commitOf(db, graph, { [BALANCES]: balances, [COUNTED]: counted });

      const replaced = (plan: Planned, ...changes: PayoutChange[]) => {
        const text = replacePayoutValues(JSON.stringify(plan.graph), changes);

        return { ...plan, graph: withItsDigests(graphFrom(text)) };
      };

      async function twoParts() {
        const books = await payoutBooks(db);
        const { org } = books;
        const { processor } = await twoGifts(db, books);
        await processor.pays(byHand(LEFT, 15_000), []);
        const first = await planned(org);
        await releasePayouts(db, org);
        await processor.pays(byHand(BACK, 6000), []);

        return { ...books, first, second: await planned(org) };
      }

      it("takes the same rows again when nothing about them changed", async () => {
        const { second } = await twoParts();
        expect(second.balances).toHaveLength(1);
        expect(second.counted).toHaveLength(1);
        await expect(committed(replaced(second))).resolves.toBe("committed");
      });

      it("refuses a cent that moved from one Fund's share to another's", async () => {
        const { second } = await twoParts();
        await expect(
          committed(
            replaced(
              second,
              { fromCents: 2000, toCents: 1999 },
              { fromCents: 4000, toCents: 4001 },
            ),
          ),
        ).resolves.toBe(REFUSED);
      });

      it("refuses a balance that says a Fund had more than it had", async () => {
        const { second } = await twoParts();
        await expect(
          committed(
            replaced(
              second,
              { fromCents: 5000, toCents: 5001 },
              { fromCents: 10_000, toCents: 9999 },
            ),
          ),
        ).resolves.toBe(REFUSED);
      });

      it("refuses a payout that doesn't say what it counted, or which payout it follows", async () => {
        const { second } = await twoParts();

        for (const plan of [
          { ...second, counted: [] },
          { ...second, balances: [], counted: [] },
        ]) {
          await db.query("SAVEPOINT planted");
          await expect(committed(plan)).resolves.toBe(REFUSED);
          await db.query("ROLLBACK TO SAVEPOINT planted");
        }
      });

      it("refuses a second first payout of an account, and a second one after the same", async () => {
        const { second } = await twoParts();
        await expect(
          committed({
            ...second,
            balances: second.balances.map((row) => ({
              ...row,
              after_intent_id: null,
            })),
          }),
        ).resolves.toMatch(/accounting_payout_balances_after_key/u);
      });

      it("refuses to count one fact for two payouts", async () => {
        const { first, second } = await twoParts();
        const [mine] = second.counted;
        await expect(
          committed({
            ...second,
            counted: [
              ...second.counted,
              ...first.counted.map((row) => ({
                ...row,
                payout_intent_id: mine?.payout_intent_id ?? null,
              })),
            ],
          }),
        ).resolves.toMatch(/accounting_payout_counted_pkey/u);
      });

      it("adds nothing to a payout after the commit that booked it, and never changes it", async () => {
        const books = await payoutBooks(db);
        const { processor } = await twoGifts(db, books);
        await processor.pays(byHand(LEFT, 15_000), []);
        await releasePayouts(db, books.org);
        await role(db, null);

        for (const table of [BALANCES, COUNTED]) {
          for (const sql of [
            `UPDATE ${table} SET tenant_id = tenant_id`,
            `DELETE FROM ${table}`,
            `TRUNCATE ${table} CASCADE`,
          ]) {
            await expect(attempt(db, sql)).resolves.toMatchObject({
              ok: false,
            });
          }
        }

        await db.query(
          "ALTER TABLE private.accounting_posting_intents DISABLE TRIGGER USER",
        );
        await db.query(
          "UPDATE private.accounting_posting_intents SET admitted_at = admitted_at - interval '1 minute'",
        );
        await expect(
          attempt(
            db,
            `INSERT INTO ${COUNTED} (tenant_id, payout_intent_id, posting_intent_id, component_id)
             SELECT tenant_id, id, id, 'txn_more' FROM private.accounting_posting_intents
              WHERE source_event = 'payout_left' AND tenant_id = $1`,
            [books.org.tenant],
          ),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_posting_intent_closed",
        });
      });

      it("keeps two organizations' payouts apart", async () => {
        const ours = await payoutBooks(db);
        const theirs = await payoutBooks(db);
        const { processor } = await twoGifts(db, ours);
        const other = await twoGifts(db, theirs);
        const paid = byHand(LEFT, 15_000);
        await processor.pays(paid, []);
        await other.processor.pays(byHand(LEFT, 3000), []);
        await releasePayouts(db, theirs.org);
        expect(stepsIn(await payoutReview(db, ours.org))).toStrictEqual([
          [paid.id, "payout_left", "in", null, 15_000, LEFT],
        ]);
        await releasePayouts(db, ours.org);
        await expect(
          standing(db, ours.org, "processor_clearing"),
        ).resolves.toStrictEqual({
          "Clean water": 5000,
          "School meals": 10_000,
        });
        await expect(
          standing(db, theirs.org, "processor_clearing"),
        ).resolves.toStrictEqual({
          "Clean water": 9000,
          "School meals": 18_000,
        });
      });

      describe("the migration", () => {
        const stack = filesFrom(BY_BALANCE_MIGRATION);

        const up = [
          ...stack.map(sqlOf),
          "RESET search_path;",
          TERMS_OWNER,
        ].join("\n");

        const down = [...undoing(stack).map(sqlOf), "RESET search_path;"].join(
          "\n",
        );

        it("goes back and forward while the books hold nothing", async () => {
          const now = await ledgerDefinitions(db);
          await db.query(down);
          const before = JSON.stringify(await ledgerDefinitions(db));
          expect(before).toContain("accounting_payout_members");
          expect(before).not.toMatch(
            /accounting_payout_(?:balance|counted|window|goes)|by_balance|balance_shares/u,
          );
          await db.query(up);
          await expect(ledgerDefinitions(db)).resolves.toStrictEqual(now);
          const books = await payoutBooks(db);
          const { processor } = await twoGifts(db, books);
          await processor.pays(byHand(LEFT, 15_000), []);
          await releasePayouts(db, books.org);
          await expect(bookedSteps(db, books.org)).resolves.toHaveLength(1);
        });

        it("refuses to go back, or forward, once the books hold an entry", async () => {
          const books = await payoutBooks(db);
          await twoGifts(db, books);
          await role(db, null);

          for (const sql of [down, up]) {
            await db.query("SAVEPOINT tried");
            await expect(attempt(db, sql)).resolves.toMatchObject({
              ok: false,
              code: "23514",
            });
            await db.query("ROLLBACK TO SAVEPOINT tried");
          }
        });
      });
    });

    describe("two people at the same moment", () => {
      async function together<Scene>(
        prepare: () => Promise<Scene>,
        run: (
          scene: Scene,
          sessions: { s1: Client; s2: Client; pid2: number },
        ) => Promise<void>,
      ) {
        const s1 = new Client({ connectionString: copy.url });
        const s2 = new Client({ connectionString: copy.url });
        await Promise.all([s1.connect(), s2.connect()]);

        try {
          await db.query("BEGIN");
          const scene = await prepare();
          await role(db, null);
          await db.query("COMMIT");
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await run(scene, { s1, s2, pid2: await pidOf(s2) });
        } finally {
          await Promise.all([s1.end(), s2.end()]);
        }
      }

      const commit = async (session: Client) => {
        await role(session, null);
        await session.query("COMMIT");
        await session.query("BEGIN");
      };

      const onlyFirst = (
        org: Books,
        review: Awaited<ReturnType<typeof payoutReview>>,
      ) =>
        releasingPayouts(org, {
          ...review,
          payouts: listOf(review.payouts).slice(0, 1),
        });

      it("books two payouts of one account once each, one after the other", () =>
        together(
          async () => {
            const books = await payoutBooks(db);
            const { processor } = await twoGifts(db, books);
            await processor.pays(byHand(LEFT, 15_000), []);
            await processor.pays(byHand(ARRIVED, 6000), []);

            return books;
          },
          async ({ org }, { s1, s2, pid2 }) => {
            const review = await payoutReview(s1, org);
            await commit(s1);
            await expect(
              release(s1, org, releasingPayouts(org, review)),
            ).resolves.toMatchObject(APPLIED);
            const second = release(s2, org, releasingPayouts(org, review));
            await expect(blockedBy(db, pid2)).resolves.toBe(true);
            await commit(s1);
            await expect(second).resolves.not.toMatchObject(APPLIED);
            await commit(s2);
            await expect(bookedSteps(db, org)).resolves.toHaveLength(2);
            await expect(money(db, org)).resolves.toStrictEqual([
              { "Clean water": 3000, "School meals": 6000 },
              { "Clean water": 7000, "School meals": 14_000 },
              {},
            ]);
          },
        ));

      it("sends a release back that leaves out the payout before it", () =>
        together(
          async () => {
            const books = await payoutBooks(db);
            const { processor } = await twoGifts(db, books);
            await processor.pays(byHand(LEFT, 15_000), []);
            await processor.pays(byHand(ARRIVED, 6000), []);

            return books;
          },
          async ({ org }, { s1 }) => {
            const review = readRow(await payoutReview(s1, org));
            const answer = await release(s1, org, onlyFirst(org, review));
            expect(answer).not.toMatchObject(APPLIED);
          },
        ));

      it("sees the refund that was released while it waited, and asks for another look", () =>
        together(
          async () => {
            const books = await payoutBooks(db);
            const { gifts, processor } = await twoGifts(db, books);
            await processor.pays(byHand(BACK, 6000), []);
            const review = await payoutReview(db, books.org);
            await processor.counts(
              await givenBack(db, books.org, gifts[0], 4000, LEFT),
            );

            return { ...books, review };
          },
          async ({ org, review }, { s1, s2, pid2 }) => {
            await releaseRefunds(s1, org);
            const late = release(s2, org, releasingPayouts(org, review));
            await expect(blockedBy(db, pid2)).resolves.toBe(true);
            await commit(s1);
            await expect(late).resolves.not.toMatchObject(APPLIED);
            await commit(s2);
            await releasePayouts(s2, org);
            await commit(s2);
            await expect(money(db, org)).resolves.toStrictEqual([
              { "Clean water": 4615, "School meals": 15_385 },
              { "Clean water": 1385, "School meals": 4615 },
              {},
            ]);
          },
        ));
    });
  },
);
