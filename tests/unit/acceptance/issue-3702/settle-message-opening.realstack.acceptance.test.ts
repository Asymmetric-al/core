import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  endClean,
  enterAs,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRows } from "../issue-2681/postgres-result";
import { answerOf, reference, settleKit } from "./settle-message-harness";
import type { MessageGift } from "./settle-message-harness";

const EARLIER = 1_700_000_100;

const LATER = 1_700_000_200;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the opening of Core's own books beside a stopped message",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = settleKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    async function waitsFor(f: MessageGift) {
      await enterAs(db, "tenant_guard", f.A.tenant);

      const { rows } = await db.query(
        "select donation_id from private.accounting_gift_changes_unfinished($1,$2)",
        [f.A.tenant, f.A.entity],
      );

      await role(db, null);

      return readRows(rows).map((row) => row.donation_id);
    }

    const differing = [
      ["refund", "amount", { amount: 3000 }],
      ["refund", "currency", { currency: "eur" }],
      ["dispute", "amount", { amount: 2000 }],
      ["dispute", "currency", { currency: "eur" }],
    ] as const;

    it.each(differing)(
      "waits for a %s that Giving holds with another %s",
      (kind, _, object) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const id = reference(kind === "refund" ? "re" : "dp");
          await kit[kind](f, { id }, LATER);
          await expect(waitsFor(f)).resolves.toEqual([]);
          const sent = await kit[kind](f, { id, ...object }, EARLIER);

          await expect(kit.row(f.finance, sent.id)).resolves.toBeDefined();
          await expect(waitsFor(f)).resolves.toEqual([f.id]);
        }),
    );

    it("doesn't wait for a message that Giving holds in the same words", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("dp");
        await kit.dispute(f, { id }, LATER);
        const sent = await kit.dispute(f, { id, status: "strange" }, EARLIER);

        await expect(kit.row(f.finance, sent.id)).resolves.toBeDefined();
        await expect(waitsFor(f)).resolves.toEqual([]);
      }));

    it("goes on once a person has settled the total of a refund that failed later", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("re");
        await kit.refund(f, { id }, EARLIER);

        const total = await kit.deliver(
          f,
          "charge.refunded",
          {
            object: "charge",
            id: reference("ch"),
            amount: 10_000,
            amount_refunded: 4000,
          },
          { created: LATER },
        );

        await kit.exhaust(total, "needs_review");
        await kit.refund(f, { id, status: "failed" }, LATER + 100);
        await expect(waitsFor(f)).resolves.toEqual([f.id]);
        answerOf(
          await kit.settle(f.finance, await kit.stopped(f.finance, total.id)),
        );
        await expect(waitsFor(f)).resolves.toEqual([]);
      }));

    it("goes on once a person has settled the message", () =>
      inTx(db, async () => {
        const f = await kit.gift();

        const { id } = await kit.refund(f, {
          status: "failed",
          currency: "eur",
        });

        await expect(waitsFor(f)).resolves.toEqual([f.id]);
        answerOf(await kit.settle(f.finance, await kit.stopped(f.finance, id)));
        await expect(waitsFor(f)).resolves.toEqual([]);
      }));
  },
);
