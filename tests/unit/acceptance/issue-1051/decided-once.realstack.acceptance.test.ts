import * as fc from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { enter } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { noonOf } from "../issue-1091/refunds-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { givingKit } from "../issue-3702/openings-harness";
import type { Told } from "../issue-3702/openings-harness";
import { changesOf, held, movedBooks } from "./change-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const REFUND_CENTS = 3000;

const DISPUTE_CENTS = 10_000;

const day = fc.integer({ min: -4, max: 5 });

const refundMessage = fc.record({
  status: fc.constantFrom("pending", "requires_action", "succeeded", "failed"),
  on: day,
  taken: fc.boolean(),
});

const disputeMessage = fc.record({
  status: fc.constantFrom(
    "warning_needs_response",
    "needs_response",
    "under_review",
    "lost",
    "won",
  ),
  on: day,
});

describe.skipIf(!ADMIN_URL)(
  "AL-1051: whose books a refund or a dispute belongs to is decided once",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = givingKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inMovedBooks = async (
      run: (moved: Awaited<ReturnType<typeof movedBooks>>) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        await run(await movedBooks(db));
      });
    };

    const ownersOf = async (org: Pick<Books, "tenant" | "entity">) => {
      await enter(db, org.tenant);

      return readRows(
        (
          await db.query(
            `SELECT occurrence_id, sequence::int, happened_on::text, late
               FROM private.accounting_books_occurrences($1, $2)
              WHERE family = 'gift_change' ORDER BY occurrence_id`,
            [org.tenant, org.entity],
          )
        ).rows,
      );
    };

    const refundOn = (
      status: string,
      at: string,
      rest: Partial<Told> = {},
    ): Told => ({ status, cents: REFUND_CENTS, at: noonOf(at), ...rest });

    const disputeOn = (
      status: string,
      at: string,
      rest: Partial<Told> = {},
    ): Told => ({ status, cents: DISPUTE_CENTS, at: noonOf(at), ...rest });

    it("keeps a refund with the old books when the message that it waited comes late", async () => {
      await inMovedBooks(async ({ world, on }) => {
        const { stage } = await kit.posted(world, noonOf(on(-5)));
        const created = noonOf(on(-4));

        const { id } = await kit.refund(
          world,
          stage,
          refundOn("succeeded", on(1), { created }),
        );

        const expected = {
          books: [
            {
              holds: [
                held("gift", 1, 10_000, 1, 10_000),
                held("gift_change", 1, -3000, 1, -3000),
              ],
            },
            { holds: [] },
          ],
        };

        await expect(changesOf(world.service)).resolves.toMatchObject(expected);
        await kit.refund(
          world,
          stage,
          refundOn("pending", on(-4), { id, created }),
        );
        await expect(changesOf(world.service)).resolves.toMatchObject(expected);
      });
    });

    it("keeps a lost dispute with the new books when an earlier message comes late", async () => {
      await inMovedBooks(async ({ world, on }) => {
        const { stage } = await kit.posted(world, noonOf(on(-5)));
        const lost = disputeOn("lost", on(1));
        const { id } = await kit.dispute(world, stage, lost);

        const expected = {
          books: [
            { holds: [held("gift", 1, 10_000, 1, 10_000)] },
            { holds: [held("gift_change", 1, -10_000)] },
          ],
        };

        await expect(changesOf(world.service)).resolves.toMatchObject(expected);
        await kit.dispute(world, stage, disputeOn("lost", on(-1), { id }));
        await expect(changesOf(world.service)).resolves.toMatchObject(expected);
      });
    });

    it("goes by what the provider had said when the messages come in order", async () => {
      await inMovedBooks(async ({ world, on }) => {
        const first = await kit.posted(world, noonOf(on(-5)));
        const second = await kit.posted(world, noonOf(on(-5)));
        const created = noonOf(on(-4));

        const { id } = await kit.refund(
          world,
          first.stage,
          refundOn("pending", on(-4), { created }),
        );

        await kit.refund(
          world,
          first.stage,
          refundOn("succeeded", on(1), { id, created }),
        );

        const { id: dispute } = await kit.dispute(
          world,
          second.stage,
          disputeOn("lost", on(-1)),
        );

        const owners = await ownersOf(world);
        expect(owners).toHaveLength(2);
        expect(owners).toEqual(
          expect.arrayContaining([
            {
              occurrence_id: `${first.gift}/refund_reversal/${id}`,
              sequence: 2,
              happened_on: on(1),
              late: false,
            },
            {
              occurrence_id: `${second.gift}/dispute_reversal/${dispute}`,
              sequence: 1,
              happened_on: on(-1),
              late: true,
            },
          ]),
        );
        await kit.dispute(
          world,
          second.stage,
          disputeOn("lost", on(1), { id: dispute }),
        );
        await expect(ownersOf(world)).resolves.toEqual(owners);
      });
    });

    it("ignores an unworked message that came before the refund was written down", async () => {
      await inMovedBooks(async ({ world, on }) => {
        const { stage } = await kit.posted(world, noonOf(on(-5)));
        const created = noonOf(on(-4));

        const { id, event } = await kit.refund(
          world,
          stage,
          refundOn("succeeded", on(1), { created, worked: false }),
        );

        const pending = await kit.refund(
          world,
          stage,
          refundOn("pending", on(-4), { id, created, worked: false }),
        );

        await expect(ownersOf(world)).resolves.toEqual([]);
        await kit.workedOff("refund", event);

        const expected = [
          expect.objectContaining({
            sequence: 1,
            happened_on: on(-4),
            late: true,
          }),
        ];

        await expect(ownersOf(world)).resolves.toEqual(expected);
        await kit.workedOff("refund", pending.event);
        await expect(ownersOf(world)).resolves.toEqual(expected);
      });
    });

    it("knows an accepted message that came before the refund was written down, also when that happened later", async () => {
      await inMovedBooks(async ({ world, on }) => {
        const { stage } = await kit.posted(world, noonOf(on(-5)));
        const created = noonOf(on(-4));

        const { id, event } = await kit.refund(
          world,
          stage,
          refundOn("succeeded", on(1), { created, worked: false }),
        );

        await kit.refund(
          world,
          stage,
          refundOn("pending", on(-4), { id, created }),
        );
        await expect(ownersOf(world)).resolves.toEqual([]);
        await kit.workedOff("refund", event);
        await expect(ownersOf(world)).resolves.toEqual([
          expect.objectContaining({
            sequence: 2,
            happened_on: on(1),
            late: false,
          }),
        ]);
      });
    });

    it("goes by the day Core wrote it down for a refund from before it kept days", async () => {
      await inMovedBooks(async ({ world, today, on }) => {
        const { stage } = await kit.posted(world, noonOf(on(-5)));
        const created = noonOf(on(-4));
        await role(db, null);
        await db.query(
          "ALTER TABLE public.posted_gift_entries DISABLE TRIGGER posted_gift_entries_change_days",
        );

        const { id } = await kit.refund(
          world,
          stage,
          refundOn("succeeded", on(-3), { created }),
        );

        const expected = [
          expect.objectContaining({ sequence: 2, happened_on: today }),
        ];

        await expect(ownersOf(world)).resolves.toEqual(expected);
        await kit.refund(
          world,
          stage,
          refundOn("pending", on(-4), { id, created }),
        );
        await expect(ownersOf(world)).resolves.toEqual(expected);
      });
    });

    it("never moves a change once it is written down, whatever order the messages come in", async () => {
      await inMovedBooks(async ({ world, on }) => {
        const seen = { changes: 0, books: new Set<unknown>() };

        await fc.assert(
          fc.asyncProperty(
            fc.array(refundMessage, { minLength: 2, maxLength: 5 }),
            fc.array(disputeMessage, { minLength: 2, maxLength: 5 }),
            fc.boolean(),
            async (refunds, disputes, named) => {
              await db.query("RESET ROLE");
              await db.query("SAVEPOINT one_order");
              const { stage } = await kit.posted(world, noonOf(on(-5)));
              const other = await kit.posted(world, noonOf(on(-5)));
              const created = named ? noonOf(on(-4)) : undefined;
              const kept = new Map<unknown, unknown>();

              const holds = async () => {
                for (const owner of await ownersOf(world)) {
                  const known = kept.get(owner.occurrence_id);
                  kept.set(owner.occurrence_id, known ?? owner);
                  expect(owner).toEqual(known ?? owner);
                  seen.books.add(owner.sequence);
                }
              };

              let refund: string | undefined;

              for (const { status, on: at, taken } of refunds) {
                ({ id: refund } = await kit.refund(
                  world,
                  stage,
                  refundOn(status, on(at), { id: refund, created, taken }),
                ));
                await holds();
              }

              let dispute: string | undefined;

              for (const { status, on: at } of disputes) {
                ({ id: dispute } = await kit.dispute(
                  world,
                  other.stage,
                  disputeOn(status, on(at), { id: dispute }),
                ));
                await holds();
              }

              seen.changes += kept.size;
              await db.query("RESET ROLE");
              await db.query("ROLLBACK TO SAVEPOINT one_order");
            },
          ),
          { numRuns: 25, seed: 1051, endOnFailure: true },
        );
        expect(seen.changes).toBeGreaterThan(20);
        expect(seen.books).toEqual(new Set([1, 2]));
      });
    });
  },
);
