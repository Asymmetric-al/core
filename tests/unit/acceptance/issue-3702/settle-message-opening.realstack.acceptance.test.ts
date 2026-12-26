import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  endClean,
  enterAs,
  IN_MIGRATE_JOB,
  inTx,
  paymentIntent,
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
        "select donation_id from private.accounting_gift_changes_unfinished($1,$2,null,null)",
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

    const chargeRefunded = async (f: MessageGift, cents: number) => {
      const sent = await kit.deliver(
        f,
        "charge.refunded",
        {
          object: "charge",
          id: reference("ch"),
          amount: 10_000,
          amount_refunded: cents,
        },
        { created: LATER },
      );

      await kit.exhaust(sent, "needs_review");

      return sent.id;
    };

    it("doesn't wait for a total that Core's refunds explain, before or after a person settles it", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("re");
        await kit.refund(f, { id }, EARLIER);
        const total = await chargeRefunded(f, 4000);
        await kit.refund(f, { id, status: "failed" }, LATER + 100);
        const seen = await kit.stopped(f.finance, total);

        expect(seen.message.settle).toBe("already_recorded");
        await expect(waitsFor(f)).resolves.toEqual([]);
        answerOf(await kit.settle(f.finance, seen));
        await expect(waitsFor(f)).resolves.toEqual([]);
      }));

    const failedElsewhere = { currency: "eur" };

    it.each([
      ["a failed refund", "refund", { ...failedElsewhere, status: "failed" }],
      [
        "a canceled refund",
        "refund",
        { ...failedElsewhere, status: "canceled" },
      ],
      ["a won dispute", "dispute", { ...failedElsewhere, status: "won" }],
    ] as const)(
      "waits for %s that moved no money until a person has settled it",
      (_, kind, object) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const { id } = await kit[kind](f, object);
          const seen = await kit.stopped(f.finance, id);

          expect(seen.message.settle).toBe("no_money_moved");
          await expect(waitsFor(f)).resolves.toEqual([f.id]);
          answerOf(await kit.settle(f.finance, seen));
          await expect(waitsFor(f)).resolves.toEqual([]);
        }),
    );

    it.each(["refund", "dispute"] as const)(
      "waits for a %s message without an amount until a person has settled it as superseded",
      (kind) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const id = reference(kind === "refund" ? "re" : "dp");
          await kit[kind](f, { id }, LATER);
          const sent = await kit[kind](f, { id, amount: null }, EARLIER);
          const seen = await kit.stopped(f.finance, sent.id);

          expect(seen.message.settle).toBe("superseded");
          await expect(waitsFor(f)).resolves.toEqual([f.id]);
          answerOf(await kit.settle(f.finance, seen));
          await expect(waitsFor(f)).resolves.toEqual([]);
        }),
    );

    it.each([
      ["refund", []],
      ["dispute", [null]],
    ] as const)(
      "doesn't wait for a %s from outside Core once a person has settled it",
      (kind, before) =>
        inTx(db, async () => {
          const { A, finance } = await kit.organization();
          const f = { A, pi: paymentIntent(), id: "" };

          const id = await kit.unmatched(f, kind, { created: EARLIER });
          const seen = await kit.stopped(finance, id);

          expect(seen.message.settle).toBe("outside_core");
          await expect(waitsFor(f)).resolves.toEqual(before);
          answerOf(await kit.settle(finance, seen));
          await expect(waitsFor(f)).resolves.toEqual([]);
        }),
    );

    it("waits for the refund a gift shows without its ID until a person has named it and Giving records it", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        await db.query(
          "update public.donations set refund_amount=4000,refunded_at=now() where id=$1",
          [f.id],
        );
        const { id } = await kit.refund(f);
        await expect(waitsFor(f)).resolves.toEqual([f.id]);
        answerOf(
          await kit.identify(f.finance, await kit.stopped(f.finance, id)),
        );
        await expect(waitsFor(f)).resolves.toEqual([f.id]);
        await kit.run(id);
        await expect(kit.refundRows(f)).resolves.toMatchObject([
          { state: "confirmed", amount: 4000 },
        ]);
        await expect(waitsFor(f)).resolves.toEqual([]);
      }));

    it("keeps waiting for a refund of 40.00 that Core lacks, because nobody can settle it", () =>
      inTx(db, async () => {
        const f = await kit.gift();

        const alone = await kit.refund(f, {
          metadata: { asym_operation: randomUUID(), asym_intake: f.id },
        });

        for (const id of [alone.id, await chargeRefunded(f, 4000)]) {
          const seen = await kit.stopped(f.finance, id);

          expect(seen.message.settle).toBeUndefined();

          for (const as of [
            "already_recorded",
            "outside_core",
            "no_money_moved",
            "superseded",
          ]) {
            await expect(
              kit.settle(f.finance, seen, as),
            ).resolves.toMatchObject({
              ok: false,
              hint: "PARKED_MESSAGE_HOLDS_MONEY",
            });
          }
        }

        await expect(waitsFor(f)).resolves.toEqual([f.id, f.id]);
      }));
  },
);
