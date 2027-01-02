import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  balances,
  closedRows,
  cyclesFor,
  flush,
  give,
  link,
  settleAgain,
  startEntities,
  startedOrg,
  supportAccount,
} from "./support-cycle-harness";
import type { Given } from "./support-cycle-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1145 says what holds a close", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";

  const unseen = async <T>(run: () => Promise<T>) => {
    await flush(db);
    await db.query("SET LOCAL session_replication_role = replica");
    const result = await run();
    await db.query("SET LOCAL session_replication_role = origin");

    return result;
  };

  const named = ({ gift }: Given, givenOn: string) => ({
    giftId: gift,
    contributionId: null,
    givenOn,
  });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("names a gift that no queue knows, and only when its day is in the cycle", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      await give(db, org, ana.fund, 100, "2026-01-05");

      const later = await unseen(() =>
        give(db, org, ana.fund, 900, "2026-02-03"),
      );

      await expect(cycles.review()).resolves.toMatchObject({
        state: "ready_for_close",
        holds: [],
      });

      const missed = await unseen(() =>
        give(db, org, ana.fund, 700, "2026-01-07"),
      );

      const held = await cycles.review();

      expect(held).toMatchObject({
        state: "blocked_by_integrity",
        reviewedSha256: null,
        holds: [
          {
            code: "gift_missing",
            state: "blocked_by_integrity",
            count: 1,
            gifts: [named(missed, "2026-01-07")],
          },
        ],
      });
      await settleAgain(db, org.tenant, missed.gift);
      await cycles.closeNext();
      await expect(closedRows(db, org.tenant)).resolves.toMatchObject([
        { account_closing: "800" },
      ]);
      await expect(cycles.review()).resolves.toMatchObject({
        holds: [{ code: "gift_missing", gifts: [named(later, "2026-02-03")] }],
      });
    }));

  it("asks finance about a gift that could not be added, and about one from before the start", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      await db.query(
        "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT refuse_gifts CHECK (kind <> 'gift') NOT VALID",
      );
      const failed = await give(db, org, ana.fund, 100, "2026-01-05");
      await flush(db);
      await db.query(
        "ALTER TABLE private.field_account_occurrences DROP CONSTRAINT refuse_gifts",
      );
      const earlier = await give(db, org, ana.fund, 5000, "2025-12-30");
      await expect(cycles.review()).resolves.toMatchObject({
        state: "needs_finance_review",
        holds: [
          {
            code: "gift_error",
            count: 1,
            gifts: [named(failed, "2026-01-05")],
          },
          {
            code: "gift_before_start",
            count: 1,
            gifts: [named(earlier, "2025-12-30")],
          },
        ],
      });
      await expect(balances(db, org.tenant)).resolves.toMatchObject({
        [ana.account]: "0",
      });
    }));

  it("waits for a gift that is still being added", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      const fund = await addFund(db, org, "Linked in between");
      const rival = new Client({ connectionString: ADMIN_URL });
      await rival.connect();

      try {
        await rival.query("BEGIN");
        await rival.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('field_support_source:' || $1, 0))",
          [fund],
        );
        const waiting = await give(db, org, fund, 100, "2026-01-05");
        await flush(db);
        await rival.query("ROLLBACK");
        await link(db, org, ana.assignment, "fund", fund);
        await expect(cycles.review()).resolves.toMatchObject({
          state: "waiting_for_evidence",
          holds: [
            {
              code: "gift_waiting",
              count: 1,
              gifts: [named(waiting, "2026-01-05")],
            },
          ],
        });
        await settleAgain(db, org.tenant, waiting.gift);
        await expect(cycles.review()).resolves.toMatchObject({
          state: "ready_for_close",
          review: { accountSide: { closing: "100" } },
        });
      } finally {
        await rival.end();
      }
    }));

  it("holds the entity that has the problem and lets another one close", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      const other = { ...org, entity: await addEntity(db, org.tenant) };
      await grantAllEntities(db, org.finance);

      const north = await supportAccount(db, other, "North", {
        openedOn: from,
      });

      await startEntities(db, [
        [org, { from }],
        [other, { from }],
      ]);
      await unseen(() => give(db, org, ana.fund, 700, "2026-01-07"));
      await give(db, other, north.fund, 60, "2026-01-08");
      await expect(cycles.review()).resolves.toMatchObject({
        state: "blocked_by_integrity",
      });
      await cyclesFor(db, other).closeNext();
      await expect(closedRows(db, org.tenant)).resolves.toMatchObject([
        { number: 1, account_closing: "60" },
      ]);
    }));

  it("blocks on a missing policy and never reads it as zero", () =>
    inTx(db, async () => {
      const { org, cycles } = await startedOrg(db, from);
      await db.query(
        "ALTER TABLE private.field_account_assessment_policies DISABLE TRIGGER USER",
      );
      await unseen(() =>
        db.query(
          "DELETE FROM private.field_account_assessment_policies WHERE tenant_id = $1",
          [org.tenant],
        ),
      );
      await expect(cycles.review()).resolves.toMatchObject({
        state: "blocked_by_integrity",
        reviewedSha256: null,
        holds: [{ code: "policy_missing" }],
      });
    }));

  it("closes with a follow-up for a gift to a missionary whom nobody linked", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      const missionary = await addMissionary(db, org, "Unlinked");
      await give(db, org, null, 450, "2026-01-09", missionary);
      await give(db, org, ana.fund, 100, "2026-01-05");

      const reviewed = await cycles.review();

      expect(reviewed).toMatchObject({
        state: "ready_for_close",
        holds: [],
        review: {
          accountSide: { closing: "100" },
          unlinked: {
            funds: { count: 0, amountMinor: "0" },
            missionaries: { count: 1, amountMinor: "450" },
          },
          advisories: [{ code: "missionary_without_account", count: 1 }],
        },
      });
      await expect(cycles.close(reviewed)).resolves.toMatchObject({
        outcome: "applied",
      });
    }));
});
