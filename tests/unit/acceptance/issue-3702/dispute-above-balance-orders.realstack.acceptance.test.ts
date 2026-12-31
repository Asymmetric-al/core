import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { summarizeSharedGiftDisputes } from "../../../../packages/api/src/admin/contribution-shared/gift-disputes";
import { sharedDisputeExcessText } from "../../../../packages/api/src/admin/contribution-shared/gift-state-labels";
import {
  ADMIN_URL,
  asCaller,
  attempt,
  endClean,
  IN_MIGRATE_JOB,
  inTx,
  paymentIntent,
  outcomeOf,
  replica,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { disputeKit } from "./dispute-steps-harness";
import { answerOf, reference } from "./settle-message-harness";
import type { MessageGift, Staff } from "./settle-message-harness";

const BEFORE = 1_760_000_000;

const FIRST = 1_760_000_100;

const NEXT = 1_760_000_200;

const LAST = 1_760_000_300;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("the life of a dispute above its gift", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const kit = disputeKit(db);

  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  const taskText = async (event: string) =>
    (await kit.tasks(event)).map((task) => task.description);

  const attention = async (event: string) =>
    readRows(
      (
        await db.query(
          `select a.summary from public.mission_control_attention_items a
             join public.mission_control_task_links l on l.tenant_id=a.tenant_id and l.task_id=a.task_id
            where l.record_type='stripe_connect_event' and l.record_id=$1 and a.status='open'`,
          [event],
        )
      ).rows,
    ).map((row) => readText(row.summary));

  const times = async (f: MessageGift, id: string) =>
    readRows(
      (
        await db.query(
          `select s.kind, extract(epoch from s.happened_at)::int at from private.gift_dispute_steps s
             join public.gift_disputes d on d.id=s.gift_dispute_id
            where d.tenant_id=$1 and d.dispute_id=$2 order by s.step`,
          [f.A.tenant, id],
        )
      ).rows,
    );

  async function approve(f: MessageGift & { finance: Staff }) {
    const stage = await kit.stage(f);

    const holds = readRows(
      (
        await db.query(
          "select id from public.staged_gift_holds where staged_gift_id=$1 and resolved_at is null",
          [stage.id],
        )
      ).rows,
    );

    for (const hold of holds) {
      outcomeOf(
        await asCaller(
          db,
          f.finance,
          "select public.resolve_gift_hold($1,$2,'Checked with the provider') r",
          [f.A.tenant, hold.id],
        ),
      );
    }

    const revision = readText(
      readRow(
        (
          await db.query(
            "select updated_at::text rev from public.staged_gifts where id=$1",
            [stage.id],
          )
        ).rows[0],
      ).rev,
    );

    return outcomeOf(
      await asCaller(
        db,
        f.finance,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,'Post what is left') r",
        [f.A.tenant, stage.id, revision, randomUUID()],
      ),
    );
  }

  describe("of a gift that isn't posted", () => {
    async function successfulAttempt(f: MessageGift, listed: boolean) {
      const key = randomUUID();
      const refund = reference("re");

      await expect(
        kit.service(
          db,
          "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,4000,$3) a",
          [f.A.tenant, f.id, key],
        ),
      ).resolves.toMatchObject({ state: "claimed" });
      await expect(
        kit.service(
          db,
          `select to_jsonb(v) r from public.contribution_refund_attempts a
             cross join lateral public.finalize_contribution_refund_attempt_locked(
               a.tenant_id,a.idempotency_key,a.updated_at,'{"status":"succeeded"}'::jsonb,$3) v
            where a.tenant_id=$1 and a.idempotency_key=$2`,
          [f.A.tenant, key, refund],
        ),
      ).resolves.toMatchObject({ state: "finalized", applied: true });

      if (listed) {
        await db.query(
          "update public.donations set stripe_refund_ids=array[$3::text], refund_amount=4000 where tenant_id=$1 and id=$2",
          [f.A.tenant, f.id, refund],
        );
      }

      return refund;
    }

    it.each([
      { dispute: "needs_response", listed: true },
      { dispute: "lost", listed: true },
      { dispute: "lost", listed: false },
    ])(
      "confirms a successful staff refund when the dispute arrived first ($dispute, listed $listed)",
      ({ dispute, listed }) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const refund = await successfulAttempt(f, listed);
          const id = reference("dp");
          await kit.tell(f, id, dispute, 10_000, FIRST);

          await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
            gift: 6000,
          });
          await expect(kit.available(f)).resolves.toBe(0);
          await expect(kit.refundRows(f)).resolves.toEqual([]);
          await expect(
            kit.refund(f, { id: refund }, NEXT),
          ).resolves.toMatchObject({
            outcome: dispute === "lost" ? "applied" : "awaiting_staff_posting",
          });

          if (dispute === "needs_response") {
            await kit.tell(f, id, "lost", 10_000, LAST);
          }

          await expect(kit.stage(f)).resolves.toMatchObject({
            status: "voided",
          });
          await expect(
            kit.refund(f, { id: refund }, LAST),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(kit.refundRows(f)).resolves.toEqual([
            { refund_id: refund, amount: 4000, state: "confirmed" },
          ]);
          await expect(kit.money(f)).resolves.toMatchObject({
            refunded: 4000,
            posted: null,
          });
          await expect(kit.available(f)).resolves.toBe(0);
        }),
    );

    it.each(["another id", "another amount"])(
      "doesn't spend a successful staff refund's place for %s",
      (difference) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const refund = await successfulAttempt(f, true);
          await kit.tell(f, reference("dp"), "lost", 10_000, FIRST);

          const other =
            difference === "another id"
              ? { id: reference("re") }
              : { id: refund, amount: 3999 };

          await expect(kit.refund(f, other, NEXT)).resolves.toMatchObject({
            outcome: "needs_review",
          });
          await expect(kit.refundRows(f)).resolves.toEqual([]);
        }),
    );

    it("is recorded without shares, and the gift closes when the loss takes all that is left", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("dp");
        await kit.refund(f);
        await kit.tell(f, id, "needs_response", 15_000);

        await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
          gift: 6000,
          reserved: 6000,
        });

        await kit.tell(f, id, "lost", 15_000);

        await expect(kit.stage(f)).resolves.toMatchObject({ status: "voided" });
        await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
          status: "lost",
          gift: 6000,
          loss_posted: false,
        });

        await kit.tell(f, id, "won", 15_000);

        await expect(kit.stage(f)).resolves.toMatchObject({
          status: "needs_review",
        });
        await expect(kit.steps(f, id)).resolves.toEqual(
          ["opened", "lost", "won_after_loss"].map((kind, index) => ({
            step: index + 1,
            kind,
            amount: 15_000,
            gift: 6000,
            lines: null,
          })),
        );
      }));

    it("takes only the gift's part when the gift is posted after a refund came back", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const refund = reference("re");
        const id = reference("dp");
        await kit.refund(f, { id: refund }, BEFORE);
        await kit.tell(f, id, "lost", 7000, FIRST);
        await kit.refund(f, { id: refund, status: "failed" }, NEXT);
        await db.query(
          "update public.mission_control_tasks set status='completed' where tenant_id=$1",
          [f.A.tenant],
        );

        await expect(approve(f)).resolves.toMatchObject({ duplicate: false });
        await expect(kit.left(f)).resolves.toEqual([4000]);
        await expect(kit.entries(f, id)).resolves.toEqual([
          { kind: "dispute_reversal", cents: [-6000] },
        ]);
        await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
          amount: 7000,
          gift: 6000,
          loss_posted: true,
        });

        await kit.tell(f, id, "won", 7000, LAST);

        await expect(kit.steps(f, id)).resolves.toMatchObject([
          { kind: "lost", lines: null },
          { kind: "won_after_loss", gift: 6000, lines: [6000] },
        ]);
        await expect(kit.left(f)).resolves.toEqual([10_000]);
      }));
  });

  it("writes no step for a warning, and one when the provider calls it a dispute", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const id = reference("dp");
      await kit.tell(f, id, "warning_needs_response", 15_000, BEFORE);

      await expect(kit.steps(f, id)).resolves.toEqual([]);
      await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
        status: "warning",
        gift: 10_000,
        reserved: 0,
      });

      await kit.tell(f, id, "needs_response", 15_000, NEXT);

      await expect(kit.steps(f, id)).resolves.toMatchObject([
        { step: 1, kind: "opened", gift: 10_000 },
      ]);
      await expect(times(f, id)).resolves.toEqual([
        { kind: "opened", at: NEXT },
      ]);
    }));

  it("gives the opening the day the provider made the dispute, and the end the day of its message", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const id = reference("dp");
      const told = { id, amount: 6000, created: BEFORE };
      await kit.dispute(f, told, NEXT);
      await kit.dispute(f, { ...told, status: "lost" }, LAST);
      await kit.checked();

      await expect(times(f, id)).resolves.toEqual([
        { kind: "opened", at: BEFORE },
        { kind: "lost", at: LAST },
      ]);
    }));

  it("ends when the provider calls it off, and opens again with what is left then", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const id = reference("dp");
      await kit.tell(f, id, "needs_response", 15_000, BEFORE);
      await kit.tell(f, id, "prevented", 15_000, FIRST);

      await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
        status: "closed",
        reserved: 0,
      });

      await kit.refund(f);
      await kit.tell(f, id, "needs_response", 15_000, LAST);

      await expect(kit.steps(f, id)).resolves.toMatchObject([
        { step: 1, kind: "opened", gift: 10_000, lines: [10_000] },
        { step: 2, kind: "called_off", gift: 10_000, lines: [10_000] },
        { step: 3, kind: "opened", gift: 6000, lines: [6000] },
      ]);
      await expect(times(f, id)).resolves.toEqual([
        { kind: "opened", at: BEFORE },
        { kind: "called_off", at: FIRST },
        { kind: "opened", at: LAST },
      ]);
    }));

  const excessShownToStaff = async (f: MessageGift) => {
    const { rows } = await db.query(
      `select donation_id, status, amount_cents::int, gift_cents::int, reserved_cents::int, currency
         from public.gift_disputes where tenant_id=$1 and donation_id=$2 and status in ('open','lost')`,
      [f.A.tenant, f.id],
    );

    const disputes = summarizeSharedGiftDisputes(
      readRows(rows).map((row) => ({
        donation_id: readText(row.donation_id),
        status: readText(row.status),
        currency: readText(row.currency),
        amount_cents: readInteger(row.amount_cents),
        reserved_cents: readInteger(row.reserved_cents),
        gift_cents: readInteger(row.gift_cents),
      })),
    );

    return sharedDisputeExcessText({ dispute: disputes.get(f.id) });
  };

  it("takes more of the gift when a refund failed while it was open", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const refund = reference("re");
      const id = reference("dp");
      await kit.refund(f, { id: refund }, BEFORE);
      await kit.tell(f, id, "needs_response", 10_000, FIRST);
      await kit.refund(f, { id: refund, status: "failed" }, NEXT);

      await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
        gift: 6000,
      });
      await expect(excessShownToStaff(f)).resolves.toBe(
        "$100.00 disputed, $60.00 of it from this gift. The remaining $40.00 exceeded the gift balance when each dispute opened.",
      );

      await kit.tell(f, id, "lost", 10_000, LAST);
      await expect(excessShownToStaff(f)).resolves.toBeNull();

      await expect(kit.steps(f, id)).resolves.toMatchObject([
        { kind: "opened", gift: 6000, lines: [6000] },
        { kind: "lost", gift: 10_000, lines: [10_000] },
      ]);
      await expect(kit.left(f)).resolves.toEqual([0]);
    }));

  it("never changes after the loss, and says in words that a refund that failed later may be with the provider", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const refund = reference("re");
      const id = reference("dp");
      await kit.refund(f, { id: refund }, BEFORE);
      await kit.tell(f, id, "lost", 10_000, FIRST);

      const failed = await kit.refund(
        f,
        { id: refund, status: "failed" },
        NEXT,
      );

      expect(failed.outcome).toBe("applied");
      await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
        gift: 6000,
      });
      await expect(kit.left(f)).resolves.toEqual([4000]);
      await expect(excessShownToStaff(f)).resolves.toBe(
        "$100.00 disputed, $60.00 of it from this gift. The remaining $40.00 exceeded the gift balance when each dispute was lost.",
      );
      await expect(taskText(failed.id)).resolves.toEqual([
        "Reinstated 4000 minor units after refund failure. Review the gift balance. A lost dispute took 40.00 more than the gift had left. The payment provider may already have the reinstated money.",
      ]);
      expect((await attention(failed.id)).join(" ")).toContain(
        "A lost dispute took more than the gift had left, so the payment provider may already have this money.",
      );
    }));

  it("leaves to another dispute what the loss didn't take from the gift", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const refund = reference("re");
      const other = reference("dp");
      await kit.refund(f, { id: refund }, BEFORE);
      await kit.tell(f, reference("dp"), "lost", 10_000, FIRST);
      await kit.refund(f, { id: refund, status: "failed" }, NEXT);
      await kit.tell(f, other, "lost", 5000, LAST);

      await expect(kit.disputeRow(f, other)).resolves.toMatchObject({
        gift: 4000,
      });
      await expect(kit.left(f)).resolves.toEqual([0]);
    }));

  it.each([true, false])(
    "records a refund that was on its way when the dispute opened (posted: %s)",
    (post) =>
      inTx(db, async () => {
        const f = await kit.gift({ post });
        const refund = reference("re");
        const id = reference("dp");
        await kit.refund(f, { id: refund, status: "pending" }, BEFORE);
        await kit.tell(f, id, "needs_response", 10_000, FIRST);

        await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
          gift: 6000,
        });
        await expect(
          kit.refund(f, { id: refund }, NEXT),
        ).resolves.toMatchObject({
          outcome: post ? "applied" : "awaiting_staff_posting",
        });
        await expect(kit.available(f)).resolves.toBe(0);

        await kit.tell(f, id, "lost", 10_000, LAST);

        await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
          status: "lost",
          gift: 6000,
        });
      }),
  );

  it.each([true, false])(
    "lets no refund take what the provider took with a lost dispute (posted: %s)",
    (post) =>
      inTx(db, async () => {
        const f = await kit.gift({ post });
        const refund = reference("re");
        const id = reference("dp");
        await kit.refund(f, { id: refund, status: "pending" }, BEFORE);
        await kit.tell(f, id, "lost", 7000, FIRST);

        await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
          gift: 6000,
        });

        await kit.refund(f, { id: refund, status: "failed" }, NEXT);

        await expect(kit.available(f)).resolves.toBe(3000);

        await kit.tell(f, id, "won", 7000, LAST);

        await expect(kit.available(f)).resolves.toBe(10_000);
      }),
  );

  it("says nothing of a dispute to a refund that fails after a loss within the balance", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const refund = reference("re");
      await kit.refund(f, { id: refund }, BEFORE);
      await kit.tell(f, reference("dp"), "lost", 6000, FIRST);

      const failed = await kit.refund(
        f,
        { id: refund, status: "failed" },
        NEXT,
      );

      await expect(taskText(failed.id)).resolves.toEqual([
        "Reinstated 4000 minor units after refund failure. Review the gift balance.",
      ]);
      expect((await attention(failed.id)).join(" ")).not.toContain(
        "more than the gift had left",
      );
    }));

  it("follows a gift that staff correct upward while it is open", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const id = reference("dp");
      outcomeOf(await kit.correct(f, 6000));
      await kit.tell(f, id, "needs_response", 8000);

      await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
        gift: 6000,
      });

      outcomeOf(await kit.correct(f, 10_000));
      await kit.tell(f, id, "lost", 8000);

      await expect(kit.steps(f, id)).resolves.toMatchObject([
        { kind: "opened", gift: 6000 },
        { kind: "lost", gift: 8000, lines: [8000] },
      ]);
      await expect(kit.left(f)).resolves.toEqual([2000]);
    }));

  it("keeps staff from correcting the gift below what it reserves", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      await kit.tell(f, reference("dp"), "needs_response", 15_000);

      await expect(kit.correct(f, 8000)).resolves.toMatchObject({ ok: false });
      await expect(kit.left(f)).resolves.toEqual([10_000]);
    }));

  it.each([
    [4000, "applied"],
    [5000, "needs_review"],
  ])(
    "lets a refund of %i minor units end as %s while a later dispute can still take 60.00",
    (amount, outcome) =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const earlier = reference("dp");
        await kit.tell(f, earlier, "needs_response", 6000);
        await kit.tell(f, reference("dp"), "needs_response", 6000);
        await kit.tell(f, earlier, "won", 6000);

        await expect(kit.refund(f, { amount })).resolves.toMatchObject({
          outcome,
        });
      }),
  );

  it("records a message that stopped before Core could, when staff try it again", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const id = reference("dp");

      const event = await kit.send(f, "charge.dispute.created", {
        object: "dispute",
        id,
        status: "needs_response",
        amount: 12_000,
      });

      await replica(
        db,
        `update public.stripe_connect_events set process_attempts=process_attempts+1,
           processing_outcome=(processing_outcome-'dispute_attempt')||'{"outcome":"needs_review"}' where id=$1 returning id`,
        [event],
      );
      await expect(kit.available(f)).resolves.toBe(0);

      const seen = await kit.stopped(f.finance, event);

      expect(seen.message).toMatchObject({
        what: "dispute",
        cause: "ready",
        canRetry: true,
        amount: 12_000,
        giftAmount: 10_000,
      });
      expect(seen.message).not.toHaveProperty("giftLowered");
      expect(seen.message.settle).toBeUndefined();
      answerOf(await kit.retry(f.finance, seen));

      expect((await kit.run(event)).outcome).toBe("applied");
      await kit.checked();
      await expect(kit.steps(f, id)).resolves.toMatchObject([
        { kind: "opened", amount: 12_000, gift: 10_000 },
      ]);
    }));

  it.each([
    { currency: "eur" },
    { payment_intent: paymentIntent() },
    { amount: 4500 },
  ])(
    "ignores contradictory evidence for an accepted opening (%j)",
    (conflict) =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const id = reference("dp");
        const opened = await kit.tell(f, id, "needs_response", 5000, FIRST);
        const repeated = { id, amount: 5000, created: BEFORE, ...conflict };

        await kit.dispute(f, repeated, BEFORE);

        const { rows } = await db.query(
          `select extract(epoch from t.opened_at)::int at
           from public.gift_disputes d cross join lateral private.gift_dispute_days(d) t
          where d.tenant_id=$1 and d.dispute_id=$2`,
          [f.A.tenant, id],
        );

        expect(rows).toEqual([{ at: FIRST }]);
        expect(opened.outcome).toBe("applied");
        await expect(kit.steps(f, id)).resolves.toHaveLength(1);
      }),
  );

  it("stays a message for review in another currency than the gift", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const id = reference("dp");

      await expect(
        kit.dispute(f, { id, currency: "eur", amount: 12_000 }),
      ).resolves.toMatchObject({ outcome: "needs_review" });
      await expect(kit.steps(f, id)).resolves.toEqual([]);
    }));

  it("says the excess in the follow-up task until the dispute is won", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const id = reference("dp");
      const told = { id, amount: 14_000 };
      const opened = await kit.dispute(f, told, FIRST);

      await expect(taskText(opened.id)).resolves.toEqual([
        "Payment dispute open (USD). 140.00 disputed, 100.00 of it from this gift. 40.00 was above what was left when the dispute opened.",
      ]);
      expect((await attention(opened.id)).join(" ")).toContain(
        "The disputed amount was above what was left of the gift.",
      );

      const won = await kit.dispute(f, { ...told, status: "won" }, LAST);

      await expect(taskText(won.id)).resolves.toEqual([
        "Payment dispute won. Disputed amount 14,000 minor units (USD). Reserved 0 minor units.",
      ]);
      await expect(attention(won.id)).resolves.toEqual([
        "Payment dispute won. Verify the gift balance.",
      ]);
    }));

  it("says when the excess was one, so that a refund that fails later leaves it true", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const refund = reference("re");
      const id = reference("dp");
      const told = { id, amount: 10_000 };
      await kit.refund(f, { id: refund }, BEFORE);
      await kit.refund(f, { id: reference("re"), amount: 2000 }, BEFORE);
      const opened = await kit.dispute(f, told, FIRST);

      await expect(taskText(opened.id)).resolves.toEqual([
        expect.stringContaining(
          "100.00 disputed, 40.00 of it from this gift. 60.00 was above what was left when the dispute opened.",
        ),
      ]);

      const failed = await kit.refund(
        f,
        { id: refund, status: "failed" },
        NEXT,
      );

      await expect(attention(failed.id)).resolves.toEqual([
        expect.stringContaining(
          "The disputed amount was above what was left of the gift.",
        ),
      ]);

      const lost = await kit.dispute(f, { ...told, status: "lost" }, LAST);

      await expect(taskText(lost.id)).resolves.toEqual([
        expect.stringContaining(
          "100.00 disputed, 80.00 of it from this gift. 20.00 was above what was left when the dispute was lost.",
        ),
      ]);
      expect((await taskText(lost.id)).join(" ")).not.toContain(
        "when the dispute opened",
      );
    }));

  it("says the excess in a task that is about a refund of the same gift too", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true });
      const refund = reference("re");
      const id = reference("dp");
      const told = { id, amount: 10_000 };
      await kit.refund(f, { id: refund }, BEFORE);
      const opened = await kit.dispute(f, told, FIRST);

      const excess =
        "100.00 disputed, 60.00 of it from this gift. 40.00 was above what was left when the dispute";

      await expect(taskText(opened.id)).resolves.toEqual([
        `Confirmed refund of 4000 minor units. Review the gift balance and posting status. ${excess} opened.`,
      ]);

      const lost = await kit.dispute(f, { ...told, status: "lost" }, NEXT);

      await expect(taskText(lost.id)).resolves.toEqual([
        `Confirmed refund of 4000 minor units. Review the gift balance and posting status. ${excess} was lost.`,
      ]);

      const won = await kit.dispute(f, { ...told, status: "won" }, LAST);

      await expect(taskText(won.id)).resolves.toEqual([
        "Confirmed refund of 4000 minor units. Review the gift balance and posting status.",
      ]);
    }));

  it("keeps the text of a dispute within the balance", () =>
    inTx(db, async () => {
      const within = await kit.gift({ post: true });
      const sent = await kit.dispute(within, { amount: 2500 });

      await expect(taskText(sent.id)).resolves.toEqual([
        "Payment dispute open. Disputed amount 2,500 minor units (USD). Reserved 2,500 minor units.",
      ]);
      await expect(attention(sent.id)).resolves.toEqual([
        "Payment dispute open. Check the response deadline and the reserved gift balance.",
      ]);
    }));

  it.each([
    ["usd", "103.00"],
    ["jpy", "10,300"],
    ["kwd", "10.300"],
    ["zzz", "10300 minor units"],
  ])("writes 10300 minor units of %s as %s", async (currency, text) => {
    const { rows } = await db.query(
      "select private.minor_units_text(10300,$1) r",
      [currency],
    );

    expect(rows).toEqual([{ r: text }]);
  });

  it("shows the donor only what was taken from the gift", () =>
    inTx(db, async () => {
      const f = await kit.gift({ post: true, lines: [6000, 4000] });
      await kit.tell(f, reference("dp"), "lost", 15_000);

      const { rows } = await db.query(
        "select effective_amount_cents::int cents, reversed_amount_cents::int reversed from public.posted_gift_effective_lines_for_tenant($1,$2,true)",
        [f.A.tenant, f.donor],
      );

      for (const line of readRows(rows)) {
        expect(line).toEqual({ cents: 0, reversed: 10_000 });
      }

      const login = randomUUID();
      await db.query("insert into auth.users(id,email) values($1,$2)", [
        login,
        `${login}@example.test`,
      ]);
      await db.query(
        "insert into public.account_links(tenant_id,party_id,user_id,linked_via) select tenant_id,party_id,$3,'account_claim' from public.donors where tenant_id=$1 and id=$2",
        [f.A.tenant, f.donor, login],
      );

      const shown = JSON.stringify(
        await kit.service(
          db,
          "select jsonb_build_object('gifts',jsonb_agg(to_jsonb(p))) r from public.donor_portal_gift_page($1,$2,$3,'',10) p",
          [f.A.tenant, f.donor, login],
        ),
      );

      expect(shown).toContain('"reversed_amount_cents":10000');
      expect(shown).not.toContain("15000");
      expect(shown).not.toContain("5000");
    }));

  const receiptSource = async (f: MessageGift) =>
    readText(
      readRow(
        (
          await db.query(
            "select decision::text from private.current_receipt_source($1,$2)",
            [f.A.tenant, await kit.postedGift(f)],
          )
        ).rows[0],
      ).decision,
    );

  it("gives the receipt back after a win as it does for a dispute within the balance", () =>
    inTx(db, async () => {
      const decisions: string[][] = [];

      for (const amount of [10_000, 15_000]) {
        const f = await kit.gift({ post: true });
        const id = reference("dp");
        const seen = [await receiptSource(f)];
        await kit.tell(f, id, "lost", amount);
        seen.push(await receiptSource(f));
        await kit.tell(f, id, "won", amount);
        seen.push(await receiptSource(f));
        decisions.push([
          ...seen,
          JSON.stringify(
            (await kit.receipts(f)).map((fact) => [fact.reason, fact.total]),
          ),
        ]);
      }

      expect(decisions[1]).toEqual(decisions[0]);
      expect(decisions[0]?.at(-1)).toBe(
        '[["initial",10000],["void",0],["dispute",10000]]',
      );
    }));

  describe("the steps", () => {
    async function openStep(f: MessageGift, id: string) {
      return readRow(
        (
          await db.query(
            `select d.id, s.event_id, s.line_shares from private.gift_dispute_steps s
               join public.gift_disputes d on d.id=s.gift_dispute_id
              where d.tenant_id=$1 and d.dispute_id=$2 order by s.step desc limit 1`,
            [f.A.tenant, id],
          )
        ).rows[0],
      );
    }

    const insert = async (
      f: MessageGift,
      id: string,
      values: { kind: string; gift: number; shares: unknown; amount?: number },
    ) => {
      const last = await openStep(f, id);

      await db.query(
        `insert into private.gift_dispute_steps(tenant_id,gift_dispute_id,step,kind,amount_cents,gift_cents,line_shares,event_id,happened_at)
         select $1,$2,max(step)+1,$3,$4,$5,$6::jsonb,$7,now() from private.gift_dispute_steps where gift_dispute_id=$2`,
        [
          f.A.tenant,
          last.id,
          values.kind,
          values.amount ?? 15_000,
          values.gift,
          JSON.stringify(values.shares),
          last.event_id,
        ],
      );

      return await attempt(
        db,
        "set constraints private.gift_dispute_steps_complete immediate",
        [],
      );
    };

    it("are refused at commit when they differ from the dispute or from the gift", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true, lines: [6000, 4000] });
        const id = reference("dp");
        await kit.tell(f, id, "lost", 15_000);
        const { line_shares } = await openStep(f, id);
        const line = Object.keys(readRow(line_shares))[0] ?? "";

        for (const [values, message] of [
          [
            { kind: "opened", gift: 10_000, shares: line_shares },
            "gift_dispute_step_differs",
          ],
          [
            { kind: "lost", gift: 9000, shares: line_shares },
            "gift_dispute_step_differs",
          ],
          [
            { kind: "lost", gift: 10_000, shares: { [line]: 10_000 } },
            "gift_dispute_step_shares",
          ],
          [
            { kind: "lost", gift: 10_000, shares: {} },
            "gift_dispute_step_shares",
          ],
          [
            { kind: "lost", gift: 10_000, shares: { [randomUUID()]: 10_000 } },
            "gift_dispute_step_shares",
          ],
        ] as const) {
          await db.query("savepoint tampered");
          await expect(insert(f, id, values)).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message,
          });
          await db.query("rollback to savepoint tampered");
        }

        await expect(
          insert(f, id, { kind: "lost", gift: 10_000, shares: line_shares }),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("lets the guard only add a dispute of the organization it entered to those with dates to check", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const id = reference("dp");
        await kit.tell(f, id, "needs_response", 5000);

        const enter = (tenant: string) =>
          db.query("select set_config('app.current_tenant_id',$1,true)", [
            tenant,
          ]);

        const { rows } = await db.query(
          "select id from public.gift_disputes where tenant_id=$1 and dispute_id=$2",
          [f.A.tenant, id],
        );

        const dispute = readRowId(rows[0]);

        const add = () =>
          attempt(
            db,
            "insert into private.gift_dispute_date_checks(tenant_id,gift_dispute_id) values($1,$2) on conflict do nothing",
            [f.A.tenant, dispute],
          );

        await role(db, "tenant_guard");

        for (const tenant of ["", f.B.tenant]) {
          await enter(tenant);
          await expect(add()).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
        }

        await enter(f.A.tenant);
        await expect(add()).resolves.toMatchObject({ ok: true });
        await expect(add()).resolves.toMatchObject({ ok: true });

        for (const reader of [
          "tenant_guard",
          "service_role",
          "authenticated",
          "anon",
        ]) {
          await role(db, reader);

          for (const sql of [
            "select * from private.gift_dispute_date_checks",
            "update private.gift_dispute_date_checks set tenant_id=tenant_id",
            "delete from private.gift_dispute_date_checks",
          ]) {
            await expect(attempt(db, sql, [])).resolves.toMatchObject({
              ok: false,
              code: "42501",
            });
          }
        }

        await role(db, null);
        await expect(
          db.query(
            "select gift_dispute_id from private.gift_dispute_date_checks where tenant_id=$1",
            [f.A.tenant],
          ),
        ).resolves.toMatchObject({ rows: [{ gift_dispute_id: dispute }] });
      }));

    it("tells the first day of a dispute only to the organization that was entered", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const id = reference("dp");
        const told = 1_790_000_000;
        await kit.tell(f, id, "needs_response", 5000, told);

        const ask = async (tenant: string) => {
          await role(db, null);
          await db.query("select set_config('app.current_tenant_id',$1,true)", [
            f.A.tenant,
          ]);

          const { rows } = await db.query(
            "select d::text as dispute from public.gift_disputes d where tenant_id=$1 and dispute_id=$2",
            [f.A.tenant, id],
          );

          await role(db, "tenant_guard");
          await db.query("select set_config('app.current_tenant_id',$1,true)", [
            tenant,
          ]);

          return await attempt(
            db,
            "select extract(epoch from private.gift_dispute_first_day($1::public.gift_disputes))::int as at",
            [readText(readRow(rows[0]).dispute)],
          );
        };

        for (const tenant of ["", f.B.tenant]) {
          await expect(ask(tenant)).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
        }

        await expect(ask(f.A.tenant)).resolves.toMatchObject({
          ok: true,
          rows: [{ at: told }],
        });
        await role(db, null);
      }));

    it("can't be changed, removed or read by anyone but the guard", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const id = reference("dp");
        await kit.tell(f, id, "needs_response", 15_000);

        for (const sql of [
          "update private.gift_dispute_steps set gift_cents=1",
          "delete from private.gift_dispute_steps",
          "truncate private.gift_dispute_steps cascade",
        ]) {
          await expect(attempt(db, sql, [])).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message: "posted_fact_immutable",
          });
        }

        for (const reader of ["service_role", "authenticated", "anon"]) {
          await role(db, reader);
          await expect(
            attempt(db, "select * from private.gift_dispute_steps", []),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await role(db, null);
        }

        await role(db, "tenant_guard");
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          f.B.tenant,
        ]);
        await expect(
          db.query("select * from private.gift_dispute_steps"),
        ).resolves.toMatchObject({ rowCount: 0 });
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          f.A.tenant,
        ]);
        await expect(
          db.query("select * from private.gift_dispute_steps"),
        ).resolves.toMatchObject({ rowCount: 1 });
        await role(db, null);
      }));
  });
});
