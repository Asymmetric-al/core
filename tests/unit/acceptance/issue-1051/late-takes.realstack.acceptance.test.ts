import * as fc from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { enter } from "../issue-1041/accounting-effects-harness";
import { noonOf } from "../issue-1091/refunds-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { addFund } from "../issue-3702/chart-of-accounts-harness";
import { givingKit } from "../issue-3702/openings-harness";
import { changesOf, held, movedBooks } from "./change-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const GIFT_CENTS = 10_000;

const REFUND_CENTS = 3000;

describe.skipIf(!ADMIN_URL)(
  "AL-1051: money that a lost dispute takes later belongs to the books of the day it came back",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = givingKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    type Moved = Awaited<ReturnType<typeof movedBooks>>;

    type Stage = Awaited<ReturnType<typeof kit.given>>;

    const inMovedBooks = async (run: (moved: Moved) => Promise<void>) => {
      await inTx(db, async () => {
        await run(await movedBooks(db));
      });
    };

    const ownersOf = async ({ world }: Moved) => {
      await enter(db, world.tenant);

      return readRows(
        (
          await db.query(
            `SELECT occurrence_id, sequence::int, happened_on::text, amount::int AS cents
               FROM private.accounting_books_occurrences($1, $2)
              WHERE family = 'gift_change' ORDER BY occurrence_id COLLATE "C"`,
            [world.tenant, world.entity],
          )
        ).rows,
      );
    };

    const inOrder = (owners: readonly ReturnType<typeof owner>[]) =>
      owners.toSorted((one, other) =>
        one.occurrence_id < other.occurrence_id ? -1 : 1,
      );

    const messages = ({ world, on }: Moved, stage: Stage) => ({
      refund: (status: string, at: number, id?: string) =>
        kit.refund(world, stage, {
          status,
          cents: REFUND_CENTS,
          at: noonOf(on(at)),
          id,
        }),
      dispute: (status: string, at: number, id?: string, cents = GIFT_CENTS) =>
        kit.dispute(world, stage, {
          status,
          cents,
          at: noonOf(on(at)),
          id,
        }),
    });

    const owner = (
      { on }: Moved,
      occurrence: string,
      sequence: number,
      day: number,
      cents: number,
    ) => ({
      occurrence_id: occurrence,
      sequence,
      happened_on: on(day),
      cents,
    });

    it.each([
      ["one Fund", 1],
      ["several Funds", 2],
    ])(
      "gives the new books what came back after the change, for a gift to %s",
      async (_label, funds) => {
        await inMovedBooks(async (moved) => {
          const { world, on } = moved;

          const { stage, gift } = await kit.posted(
            world,
            noonOf(on(-5)),
            funds === 1
              ? undefined
              : [
                  { amount: 6000, fund: world.fund },
                  { amount: 4000, fund: await addFund(db, world) },
                ],
          );

          const says = messages(moved, stage);
          const { id: refund } = await says.refund("succeeded", -4);
          const { id: dispute } = await says.dispute("lost", -3);
          await says.refund("failed", 1, refund);

          const owners = [
            owner(moved, `${gift}/refund_reversal/${refund}`, 1, -4, -3000),
            owner(moved, `${gift}/dispute_reversal/${dispute}`, 1, -3, -7000),
            owner(moved, `${gift}/refund_reinstatement/${refund}`, 2, 1, 3000),
            owner(moved, `${gift}/dispute_reversal/${dispute}/2`, 2, 1, -3000),
          ];

          await expect(ownersOf(moved)).resolves.toEqual(inOrder(owners));
          await expect(changesOf(world.service)).resolves.toMatchObject({
            books: [
              {
                holds: [
                  held("gift", 1, 10_000, 1, 10_000),
                  held("gift_change", 2, -10_000, 2, -10_000),
                ],
              },
              { holds: [held("gift_change", 2, 0)] },
            ],
          });

          await says.dispute("won", 3, dispute);
          await expect(ownersOf(moved)).resolves.toEqual(
            inOrder([
              ...owners,
              owner(
                moved,
                `${gift}/dispute_reinstatement/${dispute}`,
                2,
                3,
                10_000,
              ),
            ]),
          );
        });
      },
    );

    it("keeps the old books' day when the money came back before the change and the message came after it", async () => {
      await inMovedBooks(async (moved) => {
        const { world, on } = moved;
        const { stage, gift } = await kit.posted(world, noonOf(on(-5)));
        const says = messages(moved, stage);

        const { id: other } = await says.dispute(
          "needs_response",
          -4,
          undefined,
          4000,
        );

        const { id: dispute } = await says.dispute("lost", -3);
        await says.dispute("won", -1, other, 4000);

        const owners = [
          owner(moved, `${gift}/dispute_reversal/${dispute}`, 1, -3, -6000),
          owner(moved, `${gift}/dispute_reversal/${dispute}/2`, 1, -1, -4000),
        ];

        await expect(ownersOf(moved)).resolves.toEqual(inOrder(owners));
        await says.dispute("won", 2, other, 4000);
        await expect(ownersOf(moved)).resolves.toEqual(inOrder(owners));
      });
    });

    it("keeps the new books' day when an earlier report of the same end comes later", async () => {
      await inMovedBooks(async (moved) => {
        const { world, on } = moved;
        const { stage, gift } = await kit.posted(world, noonOf(on(-5)));
        const says = messages(moved, stage);

        const { id: other } = await says.dispute(
          "needs_response",
          -4,
          undefined,
          4000,
        );

        const { id: dispute } = await says.dispute("lost", -3);
        await says.dispute("prevented", 1, other, 4000);

        const owners = [
          owner(moved, `${gift}/dispute_reversal/${dispute}`, 1, -3, -6000),
          owner(moved, `${gift}/dispute_reversal/${dispute}/2`, 2, 1, -4000),
        ];

        await expect(ownersOf(moved)).resolves.toEqual(inOrder(owners));
        await says.dispute("prevented", -1, other, 4000);
        await expect(ownersOf(moved)).resolves.toEqual(inOrder(owners));
      });
    });

    it("gives each change its own books when the gift is posted after all of them", async () => {
      await inMovedBooks(async (moved) => {
        const { world, on } = moved;
        const stage = await kit.given(world, noonOf(on(-5)));
        const says = messages(moved, stage);
        const { id: refund } = await says.refund("succeeded", -4);

        const { id: dispute } = await says.dispute("lost", -3, undefined, 8000);

        await says.refund("failed", 1, refund);
        await kit.rows(
          "UPDATE public.mission_control_tasks SET status = 'completed' WHERE tenant_id = $1",
          [world.tenant],
        );
        await kit.clearHolds(world.admin, stage.stageId);
        const { posted_gift_id: gift } = await kit.approve(stage);

        await expect(ownersOf(moved)).resolves.toEqual(
          inOrder([
            owner(moved, `${gift}/dispute_reversal/${dispute}`, 1, -3, -7000),
            owner(moved, `${gift}/dispute_reversal/${dispute}/2`, 2, 1, -1000),
          ]),
        );
      });
    });

    it("never moves a change, whatever order the refund and the dispute of one gift come in", async () => {
      await inMovedBooks(async (moved) => {
        const { world, on } = moved;
        const seen = { late: 0, books: new Set<unknown>() };
        const day = fc.integer({ min: -4, max: 5 });

        const message = fc.oneof(
          fc.record({
            kind: fc.constant("refund" as const),
            status: fc.constantFrom("pending", "succeeded", "failed"),
            at: day,
          }),
          fc.record({
            kind: fc.constant("dispute" as const),
            status: fc.constantFrom("needs_response", "lost", "won"),
            at: day,
          }),
        );

        await fc.assert(
          fc.asyncProperty(
            fc.array(message, { minLength: 2, maxLength: 5 }),
            day,
            day,
            fc.option(day, { nil: undefined }),
            async (rest, lostAt, failedAt, wonAt) => {
              await db.query("RESET ROLE");
              await db.query("SAVEPOINT one_order");
              const { stage } = await kit.posted(world, noonOf(on(-5)));
              const says = messages(moved, stage);
              const ids = new Map<"refund" | "dispute", string>();
              const kept = new Map<unknown, unknown>();

              const told = [
                { kind: "refund" as const, status: "succeeded", at: -4 },
                { kind: "dispute" as const, status: "lost", at: lostAt },
                { kind: "refund" as const, status: "failed", at: failedAt },
                ...rest,
                ...(wonAt === undefined
                  ? []
                  : [{ kind: "dispute" as const, status: "won", at: wonAt }]),
              ];

              for (const { kind, status, at } of told) {
                const { id } = await says[kind](status, at, ids.get(kind));
                ids.set(kind, id);

                for (const now of await ownersOf(moved)) {
                  const known = kept.get(now.occurrence_id);
                  kept.set(now.occurrence_id, known ?? now);
                  expect(now).toEqual(known ?? now);
                  seen.books.add(now.sequence);
                  seen.late += /\/\d+$/u.test(String(now.occurrence_id))
                    ? 1
                    : 0;
                }
              }

              await db.query("RESET ROLE");
              await db.query("ROLLBACK TO SAVEPOINT one_order");
            },
          ),
          { numRuns: 25, seed: 1051, endOnFailure: true },
        );
        expect(seen.late).toBeGreaterThan(20);
        expect(seen.books).toEqual(new Set([1, 2]));
      });
    });
  },
);
