import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  endClean,
  IN_MIGRATE_JOB,
  inTx,
  outcomeOf,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRows } from "../issue-2681/postgres-result";
import { filesFrom, undoing } from "./books-files";
import { upgradeKit } from "./dispute-upgrade-harness";
import { reference } from "./settle-message-harness";
import type { MessageGift } from "./settle-message-harness";

const day = (number: number) => 1_760_000_000 + number * 86_400;

const SINCE = filesFrom("20270357366807_al3702_late_refund_excess.sql");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "money that a refused refund message held for a gift with a lost dispute",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = upgradeKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const takes = async (f: MessageGift) =>
      readRows(
        (
          await db.query(
            `select s.returned_by, s.gift_cents::int gift,
                    extract(epoch from private.gift_dispute_late_day(s))::int at
               from private.gift_dispute_steps s
               join public.gift_disputes d on d.tenant_id=s.tenant_id and d.id=s.gift_dispute_id
              where s.tenant_id=$1 and s.kind='lost_more' order by d.observed_at, s.step`,
            [f.A.tenant],
          )
        ).rows,
      );

    async function refused(post = false) {
      const f = await kit.gift({ post });
      const first = { id: reference("re"), amount: 7000 };
      const second = { id: reference("re"), amount: 2500 };
      const dispute = reference("dp");
      await kit.refund(f, first, day(1));
      await kit.tell(f, dispute, "lost", 10_000, day(2));

      const message = await kit.refund(
        f,
        { ...second, status: "pending" },
        day(3),
      );

      expect(message.outcome).toBe("needs_review");

      const fail = async () => {
        await kit.refund(f, { ...first, status: "failed" }, day(4));

        return await kit.refund(f, { ...second, status: "failed" }, day(5));
      };

      return { f, first, second, dispute, message: message.id, fail };
    }

    type Refused = Awaited<ReturnType<typeof refused>>;

    const expectAllTaken = async ({ f, first, second, dispute }: Refused) => {
      await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
        gift: 10_000,
      });
      await expect(kit.stage(f)).resolves.toMatchObject({ status: "voided" });
      await expect(takes(f)).resolves.toEqual([
        { returned_by: first.id, gift: 7500, at: day(4) },
        { returned_by: second.id, gift: 10_000, at: day(5) },
      ]);
    };

    it("goes to the dispute once the refund has failed, and Giving reads the message again without a second take", () =>
      inTx(db, async () => {
        const on = await refused();
        await on.fail();
        await expectAllTaken(on);

        await expect(kit.run(on.message)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(kit.event(on.message)).resolves.toMatchObject({
          status: "processed",
        });
        await expect(kit.run(on.message)).resolves.toMatchObject({
          outcome: "not_claimed",
        });
        await expectAllTaken(on);
      }));

    it("stays held while the refund is still under way", () =>
      inTx(db, async () => {
        const { f, first, dispute } = await refused();
        await kit.refund(f, { ...first, status: "failed" }, day(4));

        await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
          gift: 7500,
        });
        await expect(kit.stage(f)).resolves.toMatchObject({
          status: "needs_review",
        });
      }));

    it("goes to the dispute of a posted gift too, and its receipt says so", () =>
      inTx(db, async () => {
        const { f, dispute, message, fail } = await refused(true);
        await fail();
        await kit.run(message);

        await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
          gift: 10_000,
        });
        await expect(kit.left(f)).resolves.toEqual([0]);
        expect((await kit.receipts(f)).at(-1)).toMatchObject({ total: 0 });
      }));

    it("goes to the dispute also when Giving refuses the message again", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const refund = reference("re");
        const dispute = reference("dp");
        await kit.refund(f, { amount: 7000 }, day(1));

        const message = await kit.refund(
          f,
          { id: refund, amount: 3500, status: "pending" },
          day(1),
        );

        await kit.tell(f, dispute, "lost", 10_000, day(2));
        await kit.refund(
          f,
          { id: refund, amount: 2500, status: "failed" },
          day(3),
        );
        await expect(kit.run(message.id)).resolves.toMatchObject({
          outcome: "needs_review",
        });

        await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
          gift: 3000,
        });
        await expect(kit.stage(f)).resolves.toMatchObject({ status: "voided" });
      }));

    const showUnnamed = (f: MessageGift, cents: number) =>
      db.query(
        "update public.donations set refund_amount=$2,refunded_at=now() where id=$1",
        [f.id, cents],
      );

    it("goes to the dispute when staff settle the message of a refund that failed", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const refund = { id: reference("re"), amount: 2500 };
        const dispute = reference("dp");
        await showUnnamed(f, 3000);

        const message = await kit.refund(
          f,
          { ...refund, status: "pending" },
          day(1),
        );

        await kit.tell(f, dispute, "lost", 10_000, day(2));
        await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
          gift: 4500,
        });
        await kit.refund(f, { ...refund, status: "failed" }, day(3));

        const seen = await kit.stopped(f.finance, message.id);
        expect(seen.message.settle).toBe("already_recorded");
        outcomeOf(await kit.settle(f.finance, seen));

        await expect(kit.event(message.id)).resolves.toMatchObject({
          status: "ignored",
        });
        await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
          gift: 7000,
        });
        await expect(takes(f)).resolves.toEqual([
          { returned_by: refund.id, gift: 7000, at: day(3) },
        ]);
      }));

    it("goes to the dispute when staff say that the refund is the one the gift showed without a name", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const dispute = reference("dp");
        await showUnnamed(f, 2500);
        const message = await kit.refund(f, { amount: 2500 }, day(1));
        expect(message.outcome).toBe("needs_review");
        await kit.tell(f, dispute, "lost", 10_000, day(2));

        outcomeOf(
          await kit.identify(
            f.finance,
            await kit.stopped(f.finance, message.id),
          ),
        );
        await kit.run(message.id);

        await expect(kit.refundRows(f)).resolves.toMatchObject([
          { state: "confirmed", amount: 2500 },
        ]);
        await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
          gift: 7500,
        });
        await expect(kit.stage(f)).resolves.toMatchObject({ status: "voided" });
      }));

    it("goes to the dispute when the refund is the one that staff had asked for", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const refund = { id: reference("re"), amount: 2500 };
        const dispute = reference("dp");
        const key = randomUUID();
        await kit.refund(f, { amount: 7000 }, day(1));
        await kit.service(
          db,
          "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,$3,$4) a",
          [f.A.tenant, f.id, refund.amount, key],
        );

        const message = await kit.refund(
          f,
          { ...refund, status: "pending" },
          day(1),
        );

        expect(message.outcome).toBe("needs_review");
        await kit.tell(f, dispute, "lost", 10_000, day(2));
        await kit.service(
          db,
          `select to_jsonb(r) r from public.contribution_refund_attempts a
             cross join lateral public.finalize_contribution_refund_attempt_locked(
               a.tenant_id,a.idempotency_key,a.updated_at,'{"status":"pending"}'::jsonb,$3) r
            where a.tenant_id=$1 and a.idempotency_key=$2`,
          [f.A.tenant, key, refund.id],
        );
        outcomeOf(
          await kit.retry(f.finance, await kit.stopped(f.finance, message.id)),
        );
        await expect(kit.run(message.id)).resolves.toMatchObject({
          outcome: "applied",
        });

        await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
          gift: 500,
        });
      }));

    it.each(["before", "after"])(
      "goes to the dispute of an older gift whose refund failed %s the upgrade",
      (when) =>
        inTx(db, async () => {
          await kit.migrate(undoing(SINCE));
          const { f, dispute, message, fail } = await refused();

          if (when === "before") {
            await fail();
          }

          await kit.migrate(SINCE);

          if (when === "after") {
            await fail();
          }

          await kit.run(message);

          await expect(kit.event(message)).resolves.toMatchObject({
            status: "processed",
          });
          await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
            gift: 10_000,
          });
          await expect(kit.stage(f)).resolves.toMatchObject({
            status: "voided",
          });
          expect((await takes(f)).at(-1)).toMatchObject({ gift: 10_000 });
        }),
    );
  },
);
