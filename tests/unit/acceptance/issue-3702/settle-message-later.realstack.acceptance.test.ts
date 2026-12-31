import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { claim } from "../issue-2681/wp8a-p2r1a-harness";
import {
  ADMIN_URL,
  asCaller,
  endClean,
  enqueue,
  enterAs,
  giftIntake,
  giftOf,
  IN_MIGRATE_JOB,
  inTx,
  outcomeOf,
  paymentIntent,
  role,
  storeEvent,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import {
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "../issue-2681/postgres-result";
import { answerOf, reference, settleKit } from "./settle-message-harness";

const EARLIER = 1_700_000_100;

const LATER = 1_700_000_200;

const MIGRATION = path.resolve(
  "supabase/migrations/20270357366510_al3702_settle_provider_message.sql",
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "a settled message and what comes to light after it",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = settleKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    type Payment = { A: Side; pi: string; charge: string };

    const unguarded = async (sql: string, values: unknown[]) => {
      await db.query("set local session_replication_role=replica");
      await db.query(sql, values);
      await db.query("set local session_replication_role=origin");
    };

    const post = async (id: string) =>
      await kit.post(readStagedGift(await giftOf(db, id)).id);

    const allowPosting = async (
      who: Parameters<typeof asCaller>[1],
      side: Side,
    ) =>
      outcomeOf(
        await asCaller(
          db,
          who,
          "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
          [side.tenant],
        ),
      );

    async function intakeOf(side: Side, pi: string) {
      const intake = await giftIntake(db, side, {
        lines: [{ amount: 10_000 }],
      });

      await enterAs(db, "tenant_guard", side.tenant);
      await db.query(
        "update public.donations set stripe_payment_intent_id=$2 where id=$1",
        [intake.donationId, pi],
      );
      await role(db, null);

      return intake.donationId;
    }

    async function outside(object: JsonObject = {}) {
      const organization = await kit.organization();

      const f = {
        A: organization.A,
        pi: paymentIntent(),
        charge: reference("ch"),
      };

      const id = await kit.unmatched(f, "refund", {
        charge: f.charge,
        ...object,
      });

      return { ...organization, f, id };
    }

    describe("a payment settled as taken outside Core", () => {
      it("gives the message back to Giving with the payment, and Giving records it on the gift", () =>
        inTx(db, async () => {
          const { A, finance, f, id } = await outside();
          await allowPosting(finance, A);
          answerOf(await kit.settle(finance, await kit.stopped(finance, id)));
          const decided = await kit.decisions(id);
          const gift = await intakeOf(A, f.pi);

          await expect(kit.event(id)).resolves.toMatchObject({
            status: "deferred",
            outcome: { outcome: "needs_review", awaiting_stage: true },
          });
          await expect(kit.caseRows(A)).resolves.toMatchObject([
            { kind: "unmatched_payment", resolution: null },
          ]);
          await expect(kit.row(finance, id)).resolves.toMatchObject({
            message: { cause: "payment_not_recorded" },
          });

          const { id: paid } = await storeEvent(db, A, {
            pi: f.pi,
            amount: 10_000,
          });

          await kit.takePayment(paid);
          await expect(post(gift)).resolves.toMatchObject({
            outcome: "waiting",
          });
          await expect(kit.due([id])).resolves.toEqual([id]);
          expect((await kit.run(id)).outcome).toBe("applied");
          await expect(kit.caseRows(A)).resolves.toMatchObject([
            { kind: "unmatched_payment", resolution: "matched" },
          ]);
          await expect(
            kit.refundRows({ A, id: gift, pi: f.pi }),
          ).resolves.toMatchObject([{ state: "confirmed", amount: 4000 }]);
          await expect(kit.decisions(id)).resolves.toEqual(decided);
        }));

      it("does the same when a person adopts the payment", () =>
        inTx(db, async () => {
          const { A, finance, f, id } = await outside();
          answerOf(await kit.settle(finance, await kit.stopped(finance, id)));

          const { id: paid } = await storeEvent(db, A, {
            pi: f.pi,
            amount: 10_000,
          });

          await kit.takePayment(paid);
          await expect(kit.event(id)).resolves.toMatchObject({
            status: "ignored",
          });
          const adopted = await kit.adopt(finance, A, paid, 10_000);
          await expect(kit.due([id])).resolves.toEqual([id]);
          expect((await kit.run(id)).outcome).toBe("awaiting_staff_posting");
          await expect(
            kit.refundRows({ A, id: readText(adopted.donationId), pi: f.pi }),
          ).resolves.toMatchObject([{ state: "confirmed", amount: 4000 }]);
        }));

      it("leaves alone what was settled for another account, another mode or another payment", () =>
        inTx(db, async () => {
          const { A, finance, f, id } = await outside();
          const other = await kit.unmatched({ A, pi: paymentIntent() });

          for (const one of [id, other]) {
            answerOf(
              await kit.settle(finance, await kit.stopped(finance, one)),
            );
          }

          await db.query(
            "alter table public.parked_provider_resolutions disable trigger user",
          );

          for (const [account, live] of [
            ["acct_second", false],
            [A.account, true],
          ] as const) {
            await unguarded(
              "update public.parked_provider_resolutions set provider_account_ref=$2,livemode=$3 where item_id=$1",
              [id, account, live],
            );
            await db.query("savepoint paid");
            await intakeOf(A, f.pi);
            await expect(kit.event(id)).resolves.toMatchObject({
              status: "ignored",
            });
            await db.query("rollback to savepoint paid");
          }

          await unguarded(
            "update public.parked_provider_resolutions set provider_account_ref=$2,livemode=false where item_id=$1",
            [id, A.account],
          );
          await intakeOf(A, f.pi);
          await expect(kit.event(id)).resolves.toMatchObject({
            status: "deferred",
          });
          await expect(kit.event(other)).resolves.toMatchObject({
            status: "ignored",
          });
        }));

      it("can't be settled while the end of a payment request on the account is unknown", () =>
        inTx(db, async () => {
          const { A, finance, id } = await outside();
          const intake = await giftIntake(db, A);
          const asked = await enqueue(db, A, intake.donationId);
          const operation = readRowId(asked.rows[0]);
          await expect(kit.stopped(finance, id)).resolves.toMatchObject({
            message: { settle: "outside_core" },
          });
          await claim(db, operation);
          const seen = await kit.stopped(finance, id);

          expect(seen.message).toMatchObject({
            cause: "no_gift",
            requestOpen: true,
          });
          expect(seen.message.settle).toBeUndefined();
          await expect(
            kit.settle(finance, seen, "outside_core"),
          ).resolves.toMatchObject({
            ok: false,
            hint: "PARKED_MESSAGE_HOLDS_MONEY",
          });
          await unguarded(
            "update public.donation_saga_outbox set status='linked',lease_expires_at=null,outcome_unknown=false,provider_object_id='pi_another' where id=$1",
            [operation],
          );
          await expect(kit.stopped(finance, id)).resolves.toMatchObject({
            message: { settle: "outside_core" },
          });
        }));

      const names = {
        "a gift that knows only the charge": (f) =>
          unguarded(
            "insert into public.donations(tenant_id,amount,currency,status,intake_format,stripe_charge_id) values($1,10000,'usd','completed','legacy_header',$2)",
            [f.A.tenant, f.charge],
          ),
        "a staged gift that knows only the charge": (f) =>
          unguarded(
            "with gift as (insert into public.donations(tenant_id,amount,currency,status,intake_format) values($1,10000,'usd','completed','legacy_header') returning id,tenant_id) insert into public.staged_gifts(tenant_id,donation_id,amount,currency,status,intake_format,stripe_charge_id) select tenant_id,id,10000,'usd','needs_review','legacy_header',$2 from gift",
            [f.A.tenant, f.charge],
          ),
        "the earlier record of messages, by the payment": (f) =>
          unguarded(
            "insert into public.stripe_raw_events(tenant_id,stripe_event_id,event_type,payload_sha256,payment_intent_id) values($1,$2,'payment_intent.succeeded','x',$3)",
            [f.A.tenant, randomUUID(), f.pi],
          ),
        "the earlier record of messages, by the charge and without an organization":
          (f) =>
            unguarded(
              "insert into public.stripe_raw_events(stripe_event_id,event_type,payload_sha256,charge_id) values($1,'charge.succeeded','x',$2)",
              [randomUUID(), f.charge],
            ),
        "a case about a payment that contradicts Core": (f) =>
          unguarded(
            "insert into public.payment_event_cases(tenant_id,kind,payment_object_id,event_id) select $1,'payment_contradiction',$2,id from public.stripe_connect_events where tenant_id=$1",
            [f.A.tenant, f.pi],
          ),
        "a case about a gift": async (f) => {
          const intake = await giftIntake(db, f.A);
          await unguarded(
            "insert into public.payment_event_cases(tenant_id,kind,payment_object_id,donation_id,legal_entity_id,provenance,provider_account_ref,livemode,provider_object) values($1,'effect_missing_in_core',$2,$4,$5,'reconciliation',$3,false,'{}')",
            [f.A.tenant, f.pi, f.A.account, intake.donationId, f.A.entity],
          );
        },
        "the handover of a closed account": async (f) => {
          await unguarded(
            "delete from public.payment_event_cases where tenant_id=$1",
            [f.A.tenant],
          );
          await db.query(
            "insert into private.ended_payment_handoffs(tenant_id,binding_id,payment_intent) values($1,$2,$3)",
            [f.A.tenant, f.A.binding, f.pi],
          );
        },
      } satisfies Record<string, (f: Payment) => Promise<void>>;

      it.each(Object.entries(names))(
        "isn't offered when %s names the payment",
        (_, arrange) =>
          inTx(db, async () => {
            const { finance, f, id } = await outside();
            await arrange(f);
            const seen = await kit.stopped(finance, id);

            expect(seen.message.cause).toBe("no_gift");
            expect(seen.message.settle).toBeUndefined();
          }),
      );

      it("stays offered when Core only knows that it has no gift for the payment", () =>
        inTx(db, async () => {
          const { A, finance, f, id } = await outside();

          const { id: paid } = await storeEvent(db, A, {
            pi: f.pi,
            amount: 10_000,
          });

          await kit.takePayment(paid);
          await db.query(
            "insert into private.ended_payment_handoffs(tenant_id,binding_id,payment_intent) values($1,$2,$3)",
            [A.tenant, A.binding, f.pi],
          );
          await expect(kit.stopped(finance, id)).resolves.toMatchObject({
            message: { settle: "outside_core" },
          });
        }));

      it("names every place of the database that can hold a payment", async () => {
        const text = readFileSync(MIGRATION, "utf-8");

        const listed = [
          ...text
            .slice(text.indexOf("Begin list"), text.indexOf("End list"))
            .matchAll(/^-- {3}(?:in |out) ([\w.]+): \S/gm),
        ].map((line) => line[1] ?? "");

        const { rows } = await db.query(
          `select c.table_schema||'.'||c.table_name||'.'||c.column_name place
             from information_schema.columns c
             join information_schema.tables t using(table_schema,table_name)
            where t.table_type='BASE TABLE' and c.table_schema not in ('pg_catalog','information_schema','cms')
              and c.data_type in ('text','character varying','jsonb')
              and (c.column_name ~ '(payment_intent|payment_object|provider_object|provider_reference|charge_id)'
                or (c.column_name in ('raw_payload','request_params') and c.table_name ~ '(stripe|saga)'))
            order by 1`,
        );

        expect(readRows(rows).map((row) => row.place)).toEqual(
          listed.toSorted((left, right) => (left < right ? -1 : 1)),
        );
      });
    });

    describe("the end of a refund or dispute that Giving could record itself", () => {
      const recordable = {
        "whose payment isn't recorded yet": async () => {
          const f = await kit.gift({ paid: false });

          const sent = await kit.refund(f, { status: "failed" });
          await kit.exhaust(sent, "awaiting_stage");

          return { f, id: sent.id, cause: "payment_not_recorded" };
        },
        "that waits for nothing": async () => {
          const f = await kit.gift();

          const { id } = await kit.refund(f, {
            status: "failed",
            currency: "eur",
          });

          await unguarded(
            "update public.stripe_connect_events set raw_payload=jsonb_set(raw_payload,'{data,object,currency}','\"usd\"') where id=$1",
            [id],
          );

          return { f, id, cause: "ready" };
        },
        "that Giving couldn't read": async () => {
          const f = await kit.gift();

          const id = await kit.send(f, "refund.updated", {
            object: "refund",
            id: reference("re"),
            status: "failed",
            amount: 4000,
          });

          await kit.deadLetter(id);

          return { f, id, cause: "not_read" };
        },
      };

      it.each(Object.entries(recordable))(
        "isn't settled as one without money for a message %s",
        (_, arrange) =>
          inTx(db, async () => {
            const { f, id, cause } = await arrange();
            const seen = await kit.stopped(f.finance, id);

            expect(seen.message.cause).toBe(cause);
            expect(seen.message.settle).toBeUndefined();
            await expect(
              kit.settle(f.finance, seen, "no_money_moved"),
            ).resolves.toMatchObject({
              ok: false,
              hint: "PARKED_MESSAGE_HOLDS_MONEY",
            });
          }),
      );

      it("is settled only as taken outside Core when Core knows no gift", () =>
        inTx(db, async () => {
          const { finance, id } = await outside({ status: "failed" });

          await expect(kit.stopped(finance, id)).resolves.toMatchObject({
            message: { cause: "no_gift", settle: "outside_core" },
          });
        }));
    });

    const ends = [
      ["refund", { status: "failed", currency: "eur" }, "succeeded", 4000],
      ["refund", { status: "failed", currency: "eur" }, "succeeded", 100],
      ["refund", { status: "canceled", currency: "eur" }, "pending", 4000],
      ["dispute", { status: "won", currency: "eur" }, "needs_response", 2500],
      ["dispute", { status: "won", currency: "eur" }, "lost", 100],
      [
        "dispute",
        { status: "warning_closed", currency: "eur" },
        "warning_needs_response",
        2500,
      ],
    ] as const;

    const held = [
      ["dispute", "needs_response", "won", 2000, "dispute_differs"],
      ["refund", "pending", "failed", 3000, "refund_differs"],
    ] as const;

    it.each(held)(
      "doesn't settle the end of a %s that Core holds as %s with another amount",
      (kind, status, end, amount, cause) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const id = reference(kind === "refund" ? "re" : "dp");
          await kit[kind](f, { id, status }, EARLIER);

          const last = await kit[kind](f, { id, status: end, amount }, LATER);
          const seen = await kit.stopped(f.finance, last.id);

          expect(seen.message.cause).toBe(cause);
          expect(seen.message.settle).toBeUndefined();
          await expect(
            kit.settle(f.finance, seen, "no_money_moved"),
          ).resolves.toMatchObject({
            ok: false,
            hint: "PARKED_MESSAGE_HOLDS_MONEY",
          });
        }),
    );

    async function settledEnd(
      kind: "refund" | "dispute",
      object: JsonObject,
      created = LATER,
    ) {
      const f = await kit.gift();
      await allowPosting(f.admin, f.A);
      const id = reference(kind === "refund" ? "re" : "dp");
      const last = await kit[kind](f, { ...object, id }, created);
      answerOf(
        await kit.settle(f.finance, await kit.stopped(f.finance, last.id)),
      );

      return { f, id, last: last.id };
    }

    it.each(ends)(
      "keeps a settled %s %o over an older message that says %s of %d",
      (kind, object, status, amount) =>
        inTx(db, async () => {
          const { f, id, last } = await settledEnd(kind, object);
          const before = await kit.money(f);
          const older = await kit[kind](f, { id, status, amount }, EARLIER);

          await expect(kit.event(older.id)).resolves.toMatchObject({
            status: "ignored",
            outcome: {
              outcome: "settled_by_later_message",
              reconciled_by: last,
            },
          });
          await expect(kit.refundRows(f)).resolves.toEqual([]);
          await expect(kit.disputes(f.A)).resolves.toEqual([]);
          await expect(kit.money(f)).resolves.toEqual(before);
          await expect(kit.openTasks(f.A)).resolves.toEqual([]);
          await expect(post(f.id)).resolves.toMatchObject({
            outcome: "posted",
          });
        }),
    );

    it.each(ends)(
      "records a newer message about a settled %s %o that says %s of %d",
      (kind, object, status, amount) =>
        inTx(db, async () => {
          const { f, id } = await settledEnd(kind, object, EARLIER);
          const newer = await kit[kind](f, { id, status, amount }, LATER);

          await expect(kit.event(newer.id)).resolves.toMatchObject({
            status: "processed",
          });

          const rows =
            kind === "refund"
              ? await kit.refundRows(f)
              : await kit.disputes(f.A);

          expect(rows).toHaveLength(1);
        }),
    );

    it("leaves a settled end alone when the payment is written on a gift again", () =>
      inTx(db, async () => {
        const { f, last } = await settledEnd("refund", {
          status: "failed",
          currency: "eur",
        });

        await enterAs(db, "tenant_guard", f.A.tenant);
        await db.query(
          "update public.donations set stripe_payment_intent_id=stripe_payment_intent_id where id=$1",
          [f.id],
        );
        await role(db, null);
        await expect(kit.event(last)).resolves.toMatchObject({
          status: "ignored",
        });
      }));

    it("lists an older total that counts a refund whose failure was settled", () =>
      inTx(db, async () => {
        const { f, id } = await settledEnd("refund", {
          status: "failed",
          currency: "eur",
        });

        const total = await kit.deliver(
          f,
          "charge.refunded",
          {
            object: "charge",
            id: reference("ch"),
            amount_refunded: 4000,
            refunds: {
              has_more: false,
              data: [
                {
                  object: "refund",
                  id,
                  currency: "usd",
                  status: "succeeded",
                  amount: 4000,
                  payment_intent: f.pi,
                },
              ],
            },
          },
          { created: EARLIER },
        );

        await expect(kit.stopped(f.finance, total.id)).resolves.toMatchObject({
          message: { cause: "settled_otherwise" },
        });
        await expect(kit.refundRows(f)).resolves.toEqual([]);
        await expect(post(f.id)).resolves.toMatchObject({ outcome: "waiting" });
      }));

    it("doesn't hold a message about another refund of the same gift", () =>
      inTx(db, async () => {
        const { f } = await settledEnd("refund", {
          status: "failed",
          currency: "eur",
        });

        const other = await kit.refund(f, {}, EARLIER);

        expect(other.outcome).toBe("applied");
      }));

    type Gift = Awaited<ReturnType<typeof kit.gift>>;

    const attempt = (f: Gift, state: string, outcome: JsonObject | null) =>
      db.query(
        "insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state,provider_reference_id,provider_outcome,finalized_at) values($1,$2,$3,1000,$4,case when $5::jsonb is not null then $6 end,$5::jsonb,case when $5::jsonb is not null then now() end)",
        [
          f.A.tenant,
          f.id,
          randomUUID(),
          state,
          outcome ? JSON.stringify(outcome) : null,
          reference("re"),
        ],
      );

    const others = {
      "an open dispute": async (f) => {
        await kit.dispute(f);
      },
      "a refund on its way": async (f) => {
        await kit.refund(f, { status: "pending" });
      },
      "a refund of Core that is being made": async (f) => {
        await attempt(f, "claimed", null);
      },
      "a refund of Core on its way": async (f) => {
        await attempt(f, "finalized", { status: "pending" });
      },
      "a refund of Core that the gift doesn't show yet": async (f) => {
        await attempt(f, "finalized", { status: "succeeded" });
      },
      "another stopped message": async (f) => {
        await kit.refund(f, { currency: "gbp" });
      },
      "a message Giving still works on": async (f) => {
        await kit.send(f, "refund.updated", {
          object: "refund",
          id: reference("re"),
          status: "succeeded",
          amount: 1000,
        });
      },
      "a hold of the review": async (f) => {
        await enterAs(db, "tenant_guard", f.A.tenant);
        await db.query(
          "insert into public.staged_gift_holds(tenant_id,staged_gift_id,donation_id,legal_entity_id,reason,details) select s.tenant_id,s.id,s.donation_id,s.legal_entity_id,'dispute_review','{}' from public.staged_gifts s where s.donation_id=$1",
          [f.id],
        );
        await role(db, null);
      },
    } satisfies Record<string, (f: Gift) => Promise<void>>;

    it.each(Object.entries(others))(
      "doesn't let a gift post while it also waits for %s",
      (_, arrange) =>
        inTx(db, async () => {
          const f = await kit.gift();
          await allowPosting(f.admin, f.A);

          const failed = await kit.refund(f, {
            status: "failed",
            currency: "eur",
          });

          const seen = await kit.stopped(f.finance, failed.id);

          expect(seen.message.settle).toBe("no_money_moved");
          answerOf(await kit.settle(f.finance, seen));
          await db.query("savepoint alone");
          await expect(post(f.id)).resolves.toMatchObject({
            outcome: "posted",
          });
          await db.query("rollback to savepoint alone");
          await arrange(f);
          const answer = await post(f.id);

          expect(answer.outcome).not.toBe("posted");
          await expect(kit.money(f)).resolves.toMatchObject({ posted: null });
        }),
    );

    it("keeps the task open while a refund of the gift is on its way", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        await kit.refund(f, { status: "pending" });

        const failed = await kit.refund(f, {
          status: "failed",
          currency: "eur",
        });

        answerOf(
          await kit.settle(f.finance, await kit.stopped(f.finance, failed.id)),
        );
        await expect(kit.tasks(failed.id)).resolves.toMatchObject([
          { status: "open" },
        ]);
      }));

    it("answers only for the organization that was entered", () =>
      inTx(db, async () => {
        const { A, B, id } = await outside();

        const ask = (entered: string) =>
          db.query(
            "select set_config('app.current_tenant_id',$1,true), private.stopped_provider_message($2,$3) from (select set_config('app.current_tenant_id',$1,true)) entered",
            [entered, A.tenant, id],
          );

        await expect(ask(A.tenant)).resolves.toMatchObject({ rowCount: 1 });
        await db.query("savepoint other");
        await expect(ask(B.tenant)).rejects.toMatchObject({
          code: "42501",
        });
        await db.query("rollback to savepoint other");
      }));

    it("closes only the case of its own account and mode in the same organization", () =>
      inTx(db, async () => {
        const { A, finance, f, id } = await outside();

        for (const [account, live] of [
          ["acct_second", false],
          [A.account, true],
        ] as const) {
          const event = randomUUID();
          await unguarded(
            "insert into public.stripe_connect_events(id,tenant_id,stripe_event_id,event_type,livemode,provider_account_id,event_created_at,payload_sha256,raw_payload,processing_status) values($1,$2,$3,'refund.updated',$4,$5,now(),repeat('a',64),'{}','deferred')",
            [event, A.tenant, `evt_${event}`, live, account],
          );
          await unguarded(
            "insert into public.payment_event_cases(tenant_id,kind,event_id,payment_object_id) values($1,'unmatched_payment',$2,$3)",
            [A.tenant, event, f.pi],
          );
        }

        answerOf(await kit.settle(finance, await kit.stopped(finance, id)));
        const cases = await kit.caseRows(A);

        expect(cases).toHaveLength(3);
        expect(
          cases.filter((row) => row.resolution === "dismissed"),
        ).toHaveLength(1);
      }));

    it("ends the task of a message Giving couldn't read once a new try records it", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        await allowPosting(f.admin, f.A);

        const sent = await storeEvent(db, f.A, {
          type: "refund.updated",
          payload: (base) => ({
            ...base,
            data: {
              object: {
                object: "refund",
                id: reference("re"),
                status: "succeeded",
                amount: 4000,
                currency: "usd",
                payment_intent: f.pi,
              },
            },
          }),
        });

        await db.query(
          "update public.stripe_connect_events set process_attempts=max_attempts where id=$1",
          [sent.id],
        );
        await kit.service(db, "select public.claim_provider_event($1,300) r", [
          sent.id,
        ]);

        const dead = async () =>
          (await kit.tasks(sent.id)).flatMap((task) =>
            task.issue_type === "provider_event_dead_letter"
              ? [task.status]
              : [],
          );

        await expect(dead()).resolves.toEqual(["open"]);
        const seen = await kit.stopped(f.finance, sent.id);

        expect(seen.message.cause).toBe("not_read");
        answerOf(await kit.retry(f.finance, seen));

        const again = await kit.service(
          db,
          "select public.claim_provider_event($1,300) r",
          [sent.id],
        );

        await kit.service(db, "select public.defer_payment_event($1,$2) r", [
          sent.id,
          again.attempt,
        ]);
        await expect(dead()).resolves.toEqual(["open"]);
        expect((await kit.run(sent.id)).outcome).toBe("applied");
        await expect(kit.event(sent.id)).resolves.toMatchObject({
          status: "processed",
        });
        await expect(dead()).resolves.toEqual(["completed"]);
      }));

    it("leaves the gift, the donor's history and the reports as they were", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const login = randomUUID();
        await db.query("insert into auth.users(id,email) values($1,$2)", [
          login,
          `${login}@example.test`,
        ]);
        await db.query(
          "insert into public.account_links(tenant_id,party_id,user_id,linked_via) select tenant_id,party_id,$3,'account_claim' from public.donors where tenant_id=$1 and id=$2",
          [f.A.tenant, f.donor, login],
        );

        const figures = async () => {
          const report = async (slice: string) =>
            answerOf(
              await asCaller(
                db,
                f.finance,
                "select public.staff_giving_report_snapshot($1,null,null,'{}'::jsonb,50)::jsonb r",
                [slice],
              ),
            );

          return {
            funds: await report("funds"),
            donors: await report("donors"),
            history: await kit.service(
              db,
              "select jsonb_build_object('gifts',jsonb_agg(to_jsonb(p) order by gift_key)) r from public.donor_portal_gift_page($1,$2,$3,'',100) p",
              [f.A.tenant, f.donor, login],
            ),
            gift: readRow(
              (
                await db.query(
                  "select to_jsonb(d) gift,to_jsonb(g) posted,(select jsonb_agg(to_jsonb(n) order by n.id) from public.posted_gift_entries n where n.posted_gift_id=g.id) entries,(select count(*)::int from private.receipt_reissues q where q.posted_gift_id=g.id) receipts from public.donations d join public.posted_gifts g on g.donation_id=d.id where d.id=$1",
                  [f.id],
                )
              ).rows[0],
            ),
          };
        };

        const before = await figures();

        expect(JSON.stringify(before.funds)).toContain("10000");
        expect(before.history.gifts).toHaveLength(1);

        const failed = await kit.refund(f, {
          status: "failed",
          currency: "eur",
        });

        const stopped = await figures();
        answerOf(
          await kit.settle(f.finance, await kit.stopped(f.finance, failed.id)),
        );
        await expect(figures()).resolves.toEqual(stopped);
        expect(stopped).toEqual(before);
        await kit.refund(f);
        const refunded = await figures();

        expect(refunded.funds).not.toEqual(before.funds);
        expect(refunded.donors).not.toEqual(before.donors);
        expect(refunded.history).not.toEqual(before.history);
      }));

    it("names neither an anonymous donor nor a protected worker", () =>
      inTx(db, async () => {
        const { A, finance } = await kit.organization();
        const alias = `Alias ${randomUUID()}`;
        const field = await worker(db, A, "high_risk", alias);

        const intake = await giftIntake(db, A, {
          lines: [{ amount: 10_000, missionary: field }],
          anonymous: true,
          contact: {
            email: "hidden.donor@example.test",
            first: "Hidden",
            last: "Donor",
          },
        });

        const pi = paymentIntent();
        await enterAs(db, "tenant_guard", A.tenant);
        await db.query(
          "update public.donations set stripe_payment_intent_id=$2 where id=$1",
          [intake.donationId, pi],
        );
        await role(db, null);
        const { id: paid } = await storeEvent(db, A, { pi, amount: 10_000 });
        await kit.takePayment(paid);

        const { id } = await kit.refund(
          { A, pi },
          { status: "failed", currency: "eur" },
        );

        const { rows } = await db.query(
          "select a.missionary_id worker,g.is_anonymous hidden from public.staged_gifts s join public.donations g on g.id=s.donation_id join public.staged_gift_allocations a on a.staged_gift_id=s.id where s.donation_id=$1 and a.missionary_id is not null",
          [intake.donationId],
        );

        expect(rows).toEqual([{ worker: field, hidden: true }]);

        const seen = await kit.stopped(finance, id);
        const answer = answerOf(await kit.settle(finance, seen));

        for (const name of ["Hidden", "hidden.donor", alias, "Rest1 worker"]) {
          expect(JSON.stringify(seen)).not.toContain(name);
          expect(JSON.stringify(answer)).not.toContain(name);
          expect(JSON.stringify(await kit.audit(id))).not.toContain(name);
        }
      }));
  },
);
