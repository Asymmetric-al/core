import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { backendPid, waitsOrSettles } from "../issue-2678/harness";
import { readRowId } from "../issue-2681/postgres-result";
import { ledgerKit } from "../issue-2681/void-order-line-names-harness";
import {
  callEntries,
  entryOf,
  posted,
  posting,
} from "./accounting-entries-harness";
import {
  catalogOf,
  comparable,
  emptyAnswers,
  endOfTransaction,
  onWriteOf,
  openBooks,
  rolledBack,
  takeAccountingAway,
} from "./without-accounting-harness";
import type { Entity, Journey, Plant } from "./without-accounting-harness";
import { JOURNEYS, ONE_TIME, giveOnce } from "./without-accounting-journeys";

const enabled = Boolean(process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL);

const nothing = async () => await Promise.resolve();

describe.runIf(enabled)(
  "AL-3702: everything else runs without accounting",
  { timeout: 60_000 },
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;
    let before: string[] = [];

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      before = await catalogOf(db);
    });

    afterAll(async () => {
      await db.end();
      await copy.drop();
    });

    const withBooks = async (entity: Entity) => {
      await openBooks(db, entity);
    };

    const gone = async () => {
      await takeAccountingAway(db);
    };

    const walk = async (
      { run }: Journey,
      steps: ((entity: Entity) => Promise<void>)[],
      plant: Plant = nothing,
    ) =>
      await rolledBack(db, async () => {
        await plant(db);

        const answers = await run(db, async (entity) => {
          for (const step of steps) {
            await step(entity);
          }
        });

        await endOfTransaction(db);

        return answers;
      });

    const told = async (...walked: Parameters<typeof walk>) =>
      comparable(JSON.stringify(await walk(...walked), null, 1));

    describe.each(JOURNEYS)("$title", (journey) => {
      it("gives the same answers with accounting, without it, with the entity's books open, and with open books that nobody can reach", async () => {
        const answers = await walk(journey, []);

        expect(answers).toMatchObject(journey.expected);

        const usual = comparable(JSON.stringify(answers, null, 1));

        expect(emptyAnswers(usual)).toStrictEqual([]);

        await expect(told(journey, [gone])).resolves.toBe(usual);
        await expect(told(journey, [withBooks])).resolves.toBe(usual);
        await expect(told(journey, [withBooks, gone])).resolves.toBe(usual);
      });

      it("fails without accounting once a step on its way reads accounting", async () => {
        await expect(walk(journey, [], journey.plant)).resolves.toMatchObject(
          journey.expected,
        );
        await expect(walk(journey, [gone], journey.plant)).rejects.toThrow(
          journey.refusal ?? /accounting_roots/u,
        );
      });
    });

    describe.each([
      ["at once", ONE_TIME.refusal],
      ["at the end of the transaction", /accounting_roots/u],
    ] as const)(
      "a trigger on posted gifts that reads accounting %s, by a name built at run time",
      (running, refusal) => {
        const plant = onWriteOf(
          "public.posted_gifts",
          "by a name built at run time",
          running,
        );

        it("lets the gift through with accounting, and fails it without accounting and with open books that nobody can reach", async () => {
          await expect(walk(ONE_TIME, [], plant)).resolves.toMatchObject(
            ONE_TIME.expected,
          );
          await expect(walk(ONE_TIME, [gone], plant)).rejects.toThrow(refusal);
          await expect(
            walk(ONE_TIME, [withBooks, gone], plant),
          ).rejects.toThrow(refusal);
        });
      },
    );

    it("waits for the table lock before changing the accounting root's grants", async () => {
      const holder = new Client({ connectionString: copy.url });
      await holder.connect();

      try {
        const waiter = await backendPid(db);
        const blocker = await backendPid(holder);
        await holder.query(`
          BEGIN;
          LOCK TABLE public.accounting_roots IN SHARE UPDATE EXCLUSIVE MODE;
          LOCK TABLE public.accounting_roots IN ACCESS SHARE MODE`);

        const root = readRowId(
          (
            await holder.query(`
              SELECT oid::text AS id FROM pg_class
               WHERE oid = 'public.accounting_roots'::regclass
                 AND has_table_privilege('tenant_guard', oid, 'SELECT')`)
          ).rows[0],
        );

        const removal = rolledBack(db, async () => {
          await gone();
          await expect(
            db.query(
              "SELECT has_table_privilege('tenant_guard', $1::oid, 'SELECT, INSERT') AS allowed",
              [root],
            ),
          ).resolves.toMatchObject({ rows: [{ allowed: false }] });
        });

        try {
          await expect(
            waitsOrSettles(holder, removal, waiter, blocker),
          ).resolves.toBe("waiting");
          await expect(
            holder.query(
              `SELECT 1 FROM pg_locks
                WHERE pid = $1 AND relation = $2 AND NOT granted
                  AND mode = 'AccessExclusiveLock'`,
              [waiter, root],
            ),
          ).resolves.toMatchObject({ rowCount: 1 });
          await holder.query(
            "REVOKE SELECT ON public.accounting_roots FROM tenant_guard",
          );
        } finally {
          await holder.query("ROLLBACK");
          await removal;
        }
      } finally {
        await holder.end();
      }
    });

    it("posts a gift without waiting while an entry for the same entity is being posted", async () => {
      const giving = new Client({ connectionString: copy.url });
      await giving.connect();

      try {
        await db.query("BEGIN");
        const { A, admin } = await ledgerKit(db).world();
        const books = await openBooks(db, A);
        await db.query("COMMIT");
        await db.query("BEGIN");
        const second = await posting(db, books.org, entryOf(books));
        await posted(db, books.org, entryOf(books));
        await giving.query("BEGIN");
        await giving.query("SET LOCAL lock_timeout = '1s'");

        const { error } = await callEntries(
          giving,
          books.org.finance,
          "post_accounting_entry",
          second,
        );

        expect(error).toMatchObject({ code: "55P03" });
        await expect(giveOnce(giving, { A, admin })).resolves.toMatchObject({
          everywhere: { receiptTotal: 6200 },
        });
        await endOfTransaction(giving);
      } finally {
        await giving.query("ROLLBACK");
        await db.query("ROLLBACK");
        await giving.end();
      }
    });

    it("leaves every table, function, right and trigger as it found them", async () => {
      expect(before.length).toBeGreaterThan(1000);
      await expect(catalogOf(db)).resolves.toStrictEqual(before);
    });
  },
);
