import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  UNNAMED,
  booksWithAnOpening,
  noonOf,
  postedAfterTheApproval,
  recordedAt,
  refunded,
  releaseRefunds,
  stateOf,
} from "../issue-1091/refunds-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  disputeTold,
  owedByTheProvider,
  stepsBooked,
} from "./dispute-books-harness";
import {
  AFTER,
  BEFORE,
  GIVEN_ON,
  LATER,
  STILL_BEFORE,
  bookFaults,
  booksOpenedWith,
  disputeHeld,
  disputeId,
  heardOf,
  holding,
  messageHeardAfterTheApproval,
  stepHeardAfterTheApproval,
} from "./disputes-at-the-opening-harness";
import { findingOf } from "./hard-close-harness";
import { givingKit } from "./openings-harness";
import { given } from "./posted-gifts-harness";

const THIRD = month(-3);

const CLEAR = { state: "clear", found: 0 };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what Core hears late about a dispute from before the opening",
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

    const ended = async (org: Books) =>
      await findingOf(db, org, THIRD, "ended_disputes");

    it.each([true, false])(
      "reserves the opening for the known dispute when the late ID sorts first (%s)",
      (lateFirst) =>
        inTx(db, async () => {
          const known = disputeId();
          const late = disputeId();

          const nextId = async (first: boolean) => {
            await role(db, null);

            const id = first
              ? "00000000-0000-4000-8000-000000000001"
              : "ffffffff-ffff-4fff-8fff-ffffffffffff";

            await db.query(
              `ALTER TABLE public.gift_disputes ALTER COLUMN id SET DEFAULT '${id}'::uuid`,
            );
          };

          const { org, stage } = await booksOpenedWith(db, async (books) => {
            const posted = await givingKit(db).posted(books, noonOf(GIVEN_ON), [
              { amount: 10_000, fund: books.fund },
            ]);

            await nextId(!lateFirst);
            await disputeTold(db, books, posted, {
              status: "needs_response",
              cents: 1000,
              on: STILL_BEFORE,
              id: known,
            });

            return {
              lines: holding(
                books.fund,
                { gift_id: posted.gift },
                { owed: 1000 },
              ),
              stage: posted.stage,
            };
          });

          await nextId(lateFirst);
          await disputeTold(
            db,
            org,
            { stage },
            {
              status: "needs_response",
              cents: 4000,
              on: BEFORE,
              id: late,
            },
          );
          await stepHeardAfterTheApproval(db, org, late);
          await role(db, null);

          const { rows } = await db.query(
            `SELECT d.dispute_id, o.amount::int AS amount
               FROM private.accounting_opening_disputes($1, $2, NULL) AS o
               JOIN public.gift_disputes AS d ON d.tenant_id=$1 AND d.id=o.gift_dispute_id`,
            [org.tenant, org.entity],
          );

          expect(rows).toStrictEqual([{ dispute_id: known, amount: 1000 }]);
          await expect(ended(org)).resolves.toMatchObject({
            state: "open",
            found: 1,
            amount: 4000,
          });
        }),
    );

    describe("the provider said an end twice, and the earlier message came last", () => {
      it("asks for no line when both came before the approval", () =>
        inTx(db, async () => {
          const { org } = await disputeHeld(db, {
            before: [
              ["needs_response", 10_000, BEFORE],
              ["won", 10_000, AFTER],
              ["won", 10_000, STILL_BEFORE],
            ],
            carriedFor: UNNAMED,
          });

          await expect(stateOf(db, org)).resolves.toStrictEqual([]);
          await expect(ended(org)).resolves.toMatchObject(CLEAR);
        }));

      it("still books the end when the earlier one came after the approval", () =>
        inTx(db, async () => {
          const { org, gift, id } = await disputeHeld(db, {
            before: [
              ["needs_response", 10_000, BEFORE],
              ["won", 10_000, AFTER],
            ],
          });

          await disputeTold(db, org, gift, {
            status: "won",
            cents: 10_000,
            on: STILL_BEFORE,
            id,
          });
          await messageHeardAfterTheApproval(db, org, id);
          await expect(stateOf(db, org)).resolves.toStrictEqual([
            ["dispute_won", "in", null, AFTER],
          ]);
          await releaseRefunds(db, org);
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
          await expect(ended(org)).resolves.toMatchObject(CLEAR);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        }));
    });

    describe("a gift that Giving posted only after the approval", () => {
      it("is in the opening when a line names its dispute, so its loss is booked and no gift is missing", () =>
        inTx(db, async () => {
          const { org, gift, id } = await disputeHeld(db);
          await postedAfterTheApproval(db, org, gift.gift);
          await expect(
            findingOf(db, org, THIRD, "gifts"),
          ).resolves.toMatchObject(CLEAR);
          await disputeTold(db, org, gift, {
            status: "lost",
            cents: 10_000,
            on: AFTER,
            id,
          });
          await releaseRefunds(db, org);
          await expect(stepsBooked(db, gift.gift)).resolves.toMatchObject([
            { event: "dispute_lost", date: AFTER },
          ]);
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        }));

      it("is refunded from the opening's money after its dispute is won", () =>
        inTx(db, async () => {
          const { org, gift, id } = await disputeHeld(db);
          await postedAfterTheApproval(db, org, gift.gift);
          await disputeTold(db, org, gift, {
            status: "won",
            cents: 10_000,
            on: AFTER,
            id,
          });
          await refunded(db, org, gift, 4000, LATER);
          await recordedAt(
            db,
            gift.gift,
            "refund_reversal",
            "clock_timestamp()",
          );
          await db.query(
            "ALTER TABLE public.posted_gift_entries ENABLE ALWAYS TRIGGER posted_gift_entries_no_mutate",
          );
          await expect(stateOf(db, org)).resolves.toStrictEqual([
            ["dispute_won", "in", null, AFTER],
            ["refund", "waits", "refund_in_another_month", LATER],
          ]);
          await releaseRefunds(db, org);
          await expect(stateOf(db, org)).resolves.toStrictEqual([
            ["refund", "in", null, LATER],
          ]);
          await releaseRefunds(db, org);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        }));

      it("is missing when no line of the opening names it", () =>
        inTx(db, async () => {
          const { org, gift } = await booksWithAnOpening(db);
          await postedAfterTheApproval(db, org, gift.gift);
          await expect(
            findingOf(db, org, THIRD, "gifts"),
          ).resolves.toMatchObject({
            state: "open",
            found: 1,
            items: [{ id: gift.gift }],
          });
        }));
    });

    it("keeps the month open for the end of a dispute whose gift was never posted", () =>
      inTx(db, async () => {
        const id = disputeId();

        const { org, stage } = await booksOpenedWith(db, async (books) => {
          const paid = await givingKit(db).given(books, noonOf(GIVEN_ON));
          await heardOf(db, books, paid.pi, id, [
            ["needs_response", 10_000, BEFORE],
          ]);

          return {
            stage: paid,
            lines: holding(
              books.fund,
              { gift_reference: `Payment ${paid.donation}` },
              { owed: 10_000 },
            ),
          };
        });

        await expect(ended(org)).resolves.toMatchObject(CLEAR);
        await disputeTold(
          db,
          org,
          { stage },
          { status: "lost", cents: 10_000, on: AFTER, id },
        );
        await expect(stateOf(db, org)).resolves.toStrictEqual([]);
        await expect(ended(org)).resolves.toMatchObject({
          state: "open",
          found: 1,
          amount: 10_000,
          items: [{ id: stage.donation, date: AFTER, what: "step_not_booked" }],
        });
      }));

    describe("a gift that its donor restricted", () => {
      it.each([
        [
          "holds a loss until the opening accounts for the restriction",
          "lost",
          [["dispute_lost", "waits", "opening_restriction_unknown", null]],
        ],
        [
          "books a win, because the money stays where it was",
          "won",
          [["dispute_won", "in", null, AFTER]],
        ],
      ] as const)("%s", (_, status, states) =>
        inTx(db, async () => {
          const { org, gift, id } = await disputeHeld(db);
          await given(db, { 1: { restriction: "with_donor_restrictions" } });
          await disputeTold(db, org, gift, {
            status,
            cents: 10_000,
            on: AFTER,
            id,
          });
          await expect(stateOf(db, org)).resolves.toStrictEqual(states);
        }),
      );
    });

    it("reads nothing of another organization, nor from a line that names a gift of one", () =>
      inTx(db, async () => {
        const theirs = await disputeHeld(db);

        const ours = await disputeHeld(db, {
          carriedFor: ({ fund }, gift): JsonObject[] => [
            ...holding(fund, { gift_id: gift }, { owed: 10_000 }),
          ],
        });

        await role(db, null);

        const held = async (tenant: string, entity: string, gift: string) =>
          readRows(
            (
              await db.query(
                `SELECT o.amount::int AS amount
                 FROM private.accounting_opening_disputes($1, $2, (
                        SELECT donation_id FROM public.posted_gifts WHERE id = $3)) AS o`,
                [tenant, entity, gift],
              )
            ).rows,
          );

        const [a, b] = [theirs, ours].map(({ org, gift }) => ({
          org,
          gift: gift.gift,
        }));

        if (!a || !b) {
          throw new Error("Expected two organizations");
        }

        const { tenant, entity } = b.org;
        await expect(held(tenant, entity, b.gift)).resolves.toStrictEqual([
          { amount: 10_000 },
        ]);
        await expect(held(tenant, entity, a.gift)).resolves.toStrictEqual([]);
        await expect(held(tenant, a.org.entity, b.gift)).resolves.toStrictEqual(
          [],
        );
        await expect(held(a.org.tenant, entity, a.gift)).resolves.toStrictEqual(
          [],
        );
      }));
  },
);
