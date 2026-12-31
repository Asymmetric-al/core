import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows } from "../issue-2681/postgres-result";
import { ledgerKit } from "../issue-2681/void-order-line-names-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { liveBalanceKit } from "./live-balance-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1144: a lost dispute that takes a refund which comes back later",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      activity,
      at,
      expectExactEntries,
      figures,
      firstLine,
      flush,
      kit,
      onLine,
      retry,
      setup,
      start,
      work,
    } = liveBalanceKit(db);

    const { clearHolds } = ledgerKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const noon = (day: string) => `${day}T12:00:00Z`;

    const PAID = "2026-03-01";
    const REFUNDED = "2026-03-02";
    const LOST = "2026-03-03";
    const RETURNED = "2026-04-10";
    const WON = "2026-05-20";

    it.each([
      ["when each change comes", true],
      ["when all of them are counted at once", false],
    ])(
      "takes it from the missionary's account on the day it came back, and gives all of it back on the day of the win, %s",
      (_, eachTime) =>
        inTx(db, async () => {
          const { A, admin, y } = await setup();

          await start();

          if (!eachTime) {
            await db.query(
              "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT refuse_loss CHECK(kind <> 'gift_reversal') NOT VALID",
            );
          }

          const staged = await at(noon(PAID)).stage(A, admin, {
            lines: [{ amount: 10_000, fund: A.fund }],
          });

          const gift = (await kit.approve(staged)).posted_gift_id;
          await flush();

          const tell = async (
            day: string,
            kind: "refund" | "dispute",
            status: string,
            cents: number,
            known?: string,
          ) => {
            const { id } = await at(noon(day)).event(
              staged,
              kind,
              status,
              cents,
              known,
            );

            await flush();

            return id;
          };

          const refund = await tell(REFUNDED, "refund", "succeeded", 3500);
          const dispute = await tell(LOST, "dispute", "lost", 10_000);
          await tell(RETURNED, "refund", "failed", 3500, refund);

          const balance = async (cents: string) =>
            await expect(figures(A.tenant)).resolves.toContainEqual({
              support_assignment_id: y,
              cents,
              pending: 0,
            });

          if (eachTime) {
            await balance("0");
          }

          await tell(WON, "dispute", "won", 10_000, dispute);

          if (!eachTime) {
            await db.query(
              "ALTER TABLE private.field_account_occurrences DROP CONSTRAINT refuse_loss",
            );
            await retry(gift);
          }

          await expect(work(gift)).resolves.toEqual([]);
          await balance("10000");

          const line = await firstLine(gift);
          const one = onLine(y, line);
          const changes = await activity(gift, true);
          expect(changes.slice(0, 5)).toEqual([
            one(PAID, "gift", 10_000, -10_000, `line:${line}`),
            one(REFUNDED, "gift_reversal", -3500, 3500, `${refund}/${line}`),
            one(LOST, "gift_reversal", -6500, 6500, `${dispute}/${line}`),
            one(RETURNED, "gift_reinstated", 3500, -3500, `${refund}/${line}`),
            one(RETURNED, "gift_reversal", -3500, 3500, `${dispute}/2/${line}`),
          ]);
          expect(
            changes
              .slice(5)
              .map(({ day, kind, cents, control }) => [
                day,
                kind,
                cents,
                control,
              ])
              .toSorted((a, b) => Number(a[2]) - Number(b[2])),
          ).toEqual([
            [WON, "gift_reinstated", 3500, -3500],
            [WON, "gift_reinstated", 6500, -6500],
          ]);
          await expectExactEntries(gift);

          const { rows } = await db.query(
            "SELECT * FROM private.field_account_provider_date_conflicts WHERE posted_gift_id=$1",
            [gift],
          );

          expect(readRows(rows)).toEqual([]);
        }),
    );

    it.each([true, false])(
      "keeps the day another dispute gave the money back, also when that dispute opens again (posted first: %s)",
      (postedFirst) =>
        inTx(db, async () => {
          const { A, admin, y } = await setup();

          await start();

          const staged = await at(noon(PAID)).stage(A, admin, {
            lines: [{ amount: 10_000, fund: A.fund }],
          });

          const post = async () => {
            const { posted_gift_id } = await kit.approve(staged);
            await flush();

            return posted_gift_id;
          };

          const tell = async (
            day: string,
            status: string,
            cents: number,
            known?: string,
          ) => {
            const { id } = await at(noon(day)).event(
              staged,
              "dispute",
              status,
              cents,
              known,
            );

            await flush();

            return id;
          };

          const early = postedFirst ? await post() : null;
          const other = await tell(REFUNDED, "needs_response", 4000);
          const lost = await tell(LOST, "lost", 8000);
          await tell(RETURNED, "prevented", 4000, other);

          if (!postedFirst) {
            await clearHolds(admin, staged.stageId);
          }

          const gift = early ?? (await post());
          const line = await firstLine(gift);
          const one = onLine(y, line);

          const expected = [
            one(PAID, "gift", 10_000, -10_000, `line:${line}`),
            one(LOST, "gift_reversal", -6000, 6000, `${lost}/${line}`),
            one(RETURNED, "gift_reversal", -2000, 2000, `${lost}/2/${line}`),
          ];

          const counted = async () => {
            await retry(gift);
            await expect(work(gift)).resolves.toEqual([]);
            const changes = await activity(gift, true);
            expect(changes).toHaveLength(expected.length);
            expect(changes).toEqual(expect.arrayContaining(expected));
            await expectExactEntries(gift);

            const { rows } = await db.query(
              "SELECT * FROM private.field_account_provider_date_conflicts WHERE posted_gift_id=$1",
              [gift],
            );

            expect(readRows(rows)).toEqual([]);
          };

          await counted();
          await tell(WON, "needs_response", 4000, other);
          await counted();
        }),
    );
  },
);
