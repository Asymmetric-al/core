import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { settle } from "../issue-1041/accounting-release-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  asCaller,
  blockedBy,
  endClean,
  existingDonor,
  giftIntake,
  IN_MIGRATE_JOB,
  outcomeOf,
  pay,
  pidOf,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, undoing } from "./books-files";
import { STEPS_MIGRATION } from "./dispute-steps-harness";
import { sqlOf } from "./posted-gifts-harness";
import { answerOf, reference, settleKit } from "./settle-message-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const PAID_AT = 1_790_000_000;

const STATE = {
  gift: "select status, refund_amount::int refunded from public.donations where tenant_id=$1 and id=$2",
  staged:
    "select status, review_reason from public.staged_gifts where tenant_id=$1 and donation_id=$2",
  refunds:
    "select state, amount::int, posted from private.gift_refunds where tenant_id=$1 and donation_id=$2",
  disputes:
    "select status, amount_cents::int cents, reserved_cents::int reserved, loss_posted from public.gift_disputes where tenant_id=$1 and donation_id=$2",
  entries:
    "select n.entry_kind, n.amount_delta_cents::int cents from public.posted_gift_entries n join public.posted_gifts g on g.tenant_id=n.tenant_id and g.id=n.posted_gift_id where g.tenant_id=$1 and g.donation_id=$2",
  receipts:
    "select f.fact_reason, f.total_amount_cents::int cents from public.gift_receipt_facts f join public.posted_gifts g on g.tenant_id=f.tenant_id and g.id=f.posted_gift_id where g.tenant_id=$1 and g.donation_id=$2",
  donor:
    "select designated_cents::int cents, gift_count::int gifts from private.donor_giving where tenant_id=$1 and $2::uuid is not null",
  followUps:
    "select issue_type, urgency, status, summary from public.mission_control_attention_items where tenant_id=$1 and $2::uuid is not null",
  messages:
    "select event_type, processing_status from public.stripe_connect_events where tenant_id=$1 and $2::uuid is not null",
};

