import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  endClean,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { undoing } from "./books-files";
import { reference } from "./settle-message-harness";

import {
  FEBRUARY,
  JANUARY,
  MARCH,
  upgradeKit,
} from "./dispute-upgrade-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702 dispute history across upgrade and rollback",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = upgradeKit(db);
    const { since, sinceEntryTimes, migrate, history } = kit;

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    async function disputeAfterPartialList() {
      const f = await kit.gift({ post: true, lines: [6000, 4000] });
      const id = await kit.refundLines(f, [4000, 0]);
      await expect(kit.left(f)).resolves.toEqual([2000, 4000]);
      const charge = reference("ch");

      const failure = {
        object: "refund",
        currency: "usd",
        payment_intent: f.pi,
        charge,
        id,
        status: "failed",
        amount: 4000,
      };

      const list = await kit.deliver(
        f,
        "charge.refunded",
        {
          object: "charge",
          id: charge,
          amount: 10_000,
          amount_refunded: 1000,
          refunds: { has_more: true, data: [failure] },
        },
        { created: JANUARY },
      );

      expect(list.outcome).toBe("waiting_for_evidence");
      await expect(kit.left(f)).resolves.toEqual([6000, 4000]);
      const dispute = { id: reference("dp"), amount: 5000 };
      expect((await kit.dispute(f, dispute, FEBRUARY)).outcome).toBe("applied");

      return { f, list, dispute };
    }

    async function unknownThenLost(
      f: Awaited<ReturnType<typeof kit.gift>>,
      dispute: { id: string; amount: number },
    ) {
      const steps = async () =>
        (await history(f.A.tenant)).map((row) => row.facts);

      await migrate(sinceEntryTimes);
      await expect(steps()).resolves.toMatchObject([
        {
          kind: "opened",
          gift_cents: 5000,
          line_shares: null,
          shares_unknown: true,
        },
      ]);
      await kit.tell(f, dispute.id, "lost", dispute.amount, MARCH);
      await expect(kit.left(f)).resolves.toEqual([3000, 2000]);
      await expect(kit.steps(f, dispute.id)).resolves.toMatchObject([
        { kind: "opened", lines: null },
        { kind: "lost", lines: [3000, 2000] },
      ]);
      const before = await history(f.A.tenant);
      await migrate(undoing(since));
      await migrate(since);
      await expect(history(f.A.tenant)).resolves.toEqual(before);
    }

    it("marks the split as unknown when retrying a partial refund list obscures the time of reinstatement", () =>
      inTx(db, async () => {
        await migrate(undoing(sinceEntryTimes));
        const { f, list, dispute } = await disputeAfterPartialList();
        await db.query("savepoint before_retry");
        await migrate(sinceEntryTimes);
        await expect(kit.steps(f, dispute.id)).resolves.toMatchObject([
          { kind: "opened", lines: [3000, 2000] },
        ]);
        await db.query("rollback to savepoint before_retry");
        await kit.exhaust(list, "needs_review");
        await expect(kit.left(f)).resolves.toEqual([6000, 4000]);
        await unknownThenLost(f, dispute);
      }));

    it("upgrades after a retried partial refund list when the entry has the time it was written", () =>
      inTx(db, async () => {
        await migrate(undoing(since));
        const { f, list, dispute } = await disputeAfterPartialList();
        await kit.exhaust(list, "needs_review");
        await migrate(since);
        await expect(kit.steps(f, dispute.id)).resolves.toMatchObject([
          { kind: "opened", lines: [3000, 2000] },
        ]);
      }));

    it("marks the split as unknown when the refund failure and opening have no provable order", () =>
      inTx(db, async () => {
        await migrate(undoing(sinceEntryTimes));
        const f = await kit.gift({ post: true, lines: [6000, 4000] });
        const refund = await kit.refundLines(f, [4000, 0]);
        const dispute = { id: reference("dp"), amount: 5000 };
        const opening = await kit.dispute(f, dispute, JANUARY);

        const failure = await kit.refund(
          f,
          { id: refund, status: "failed" },
          FEBRUARY,
        );

        await db.query(
          `update public.stripe_connect_events failure set updated_at=opening.updated_at
             from public.stripe_connect_events opening
            where failure.id=$1 and opening.id=$2 and failure.tenant_id=opening.tenant_id`,
          [failure.id, opening.id],
        );
        await expect(kit.left(f)).resolves.toEqual([6000, 4000]);
        await unknownThenLost(f, dispute);
      }));

    async function refusedUndo(tenant: string) {
      const before = await history(tenant);
      await db.query("savepoint before_undo");
      await expect(migrate(undoing(since))).rejects.toMatchObject({
        code: "23514",
        message:
          "dispute history cannot be reconstructed exactly; repair forward instead",
      });
      await db.query("rollback to savepoint before_undo");
      await expect(history(tenant)).resolves.toEqual(before);
    }

    it("allows an exact round trip but refuses to replace an opening with a different split of the same amount", () =>
      inTx(db, async () => {
        await migrate(undoing(sinceEntryTimes));
        const f = await kit.gift({ post: true, lines: [6000, 4000] });
        const id = reference("dp");
        const refund = await kit.refundLines(f, [4000, 0]);
        const dispute = { id, amount: 5000 };
        const opening = await kit.dispute(f, dispute, JANUARY);

        const failure = await kit.refund(
          f,
          { id: refund, status: "failed" },
          FEBRUARY,
        );

        await kit.dispute(f, { ...dispute, status: "lost" }, MARCH);
        await migrate(sinceEntryTimes);
        await expect(kit.steps(f, id)).resolves.toMatchObject([
          { kind: "opened", gift: 5000, lines: [1667, 3333] },
          { kind: "lost", gift: 5000, lines: [3000, 2000] },
        ]);
        const before = await history(f.A.tenant);
        await migrate(undoing(since));
        await migrate(since);
        await expect(history(f.A.tenant)).resolves.toEqual(before);
        await db.query(
          `update public.stripe_connect_events failure
              set updated_at=opening.updated_at-interval '1 microsecond'
             from public.stripe_connect_events opening
            where failure.id=$1 and opening.id=$2 and failure.tenant_id=opening.tenant_id`,
          [failure.id, opening.id],
        );
        await refusedUndo(f.A.tenant);
      }));

    it("refuses to erase the smaller opening even when the loss equals the provider amount", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const id = reference("dp");
        const refund = reference("re");
        await kit.refund(f, { id: refund }, JANUARY - 1);
        await kit.tell(f, id, "needs_response", 10_000, JANUARY);
        await kit.refund(f, { id: refund, status: "failed" }, FEBRUARY);
        await kit.tell(f, id, "lost", 10_000, MARCH);
        await expect(kit.steps(f, id)).resolves.toMatchObject([
          { kind: "opened", gift: 6000, lines: [6000] },
          { kind: "lost", gift: 10_000, lines: [10_000] },
        ]);
        await refusedUndo(f.A.tenant);
      }));

    it("rebuilds every field of a recoverable posted dispute after an allowed rollback", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true, lines: [6000, 4000] });
        const id = reference("dp");
        await kit.tell(f, id, "needs_response", 5000, JANUARY);
        await kit.tell(f, id, "lost", 5000, FEBRUARY);
        await kit.tell(f, id, "won", 5000, MARCH);
        const before = await history(f.A.tenant);
        expect(before).toHaveLength(3);
        await migrate(undoing(since));
        await migrate(since);
        await expect(history(f.A.tenant)).resolves.toEqual(before);
      }));
  },
);
