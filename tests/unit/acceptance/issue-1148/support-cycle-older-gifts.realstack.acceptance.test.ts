import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { effectsKit } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { readRow, readRowId, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import {
  balances,
  change,
  cycleOrg,
  cyclesFor,
  flush,
  give,
  giveLines,
  link,
  monthStart,
  startEntity,
  supportAccount,
  uncovered,
} from "./support-cycle-harness";
import {
  behindTheGuards,
  dayIn,
  giftOn,
  noonOf,
  pageOf,
  refunded,
} from "./support-cycle-gifts";
import type { Given } from "./support-cycle-harness";

const POSTED = "public.posted_gifts";

const ENTRIES = "public.posted_gift_entries";

const MOVES = "public.posted_gift_successors";

const WORK = "private.field_account_gift_work";

const WITHOUT_ACCOUNT = new Set(["no_link", "no_account_in_currency"]);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1145 asks about a gift from before the start only when support moved since",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const from = "2026-01-01";
    const day = dayIn(-2, 20);

    const named = ({ gift }: Given, givenOn: string) => ({
      giftId: gift,
      contributionId: null,
      givenOn,
    });

    const beforeTheStart = async () => {
      const org = await cycleOrg(db);

      const ana = await supportAccount(db, org, "Ana and Bo", {
        openedOn: from,
      });

      const nobody = await addFund(db, org, "For nobody yet");

      const older = await giveLines(
        db,
        org,
        "2025-12-20",
        [
          { fund: ana.fund, amount: 900 },
          { fund: nobody, amount: 100 },
        ],
        "2025-12-20T12:00:00Z",
      );

      const [support = "", other = ""] = older.lines;
      await flush(db);

      return {
        org,
        ana,
        cycles: cyclesFor(db, org),
        support: { gift: older.gift, line: support },
        other: { gift: older.gift, line: other },
      };
    };

    const books = async () => {
      const org = await effectsKit(db).books({
        ready: false,
        confirmed: false,
      });

      const ana = await supportAccount(db, org, "Ana and Bo", {
        openedOn: month(-3),
      });

      return { org, ana, cycles: cyclesFor(db, org) };
    };

    const olderGift = async (org: Books, fund: string) => {
      const { gift, stage } = await giftOn(db, org, day, [
        { amount: 900, fund },
      ]);

      await flush(db);
      await behindTheGuards(
        db,
        [POSTED],
        `UPDATE ${POSTED} SET posted_at = $2 WHERE id = $1`,
        [gift, noonOf(day)],
      );

      const { rows } = await db.query(
        "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1",
        [gift],
      );

      const hold = {
        code: "gift_before_start",
        state: "needs_finance_review",
        count: 1,
        gifts: [
          {
            giftId: gift,
            contributionId: await pageOf(db, gift),
            givenOn: day,
          },
        ],
      };

      return { gift, stage, line: readRowId(rows[0]), hold };
    };

    const moveTo = async (
      org: Books,
      { gift, line }: { gift: string; line: string },
      fund: string,
    ) => {
      const kit = postingKit(db);
      await kit.directCorrections(org.admin);
      await kit.correct(org.admin, gift, "fund_correction", {
        lineId: line,
        fundId: fund,
      });
      await flush(db);
    };

    const movedOn = async (
      org: Books,
      gift: { gift: string; line: string },
      fund: string,
      on: string,
    ) => {
      await moveTo(org, gift, fund);
      await behindTheGuards(
        db,
        [ENTRIES, MOVES],
        `WITH move AS (
           UPDATE ${MOVES} SET created_at = $2 WHERE posted_gift_id = $1)
         UPDATE ${ENTRIES} SET created_at = $2, effective_at = $2 WHERE posted_gift_id = $1`,
        [gift.gift, noonOf(on)],
      );
    };

    const countNext = async (org: Books, gift: string, on: string) => {
      const { rows } = await db.query(
        `SELECT c.kind, private.append_field_account_occurrence($1, $2, 'usd', c.kind, $3, $4::date,
                  jsonb_build_array(
                    jsonb_build_object('side', 'account', 'field_account_id', c.account_id,
                      'posted_gift_line_id', c.line_id, 'amount_minor', c.minor),
                    jsonb_build_object('side', 'control',
                      'posted_gift_line_id', c.line_id, 'amount_minor', -c.minor)),
                  c.coverage) AS occurrence
           FROM (SELECT * FROM private.field_account_line_changes($1, $3) ORDER BY ordinal LIMIT 1) AS c`,
        [org.tenant, org.entity, gift, on],
      );

      await flush(db);

      return readText(readRow(rows[0]).kind);
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("asks about an older gift only for support that changed since the start, in the cycle of the change", () =>
      inTx(db, async () => {
        const { org, cycles, support, other } = await beforeTheStart();
        await startEntity(db, org, { from });
        await change(db, org, other, -40, "2026-01-10");
        await change(db, org, support, -50, "2026-02-03");
        await expect(cycles.review()).resolves.toMatchObject({
          state: "ready_for_close",
          holds: [],
        });
        await cycles.closeNext();

        const asked = {
          state: "needs_finance_review",
          holds: [
            {
              code: "gift_before_start",
              count: 1,
              gifts: [named(support, "2025-12-20")],
            },
          ],
        };

        await expect(cycles.review()).resolves.toMatchObject(asked);
        await change(db, org, support, -60, "2026-01-12");
        await expect(cycles.review()).resolves.toMatchObject(asked);
      }));

    it("asks about a gift and a change that were being written when the accounts started", () =>
      inTx(db, async () => {
        const { org, ana, cycles, support } = await beforeTheStart();

        const { rows } = await db.query(
          "SELECT now()::text AS began, clock_timestamp()::text AS started",
        );

        const { began, started } = readRow(rows[0]);

        await startEntity(db, org, {
          from: monthStart(0),
          basis: "reconciled_position",
          startedAt: `'${readText(started)}'::timestamptz`,
        });
        await expect(cycles.review()).resolves.toMatchObject({
          holds: [{ code: "opening_boundary" }],
        });
        const written = await give(db, org, ana.fund, 300, monthStart(0, 2));
        await change(
          db,
          org,
          support,
          -50,
          monthStart(0),
          undefined,
          readText(began),
        );
        await expect(cycles.review()).resolves.toMatchObject({
          holds: [
            { code: "opening_boundary" },
            {
              code: "gift_before_start",
              count: 2,
              gifts: [
                named(support, "2025-12-20"),
                named(written, monthStart(0, 2)),
              ],
            },
          ],
        });
      }));

    it("asks about a posting that ended after the start whatever its row waits for", () =>
      inTx(db, async () => {
        const { org, cycles, support } = await beforeTheStart();
        await startEntity(db, org, { from });
        await change(
          db,
          org,
          support,
          -50,
          "2025-12-31",
          undefined,
          "2025-12-31T23:00:00Z",
        );
        await flush(db);

        const { rows } = await db.query(
          `SELECT pg_get_constraintdef(oid) AS rule FROM pg_constraint
            WHERE conrelid = '${WORK}'::regclass AND conname = 'field_account_gift_work_reason_check'`,
        );

        const known = readText(readRow(rows[0]).rule).match(/'[a-z_]+'/gu);

        const reasons = new Set([
          "start_busy",
          "link_busy",
          "needs_opening",
          "error",
          ...(known ?? []).map((reason) => reason.slice(1, -1)),
        ]);

        expect(reasons).toContain("no_link");
        await db.query(
          `ALTER TABLE ${WORK} DROP CONSTRAINT field_account_gift_work_reason_check`,
        );

        for (const reason of reasons) {
          await db.query(
            `UPDATE ${WORK} SET reason = $2, last_error_code = CASE WHEN $2 = 'error' THEN '55P03' END
              WHERE posted_gift_id = $1`,
            [support.gift, reason],
          );

          const { state, holds } = await cycles.review();
          const passes = WITHOUT_ACCOUNT.has(reason);

          expect({ reason, state, holds }).toEqual({
            reason,
            state: passes ? "ready_for_close" : "needs_finance_review",
            holds: passes
              ? []
              : [
                  {
                    code: "gift_before_start",
                    state: "needs_finance_review",
                    count: 1,
                    gifts: [named(support, "2025-12-20")],
                  },
                ],
          });
        }

        await db.query(`DELETE FROM ${WORK} WHERE posted_gift_id = $1`, [
          support.gift,
        ]);
        await expect(cycles.review()).resolves.toMatchObject({
          state: "ready_for_close",
          holds: [],
        });
      }));

    it("holds an older gift when nothing can say what came late", () =>
      inTx(db, async () => {
        const { org, cycles, support } = await beforeTheStart();
        await startEntity(db, org, { from });
        await change(db, org, support, -50, "2026-01-10");
        await flush(db);
        await db.query(
          "DROP FUNCTION private.field_account_late_sources(uuid, uuid)",
        );
        await expect(cycles.review()).resolves.toMatchObject({
          state: "needs_finance_review",
          holds: [
            {
              code: "gift_error",
              count: 1,
              gifts: [named(support, "2025-12-20")],
            },
          ],
        });
      }));

    it("lets a move inside one account pass, and asks once the gift leaves it", () =>
      inTx(db, async () => {
        const { org, ana, cycles } = await books();
        const second = await addFund(db, org, "Ana and Bo, travel");
        await link(db, org, ana.assignment, "fund", second);

        const water = await supportAccount(db, org, "Clean water", {
          first: false,
          openedOn: month(-3),
        });

        const gift = await olderGift(org, ana.fund);
        await startEntity(db, org, { from: monthStart(0) });
        await moveTo(org, gift, second);
        await expect(cycles.review()).resolves.toMatchObject({
          state: "collecting",
          holds: [],
        });
        await moveTo(org, gift, water.fund);
        await expect(cycles.review()).resolves.toMatchObject({
          holds: [gift.hold],
        });
      }));

    it("lets a refund pass that no account holds, and asks once one does", () =>
      inTx(db, async () => {
        const { org, ana, cycles } = await books();
        const apart = await addFund(db, org, "For nobody yet");
        const gift = await olderGift(org, apart);
        await startEntity(db, org, { from: monthStart(0) });
        await refunded(db, org, gift, 100, monthStart(0));
        await expect(cycles.review()).resolves.toMatchObject({
          state: "collecting",
          holds: [],
        });
        await db.query("SAVEPOINT passed");
        await link(db, org, ana.assignment, "fund", apart);
        await expect(cycles.review()).resolves.toMatchObject({
          holds: [gift.hold],
        });
        await db.query("ROLLBACK TO SAVEPOINT passed");
        await moveTo(org, gift, ana.fund);
        await expect(cycles.review()).resolves.toMatchObject({
          holds: [gift.hold],
        });
      }));

    it("closes with an older gift once each change since the start is counted, and not before", () =>
      inTx(db, async () => {
        const { org, ana, cycles } = await books();
        const apart = await addFund(db, org, "For nobody yet");
        const gift = await olderGift(org, apart);
        const moved = dayIn(-1, 10);
        const takenBack = dayIn(-1, 12);
        await startEntity(db, org, { from: monthStart(1) });
        await movedOn(org, gift, ana.fund, moved);
        await refunded(db, org, gift, 100, takenBack);

        const asked = { state: "needs_finance_review", holds: [gift.hold] };

        await expect(cycles.review()).resolves.toMatchObject(asked);
        await expect(countNext(org, gift.gift, moved)).resolves.toBe(
          "gift_moved",
        );
        await expect(cycles.review()).resolves.toMatchObject(asked);
        await expect(countNext(org, gift.gift, takenBack)).resolves.toBe(
          "gift_reversal",
        );
        await expect(cycles.review()).resolves.toMatchObject({
          state: "ready_for_close",
          holds: [],
          review: { number: 1, items: 2, accountSide: { closing: "800" } },
        });
        await cycles.closeNext();
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [ana.account]: "800",
        });
        await expect(uncovered(db, org.tenant)).resolves.toEqual([]);
      }));

    it("does not start from nothing after an earlier gift was moved to a linked fund", () =>
      inTx(db, async () => {
        const { org, ana, cycles } = await books();
        const apart = await addFund(db, org, "For nobody yet");
        await moveTo(org, await olderGift(org, apart), ana.fund);
        await startEntity(db, org, { from: monthStart(-2) });
        await expect(cycles.review()).resolves.toMatchObject({
          state: "collecting",
          holds: [{ code: "opening_history" }],
        });
      }));

    it("asks about a move that began before the start and was recorded after it", () =>
      inTx(db, async () => {
        const { org, ana, cycles } = await books();
        const apart = await addFund(db, org, "For nobody yet");
        const gift = await olderGift(org, apart);

        const { rows } = await db.query(
          "SELECT clock_timestamp()::text AS started",
        );

        await moveTo(org, gift, ana.fund);
        await startEntity(db, org, {
          from: monthStart(0),
          startedAt: `'${readText(readRow(rows[0]).started)}'::timestamptz`,
        });
        await expect(cycles.review()).resolves.toMatchObject({
          holds: [{ code: "opening_boundary" }, gift.hold],
        });
      }));
  },
);
