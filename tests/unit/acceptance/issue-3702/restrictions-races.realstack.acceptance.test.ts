import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  line,
  posted,
  posting,
  reversing,
  send,
} from "./accounting-entries-harness";
import {
  changing,
  month,
  send as sendPeriod,
} from "./accounting-periods-harness";
import { addFund } from "./chart-of-accounts-harness";
import {
  movedKey,
  sendTransfer,
  transferOf,
  transferring,
} from "./fund-transfers-harness";
import {
  centsHeld,
  decideTerms,
  entryWith,
  heldIn,
  readEvidence,
  received,
  releaseOf,
  releasedFrom,
  releasing,
  restrictionBooks,
  review,
  sendRelease,
  spent,
} from "./restrictions-harness";
import type { Restricted, Restriction } from "./restrictions-harness";

const APPLIED = { outcome: "applied" };

const refusedBy = (reason: string) => ({ outcome: "refused", reason });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: two people release from restrictions at once",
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

    interface Scene {
      books: Restricted;
      wells: Restriction;
      cost: string;
      s1: Client;
      s2: Client;
      pid: number;
    }

    async function scene(run: (scene: Scene) => Promise<void>) {
      const s1 = new Client({ connectionString: copy.url });
      const s2 = new Client({ connectionString: copy.url });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        await db.query("BEGIN");

        const books = await restrictionBooks(db, {
          earlier_expense: "can_release",
        });

        const wells = await decideTerms(
          db,
          books.org,
          books.relief,
          "Wells",
          "purpose",
        );

        await received(db, books, wells, 100_010);
        const cost = await spent(db, books, books.relief, 120_000);
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await db.query("COMMIT");
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        await run({ books, wells, cost, s1, s2, pid: await pidOf(s2) });
      } finally {
        await Promise.all([s1.end(), s2.end()]);
      }
    }

    const race = async <First, Second>(
      { s1, s2, pid }: Scene,
      first: () => Promise<First>,
      second: () => Promise<Second>,
    ) => {
      const one = await first();
      const waiting = second();
      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await expect(launch(s1, "COMMIT")).resolves.toMatchObject({ ok: true });
      const two = await waiting;
      await expect(launch(s2, "COMMIT")).resolves.toMatchObject({ ok: true });

      return [one, two];
    };

    const commandFor = async (
      { books, s1 }: Scene,
      restriction: Restriction,
      cost: string,
      cents: number,
      extra: JsonObject = {},
    ) =>
      await releasing(
        s1,
        books.org,
        releaseOf(restriction, [{ entry: cost, cents }], extra),
      );

    it("keeps a date-only opening restriction distinct from one that also needs a purpose", () =>
      inTx(db, async () => {
        const endsOn = month(-1);

        const { org, food } = await restrictionBooks(db, {}, 4, {
          ends_on: endsOn,
          date_alone: true,
        });

        await expect(heldIn(db, org, food)).resolves.toMatchObject({
          ends_by: "date",
          ends_on: endsOn,
          version: null,
        });
      }));

    it("one expense: the second release finds it used up", () =>
      scene(async (at) => {
        const { books, wells, cost, s1, s2 } = at;
        const { org, food, relief } = books;
        const one = await commandFor(at, wells, cost, 80_000);
        const two = await commandFor(at, food, cost, 60_050);
        await expect(
          race(
            at,
            async () => await sendRelease(s1, org, one),
            async () => await sendRelease(s2, org, two),
          ),
        ).resolves.toMatchObject([
          APPLIED,
          {
            ...refusedBy("evidence_used_up"),
            refusals: [{ amount: 40_000 }],
          },
        ]);
        await inTx(db, async () => {
          await expect(readEvidence(db, org, relief)).resolves.toMatchObject({
            lines: [{ released: 80_000, remaining: 40_000 }],
          });
        });
      }));

    it("one restriction: the second release finds it short", () =>
      scene(async (at) => {
        const { books, wells, cost, s1, s2 } = at;
        const { org } = books;
        const one = await commandFor(at, wells, cost, 60_000);
        const two = await commandFor(at, wells, cost, 40_011);
        await expect(
          race(
            at,
            async () => await sendRelease(s1, org, one),
            async () => await sendRelease(s2, org, two),
          ),
        ).resolves.toMatchObject([
          APPLIED,
          {
            ...refusedBy("restriction_short"),
            refusals: [{ amount: 40_010 }],
          },
        ]);
        await inTx(db, async () => {
          await expect(centsHeld(db, org, wells)).resolves.toBe(40_010);
        });
      }));

    it("800.00 of one restriction: a release of 500.00 and a transfer of 400.00 at once, in both orders", async () => {
      const prepared = async (at: Scene) => {
        const { books } = at;
        const { org, relief } = books;
        await db.query("BEGIN");
        const well = await decideTerms(db, org, relief, "One well", "purpose");
        await received(db, books, well, 80_000);
        await posted(
          db,
          org,
          entryWith(books, {
            entry_date: month(-3),
            reason: "Interest of the bank.",
            lines: [
              line(books.bank, relief, "debit", 100_000),
              line(books.income, relief, "credit", 100_000, {
                donor_restriction: "without_donor_restrictions",
              }),
            ],
          }),
        );
        const other = await addFund(db, org);
        await decideTerms(db, org, other, "Wells of others", "purpose");
        await role(db, null);
        await db.query("COMMIT");

        return {
          well,
          there: { fund: other, key: movedKey(well) },
          release: await commandFor(at, well, at.cost, 50_000),
          transfer: await transferring(
            at.s1,
            org,
            transferOf(books, well, other, 40_000),
          ),
        };
      };

      await scene(async (at) => {
        const { org } = at.books;
        const { well, there, release, transfer } = await prepared(at);
        await expect(
          race(
            at,
            async () => await sendRelease(at.s1, org, release),
            async () => await sendTransfer(at.s2, org, transfer),
          ),
        ).resolves.toMatchObject([
          APPLIED,
          {
            ...refusedBy("restriction_short"),
            refusals: [{ amount: 30_000 }],
          },
        ]);
        await inTx(db, async () => {
          await expect(centsHeld(db, org, well)).resolves.toBe(30_000);
          await expect(centsHeld(db, org, there)).rejects.toThrow(
            "Expected the restriction",
          );
        });
      });
      await scene(async (at) => {
        const { org } = at.books;
        const { well, there, release, transfer } = await prepared(at);
        await expect(
          race(
            at,
            async () => await sendTransfer(at.s1, org, transfer),
            async () => await sendRelease(at.s2, org, release),
          ),
        ).resolves.toMatchObject([
          APPLIED,
          {
            ...refusedBy("restriction_short"),
            refusals: [{ amount: 40_000 }],
          },
        ]);
        await inTx(db, async () => {
          await expect(centsHeld(db, org, well)).resolves.toBe(40_000);
          await expect(centsHeld(db, org, there)).resolves.toBe(40_000);
        });
      });
    });

    it("a release and the reversal of the one before it, in both orders", async () => {
      const prepared = async (at: Scene) => {
        const { books, wells, cost } = at;
        await db.query("BEGIN");

        const id = await releasedFrom(db, books.org, wells, [
          { entry: cost, cents: 100_010 },
        ]);

        await role(db, null);
        await db.query("COMMIT");

        return await posting(
          at.s1,
          books.org,
          reversing(id, { entry_date: month(0) }),
        );
      };

      await scene(async (at) => {
        const { books, wells, cost, s1, s2 } = at;
        const { org } = books;
        const undo = await prepared(at);
        const again = await commandFor(at, wells, cost, 1050);
        await expect(
          race(
            at,
            async () => await send(s1, org, undo),
            async () => await sendRelease(s2, org, again),
          ),
        ).resolves.toMatchObject([APPLIED, APPLIED]);
        await inTx(db, async () => {
          await expect(centsHeld(db, org, wells)).resolves.toBe(98_960);
        });
      });
      await scene(async (at) => {
        const { books, wells, cost, s1, s2 } = at;
        const { org } = books;
        const undo = await prepared(at);
        const again = await commandFor(at, wells, cost, 1050);
        await sendRelease(s1, org, again);
        await expect(sendRelease(s1, org, again)).resolves.toMatchObject(
          refusedBy("restriction_short"),
        );
        await expect(
          race(
            at,
            async () => await sendRelease(s1, org, again),
            async () => await send(s2, org, undo),
          ),
        ).resolves.toMatchObject([refusedBy("restriction_short"), APPLIED]);
      });
    });

    it("a release and the close of its month, in both orders", async () => {
      const closing = (org: Restricted["org"]) =>
        changing(org, "soft_close", month(-4), 0);

      await scene(async (at) => {
        const { books, s1, s2 } = at;
        const { org, food, relief } = books;
        await db.query("BEGIN");
        const early = await spent(db, books, relief, 5000, month(-4));
        await role(db, null);
        await db.query("COMMIT");

        const release = await commandFor(at, food, early, 5000, {
          entry_date: month(-4),
        });

        await expect(
          race(
            at,
            async () => await sendPeriod(s1, org, closing(org)),
            async () => await sendRelease(s2, org, release),
          ),
        ).resolves.toMatchObject([APPLIED, refusedBy("period_soft_closed")]);
      });
      await scene(async (at) => {
        const { books, s1, s2 } = at;
        const { org, food, relief } = books;
        await db.query("BEGIN");
        const early = await spent(db, books, relief, 5000, month(-4));
        await role(db, null);
        await db.query("COMMIT");

        const release = await commandFor(at, food, early, 5000, {
          entry_date: month(-4),
        });

        await expect(
          race(
            at,
            async () => await sendRelease(s1, org, release),
            async () => await sendPeriod(s2, org, closing(org)),
          ),
        ).resolves.toMatchObject([APPLIED, APPLIED]);
      });
    });

    it("a release and the review that sets its expense aside", () =>
      scene(async (at) => {
        const { books, wells, cost, s1, s2 } = at;
        const { org } = books;
        const release = await commandFor(at, wells, cost, 1050);
        await expect(
          race(
            at,
            async () =>
              await review(s1, org, {
                p_finding: "other_source",
                p_evidence_entry_id: cost,
                p_evidence_ordinal: 1,
              }),
            async () => await sendRelease(s2, org, release),
          ),
        ).resolves.toMatchObject([APPLIED, refusedBy("evidence_set_aside")]);
      }));

    it("a release and a new decision on how the restriction ends", () =>
      scene(async (at) => {
        const { books, wells, cost, s1, s2 } = at;
        const { org, relief } = books;
        const release = await commandFor(at, wells, cost, 1050);
        await role(s1, null);
        await s1.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('accounting_policy:' || $1, 0))",
          [org.tenant],
        );
        await expect(
          race(
            at,
            async () => await decideTerms(s1, org, relief, "Wells", "never"),
            async () => await sendRelease(s2, org, release),
          ),
        ).resolves.toMatchObject([wells, refusedBy("restriction_never_ends")]);
      }));
  },
);
