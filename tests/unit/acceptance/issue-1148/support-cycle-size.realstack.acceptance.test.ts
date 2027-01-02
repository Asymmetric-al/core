import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { CLOSED_ITEMS, monthOfCardGifts } from "./support-cycle-many-harness";
import {
  checkedAgainFrom,
  flush,
  give,
  readBy,
  startedOrg,
} from "./support-cycle-harness";
import { behindTheGuards, dayIn } from "./support-cycle-gifts";
import type { Started } from "./support-cycle-harness";

const SIZE = {
  accounts: 300,
  gifts: 48_000,
  refunds: 4000,
  forNobody: 12_000,
  refundsForNobody: 1000,
};

const { held, items, balance, leftForNobody, posted } = monthOfCardGifts(SIZE);

const SEARCHED_TWICE = {
  "public.posted_gift_lines": 1,
  "public.posted_gift_entries": 1,
};

const NEVER_COUNTED = `
  WITH gone AS (
    DELETE FROM pg_statistic
     WHERE starelid IN (SELECT oid FROM pg_class
                         WHERE relnamespace IN ('private'::regnamespace, 'public'::regnamespace))
  )
  UPDATE pg_class SET reltuples = -1, relpages = 0, relallvisible = 0
   WHERE relnamespace IN ('private'::regnamespace, 'public'::regnamespace)
     AND relkind IN ('r', 'i')`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1148 with sixty thousand gifts by card and five thousand refunds in one month",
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

    it("shows balances after 51 general gifts and hides them only after 51 gifts wait", () =>
      inTx(db, async () => {
        const { org, ana, cycles } = await startedOrg(db, "2026-11-01");
        await give(db, org, ana.fund, 5000, "2026-11-05");
        const general = await addFund(db, org, "General");

        for (let i = 0; i < 51; i++) {
          await give(db, org, general, 100, "2026-11-06");
        }

        await cycles.closeNext();

        const live = async (balanceNow: string | null) => {
          await expect(
            cycles.service.readSupportCycleStatements({
              ...cycles.scope,
              number: "1",
            }),
          ).resolves.toMatchObject({
            answer: {
              statements: [
                { label: "Ana and Bo", closing: "5000", balanceNow },
                { label: "Clean water" },
              ],
            },
          });
          await role(db, null);
        };

        await live("5000");
        await flush(db);
        await db.query(
          "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT refuse_new CHECK (false) NOT VALID",
        );

        for (let i = 0; i < 50; i++) {
          await give(db, org, ana.fund, 100, "2026-12-05");
        }

        await flush(db);
        await live("5000");
        await give(db, org, ana.fund, 100, "2026-12-05");
        await flush(db);
        await live(null);
      }));

    it(
      "opens the closed statements within two seconds with ten thousand gifts waiting",
      () =>
        inTx(db, async () => {
          const batch = monthOfCardGifts({
            accounts: 60,
            gifts: 10_000,
            refunds: 1,
            forNobody: 1,
            refundsForNobody: 1,
          });

          const { org, cycles, count } = await batch.posted(db);
          await count();

          const reviewed = await cycles.review();

          await expect(cycles.close(reviewed)).resolves.toMatchObject({
            outcome: "applied",
          });

          await db.query(
            `INSERT INTO private.field_account_gift_work (tenant_id,posted_gift_id,reason,attempted_at,next_attempt)
         SELECT tenant_id,id,'link_busy',now(),now() FROM public.posted_gifts WHERE tenant_id=$1 ORDER BY id LIMIT 10000
         ON CONFLICT (posted_gift_id) DO UPDATE SET reason='link_busy'`,
            [org.tenant],
          );
          await db.query(NEVER_COUNTED);
          await db.query("SET LOCAL statement_timeout='2s'");
          const reading = performance.now();

          const page = await cycles.service.readSupportCycleStatements({
            ...cycles.scope,
            number: "1",
          });

          const elapsed = performance.now() - reading;

          expect(elapsed).toBeLessThan(2000);

          if (page.outcome !== "found") {
            throw new Error(`Statements unavailable: ${page.outcome}`);
          }

          expect(page.answer.hasMore).toBe(true);
          expect(page.answer.statements).toHaveLength(50);

          for (const line of page.answer.statements) {
            expect(line.closing).toMatch(/^\d+$/u);
            expect(line.balanceNow).toBeNull();
            expect(line.pendingNow).toBeNull();
          }
        }),
      120_000,
    );

    const afterChangeAt = async (
      { org, cycles }: Pick<Started, "org" | "cycles">,
      position: number,
    ) => {
      await flush(db);
      await db.query("SAVEPOINT untouched");
      await behindTheGuards(
        db,
        [CLOSED_ITEMS],
        `UPDATE ${CLOSED_ITEMS} SET timing = 'late' WHERE tenant_id = $1 AND position = $2`,
        [org.tenant, position],
      );

      const { state } = await cycles.review();

      const { rows } = await db.query(
        `SELECT array_agg(number || ':' || fault ORDER BY number, fault) AS faults
           FROM private.field_account_close_faults($1, $2, 'usd')`,
        [org.tenant, org.entity],
      );

      await db.query("ROLLBACK TO SAVEPOINT untouched");

      return { state, faults: readRow(rows[0]).faults };
    };

    it(
      "says in time what holds the cycle, reviews it and closes it, before any table has statistics",
      () =>
        inTx(db, async () => {
          const { org, ana, cycles, count } = await posted(db);
          await db.query(NEVER_COUNTED);
          await db.query("SET LOCAL statement_timeout = '30s'");
          await expect(cycles.review()).resolves.toMatchObject({
            state: "blocked_by_integrity",
            holds: [{ code: "gift_missing", count: SIZE.gifts - 1 }],
          });
          await count();
          await db.query(NEVER_COUNTED);
          const first = await readBy(db, held, 6, cycles.review);

          expect(first.result).toMatchObject({
            state: "ready_for_close",
            review: {
              accounts: SIZE.accounts,
              items,
              accountSide: { closing: String(balance) },
              settlement: { available: items },
              unlinked: {
                funds: {
                  count: SIZE.forNobody,
                  amountMinor: String(leftForNobody),
                },
              },
              advisories: [],
            },
          });
          expect(first.readAgain).toEqual([]);

          const closed = await readBy(db, held, 6, () =>
            cycles.close(first.result),
          );

          expect(closed.result).toMatchObject({ outcome: "applied" });
          expect(closed.readAgain).toEqual([]);
          await give(db, org, ana.fund, 100, dayIn(-3, 5));
          const next = await cycles.review();

          expect(next).toMatchObject({
            state: "ready_for_close",
            review: {
              number: 2,
              items: 1,
              accountSide: {
                opening: String(balance),
                closing: String(balance + 100),
              },
            },
          });
          await expect(cycles.close(next)).resolves.toMatchObject({
            outcome: "applied",
          });
          await give(db, org, ana.fund, 100, dayIn(-2, 5));

          const later = await readBy(
            db,
            held,
            1,
            cycles.review,
            SEARCHED_TWICE,
          );

          expect(later.result).toMatchObject({ state: "ready_for_close" });
          expect(later.readAgain).toEqual([]);
          await expect(
            afterChangeAt({ org, cycles }, items + 1),
          ).resolves.toEqual({
            state: "blocked_by_integrity",
            faults: ["2:items", "2:manifest"],
          });
          await expect(afterChangeAt({ org, cycles }, 1)).resolves.toEqual({
            state: "ready_for_close",
            faults: ["1:items", "1:manifest"],
          });

          const last = await readBy(
            db,
            held,
            1,
            () => cycles.close(later.result),
            SEARCHED_TWICE,
          );

          expect(last.result).toMatchObject({ outcome: "applied" });
          expect(last.readAgain).toEqual([]);
          await expect(checkedAgainFrom(db, org.tenant)).resolves.toEqual([
            null,
            1,
            2,
          ]);
        }),
      300_000,
    );
  },
);