describe.skipIf(!ADMIN_URL)(
  "AL-2671: a message refused for want of money returns when the gift has the money again",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const second = new Client({ connectionString: ADMIN_URL });
    const kit = settleKit(db);
    const beside = settleKit(second);

    beforeAll(async () => {
      await db.connect();
      await second.connect();
    });

    afterAll(async () => {
      await second.end();
      await endClean(db);
    });

    type Gift = Awaited<ReturnType<typeof kit.gift>>;

    async function postedGift(gift: Gift) {
      const { rows } = await db.query(
        `select p.id, s.revision from public.posted_gifts p
           join private.posted_gift_revision_state s on s.tenant_id=p.tenant_id and s.posted_gift_id=p.id
          where p.tenant_id=$1 and p.donation_id=$2`,
        [gift.A.tenant, gift.id],
      );

      return {
        id: readRowId(rows[0]),
        revision: readInteger(readRow(rows[0]).revision),
      };
    }

    async function correct(
      gift: Gift,
      action: "amount_correction" | "fund_correction",
      proposal: { amountCents: number } | { fundId: string },
    ) {
      const { id, revision } = await postedGift(gift);

      return await asCaller(
        db,
        gift.finance,
        "select public.correct_posted_gift($1,$2,$3,$4,$5,'The bank says otherwise',true) r",
        [id, revision, randomUUID(), action, proposal],
      );
    }

    async function corrected(gift: Gift, amountCents: number) {
      const answer = await correct(gift, "amount_correction", { amountCents });
      expect(outcomeOf(answer).status).toBe("applied");
    }

    async function started(post = false) {
      const gift = await kit.gift({ post });
      let created = PAID_AT;
      let operation = "";
      const attempt = randomUUID();

      const names = {
        dispute: reference("dp"),
        larger: reference("re"),
        smaller: reference("re"),
      };

      const next = () => {
        created += 20;

        return created;
      };

      const refund = (
        name: "larger" | "smaller",
        amount: number,
        status: string,
        type = "refund.updated",
      ) =>
        kit.deliver(
          gift,
          type,
          { object: "refund", id: names[name], amount, status },
          { created: next() },
        );

      const dispute = (status: string, amount = 5000) =>
        kit.dispute(gift, { id: names.dispute, amount, status }, next());

      const steps = {
        opened: () => dispute("needs_response"),
        lost: () => dispute("lost"),
        won: () => dispute("won"),
        prevented: () => dispute("prevented"),
        pending: () => refund("larger", 7500, "pending"),
        refunded: () => refund("larger", 7500, "succeeded"),
        failed: () => refund("larger", 7500, "failed", "refund.failed"),
        late: () => refund("smaller", 6000, "succeeded"),
        async requested() {
          await db.query(
            "insert into private.staff_refund_activation(tenant_id) values($1) on conflict do nothing",
            [gift.A.tenant],
          );

          const { rows } = await db.query(
            "select id from public.posted_gifts where tenant_id=$1 and donation_id=$2",
            [gift.A.tenant, gift.id],
          );

          const request = outcomeOf(
            await asCaller(
              db,
              gift.finance,
              "select public.request_gift_refund($1,7500,null,$2,'Donor asked for part of it back',true) r",
              [readRowId(rows[0]), randomUUID()],
            ),
          );

          operation = readText(request.id);
        },
        async declined() {
          const claim = await kit.service(
            db,
            "select public.claim_provider_operation($1,900) r",
            [operation],
          );

          const answer = await kit.service(
            db,
            "select public.record_provider_operation_result($1,$2,$3) r",
            [
              operation,
              claim.attempt,
              { result: "refused", error_code: "charge_already_refunded" },
            ],
          );

          expect(answer.outcome).toBe("refused");
        },
        async attempted() {
          await db.query(
            "insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount) values($1,$2,$3,7500)",
            [gift.A.tenant, gift.id, attempt],
          );
        },
        async ended() {
          const { rows } = await db.query(
            `select f.applied from public.contribution_refund_attempts a
               cross join lateral public.finalize_contribution_refund_attempt_locked(a.tenant_id,a.idempotency_key,a.updated_at,'{"status":"failed"}'::jsonb) f
              where a.tenant_id=$1 and a.idempotency_key=$2`,
            [gift.A.tenant, attempt],
          );

          expect(rows).toEqual([{ applied: true }]);
        },
        async claimed() {
          await db.query(
            "select id from public.claim_contribution_refund_attempt_locked($1,$2,7500,$3)",
            [gift.A.tenant, gift.id, attempt],
          );
        },
        async withdrawn() {
          const { rows } = await db.query(
            `select public.release_contribution_refund_claim_locked(tenant_id,idempotency_key,updated_at) released
               from public.contribution_refund_attempts where tenant_id=$1 and idempotency_key=$2`,
            [gift.A.tenant, attempt],
          );

          expect(rows).toEqual([{ released: true }]);
        },
        lowered: () => corrected(gift, 6000),
        restored: () => corrected(gift, 10_000),
      };

      return { gift, steps };
    }

    type Started = Awaited<ReturnType<typeof started>>;

    type Step = keyof Started["steps"];

    type Side = Pick<Started, "gift">;

    async function waiting({ gift }: Side) {
      const { rows } = await db.query(
        "select id from public.money_due_work(500) where tenant_id=$1 and kind in ('refund_event','dispute_event')",
        [gift.A.tenant],
      );

      return rows.map(readRowId);
    }

    async function workOff(on: Side) {
      for (let round = 0; round < 12; round += 1) {
        const due = await waiting(on);

        if (due.length === 0) {
          return;
        }

        for (const id of due) {
          await kit.run(id);
        }
      }

      throw new Error("The worker never finishes");
    }

    async function spendAttempts(id: string) {
      await db.query(
        "update public.stripe_connect_events set next_attempt_at=clock_timestamp()-interval '1 day', process_attempts=7 where id=$1 and processing_outcome->>'outcome'='waiting_for_evidence'",
        [id],
      );
    }

    async function take(on: Started, steps: Step[]) {
      const sent: string[] = [];

      for (const name of steps) {
        const message = await on.steps[name]();

        if (message) {
          sent.push(message.id);
          await spendAttempts(message.id);
        }

        await workOff(on);
      }

      return sent;
    }

    async function stateOf({ gift }: Side) {
      const state: [string, ReturnType<typeof readRows>][] = [];

      for (const [name, sql] of Object.entries(STATE)) {
        const { rows } = await db.query(
          `select x.* from (${sql}) x order by to_jsonb(x)`,
          [gift.A.tenant, gift.id],
        );

        state.push([name, readRows(rows)]);
      }

      return Object.fromEntries(state);
    }

    async function inTransaction(act: () => Promise<void>) {
      await db.query("begin");

      try {
        await act();
      } finally {
        await db.query("rollback");
      }
    }

    type ReleaseCase = {
      name: string;
      post: boolean;
      held: Step[];
      refused: Step;
      released: Step[];
    };

    const cases: ReleaseCase[] = [
      {
        name: "an open dispute closes without a loss",
        post: true,
        held: ["opened"],
        refused: "refunded",
        released: ["prevented"],
      },
      {
        name: "a lost dispute is won",
        post: true,
        held: ["opened", "lost"],
        refused: "refunded",
        released: ["won"],
      },
      {
        name: "a pending refund fails before the gift is posted",
        post: false,
        held: ["pending"],
        refused: "late",
        released: ["failed"],
      },
      {
        name: "a confirmed refund fails after the other refund used its attempts",
        post: true,
        held: ["refunded"],
        refused: "late",
        released: ["failed"],
      },
      {
        name: "the provider declines a staff refund",
        post: true,
        held: ["requested"],
        refused: "late",
        released: ["declined"],
      },
      {
        name: "an earlier staff refund attempt ends without a refund",
        post: false,
        held: ["attempted"],
        refused: "late",
        released: ["ended"],
      },
      {
        name: "a correction is taken back",
        post: true,
        held: ["lowered"],
        refused: "refunded",
        released: ["restored"],
      },
    ];

    const refusedDisputes: ReleaseCase[] = [
      {
        name: "a confirmed refund fails and a lost dispute was refused",
        post: true,
        held: ["refunded"],
        refused: "lost",
        released: ["failed"],
      },
      {
        name: "a staff refund is withdrawn before it was sent",
        post: false,
        held: ["claimed"],
        refused: "opened",
        released: ["withdrawn"],
      },
    ];

    async function comingLast({ post, held, refused, released }: ReleaseCase) {
      const on = await started(post);
      await take(on, [...held, ...released, refused]);
      const state = await stateOf(on);
      expect(state.messages).not.toContainEqual(
        expect.objectContaining({ processing_status: "deferred" }),
      );

      return state;
    }

    async function refusedOnArrival({ post, held, refused }: ReleaseCase) {
      const on = await started(post);
      await take(on, held);
      const [id] = await take(on, [refused]);
      await expect(kit.event(id ?? "")).resolves.toMatchObject({
        status: "deferred",
        outcome: { outcome: "needs_review" },
      });

      return on;
    }

    async function migrate(files: readonly string[]) {
      await settle(db);

      for (const file of files) {
        await db.query(sqlOf(file));
        await db.query("reset search_path");
      }
    }

    it.each(cases)(
      "ends as if the refused message had come last when $name",
      (one) =>
        inTransaction(async () => {
          const expected = await comingLast(one);
          const on = await refusedOnArrival(one);

          await take(on, one.released);
          await expect(stateOf(on)).resolves.toEqual(expected);
        }),
    );

    it(
      "ends as if a dispute had come last that was refused before Core recorded disputes above the balance",
      () =>
        inTransaction(async () => {
          const since = filesFrom(STEPS_MIGRATION);
          const earlier: { one: ReleaseCase; on: Started }[] = [];

          await migrate(undoing(since));

          for (const one of refusedDisputes) {
            earlier.push({ one, on: await refusedOnArrival(one) });
          }

          await migrate(since);

          for (const { one, on } of earlier) {
            await take(on, one.released);
            await expect(stateOf(on), one.name).resolves.toEqual(
              await comingLast(one),
            );
          }
        }),
      180_000,
    );

    it("books the smaller of two refused refunds when the larger one turns out to have failed", () =>
      inTransaction(async () => {
        const plain = await started();
        await take(plain, ["opened", "failed", "won", "late"]);
        const expected = await stateOf(plain);

        const on = await started();
        const sent = await take(on, ["opened", "late", "refunded", "won"]);
        await expect(kit.event(sent[1] ?? "")).resolves.toMatchObject({
          outcome: { outcome: "needs_review" },
        });

        await take(on, ["failed"]);
        const state = await stateOf(on);
        expect(state).toMatchObject({
          gift: expected.gift,
          refunds: expected.refunds,
          disputes: expected.disputes,
        });
        expect(state.messages).not.toContainEqual(
          expect.objectContaining({ processing_status: "deferred" }),
        );
      }));

    it("books a refund that was too large for a corrected gift once a second person approves the higher amount", () =>
      inTransaction(async () => {
        const on = await started(true);
        const { gift } = on;
        const [refund = ""] = await take(on, ["lowered", "refunded"]);
        const other = await staff(db, gift.A, "admin");
        outcomeOf(
          await asCaller(
            db,
            gift.admin,
            "select public.set_contribution_approval_policy('separation_of_duties','{}'::text[],'{}'::text[],'Two people decide',true) r",
            [],
          ),
        );

        const { id, revision } = await postedGift(gift);
        const proposal = { amountCents: 10_000, reviewedRevision: revision };

        const request = outcomeOf(
          await asCaller(
            db,
            gift.admin,
            "select public.request_contribution_change($1,'amount_correction',$2,'The bank says otherwise',true,$3,false) r",
            [id, proposal, randomUUID()],
          ),
        );

        await expect(waiting(on)).resolves.toEqual([]);

        const decision = outcomeOf(
          await asCaller(
            db,
            other,
            "select public.decide_contribution_change_request($1,'approve','Checked with the bank',true) r",
            [request.id],
          ),
        );

        expect(decision.status).toBe("approved");
        await expect(waiting(on)).resolves.toEqual([refund]);
        await workOff(on);
        await expect(kit.money(gift)).resolves.toMatchObject({
          refunded: 7500,
        });
      }));

    it("gives no turn when a correction moves the gift to another fund", () =>
      inTransaction(async () => {
        const on = await started(true);
        const { gift } = on;
        await take(on, ["lowered", "refunded"]);

        const { rows } = await db.query(
          "insert into public.funds(tenant_id,legal_entity_id,name,public_visibility) values($1,$2,'Replacement designation','direct_link_only') returning id",
          [gift.A.tenant, gift.A.entity],
        );

        const moved = await correct(gift, "fund_correction", {
          fundId: readRowId(rows[0]),
        });

        expect(outcomeOf(moved).status).toBe("applied");
        await expect(waiting(on)).resolves.toEqual([]);
      }));

    it("books both refunds that the gift showed without a name, whichever the worker takes first", () =>
      inTransaction(async () => {
        const on = await started();
        const { gift } = on;
        await db.query(
          "update public.donations set refund_amount=300,refunded_at=now() where id=$1",
          [gift.id],
        );
        const named = await kit.refund(gift, { amount: 300 });
        const other = await kit.refund(gift, { amount: 500 });
        answerOf(
          await kit.identify(
            gift.finance,
            await kit.stopped(gift.finance, named.id),
          ),
        );
        await expect(kit.run(other.id)).resolves.toMatchObject({
          outcome: "needs_review",
        });

        await workOff(on);
        await expect(kit.refundRows(gift)).resolves.toEqual(
          expect.arrayContaining([
            expect.objectContaining({ state: "confirmed", amount: 300 }),
            expect.objectContaining({ state: "confirmed", amount: 500 }),
          ]),
        );
      }));

    it.each([
      {
        name: "books a refund that did not fit beside a named one once the named one has failed",
        unnamed: 0,
      },
      {
        name: "leaves that refund where it is while the gift shows another one without a name",
        unnamed: 3000,
      },
    ])("$name", ({ unnamed }) =>
      inTransaction(async () => {
        const on = await started();
        const { gift } = on;

        const show = (amount: number) =>
          db.query(
            "update public.donations set refund_amount=coalesce(refund_amount,0)+$2,refunded_at=now() where id=$1",
            [gift.id, amount],
          );

        await show(2000);
        const id = reference("re");
        const named = await kit.refund(gift, { id, amount: 2000 }, PAID_AT);
        const other = await kit.refund(gift, { amount: 9000 }, PAID_AT);
        answerOf(
          await kit.identify(
            gift.finance,
            await kit.stopped(gift.finance, named.id),
          ),
        );
        await workOff(on);
        await expect(kit.refundRows(gift)).resolves.toMatchObject([
          { state: "confirmed", amount: 2000 },
        ]);

        await show(unnamed);
        await kit.deliver(
          gift,
          "refund.failed",
          { object: "refund", id, amount: 2000, status: "failed" },
          { created: PAID_AT + 60 },
        );
        await expect(waiting(on)).resolves.toEqual(
          unnamed === 0 ? [other.id] : [],
        );
        await workOff(on);
        await expect(kit.refundRows(gift)).resolves.toMatchObject([
          { state: "failed", amount: 2000 },
          ...(unnamed === 0 ? [{ state: "confirmed", amount: 9000 }] : []),
        ]);
      }),
    );

    it("keeps the amount held until the worker has looked again, also in a suspended organization", () =>
      inTransaction(async () => {
        const on = await started();
        const [, id = ""] = await take(on, ["opened", "refunded"]);
        await db.query(
          "update public.tenants set status='suspended' where id=$1",
          [on.gift.A.tenant],
        );
        await on.steps.won();

        const { rows } = await db.query(
          "select private.available_dispute_cents($1,$2,null,null,null)::int cents",
          [on.gift.A.tenant, on.gift.id],
        );

        expect(rows).toEqual([{ cents: 2500 }]);
        await expect(waiting(on)).resolves.toEqual([id]);
        await workOff(on);
        await expect(kit.refundRows(on.gift)).resolves.toMatchObject([
          { state: "confirmed", amount: 7500 },
        ]);
      }));

    it("stops a message again that still does not fit, and gives it no turn without another release", () =>
      inTransaction(async () => {
        const on = await started();
        await take(on, ["pending"]);
        await kit.dispute(on.gift, { amount: 1000 });
        const other = reference("dp");
        await kit.dispute(on.gift, { id: other, amount: 1000 });
        const [id = ""] = await take(on, ["late"]);

        const before = readInteger((await kit.event(id)).attempts);
        await kit.dispute(on.gift, { id: other, amount: 1000, status: "won" });
        await workOff(on);
        const after = await kit.event(id);

        expect(after).toMatchObject({
          status: "deferred",
          outcome: { outcome: "needs_review" },
          attempts: before + 1,
        });
        await workOff(on);
        await expect(kit.event(id)).resolves.toEqual(after);
      }));

    it.each([
      {
        name: "another currency",
        looks: 0,
        stop: ({ gift }: Started) =>
          kit.refund(gift, { currency: "eur", amount: 100 }),
      },
      {
        name: "a changed amount",
        looks: 1,
        stop: async ({ gift }: Started) => {
          const id = reference("re");
          await kit.refund(gift, { id, amount: 100 });

          return await kit.refund(gift, { id, amount: 200 });
        },
      },
      {
        name: "a refund the gift does not name",
        looks: 0,
        stop: async ({ gift }: Started) => {
          await db.query(
            "update public.donations set refund_amount=300,refunded_at=now() where id=$1",
            [gift.id],
          );

          return await kit.refund(gift, { amount: 300 });
        },
      },
      {
        name: "an amount that is no number",
        looks: 0,
        stop: ({ gift }: Started) => kit.refund(gift, { amount: "some" }),
      },
      {
        name: "a missing currency",
        looks: 0,
        stop: ({ gift }: Started) => kit.refund(gift, { currency: null }),
      },
      {
        name: "more than was paid",
        looks: 0,
        stop: ({ gift }: Started) => kit.refund(gift, { amount: 10_001 }),
      },
      {
        name: "a total that names no refund",
        looks: 0,
        stop: async ({ gift }: Started) => {
          const sent = await kit.deliver(gift, "charge.refunded", {
            object: "charge",
            id: reference("ch"),
            amount: 10_000,
            amount_refunded: 4000,
            refunds: { data: [], has_more: true },
          });

          await kit.exhaust(sent, "needs_review");

          return { id: sent.id, outcome: "needs_review" };
        },
      },
    ])(
      "leaves a message that was refused for $name where it is",
      ({ stop, looks }) =>
        inTransaction(async () => {
          const on = await started();
          await take(on, ["opened"]);
          const { id, outcome } = await stop(on);
          expect(outcome).toBe("needs_review");
          const before = await kit.event(id);
          const { gift, refunds, staged } = await stateOf(on);

          await take(on, ["won"]);

          await expect(kit.event(id)).resolves.toMatchObject({
            status: "deferred",
            outcome: { outcome: "needs_review" },
            attempts: readInteger(before.attempts) + looks,
          });
          await expect(stateOf(on)).resolves.toMatchObject({
            gift,
            refunds,
            staged,
          });
        }),
    );

    it("books a refund from a total that names it and says there are more", () =>
      inTransaction(async () => {
        const on = await started();
        const { gift } = on;
        await take(on, ["opened"]);

        const sent = await kit.deliver(gift, "charge.refunded", {
          object: "charge",
          id: reference("ch"),
          amount: 10_000,
          amount_refunded: 9000,
          refunds: {
            has_more: true,
            data: [
              {
                object: "refund",
                id: reference("re"),
                amount: 7500,
                currency: "usd",
                status: "succeeded",
                payment_intent: gift.pi,
              },
            ],
          },
        });

        expect(sent.outcome).toBe("needs_review");

        await on.steps.won();
        await expect(waiting(on)).resolves.toEqual([sent.id]);
        await kit.run(sent.id);
        await expect(kit.refundRows(gift)).resolves.toMatchObject([
          { state: "confirmed", amount: 7500 },
        ]);
      }));

    it("returns only the messages of the gift that has its money again", () =>
      inTransaction(async () => {
        const on = await started(true);
        const { gift } = on;
        const email = `${randomUUID()}@example.test`;
        await existingDonor(db, gift.A, { name: "Second Giver", email });

        const other = await giftIntake(db, gift.A, {
          lines: [{ amount: 10_000 }],
          contact: { email, first: "Second", last: "Giver" },
        });

        const { pi } = await pay(db, other);
        const beyond = { ...gift, id: other.donationId, pi };
        await kit.dispute(beyond, { amount: 5000 });
        const left = await kit.refund(beyond, { amount: 7500 });
        const [, returned = ""] = await take(on, ["opened", "refunded"]);
        const before = await kit.event(left.id);
        const listed = await kit.stopped(gift.finance, left.id);

        await on.steps.won();
        await expect(waiting(on)).resolves.toEqual([returned]);
        await workOff(on);

        await expect(kit.event(left.id)).resolves.toEqual(before);
        await expect(kit.stopped(gift.finance, left.id)).resolves.toEqual(
          listed,
        );
        await expect(kit.money(gift)).resolves.toMatchObject({
          refunded: 7500,
        });
        await expect(kit.money(beyond)).resolves.toMatchObject({
          refunded: 0,
        });
      }));

    describe("on two connections", () => {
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

      async function race<L, R>(
        left: () => Promise<L>,
        right: () => Promise<R>,
      ) {
        await db.query("begin");
        const pid = await pidOf(second);
        const pending: Promise<R>[] = [];

        try {
          const first = await left();
          const later = committed(second, right);
          later.catch(() => undefined);
          pending.push(later);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await db.query("commit");

          return { first, second: await later };
        } finally {
          await db.query("rollback");
          await Promise.allSettled(pending);
        }
      }

      const sentWon = async (on: Started, id: string, amount: number) =>
        await kit.send(on.gift, "charge.dispute.closed", {
          object: "dispute",
          id,
          amount,
          status: "won",
        });

      const sentRefund = async (on: Started, amount: number) =>
        await kit.send(on.gift, "refund.created", {
          object: "refund",
          id: reference("re"),
          amount,
          status: "succeeded",
        });

      const disputed = (amounts: number[]) =>
        committed(db, async () => {
          const on = await started(true);
          const won: string[] = [];

          for (const amount of amounts) {
            const id = reference("dp");
            await kit.dispute(on.gift, { id, amount });
            won.push(await sentWon(on, id, amount));
          }

          return { on, won };
        });

      const booked = async (on: Started, amount: number) => {
        await committed(db, () => workOff(on));
        await expect(kit.refundRows(on.gift)).resolves.toMatchObject([
          { state: "confirmed", amount },
        ]);
        await expect(kit.money(on.gift)).resolves.toMatchObject({
          refunded: amount,
        });
      };

      it("shows the released money to a worker that waits for the gift with the refund in hand", async () => {
        const { on, won } = await disputed([5000]);
        const refund = await committed(db, () => sentRefund(on, 7500));

        const result = await race(
          () => kit.run(won[0] ?? ""),
          () => beside.run(refund),
        );

        expect(result.first.outcome).toBe("applied");
        expect(result.second.outcome).toBe("applied");
        await booked(on, 7500);
      });

      it("returns a refund that a worker was refusing while the dispute waited for the gift", async () => {
        const { on, won } = await disputed([5000]);
        const refund = await committed(db, () => sentRefund(on, 7500));

        const result = await race(
          () => kit.run(refund),
          () => beside.run(won[0] ?? ""),
        );

        expect(result.first.outcome).toBe("needs_review");
        expect(result.second.outcome).toBe("applied");
        await booked(on, 7500);
      });

      it("returns the refund after two disputes were won at the same moment", async () => {
        const { on, won } = await disputed([5000, 2500]);
        const refund = await committed(db, () => sentRefund(on, 10_000));
        await committed(db, () => kit.run(refund));

        const result = await race(
          () => kit.run(won[0] ?? ""),
          () => beside.run(won[1] ?? ""),
        );

        expect(result).toMatchObject({
          first: { outcome: "applied" },
          second: { outcome: "applied" },
        });
        await booked(on, 10_000);
      });

      it("returns a refund that a worker was refusing while a staff attempt ended", async () => {
        const { on, refund } = await committed(db, async () => {
          const fresh = await started();
          await fresh.steps.attempted();
          await db.query(
            `update public.contribution_refund_attempts set state='finalized',finalized_at=now(),provider_reference_id=$2,provider_outcome='{"status":"pending"}' where tenant_id=$1`,
            [fresh.gift.A.tenant, reference("re")],
          );

          return { on: fresh, refund: await sentRefund(fresh, 6000) };
        });

        const claim = await committed(db, () =>
          kit.service(db, "select public.claim_deferred_refund($1) r", [
            refund,
          ]),
        );

        const end = () =>
          second.query(
            `update public.contribution_refund_attempts set provider_outcome='{"status":"failed"}' where tenant_id=$1`,
            [on.gift.A.tenant],
          );

        await committed(db, async () => {
          const answer = await kit.service(
            db,
            "select public.reduce_deferred_refund($1,$2) r",
            [refund, claim.attempt],
          );

          expect(answer.outcome).toBe("needs_review");
          await expect(end()).rejects.toMatchObject({ code: "55P03" });
        });

        await end();
        await booked(on, 6000);
      });

      it("saves nothing of a correction that meets a colleague who decides on the refused refund", async () => {
        const { on, refund } = await committed(db, async () => {
          const fresh = await started(true);
          const [id = ""] = await take(fresh, ["lowered", "refunded"]);

          return { on: fresh, refund: id };
        });

        const { gift } = on;
        const before = await stateOf(on);
        await second.query("begin");

        try {
          await second.query(
            "select id from public.stripe_connect_events where id=$1 for no key update",
            [refund],
          );

          const answer = await committed(db, () =>
            correct(gift, "amount_correction", { amountCents: 10_000 }),
          );

          expect(answer).toMatchObject({ ok: false, code: "55P03" });
        } finally {
          await second.query("rollback");
        }

        await expect(stateOf(on)).resolves.toEqual(before);
        await committed(db, () => corrected(gift, 10_000));
        await booked(on, 7500);
      });

      const recordedTotal = async ({ gift }: Started) => {
        const sent = await kit.deliver(
          gift,
          "charge.refunded",
          {
            object: "charge",
            id: reference("ch"),
            amount: 10_000,
            amount_refunded: 1000,
            refunds: {
              has_more: true,
              data: [
                {
                  object: "refund",
                  id: reference("re"),
                  amount: 1000,
                  currency: "usd",
                  status: "succeeded",
                  payment_intent: gift.pi,
                },
              ],
            },
          },
          { created: PAID_AT + 1 },
        );

        await kit.exhaust(sent, "needs_review");

        return sent;
      };

      it.each(["retry", "settle"] as const)(
        "lets a person's %s stand when the release meets it, and the release comes again",
        async (decision) => {
          const { on, won } = await disputed([5000]);

          const { refund, decided, seen } = await committed(db, async () => {
            const fits = await kit.refund(on.gift, { amount: 7500 });

            const stopped =
              decision === "retry" ? fits : await recordedTotal(on);

            return {
              refund: fits.id,
              decided: stopped.id,
              seen: await kit.stopped(on.gift.finance, stopped.id),
            };
          });

          const pid = await pidOf(second);
          await db.query("begin");
          await db.query(
            "select id from public.donations where id=$1 for no key update",
            [on.gift.id],
          );

          const person = committed(second, () =>
            beside[decision](
              on.gift.finance,
              seen,
              ...(decision === "retry" ? [] : [undefined]),
            ),
          );

          person.catch(() => undefined);

          try {
            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await db.query("select pg_sleep(0.7)");
            await expect(kit.run(won[0] ?? "")).resolves.toEqual({
              outcome: "waiting_for_lock",
            });
          } finally {
            await db.query("rollback");
          }

          expect(answerOf(await person).outcome).toBe(
            decision === "retry" ? "retried" : "abandoned",
          );
          await committed(db, () => workOff(on));
          await expect(kit.money(on.gift)).resolves.toMatchObject({
            refunded: decision === "retry" ? 7500 : 8500,
          });
          await expect(kit.decisions(decided)).resolves.toHaveLength(1);
          await expect(kit.event(decided)).resolves.toMatchObject({
            status: decision === "retry" ? "processed" : "ignored",
          });
          await expect(kit.event(refund)).resolves.toMatchObject({
            status: "processed",
          });
        },
      );

      const claimed = async (id: string) => {
        const { rows } = await db.query(
          "select case when event_type like 'charge.dispute.%' then 'dispute' else 'refund' end lane from public.stripe_connect_events where id=$1",
          [id],
        );

        const lane = readText(readRow(rows[0]).lane);

        const claim = await committed(db, () =>
          kit.service(db, `select public.claim_deferred_${lane}($1) r`, [id]),
        );

        expect(claim.claimed).toBe(true);

        return () =>
          kit.service(db, `select public.reduce_deferred_${lane}($1,$2) r`, [
            id,
            claim.attempt,
          ]);
      };

      const pass = async (id: string) => {
        await db.query(
          "update public.stripe_connect_events set next_attempt_at=clock_timestamp()-interval '1 second' where id=$1",
          [id],
        );
      };

      const onLastAttempt = async (id: string) => {
        await db.query(
          "update public.stripe_connect_events set process_attempts=max_attempts-1 where id=$1",
          [id],
        );
      };

      const releases = {
        "a dispute won before the payment was recorded": async () => {
          const gift = await kit.gift({ paid: false });
          const id = reference("dp");
          await kit.dispute(gift, { id, amount: 5000 }, PAID_AT);

          const won = await kit.dispute(
            gift,
            { id, amount: 5000, status: "won" },
            PAID_AT + 60,
          );

          let { outcome } = won;

          while (outcome === "waiting_for_evidence") {
            await pass(won.id);
            ({ outcome } = await kit.run(won.id));
          }

          expect(outcome).toBe("needs_review");
          await expect(kit.event(won.id)).resolves.toMatchObject({
            attempts: 8,
            budget: 8,
          });
          await pay(db, gift.intake, gift.pi);

          return { gift, release: won.id };
        },
        "a refund that failed": async () => {
          const on = await started();
          await take(on, ["pending"]);

          const { rows } = await db.query(
            "select refund_id from private.gift_refunds where tenant_id=$1",
            [on.gift.A.tenant],
          );

          const release = await kit.send(
            on.gift,
            "refund.failed",
            {
              object: "refund",
              id: readText(readRow(rows[0]).refund_id),
              amount: 7500,
              status: "failed",
            },
            { created: PAID_AT + 900 },
          );

          await onLastAttempt(release);

          return { gift: on.gift, release };
        },
      };

      it.each(Object.entries(releases))(
        "comes again after %s met a person on its last attempt",
        async (_, arrange) => {
          const { gift, release, refund, seen } = await committed(
            db,
            async () => {
              const side = await arrange();

              const stopped = await kit.refund(
                side.gift,
                { amount: 7500 },
                PAID_AT + 30,
              );

              return {
                ...side,
                refund: stopped.id,
                seen: await kit.stopped(side.gift.finance, stopped.id),
              };
            },
          );

          const reduce = await claimed(release);
          const last = await kit.event(release);
          expect(last.attempts).toBe(last.budget);

          const pid = await pidOf(second);
          await db.query("begin");
          await db.query(
            "select id from public.donations where id=$1 for no key update",
            [gift.id],
          );

          const person = committed(second, () =>
            beside.retry(gift.finance, seen),
          );

          person.catch(() => undefined);

          try {
            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await expect(reduce()).resolves.toEqual({
              outcome: "waiting_for_lock",
            });
          } finally {
            await db.query("commit");
          }

          expect(answerOf(await person).outcome).toBe("retried");
          await expect(kit.event(release)).resolves.toMatchObject({
            status: "deferred",
            due: false,
            attempts: last.attempts,
            budget: readInteger(last.budget) + 1,
          });
          await expect(
            committed(db, () => kit.run(refund)),
          ).resolves.toMatchObject({ outcome: "needs_review" });
          await expect(waiting({ gift })).resolves.toEqual([]);

          await pass(release);
          await committed(db, () => workOff({ gift }));

          const state = await stateOf({ gift });
          expect(state.messages).not.toContainEqual(
            expect.objectContaining({ processing_status: "deferred" }),
          );
          expect(state.refunds).toContainEqual({
            state: "confirmed",
            amount: 7500,
            posted: false,
          });
          await expect(kit.money(gift)).resolves.toMatchObject({
            refunded: 7500,
          });
          await expect(kit.decisions(refund)).resolves.toHaveLength(1);
        },
      );

      it.each(["first", "last"])(
        "gives the %s attempt back once when the gift itself stays locked, and nothing to an older claim",
        async (which) => {
          const { on, won } = await disputed([5000]);
          const [release = ""] = won;

          if (which === "last") {
            await onLastAttempt(release);
          }

          const reduce = await claimed(release);
          const { attempts, budget } = await kit.event(release);

          await second.query("begin");
          await second.query(
            "select id from public.donations where id=$1 for no key update",
            [on.gift.id],
          );

          try {
            await committed(db, async () => {
              await db.query("set local lock_timeout='200ms'");
              await expect(reduce()).resolves.toEqual({
                outcome: "waiting_for_lock",
              });
            });
          } finally {
            await second.query("rollback");
          }

          const returned = await kit.event(release);
          expect(returned).toMatchObject({
            due: false,
            attempts,
            budget: readInteger(budget) + 1,
          });

          const again = () =>
            kit.service(
              db,
              "select jsonb_build_object('returned',tenant_guard.return_blocked_attempt($1,$2,$3)) r",
              [on.gift.A.tenant, release, attempts],
            );

          await expect(committed(db, reduce)).rejects.toThrow("55000");
          await expect(committed(db, again)).resolves.toEqual({
            returned: false,
          });
          await pass(release);
          const reduceAgain = await claimed(release);
          const newer = await kit.event(release);
          await expect(committed(db, reduce)).rejects.toThrow("55000");
          await expect(committed(db, again)).resolves.toEqual({
            returned: false,
          });
          await expect(kit.event(release)).resolves.toEqual(newer);
          await expect(committed(db, reduceAgain)).resolves.toMatchObject({
            outcome: "applied",
          });
        },
      );

      it("stops giving attempts back when a lock is never released", async () => {
        const { on, won } = await disputed([5000]);
        const [release = ""] = won;
        await db.query(
          "update public.stripe_connect_events set process_attempts=99,max_attempts=100 where id=$1",
          [release],
        );
        const reduce = await claimed(release);
        await second.query("begin");
        await second.query(
          "select id from public.donations where id=$1 for no key update",
          [on.gift.id],
        );

        try {
          await expect(
            committed(db, async () => {
              await db.query("set local lock_timeout='200ms'");

              return await reduce();
            }),
          ).rejects.toThrow("55P03");
        } finally {
          await second.query("rollback");
        }

        await pass(release);
        await expect(
          committed(db, () => kit.run(release)),
        ).resolves.toMatchObject({ claimed: false, terminal: true });
        await expect(
          committed(db, () => kit.stopped(on.gift.finance, release)),
        ).resolves.toMatchObject({ id: release });
      });

      it("does not wait for a person who decides on a message that money cannot help", async () => {
        const { on, won } = await disputed([5000]);

        const { refund, foreign } = await committed(db, async () => ({
          refund: (await kit.refund(on.gift, { amount: 7500 })).id,
          foreign: (await kit.refund(on.gift, { amount: 100, currency: "eur" }))
            .id,
        }));

        await second.query("begin");

        try {
          await second.query(
            "select id from public.stripe_connect_events where id=$1 for no key update",
            [foreign],
          );
          await expect(
            committed(db, () => kit.run(won[0] ?? "")),
          ).resolves.toMatchObject({ outcome: "applied" });
        } finally {
          await second.query("rollback");
        }

        await expect(waiting(on)).resolves.toEqual([refund]);
        await booked(on, 7500);
      });
    });
  },
);
