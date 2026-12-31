import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  endClean,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRows } from "../issue-2681/postgres-result";
import { undoing } from "./books-files";
import { upgradeKit } from "./dispute-upgrade-harness";
import { reference } from "./settle-message-harness";
import type { MessageGift } from "./settle-message-harness";

const day = (number: number) => 1_760_000_000 + number * 86_400;

const THIS = ["20270357366797_al3702_late_refund_excess.sql"];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "gifts that already have money their lost dispute took",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = upgradeKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const older = () => kit.migrate(undoing(THIS));

    const upgrade = () => kit.migrate(THIS);

    const takes = async (f: MessageGift) =>
      readRows(
        (
          await db.query(
            `select d.dispute_id dispute, s.returned_by, s.gift_cents::int gift,
                    extract(epoch from private.gift_dispute_late_day(s))::int at
               from private.gift_dispute_steps s
               join public.gift_disputes d on d.tenant_id=s.tenant_id and d.id=s.gift_dispute_id
              where s.tenant_id=$1 and s.kind='lost_more' order by d.observed_at, s.step`,
            [f.A.tenant],
          )
        ).rows,
      );

    async function returned(post: boolean) {
      const f = await kit.gift({ post });
      const refund = { id: reference("re"), amount: 3500 };
      const dispute = reference("dp");
      await kit.refund(f, refund, day(1));
      await kit.tell(f, dispute, "lost", 10_000, day(2));
      await kit.refund(f, { ...refund, status: "failed" }, day(5));

      return { f, refund: refund.id, dispute };
    }

    it.each([true, false])(
      "end as if the refund had failed today, with its own day (posted: %s)",
      (post) =>
        inTx(db, async () => {
          await older();
          const { f, refund, dispute } = await returned(post);
          await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
            gift: 6500,
          });

          await upgrade();

          await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
            gift: 10_000,
          });
          await expect(takes(f)).resolves.toEqual([
            { dispute, returned_by: refund, gift: 10_000, at: day(5) },
          ]);

          await expect(
            post ? kit.left(f) : kit.stage(f).then(({ status }) => status),
          ).resolves.toEqual(post ? [0] : "voided");
        }),
    );

    it("take each return for itself, and leave what the dispute didn't claim", () =>
      inTx(db, async () => {
        await older();
        const f = await kit.gift({ post: true });
        const refund = { id: reference("re"), amount: 2000 };
        const [other, dispute] = [reference("dp"), reference("dp")];
        await kit.refund(f, refund, day(1));
        await kit.tell(f, other, "needs_response", 3000, day(1));
        await kit.tell(f, dispute, "lost", 9000, day(2));
        await kit.tell(f, other, "won", 3000, day(4));
        await kit.refund(f, { ...refund, status: "failed" }, day(6));
        await expect(kit.left(f)).resolves.toEqual([5000]);

        await upgrade();

        await expect(kit.left(f)).resolves.toEqual([1000]);
        await expect(takes(f)).resolves.toEqual([
          { dispute, returned_by: other, gift: 8000, at: day(4) },
          { dispute, returned_by: refund.id, gift: 9000, at: day(6) },
        ]);
      }));

    it("change nothing where nothing came back, and nothing on a second look", () =>
      inTx(db, async () => {
        await older();
        const f = await kit.gift({ post: true });
        await kit.refund(f, { amount: 3500 }, day(1));
        await kit.tell(f, reference("dp"), "lost", 10_000, day(2));
        const before = await kit.facts(f.A.tenant);

        await upgrade();
        await expect(kit.facts(f.A.tenant)).resolves.toEqual(before);
        await older();
        await upgrade();
        await expect(kit.facts(f.A.tenant)).resolves.toEqual(before);
      }));

    it("can't lose the later part by undoing the migration", () =>
      inTx(db, async () => {
        const { f } = await returned(true);

        await db.query("savepoint undo");
        await expect(older()).rejects.toThrow(
          "a lost dispute took money that came back later; repair forward instead",
        );
        await db.query("rollback to savepoint undo");
        await expect(kit.left(f)).resolves.toEqual([0]);
      }));
  },
);
