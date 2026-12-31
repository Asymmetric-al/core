import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  blockedBy,
  endClean,
  IN_MIGRATE_JOB,
  outcomeOf,
  pidOf,
} from "../issue-2681/wp8a-rest2a-harness";
import { disputeKit } from "./dispute-steps-harness";
import { reference } from "./settle-message-harness";
import type { MessageGift } from "./settle-message-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the loss of a dispute beside other work on the same gift, on two connections",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const second = new Client({ connectionString: ADMIN_URL });
    const kit = disputeKit(db);
    const beside = disputeKit(second);

    beforeAll(async () => {
      await db.connect();
      await second.connect();
    });

    afterAll(async () => {
      await second.end();
      await endClean(db);
    });

    async function committed<T>(client: Client, act: () => Promise<T>) {
      await client.query("begin");

      try {
        const result = await act();
        await client.query("commit");

        return result;
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    }

    async function race<L, R>(left: () => Promise<L>, right: () => Promise<R>) {
      await db.query("begin");
      const pid = await pidOf(second);
      const pending: Promise<R>[] = [];

      try {
        const first = await left();
        const waiting = committed(second, right);
        waiting.catch(() => undefined);
        pending.push(waiting);
        const blocked = await blockedBy(db, pid);
        await db.query("commit");

        return { first, second: await waiting, blocked };
      } finally {
        await db.query("rollback");
        await Promise.allSettled(pending);
      }
    }

    const message = (
      f: MessageGift,
      kind: "dispute" | "refund",
      object: { id: string; status: string; amount: number },
    ) =>
      kit.send(
        f,
        kind === "dispute" ? "charge.dispute.updated" : "refund.updated",
        {
          object: kind,
          ...object,
        },
      );

    const disputed = (options: { post: boolean }) =>
      committed(db, async () => {
        const f = await kit.gift(options);
        const id = reference("dp");

        const loss = await message(f, "dispute", {
          id,
          status: "lost",
          amount: 12_000,
        });

        return { f, id, loss };
      });

    it("leaves a refund that comes second nothing to take", async () => {
      const { f, id, loss } = await disputed({ post: true });

      const refund = await committed(db, () =>
        message(f, "refund", {
          id: reference("re"),
          status: "succeeded",
          amount: 4000,
        }),
      );

      const result = await race(
        () => kit.run(loss),
        () => beside.run(refund),
      );

      expect(result.blocked).toBe(true);
      expect(result.first.outcome).toBe("applied");
      expect(result.second.outcome).not.toBe("applied");
      await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
        gift: 10_000,
      });
      await expect(kit.left(f)).resolves.toEqual([0]);
    });

    it("takes what a refund that comes first leaves", async () => {
      const { f, id, loss } = await disputed({ post: true });

      const refund = await committed(db, () =>
        message(f, "refund", {
          id: reference("re"),
          status: "succeeded",
          amount: 4000,
        }),
      );

      const result = await race(
        () => kit.run(refund),
        () => beside.run(loss),
      );

      expect(result.blocked).toBe(true);
      expect(result.second.outcome).toBe("applied");
      await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
        gift: 6000,
      });
      await expect(kit.steps(f, id)).resolves.toMatchObject([
        { kind: "lost", gift: 6000, lines: [6000] },
      ]);
      await expect(kit.left(f)).resolves.toEqual([0]);
    });

    it("takes what a correction that comes first leaves", async () => {
      const { f, id, loss } = await disputed({ post: true });

      const result = await race(
        () => kit.correct(f, 7000),
        () => beside.run(loss),
      );

      expect(result.blocked).toBe(true);
      outcomeOf(result.first);
      expect(result.second.outcome).toBe("applied");
      await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
        gift: 7000,
      });
      await expect(kit.left(f)).resolves.toEqual([0]);
    });

    it("refuses a correction that comes second", async () => {
      const { f, id, loss } = await disputed({ post: true });

      const result = await race(
        () => kit.run(loss),
        () => beside.correct(f, 7000),
      );

      expect(result.blocked).toBe(true);
      expect(result.second.ok).toBe(false);
      await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
        gift: 10_000,
      });
      await expect(kit.left(f)).resolves.toEqual([0]);
    });

    it("keeps a gift from being posted while its loss is being recorded", async () => {
      const { f, id, loss } = await disputed({ post: false });
      const stage = await kit.stage(f);

      const result = await race(
        () => kit.run(loss),
        () => beside.post(stage.id),
      );

      expect(result.second.outcome).not.toBe("posted");
      await expect(kit.stage(f)).resolves.toMatchObject({ status: "voided" });
      await expect(kit.steps(f, id)).resolves.toMatchObject([
        { kind: "lost", gift: 10_000, lines: null },
      ]);
    });

    it("takes the lines of a gift whose posting comes first", async () => {
      const f = await committed(db, async () => {
        const made = await kit.gift();
        outcomeOf(await kit.allowPosting(made));

        return made;
      });

      const stage = await kit.stage(f);
      const id = reference("dp");

      const result = await race(
        () => kit.post(stage.id),
        async () => {
          const loss = await beside.send(f, "charge.dispute.updated", {
            object: "dispute",
            id,
            status: "lost",
            amount: 12_000,
          });

          return await beside.run(loss);
        },
      );

      expect(result.blocked).toBe(true);
      expect(result.first.outcome).toBe("posted");
      expect(result.second.outcome).toBe("applied");
      await expect(kit.steps(f, id)).resolves.toMatchObject([
        { kind: "lost", gift: 10_000, lines: [10_000] },
      ]);
      await expect(kit.left(f)).resolves.toEqual([0]);
    });

    it("records the loss once when its message is worked twice at the same time", async () => {
      const { f, id, loss } = await disputed({ post: true });

      const again = await committed(db, () =>
        message(f, "dispute", { id, status: "lost", amount: 12_000 }),
      );

      const result = await race(
        () => kit.run(loss),
        () => beside.run(again),
      );

      expect(result.blocked).toBe(true);
      expect(result.second.outcome).toBe("applied");
      await expect(kit.steps(f, id)).resolves.toHaveLength(1);
      await expect(kit.entries(f, id)).resolves.toEqual([
        { kind: "dispute_reversal", cents: [-10_000] },
      ]);
    });
  },
);
