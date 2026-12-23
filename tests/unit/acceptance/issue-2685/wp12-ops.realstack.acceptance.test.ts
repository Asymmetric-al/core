import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { isObject } from "../../helpers/workflow-values";
import {
  readColumn,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { firstMonthlyCheckout } from "./monthly-checkout-fixture";
import { recurringCommand } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import {
  claimArgs,
  reportArgs,
} from "../../../../packages/api/src/donate/recurring-operations/run";
import { createStripeClient } from "../../../../packages/api/src/stripe/client";
import { subscriptionApplyArgs } from "../../../../packages/api/src/stripe/payment-event-types";
import {
  donorAssignment,
  website,
} from "../issue-2671/n5-2-signed-in-checkout-harness";
import { migrationBody } from "../issue-2674/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  endClean,
  enterAs,
  inTx,
  person,
  replica,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
} from "../issue-2681/wp8a-rest1-harness";
import { secondEntityBinding } from "../issue-2681/wp8a-rest2a-harness";
import { createProviderSession } from "../shared/provider-session";

import type { Side } from "../issue-2681/wp8a-rest1-harness";
import type { Json, JsonObject } from "@asym/database/types";
import type { claim as recurringClaim } from "../../../../packages/api/src/donate/recurring-operations/contract";
import type { RecurringProviderAnswer } from "../../../../packages/api/src/donate/recurring-contract";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("monthly provider operations", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  async function fixture(anchorDate = new Date().toISOString().slice(0, 10)) {
    const { A, B } = await seedTwoTenants(db);
    const group = randomUUID();
    const cohort = randomUUID();
    const lines: [string, string] = [randomUUID(), randomUUID()];

    await db.query(
      `INSERT INTO public.recurring_groups
      (tenant_id,id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
      VALUES ($1,$2,$3,$4,$5,false,'usd','monthly',false,'card',false,'website',repeat('a',64),repeat('b',64),false,'pending',1)`,
      [A.tenant, group, A.entity, A.binding, A.account],
    );
    await db.query(
      `INSERT INTO public.recurring_cohorts (tenant_id,id,group_id,binding_id,provider_account_id,livemode,ctrl_state,cohort_rev)
      VALUES ($1,$2,$3,$4,$5,false,'managed',1)`,
      [A.tenant, cohort, group, A.binding, A.account],
    );
    await db.query(
      `INSERT INTO public.recurring_schedule_epochs
       (tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
       VALUES ($1,$2,1,'monthly','UTC',$3,extract(day FROM $3::date),$3)`,
      [A.tenant, cohort, anchorDate],
    );
    await db.query(
      `INSERT INTO public.recurring_execution_legs (tenant_id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,is_current)
      VALUES ($1,$2,1,1,$3,false,true)`,
      [A.tenant, cohort, A.account],
    );

    for (const [i, line] of lines.entries()) {
      await db.query(
        `INSERT INTO public.recurring_lines (id,tenant_id,group_id,legal_entity_id,line_num,fund_id,is_fee_cover,status)
        VALUES ($1,$2,$3,$4,$5,$6,false,'active')`,
        [line, A.tenant, group, A.entity, i + 1, A.fund],
      );
      await db.query(
        `INSERT INTO public.recurring_line_terms (tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind)
        VALUES ($1,$2,$3,1,1,$4,false,$5,current_date,'intake')`,
        [A.tenant, group, line, A.fund, 2000 + i * 1000],
      );
    }

    async function queue(seq: number, kind: string, params: JsonObject = {}) {
      const id = randomUUID();
      await role(db, null);
      await db.query(
        `INSERT INTO public.recurring_provider_ops
        (id,tenant_id,group_id,cohort_id,binding_id,provider_account_id,livemode,cohort_seq,request_kind,idem_key,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
        VALUES ($1,$2,$3,$4,$5,$6,false,$7,$8,$9,$10,repeat('c',64),'queued',0,3,now(),false)`,
        [
          id,
          A.tenant,
          group,
          cohort,
          A.binding,
          A.account,
          seq,
          kind,
          `rec:${group}:${kind}`,
          params,
        ],
      );

      return id;
    }

    const op = await queue(1, "create_subscription");

    const success: RecurringProviderAnswer = {
      result: "succeeded",
      providerObjectId: "sub_A",
      subscriptionId: "sub_A",
      productId: "prod_A",
      customerId: "cus_A",
      latestInvoiceId: "in_A",
      paymentIntentId: "pi_A",
      status: "incomplete",
      items: lines.map((lineId, i) => ({
        lineId,
        itemId: `si_${i}`,
        priceId: `price_${i}`,
      })),
    };

    return { A, B, group, cohort, lines, op, success, queue };
  }

  async function parkOtherWork(tenants: string[]) {
    await replica(
      db,
      "UPDATE public.recurring_provider_ops SET next_at='infinity' WHERE tenant_id <> ALL($1::uuid[])",
      [tenants],
    );
    await replica(
      db,
      `UPDATE public.stripe_connect_events
          SET processing_status='ignored', lease_expires_at=NULL
        WHERE processing_status IN ('received','failed','processing')
          AND tenant_id <> ALL($1::uuid[])`,
      [tenants],
    );
  }

  type ClaimResult =
    | ReturnType<typeof recurringClaim.parse>
    | { outcome: string };

  function requireClaim(answer: ClaimResult) {
    if (answer.outcome !== "claimed" || !("attempt" in answer)) {
      throw new Error(
        `Expected a claimed operation, received ${answer.outcome}`,
      );
    }

    return answer;
  }

  async function claim(id: string) {
    const args = claimArgs(id);

    await role(db, "service_role");

    const result = await db.query<{ answer: ClaimResult }>(
      "SELECT public.claim_recurring_op($1,$2) AS answer",
      [args.p_op, args.p_lease],
    );

    await role(db, null);

    const [row] = result.rows;

    if (!row) {
      throw new Error("Missing operation claim result");
    }

    return row.answer;
  }

  async function report(
    id: string,
    attemptNo: number,
    result: RecurringProviderAnswer,
  ) {
    const args = reportArgs(id, attemptNo, result);

    await role(db, "service_role");

    const res = await db.query(
      "SELECT public.record_recurring_op_result($1,$2,$3) AS answer",
      [args.p_op, args.p_attempt, args.p_res],
    );

    await role(db, null);

    return readColumn(res.rows[0], "answer");
  }

  async function makeDue(id: string) {
    await db.query(
      "UPDATE public.recurring_provider_ops SET next_at=now() WHERE id=$1",
      [id],
    );
  }

  type PriorSend = "not_performed" | "unknown" | "lost lease";

  type DisconnectedReplay = "not_started" | "binding_unavailable";

  it.each<[string, PriorSend[], ...DisconnectedReplay[]]>([
    ["first send", [], "not_started"],
    ["not sent", ["not_performed"], "not_started"],
    ["unknown", ["unknown"], "binding_unavailable"],
    ["lost lease", ["lost lease"], "binding_unavailable"],
    ["disconnected", []],
  ])(
    "only closes a refused subscription with no unresolved earlier send (%s)",
    (prior, earlierSends, ...disconnectedReplays) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const site = await website(db, A, true);

        const key = randomUUID();

        const disconnect = () =>
          db.query(
            "UPDATE public.payment_account_bindings SET status='disconnected',disconnected_at=now() WHERE tenant_id=$1 AND id=$2",
            [A.tenant, A.binding],
          );

        const create = async (anchorDate: string, amountCents = 2500) => {
          const command = recurringCommand(
            site.host,
            {
              key,
              anchorDate,
              mode: "guest",
              surface: "website",
              cadence: "monthly",
              paymentMethod: "card",
              isAnonymous: false,
              coverFees: false,
              lines: [{ fundId: A.fund, amountCents }],
              contact: { email: "monthly@example.test" },
              challengeToken: "test",
            },
            null,
          );

          const args = Object.entries<Json | undefined>(command.args);
          await enterAs(db, "service_role", A.tenant);

          const result = await attempt(
            db,
            `SELECT public.${command.fn}(${args.map(([name], i) => `${name} => $${i + 1}`).join(",")}) AS gift`,
            args.map(([, value]) =>
              isObject(value) ? JSON.stringify(value) : value,
            ),
          );

          await role(db, null);

          return result;
        };

        const { result: started, anchor } = await firstMonthlyCheckout(
          db,
          create,
        );

        const checkout = (amountCents = 2500) => create(anchor, amountCents);

        expect(started, started.message).toMatchObject({ ok: true });

        const gift = readRow(readColumn(started.rows[0], "gift"));

        const op = readText(gift.op_id);
        const first = requireClaim(await claim(op));
        let current = first;

        const refused = {
          result: "refused",
          errorCode: "stripe_card_error",
        } as const;

        if (prior === "disconnected") {
          await disconnect();
        }

        for (const send of earlierSends) {
          if (send === "lost lease") {
            await db.query(
              "UPDATE public.recurring_provider_ops SET lease_at=now()-interval '1 second' WHERE id=$1",
              [op],
            );
          } else {
            await report(op, first.attempt, {
              result: send,
              errorCode: "stripe_unconfirmed",
            });
            await makeDue(op);
          }

          current = requireClaim(await claim(op));
          expect(current).toMatchObject({
            outcome: "claimed",
            idem_key: first.idem_key,
            send_deadline: first.send_deadline,
          });
          await expect(
            report(op, first.attempt, refused),
          ).resolves.toMatchObject({
            outcome: "lease_lost",
          });
        }

        const uncertain = prior === "unknown" || prior === "lost lease";
        const status = uncertain ? "pending" : "not_started";
        await expect(
          report(op, current.attempt, refused),
        ).resolves.toMatchObject({
          status: uncertain ? "retry_wait" : "refused",
        });
        await expect(checkout()).resolves.toMatchObject({
          ok: true,
          rows: [
            {
              gift: {
                outcome: "replayed",
                group_id: gift.group_id,
                op_id: op,
                status,
                first_invoice_paid: false,
                sub_id: null,
                latest_invoice_id: null,
              },
            },
          ],
        });
        await expect(checkout(2600)).resolves.toMatchObject({ code: "23505" });
        expect(
          (
            await db.query(
              `SELECT g.commitment_status AS status,g.ended_at IS NOT NULL AS ended,o.status AS occurrence,p.unknown_out
           FROM public.recurring_groups g
           JOIN public.recurring_provider_ops p ON p.tenant_id=g.tenant_id AND p.group_id=g.id
           JOIN public.recurring_occurrences o ON o.tenant_id=p.tenant_id AND o.cohort_id=p.cohort_id
           WHERE g.tenant_id=$1 AND g.id=$2`,
              [A.tenant, gift.group_id],
            )
          ).rows,
        ).toEqual([
          {
            status,
            ended: !uncertain,
            occurrence: uncertain ? "scheduled" : "not_started",
            unknown_out: uncertain,
          },
        ]);
        await makeDue(op);
        await expect(claim(op)).resolves.toMatchObject({
          outcome: uncertain ? "claimed" : "not_due",
        });

        for (const replay of disconnectedReplays) {
          await disconnect();
          await expect(checkout()).resolves.toMatchObject(
            replay === "binding_unavailable"
              ? { code: "55000", message: replay }
              : {
                  ok: true,
                  rows: [{ gift: { status: replay, op_id: op } }],
                },
          );
        }
      }),
  );

  async function activeGift(renewalDay = false) {
    const calendar = await db.query<{ anchor: string }>(
      `SELECT make_date(extract(year FROM today)::int - 1,1,
         CASE WHEN $1 THEN extract(day FROM today)::int
              WHEN extract(day FROM today)=1 THEN 2 ELSE 1 END)::text AS anchor
       FROM (SELECT (now() AT TIME ZONE 'UTC')::date AS today) d`,
      [renewalDay],
    );

    const [day] = calendar.rows;

    if (!day) {
      throw new Error("Missing renewal anchor");
    }

    const gift = await fixture(day.anchor);
    const { A, group, op, success } = gift;
    const owner = await person(db, A, { link: true, donor: true });
    const assignment = await donorAssignment(db, A.tenant, owner.user);
    await claim(op);
    await report(op, 1, success);
    await db.query(
      `UPDATE public.recurring_groups SET commitment_status='active',party_id=$3,donor_id=$4
         WHERE tenant_id=$1 AND id=$2`,
      [A.tenant, group, owner.party, owner.donor],
    );
    const donor = { user: owner.user, tenant: A.tenant, assignment };

    return { ...gift, donor };
  }

  async function closureCommand(tenant: string) {
    const operator = randomUUID();
    await db.query("INSERT INTO auth.users (id) VALUES ($1)", [operator]);
    await db.query("DELETE FROM authz.memberships WHERE user_id=$1", [
      operator,
    ]);
    await db.query(
      "INSERT INTO authz.platform_operators(user_id,added_by,reason) VALUES ($1,'closure','Monthly gift closure test')",
      [operator],
    );
    const session = await createProviderSession(db, operator);
    await db.query(
      "SELECT set_config('request.jwt.claims',$1,true),set_config('app.current_tenant_id','',true)",
      [
        JSON.stringify({
          sub: operator,
          role: "authenticated",
          aal: "aal2",
          session_id: session,
        }),
      ],
    );

    const setStatus = async (status: string) => {
      await role(db, "authenticated");

      const result = await attempt(
        db,
        "SELECT public.set_tenant_status($1,$2,'monthly gift closure')",
        [tenant, status],
      );

      await role(db, null);

      return result;
    };

    const blocked = {
      code: "40001",
      message: "tenant_has_active_obligations",
    };

    return { setStatus, blocked };
  }

  async function disconnectAccount(side: Side) {
    const event = await storeEvent(db, side, {
      type: "v2.core.account.closed",
      payload: ({ id, type, livemode }) => ({
        id,
        type,
        livemode,
        object: "v2.core.event",
        created: new Date().toISOString(),
        related_object: { id: side.account, type: "v2.core.account" },
      }),
    });

    const lease = await claimEvent(db, event.id);
    await role(db, "service_role");

    const result = await db.query(
      "SELECT public.apply_account_event($1,$2,NULL) AS result",
      [event.id, readInteger(lease.attempt)],
    );

    await role(db, null);
    expect(readColumn(result.rows[0], "result")).toMatchObject({
      status: "disconnected",
    });
  }

  async function requestStop(actor: string, disconnected = false) {
    const { A, group, cohort, donor, queue } = await activeGift();
    const caller = actor === "donor" ? donor : await staff(db, A, "finance");

    await db.query(
      `INSERT INTO public.recurring_occurrences
         (tenant_id,cohort_id,leg_id,epoch_id,term_rev,occ_num,scheduled_date,expected_cents,status)
       SELECT l.tenant_id,l.cohort_id,l.id,e.id,1,v.n,current_date+v.n,5000,v.status
         FROM public.recurring_execution_legs l
         JOIN public.recurring_schedule_epochs e ON e.tenant_id=l.tenant_id AND e.cohort_id=l.cohort_id
         CROSS JOIN (VALUES (1,'paid'),(2,'scheduled')) v(n,status)
        WHERE l.tenant_id=$1 AND l.cohort_id=$2`,
      [A.tenant, cohort],
    );

    if (disconnected) {
      await disconnectAccount(A);
    }

    const key = randomUUID();

    const replay = () =>
      asCaller(
        db,
        caller,
        actor === "donor"
          ? "SELECT public.cancel_recurring($1,$2,1,$3) AS result"
          : "SELECT public.cancel_recurring_staff($1,$2,'Requested by phone',1,$3) AS result",
        [A.tenant, group, key],
      );

    const response = await replay();

    expect(response, response.message).toMatchObject({
      ok: true,
      rows: [{ result: { status: "stop_pending", revision: 2 } }],
    });
    const stop = readText(readColumn(response.rows[0], "result", "op_id"));

    async function state() {
      const result = await db.query(
        `SELECT g.commitment_status, g.commitment_revision, g.ended_reason, g.ended_at::text,
                g.cancel_kind, g.cancel_user_id, g.cancel_reason, l.p_status,
                ARRAY(SELECT o.status FROM public.recurring_occurrences o
                       WHERE o.tenant_id=l.tenant_id AND o.leg_id=l.id ORDER BY o.occ_num) AS occurrences
           FROM public.recurring_groups g
           JOIN public.recurring_cohorts c ON c.tenant_id=g.tenant_id AND c.group_id=g.id
           JOIN public.recurring_execution_legs l ON l.tenant_id=c.tenant_id AND l.cohort_id=c.id
          WHERE g.tenant_id=$1 AND g.id=$2`,
        [A.tenant, group],
      );

      return readRows(result.rows)[0];
    }

    async function webhook(
      status: string,
      created: number,
      {
        deleted = status === "canceled",
        side = A,
        subscription = "sub_A",
      } = {},
    ) {
      const event = await storeEvent(db, side, {
        type: deleted
          ? "customer.subscription.deleted"
          : "customer.subscription.updated",
        created,
        rawText: (payload) => {
          const { webhooks } = createStripeClient("sk_test_dummy");
          const secret = randomUUID();
          const header = webhooks.generateTestHeaderString({ payload, secret });
          webhooks.constructEvent(payload, header, secret);

          return payload;
        },
        payload: (base) => ({
          ...base,
          data: {
            object: { id: subscription, object: "subscription", status },
          },
        }),
      });

      const claimed = await claimEvent(db, event.id);

      const args = subscriptionApplyArgs(
        event.id,
        readInteger(claimed.attempt),
      );

      await role(db, "service_role");

      const result = await db.query(
        "SELECT public.apply_subscription_state($1,$2) AS result",
        [args.p_event, args.p_attempt],
      );

      await role(db, null);

      return readColumn(result.rows[0], "result");
    }

    return { A, cohort, queue, stop, caller, replay, state, webhook };
  }

  it.each(["donor", "staff"])(
    "retires an unsent disconnected %s stop only at closure after a verified cancellation",
    (actor) =>
      inTx(db, async () => {
        const { A, stop, replay, webhook } = await requestStop(
          actor,
          actor === "donor",
        );

        if (actor === "staff") {
          await disconnectAccount(A);
        }

        await expect(claim(stop)).resolves.toMatchObject({
          outcome: "not_due",
        });
        const now = Math.floor(Date.now() / 1000);
        await expect(webhook("unpaid", now)).resolves.toMatchObject({
          outcome: "applied",
          status: "stop_pending",
        });
        await expect(
          webhook("canceled", now + 1, { deleted: actor === "donor" }),
        ).resolves.toMatchObject({
          outcome: "applied",
          status: "cancelled",
          p_status: "canceled",
        });
        const repeated = await replay();
        expect(repeated, repeated.message).toMatchObject({
          ok: true,
          rows: [
            {
              result:
                actor === "donor"
                  ? { outcome: "parked", status: "cancelled", op_id: stop }
                  : { outcome: "already_ended", status: "cancelled" },
            },
          ],
        });

        const snapshot = async () => {
          const result = await db.query(
            "SELECT status, park_reason, attempts, sent_at, res_payload, unknown_out FROM public.recurring_provider_ops WHERE id=$1",
            [stop],
          );

          return readRows(result.rows);
        };

        const unsent = {
          attempts: 0,
          sent_at: null,
          res_payload: null,
          unknown_out: false,
        };

        await expect(snapshot()).resolves.toEqual([
          { ...unsent, status: "parked", park_reason: "binding_disconnected" },
        ]);
        const { setStatus } = await closureCommand(A.tenant);
        await expect(setStatus("suspended")).resolves.toMatchObject({
          ok: true,
        });
        const closed = await setStatus("closed");
        expect(closed, closed.message).toMatchObject({ ok: true });
        await expect(snapshot()).resolves.toEqual([
          { ...unsent, status: "abandoned", park_reason: null },
        ]);
      }),
  );

  it.each([
    ["canceled", "unpaid"],
    ["unpaid", "canceled"],
  ] as const)(
    "keeps a same-second %s then %s stop conflict parked until a later cancellation",
    (first, second) =>
      inTx(db, async () => {
        const { A, stop, state, webhook } = await requestStop("donor", true);
        const at = Math.floor(Date.now() / 1000);

        await expect(webhook(first, at)).resolves.toMatchObject({
          outcome: "applied",
          p_status: first,
        });
        await expect(webhook(second, at)).resolves.toMatchObject({
          outcome: "reconciliation",
          p_status: first,
        });
        await expect(state()).resolves.toMatchObject({
          commitment_status:
            first === "canceled" ? "cancelled" : "stop_pending",
          p_status: first,
        });

        const { setStatus, blocked } = await closureCommand(A.tenant);
        await expect(setStatus("suspended")).resolves.toMatchObject({
          ok: true,
        });
        await expect(setStatus("closed")).resolves.toMatchObject(blocked);
        await expect(
          db.query(
            "SELECT status, attempts FROM public.recurring_provider_ops WHERE id=$1",
            [stop],
          ),
        ).resolves.toMatchObject({ rows: [{ status: "parked", attempts: 0 }] });

        await webhook("canceled", at);
        await expect(setStatus("closed")).resolves.toMatchObject(blocked);
        await expect(webhook("canceled", at + 1)).resolves.toMatchObject({
          outcome: "applied",
          status: "cancelled",
        });
        await expect(setStatus("closed")).resolves.toMatchObject({ ok: true });
      }),
  );

  it("accepts a terminal report over same-second live snapshots and stale deliveries", () =>
    inTx(db, async () => {
      const { A, webhook } = await requestStop("donor", true);
      const at = Math.floor(Date.now() / 1000);

      await expect(webhook("active", at)).resolves.toMatchObject({
        outcome: "applied",
      });
      await expect(webhook("past_due", at)).resolves.toMatchObject({
        outcome: "reconciliation",
        p_status: "active",
      });
      await expect(webhook("canceled", at)).resolves.toMatchObject({
        outcome: "applied",
        p_status: "canceled",
      });
      await expect(webhook("active", at)).resolves.toMatchObject({
        outcome: "stale",
      });
      await expect(webhook("unpaid", at - 1)).resolves.toMatchObject({
        outcome: "stale",
      });

      const { setStatus } = await closureCommand(A.tenant);
      await expect(setStatus("suspended")).resolves.toMatchObject({ ok: true });
      await expect(setStatus("closed")).resolves.toMatchObject({ ok: true });
    }));

  it("ignores same-second conflicts for another subscription, account or tenant", () =>
    inTx(db, async () => {
      const { A, cohort, webhook } = await requestStop("donor", true);
      const at = Math.floor(Date.now() / 1000);
      await expect(webhook("canceled", at)).resolves.toMatchObject({
        status: "cancelled",
      });

      const other = await secondEntityBinding(db, A);
      await db.query(
        `INSERT INTO public.recurring_execution_legs
           (tenant_id, cohort_id, leg_index, binding_epoch, provider_account_id, livemode, is_current, sub_id)
         VALUES ($1,$2,2,1,$3,false,false,'sub_other'), ($1,$2,3,1,$4,false,false,'sub_A')`,
        [A.tenant, cohort, A.account, other.account],
      );

      for (const scope of [
        { subscription: "sub_other" },
        { side: { ...A, ...other, entity: A.otherEntity } },
      ]) {
        await webhook("canceled", at, scope);
        await expect(webhook("unpaid", at, scope)).resolves.toMatchObject({
          outcome: "reconciliation",
          p_status: "canceled",
        });
      }

      await db.query("SELECT set_config('app.current_tenant_id', '', true)");
      const foreign = await requestStop("donor", true);
      await foreign.webhook("canceled", at);
      await expect(foreign.webhook("unpaid", at)).resolves.toMatchObject({
        outcome: "reconciliation",
        p_status: "canceled",
      });
      const { setStatus } = await closureCommand(A.tenant);
      await expect(setStatus("suspended")).resolves.toMatchObject({ ok: true });
      await expect(setStatus("closed")).resolves.toMatchObject({ ok: true });
    }));

  it("resolves an already confirmed, parked stop after upgrading the tenant-close guard", () =>
    inTx(db, async () => {
      await db.query(
        migrationBody(
          "supabase/migrations/rollback_20270311100000_al3339_ism30_confirmed_stop.sql",
        ),
      );
      const { A, webhook } = await requestStop("donor", true);
      await expect(
        webhook("canceled", Math.floor(Date.now() / 1000)),
      ).resolves.toMatchObject({ status: "cancelled" });
      const { setStatus, blocked } = await closureCommand(A.tenant);
      await expect(setStatus("suspended")).resolves.toMatchObject({ ok: true });
      await expect(setStatus("closed")).resolves.toMatchObject(blocked);
      await db.query(
        migrationBody(
          "supabase/migrations/20270311100000_al3339_ism30_confirmed_stop.sql",
        ),
      );
      await expect(setStatus("closed")).resolves.toMatchObject({ ok: true });
    }));

  it("keeps a disconnected stop blocking after renewal clears its send window and attempt count", () =>
    inTx(db, async () => {
      const { A, stop, replay, webhook } = await requestStop("donor");
      const first = requireClaim(await claim(stop));
      await expect(
        report(stop, first.attempt, {
          result: "refused",
          errorCode: "rejected",
        }),
      ).resolves.toMatchObject({ status: "refused" });
      await db.query(
        "UPDATE public.recurring_provider_ops SET send_deadline=now()-interval '1 second' WHERE id=$1",
        [stop],
      );
      await expect(replay()).resolves.toMatchObject({
        ok: true,
        rows: [{ result: { outcome: "queued", op_id: stop } }],
      });
      await disconnectAccount(A);
      await expect(
        webhook("canceled", Math.floor(Date.now() / 1000)),
      ).resolves.toMatchObject({ status: "cancelled" });
      expect(
        (
          await db.query(
            "SELECT status, attempts, sent_at, send_deadline, res_payload FROM public.recurring_provider_ops WHERE id=$1",
            [stop],
          )
        ).rows,
      ).toEqual([
        {
          status: "parked",
          attempts: 0,
          sent_at: null,
          send_deadline: null,
          res_payload: { prior_attempts: 1 },
        },
      ]);
      const { setStatus, blocked } = await closureCommand(A.tenant);
      await expect(setStatus("suspended")).resolves.toMatchObject({ ok: true });
      await expect(setStatus("closed")).resolves.toMatchObject(blocked);
    }));

  it("keeps unpaid, uncertain, mismatched and unrelated work blocking at closure", () =>
    inTx(db, async () => {
      const { A, stop, queue, webhook } = await requestStop("donor", true);
      const now = Math.floor(Date.now() / 1000);
      await webhook("unpaid", now);
      const { setStatus, blocked } = await closureCommand(A.tenant);
      await expect(setStatus("suspended")).resolves.toMatchObject({ ok: true });
      await expect(setStatus("closed")).resolves.toMatchObject(blocked);
      await expect(webhook("canceled", now + 1)).resolves.toMatchObject({
        status: "cancelled",
      });

      for (const mutation of [
        "recurring_provider_ops SET unknown_out=true",
        "recurring_provider_ops SET lease_at=now()",
        "recurring_provider_ops SET attempts=1",
        "recurring_provider_ops SET sent_at=now()",
        "recurring_provider_ops SET park_reason='outcome_unknown'",
        `recurring_provider_ops SET req_params=req_params || '{"sub_id":"sub_other"}'::jsonb`,
        "recurring_execution_legs SET is_current=false",
        "recurring_execution_legs SET last_event_at=NULL",
        "recurring_cohorts SET ctrl_state='managed'",
        "stripe_connect_events SET processing_outcome='{}'",
        `stripe_connect_events SET raw_payload=jsonb_set(raw_payload,'{data,object,id}','"sub_other"')`,
        `stripe_connect_events SET raw_payload=jsonb_set(raw_payload,'{account}','"acct_other"')`,
        "stripe_connect_events SET raw_payload=jsonb_set(raw_payload,'{livemode}','true')",
      ]) {
        await db.query("SAVEPOINT mismatch");
        const targetStop = mutation.startsWith("recurring_provider_ops");
        const key = targetStop ? "id" : "tenant_id";

        const changed = await db.query(
          `UPDATE public.${mutation} WHERE ${key}=$1`,
          [targetStop ? stop : A.tenant],
        );

        expect(changed.rowCount, mutation).toBeGreaterThan(0);
        await expect(setStatus("closed"), mutation).resolves.toMatchObject(
          blocked,
        );
        await db.query("ROLLBACK TO SAVEPOINT mismatch");
      }

      await queue(3, "set_payment_method", { pm_id: "pm_A" });
      await expect(setStatus("closed")).resolves.toMatchObject(blocked);
      expect(
        (
          await db.query(
            "SELECT status FROM public.recurring_provider_ops WHERE id=$1",
            [stop],
          )
        ).rows,
      ).toEqual([{ status: "parked" }]);
    }));

  const cancelled = {
    result: "succeeded",
    providerObjectId: "sub_A",
    status: "canceled",
  } as const;

  it.each(["donor", "staff"])(
    "ends a %s stop on the verified reply once, even with late subscription events",
    (actor) =>
      inTx(db, async () => {
        const { stop, caller, state, webhook } = await requestStop(actor);
        const stopClaim = requireClaim(await claim(stop));
        const before = Math.floor(Date.now() / 1000) - 60;
        await expect(
          report(stop, stopClaim.attempt, cancelled),
        ).resolves.toMatchObject({
          status: "linked",
        });
        const ended = await state();
        const endedAt: unknown = expect.any(String);
        expect(ended).toEqual({
          commitment_status: "cancelled",
          commitment_revision: 3,
          ended_reason: `${actor}_cancelled`,
          ended_at: endedAt,
          cancel_kind: actor,
          cancel_user_id: caller.user,
          cancel_reason: actor === "staff" ? "Requested by phone" : null,
          p_status: "canceled",
          occurrences: ["paid", "cancelled"],
        });
        await expect(
          report(stop, stopClaim.attempt, cancelled),
        ).resolves.toMatchObject({
          outcome: "already_linked",
        });
        await expect(webhook("unpaid", before)).resolves.toMatchObject({
          outcome: "stale",
        });
        await expect(webhook("canceled", before + 120)).resolves.toMatchObject({
          status: "cancelled",
        });
        await expect(webhook("active", before + 30)).resolves.toMatchObject({
          outcome: "stale",
        });
        await expect(state()).resolves.toEqual(ended);
      }),
  );

  it("keeps the first confirmed end when the webhook beats the stop reply", () =>
    inTx(db, async () => {
      const { stop, state, webhook } = await requestStop("staff");
      const stopClaim = requireClaim(await claim(stop));
      await webhook("canceled", Math.floor(Date.now() / 1000));
      const ended = await state();
      expect(ended).toMatchObject({
        ended_reason: "staff_cancelled",
        commitment_revision: 3,
      });
      await expect(
        report(stop, stopClaim.attempt, cancelled),
      ).resolves.toMatchObject({
        status: "linked",
      });
      await expect(state()).resolves.toEqual(ended);
    }));

  it("keeps an unverified stop retryable until the provider confirms cancellation", () =>
    inTx(db, async () => {
      const { stop, state } = await requestStop("donor");
      const pending = await state();

      for (const status of [undefined, "unpaid"]) {
        const retryClaim = requireClaim(await claim(stop));
        await expect(
          report(stop, retryClaim.attempt, { ...cancelled, status }),
        ).resolves.toMatchObject({
          status: "retry_wait",
        });
        await expect(state()).resolves.toEqual(pending);
        await makeDue(stop);
      }

      const stopClaim = requireClaim(await claim(stop));
      await expect(
        report(stop, stopClaim.attempt, cancelled),
      ).resolves.toMatchObject({
        status: "linked",
      });
      await expect(state()).resolves.toMatchObject({
        commitment_status: "cancelled",
      });
    }));

  it("refuses staff rollback while a requested stop still needs confirmation", () =>
    inTx(db, async () => {
      await requestStop("staff");

      const down = migrationBody(
        "supabase/migrations/rollback_20270234010000_wp12_staff_msn.sql",
      );

      const repairForward: unknown = expect.stringMatching(/repair forward/i);
      await expect(db.query(down)).rejects.toMatchObject({
        code: "55000",
        message: repairForward,
      });
    }));

  it("rejects stale cancellation reports after an authorized resend and keeps a fresh bounded allowance", () =>
    inTx(db, async () => {
      const { A, group, donor } = await activeGift();
      const key = randomUUID();

      const cancel = async () => {
        const response = await asCaller(
          db,
          donor,
          "SELECT public.cancel_recurring($1,$2,1,$3) AS result",
          [A.tenant, group, key],
        );

        expect(response, response.message).toMatchObject({ ok: true });

        return readText(readColumn(response.rows[0], "result", "op_id"));
      };

      const stop = await cancel();
      await db.query(
        "UPDATE public.recurring_provider_ops SET max_attempts=2 WHERE id=$1",
        [stop],
      );
      const first = requireClaim(await claim(stop));
      const refused = { result: "refused", errorCode: "rejected" } as const;

      const success = cancelled;

      await expect(report(stop, first.attempt, refused)).resolves.toMatchObject(
        {
          status: "refused",
        },
      );
      await expect(cancel()).resolves.toBe(stop);
      const second = requireClaim(await claim(stop));
      await expect(report(stop, first.attempt, success)).resolves.toMatchObject(
        {
          outcome: "lease_lost",
        },
      );
      expect(second).toMatchObject({
        outcome: "claimed",
        idem_key: first.idem_key,
        request: first.request,
        send_deadline: first.send_deadline,
      });
      expect(second.attempt).toBeGreaterThan(first.attempt);
      await expect(cancel()).resolves.toBe(stop);
      await expect(claim(stop)).resolves.toMatchObject({ outcome: "not_due" });
      await expect(
        report(stop, second.attempt, {
          result: "unknown",
          errorCode: "stripe_timeout",
        }),
      ).resolves.toMatchObject({ status: "retry_wait" });
      await makeDue(stop);
      const third = requireClaim(await claim(stop));
      expect(third.send_deadline).toBe(first.send_deadline);
      await expect(report(stop, third.attempt, refused)).resolves.toMatchObject(
        {
          status: "parked",
        },
      );

      await expect(cancel()).resolves.toBe(stop);
      const fourth = requireClaim(await claim(stop));
      expect(fourth.attempt).toBeGreaterThan(third.attempt);
      await expect(
        report(stop, second.attempt, refused),
      ).resolves.toMatchObject({
        outcome: "lease_lost",
      });
      await expect(
        report(stop, fourth.attempt, refused),
      ).resolves.toMatchObject({
        status: "retry_wait",
      });
      await makeDue(stop);
      const last = requireClaim(await claim(stop));
      await expect(report(stop, last.attempt, success)).resolves.toMatchObject({
        status: "linked",
      });
      await expect(report(stop, first.attempt, success)).resolves.toMatchObject(
        {
          outcome: "lease_lost",
        },
      );

      const linked = {
        outcome: "already_linked",
        status: "linked",
        op_id: stop,
      };

      await expect(report(stop, last.attempt, success)).resolves.toEqual(
        linked,
      );
      await expect(claim(stop)).resolves.toEqual(linked);
    }));

  it.each<[boolean, string[]]>([
    [true, ["in_renewal"]],
    [false, []],
  ])(
    "sends the changed price before its effective renewal but only after the preceding invoice is fixed (renewal day %s)",
    (renewalDay, renewalInvoices) =>
      inTx(db, async () => {
        const { A, group, cohort, lines, donor } = await activeGift(renewalDay);
        const key = randomUUID();

        const change = async () => {
          const response = await asCaller(
            db,
            donor,
            "SELECT public.change_recurring_amount($1,$2,$3,4000,0,1,$4) AS proposal",
            [A.tenant, group, lines[0], key],
          );

          expect(response, response.message).toMatchObject({ ok: true });

          return readRow(readColumn(response.rows[0], "proposal"));
        };

        const proposal = await change();
        const update = readText(proposal.op_id);

        const invoice = (id: string, daysAgo: number) =>
          db.query(
            `INSERT INTO public.recurring_invoices
               (tenant_id,group_id,leg_id,provider_account_id,livemode,invoice_id,reason,period_start,period_end,due_cents,paid_cents,currency,invoice_status)
             SELECT tenant_id,$2,id,provider_account_id,false,$4,'subscription_cycle',
                    now()-make_interval(days=>$5),now()+interval '1 month'-make_interval(days=>$5),5000,0,'usd','draft'
               FROM public.recurring_execution_legs WHERE tenant_id=$1 AND cohort_id=$3`,
            [A.tenant, group, cohort, id, daysAgo],
          );

        await invoice("in_previous", 31);

        for (const invoiceId of renewalInvoices) {
          await expect(claim(update)).resolves.toMatchObject({
            outcome: "blocked",
          });
          await expect(claim(update)).resolves.toMatchObject({
            outcome: "not_due",
          });
          expect(
            (
              await db.query(
                "SELECT attempts, sent_at, send_deadline, lease_at FROM public.recurring_provider_ops WHERE id=$1",
                [update],
              )
            ).rows[0],
          ).toEqual({
            attempts: 0,
            sent_at: null,
            send_deadline: null,
            lease_at: null,
          });
          await expect(change()).resolves.toEqual(proposal);
          await invoice(invoiceId, 0);
          await makeDue(update);
        }

        const first = requireClaim(await claim(update));
        expect(first).toMatchObject({
          outcome: "claimed",
          attempt: 1,
          request: {
            effective_date: proposal.effective_date,
            items: [{ item_id: "si_0", amount_cents: 4000 }],
          },
        });
        await report(update, first.attempt, {
          result: "unknown",
          errorCode: "stripe_timeout",
        });
        await makeDue(update);
        await expect(claim(update)).resolves.toMatchObject({
          attempt: 2,
          idem_key: first.idem_key,
          request: first.request,
          send_deadline: first.send_deadline,
        });
      }),
  );

  it("holds a clamped 31st renewal across midnight using the term date and the exact leg's invoice", () =>
    inTx(db, async () => {
      const { A, group, cohort, op, success, lines, queue } =
        await fixture("2024-01-31");

      await claim(op);
      await report(op, 1, success);
      await db.query(
        `INSERT INTO public.recurring_line_terms
          (tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind)
         VALUES ($1,$2,$3,2,2,$4,false,4000,'2024-03-31','donor')`,
        [A.tenant, group, lines[0], A.fund],
      );

      const change = await queue(2, "update_item_amount", { term_rev: 2 });

      await db.query(
        "UPDATE public.recurring_provider_ops SET created_at='2024-02-29 00:01Z' WHERE id=$1",
        [change],
      );
      await expect(claim(change)).resolves.toMatchObject({
        outcome: "blocked",
      });
      await db.query(
        `INSERT INTO public.recurring_invoices
          (tenant_id,group_id,leg_id,provider_account_id,livemode,invoice_id,reason,period_start,period_end,due_cents,paid_cents,currency,invoice_status)
         SELECT tenant_id,$2,id,provider_account_id,false,'in_leap','subscription_cycle',
                '2024-02-29 12:00Z','2024-03-31 12:00Z',5000,0,'usd','draft'
           FROM public.recurring_execution_legs WHERE tenant_id=$1 AND cohort_id=$3`,
        [A.tenant, group, cohort],
      );
      await makeDue(change);
      await expect(claim(change)).resolves.toMatchObject({
        outcome: "claimed",
        attempt: 1,
      });
    }));

  it.each(["canceled", "incomplete_expired"])(
    "requires every linked subscription to be terminated before closure (%s)",
    (terminal) =>
      inTx(db, async () => {
        const { A, group, cohort, op, success } = await fixture();
        await claim(op);
        await report(op, 1, success);
        await db.query(
          "UPDATE public.recurring_groups SET commitment_status=$3 WHERE tenant_id=$1 AND id=$2",
          [
            A.tenant,
            group,
            terminal === "canceled" ? "cancelled" : "not_started",
          ],
        );

        const close = () =>
          attempt(db, "UPDATE public.tenants SET status='closed' WHERE id=$1", [
            A.tenant,
          ]);

        const providerState = (value: string | null) =>
          db.query(
            "UPDATE public.recurring_execution_legs SET p_status=$3,is_current=false WHERE tenant_id=$1 AND cohort_id=$2",
            [A.tenant, cohort, value],
          );

        for (const value of [
          null,
          "incomplete",
          "trialing",
          "active",
          "past_due",
          "unpaid",
          "paused",
        ]) {
          await providerState(value);
          await expect(close(), value ?? "unknown").resolves.toMatchObject({
            code: "40001",
            message: "tenant_has_active_obligations",
          });
        }

        await providerState(terminal);
        await expect(close()).resolves.toMatchObject({ ok: true });
      }),
  );

  it("allows closure when the provider definitively refused to create the subscription", () =>
    inTx(db, async () => {
      const { A, op } = await fixture();
      await claim(op);
      await report(op, 1, {
        result: "refused",
        errorCode: "stripe_card_error",
      });
      await expect(
        attempt(db, "UPDATE public.tenants SET status='closed' WHERE id=$1", [
          A.tenant,
        ]),
      ).resolves.toMatchObject({ ok: true });
    }));

  it.each(["void", "paid", "zero_due"])(
    "retires only settled, known retry suppression at tenant closure (%s)",
    (terminal) =>
      inTx(db, async () => {
        const { A, group, cohort, op, success, queue } = await fixture();
        await claim(op);
        await report(op, 1, success);
        await db.query(
          "UPDATE public.recurring_groups SET commitment_status='cancelled' WHERE tenant_id=$1 AND id=$2",
          [A.tenant, group],
        );
        await db.query(
          "UPDATE public.recurring_execution_legs SET p_status='canceled' WHERE tenant_id=$1 AND cohort_id=$2",
          [A.tenant, cohort],
        );
        await db.query(
          `INSERT INTO public.recurring_invoices
             (tenant_id,group_id,leg_id,provider_account_id,livemode,invoice_id,due_cents,paid_cents,currency,invoice_status)
           SELECT l.tenant_id,$2,l.id,l.provider_account_id,false,i.invoice_id,5000,0,'usd',i.status
           FROM public.recurring_execution_legs l
           CROSS JOIN (VALUES ('in_unpaid','payment_failed'),('in_other','void')) i(invoice_id,status)
           WHERE l.tenant_id=$1 AND l.cohort_id=$3`,
          [A.tenant, group, cohort],
        );

        const disable = await queue(2, "disable_invoice_auto_advance", {
          invoice_id: "in_unpaid",
        });

        await db.query(
          "UPDATE public.recurring_provider_ops SET max_attempts=1 WHERE id=$1",
          [disable],
        );
        const send = requireClaim(await claim(disable));
        await expect(
          report(disable, send.attempt, {
            result: "not_performed",
            errorCode: "not_sent",
          }),
        ).resolves.toMatchObject({ status: "dead_letter" });

        const { setStatus, blocked } = await closureCommand(A.tenant);
        await expect(setStatus("suspended")).resolves.toMatchObject({
          ok: true,
        });
        await expect(setStatus("closed")).resolves.toMatchObject(blocked);
        await db.query(
          `UPDATE public.recurring_invoices SET invoice_status=$2,
             paid_cents=CASE WHEN $2='paid' THEN due_cents ELSE 0 END,
             due_cents=CASE WHEN $2='zero_due' THEN 0 ELSE due_cents END
           WHERE tenant_id=$1 AND invoice_id='in_unpaid'`,
          [A.tenant, terminal],
        );
        await db.query(
          "UPDATE public.recurring_provider_ops SET unknown_out=true WHERE id=$1",
          [disable],
        );
        await expect(setStatus("closed")).resolves.toMatchObject(blocked);
        await db.query(
          "UPDATE public.recurring_provider_ops SET status='sending',lease_at=now()+interval '2 minutes',unknown_out=false WHERE id=$1",
          [disable],
        );
        await expect(setStatus("closed")).resolves.toMatchObject(blocked);
        await db.query(
          "UPDATE public.recurring_provider_ops SET status='dead_letter',lease_at=NULL WHERE id=$1",
          [disable],
        );
        const closed = await setStatus("closed");
        expect(closed, closed.message).toMatchObject({ ok: true });
        expect(
          (
            await db.query(
              "SELECT status, unknown_out FROM public.recurring_provider_ops WHERE id=$1",
              [disable],
            )
          ).rows,
        ).toEqual([{ status: "abandoned", unknown_out: false }]);
      }),
  );

  it("serializes two changes, retains the exact two bindings and cannot re-create a linked gift", () =>
    inTx(db, async () => {
      const { op, A, B, success, queue } = await fixture();
      const pm = await queue(2, "set_payment_method", { pm_id: "pm_A" });

      await enterAs(db, "service_role", B.tenant);
      await expect(
        attempt(db, "SELECT tenant_guard.claim_recurring_op($1,$2,120)", [
          B.tenant,
          op,
        ]),
      ).resolves.toMatchObject({ ok: false, code: "42501" });
      await enterAs(db, "service_role", A.tenant);
      await expect(claim(op)).resolves.toMatchObject({
        outcome: "claimed",
        attempt: 1,
        provider_account_id: A.account,
        request: { items: [{ amount_cents: 2000 }, { amount_cents: 3000 }] },
      });
      await expect(claim(op)).resolves.toMatchObject({ outcome: "not_due" });
      await expect(claim(pm)).resolves.toMatchObject({ outcome: "blocked" });
      await expect(report(op, 1, success)).resolves.toMatchObject({
        outcome: "linked",
        sub_id: "sub_A",
        latest_invoice_id: "in_A",
        pi_id: "pi_A",
      });
      await expect(report(op, 1, success)).resolves.toMatchObject({
        outcome: "already_linked",
      });
      await expect(claim(op)).resolves.toMatchObject({
        outcome: "already_linked",
      });
      expect(
        (
          await db.query(
            "SELECT item_id,active_cents::int FROM public.recurring_item_bindings WHERE tenant_id=$1 ORDER BY item_id",
            [A.tenant],
          )
        ).rows,
      ).toEqual([
        { item_id: "si_0", active_cents: 2000 },
        { item_id: "si_1", active_cents: 3000 },
      ]);
      await expect(claim(pm)).resolves.toMatchObject({ outcome: "not_due" });
      await db.query(
        "UPDATE public.recurring_provider_ops SET next_at=now() WHERE id=$1",
        [pm],
      );
      await expect(claim(pm)).resolves.toMatchObject({
        outcome: "claimed",
        request: { sub_id: "sub_A", pm_id: "pm_A" },
      });
    }));

  it("carries the frozen date to a delayed first send and distinguishes an unsent retry from an uncertain one", () =>
    inTx(db, async () => {
      const anchor_date = "2024-02-29";
      const { op } = await fixture(anchor_date);
      const first = requireClaim(await claim(op));
      expect(first.request).toMatchObject({ anchor_date, recovering: false });
      await report(op, 1, {
        result: "not_performed",
        errorCode: "lease_budget_spent",
      });
      await db.query(
        "UPDATE public.recurring_provider_ops SET next_at=now() WHERE id=$1",
        [op],
      );
      const unsent = requireClaim(await claim(op));
      expect(unsent.request).toEqual(first.request);
      await report(op, 2, { result: "unknown", errorCode: "stripe_timeout" });
      await db.query(
        "UPDATE public.recurring_provider_ops SET next_at=now() WHERE id=$1",
        [op],
      );
      const retry = requireClaim(await claim(op));
      expect(retry.request).toEqual({ ...first.request, recovering: true });
      expect(retry.idem_key).toBe(first.idem_key);
      expect(retry.send_deadline).toBe(first.send_deadline);
    }));

  it("retains the original key across a lost lease and parks an unresolved outcome outside the safe send window", () =>
    inTx(db, async () => {
      const { op, success } = await fixture();
      const first = requireClaim(await claim(op));

      await db.query(
        "UPDATE public.recurring_provider_ops SET lease_at=now()-interval '1 second' WHERE id=$1",
        [op],
      );
      await expect(report(op, 1, success)).resolves.toMatchObject({
        outcome: "lease_lost",
      });
      await expect(claim(op)).resolves.toMatchObject({
        attempt: 2,
        idem_key: first.idem_key,
        request: { ...first.request, recovering: true },
        send_deadline: first.send_deadline,
      });
      await expect(report(op, 1, success)).resolves.toMatchObject({
        outcome: "lease_lost",
      });
      await expect(
        report(op, 2, { result: "unknown", errorCode: "stripe_timeout" }),
      ).resolves.toMatchObject({ status: "retry_wait" });
      await db.query(
        "UPDATE public.recurring_provider_ops SET next_at=now(),send_deadline=now() WHERE id=$1",
        [op],
      );
      await expect(claim(op)).resolves.toMatchObject({ outcome: "parked" });
      expect(
        (
          await db.query(
            "SELECT status,park_reason,unknown_out FROM public.recurring_provider_ops WHERE id=$1",
            [op],
          )
        ).rows[0],
      ).toEqual({
        status: "parked",
        park_reason: "outcome_unknown",
        unknown_out: true,
      });
    }));

  it("changes the named item and lets retry suppression through while the change is leased", () =>
    inTx(db, async () => {
      const { A, group, cohort, lines, op, success, queue } = await fixture();

      await claim(op);
      await report(op, 1, success);
      await db.query(
        `INSERT INTO public.recurring_line_terms
        (tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind)
        VALUES ($1,$2,$3,2,2,$4,false,4000,current_date+28,'donor')`,
        [A.tenant, group, lines[0], A.fund],
      );
      await db.query(
        `INSERT INTO public.recurring_invoices (tenant_id,group_id,leg_id,provider_account_id,livemode,invoice_id,due_cents,paid_cents,currency,invoice_status)
         SELECT tenant_id,$2,id,provider_account_id,false,'in_B',5000,0,'usd','payment_failed'
         FROM public.recurring_execution_legs WHERE tenant_id=$1 AND cohort_id=$3`,
        [A.tenant, group, cohort],
      );

      const update = await queue(2, "update_item_amount", { term_rev: 2 });

      const disable = await queue(3, "disable_invoice_auto_advance", {
        invoice_id: "in_B",
      });

      await expect(claim(update)).resolves.toMatchObject({
        request: {
          items: [{ line_id: lines[0], item_id: "si_0", amount_cents: 4000 }],
        },
      });
      await expect(claim(disable)).resolves.toMatchObject({
        outcome: "claimed",
      });
      await expect(
        report(disable, 1, {
          result: "succeeded",
          providerObjectId: "in_B",
        }),
      ).resolves.toMatchObject({ status: "linked" });
      await expect(
        report(update, 1, {
          result: "succeeded",
          providerObjectId: "sub_A",
          items: [{ lineId: lines[0], itemId: "si_0", priceId: "price_2" }],
        }),
      ).resolves.toMatchObject({ status: "linked" });
      expect(
        (
          await db.query(
            "SELECT active_cents::int FROM public.recurring_item_bindings WHERE tenant_id=$1 ORDER BY item_id",
            [A.tenant],
          )
        ).rows,
      ).toEqual([{ active_cents: 4000 }, { active_cents: 3000 }]);
    }));

  it("parks only operations on the disconnected binding", () =>
    inTx(db, async () => {
      const { op, A, B, queue } = await fixture();

      await db.query(
        "UPDATE public.payment_account_bindings SET status='disconnected',disconnected_at=now() WHERE tenant_id=$1 AND id=$2",
        [B.tenant, B.binding],
      );
      await expect(claim(op)).resolves.toMatchObject({ outcome: "claimed" });
      await report(op, 1, {
        result: "not_performed",
        errorCode: "stripe_unreachable",
      });
      const stop = await queue(2, "cancel_subscription");
      await db.query(
        "UPDATE public.payment_account_bindings SET status='disconnected',disconnected_at=now() WHERE tenant_id=$1 AND id=$2",
        [A.tenant, A.binding],
      );
      expect(
        readColumn(
          (
            await db.query(
              "SELECT ctrl_state FROM public.recurring_cohorts WHERE tenant_id=$1",
              [A.tenant],
            )
          ).rows[0],
          "ctrl_state",
        ),
      ).toBe("control_lost");
      expect(
        readColumn(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.recurring_provider_ops WHERE tenant_id=$1 AND status='parked' AND park_reason='binding_disconnected'",
              [A.tenant],
            )
          ).rows[0],
          "n",
        ),
      ).toBe(2);
      await expect(claim(stop)).resolves.not.toHaveProperty(
        "outcome",
        "claimed",
      );
    }));

  it("lists the exact connected invoice and permits cancellation of a suspended tenant's subscription", () =>
    inTx(db, async () => {
      const { A, op, success, queue } = await fixture();

      const event = await storeEvent(db, A, {
        type: "invoice.payment_failed",
        pi: "in_A",
      });

      const paid = await storeEvent(db, A, {
        type: "invoice.paid",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              id: "in_B",
              object: "invoice",
              parent: { subscription_details: { subscription: "sub_A" } },
            },
          },
        }),
      });

      await parkOtherWork([A.tenant]);
      await role(db, "service_role");

      const due = (
        await db.query(
          "SELECT * FROM public.recurring_due_work(100) WHERE tenant_id=$1",
          [A.tenant],
        )
      ).rows;

      const failedDetail: unknown = expect.objectContaining({
        event_type: "invoice.payment_failed",
        invoice_id: "in_A",
        provider_account_id: A.account,
        has_subscription: false,
      });

      const paidDetail: unknown = expect.objectContaining({
        event_type: "invoice.paid",
        invoice_id: "in_B",
        provider_account_id: A.account,
        has_subscription: true,
      });

      expect(due).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "recurring_op", id: op }),
          expect.objectContaining({
            kind: "invoice_event",
            id: event.id,
            detail: failedDetail,
          }),
          expect.objectContaining({
            kind: "invoice_event",
            id: paid.id,
            detail: paidDetail,
          }),
        ]),
      );
      await claim(op);
      await report(op, 1, success);
      const stop = await queue(2, "cancel_subscription");

      await db.query(
        "UPDATE public.tenants SET status='suspended' WHERE id=$1",
        [A.tenant],
      );
      await expect(claim(stop)).resolves.toMatchObject({
        outcome: "claimed",
        request: { sub_id: "sub_A" },
      });
    }));

  it("keeps the monthly event types out of the payment event slice, so a one-time gift is not starved", () =>
    inTx(db, async () => {
      const { A } = await fixture();
      const monthly = await storeEvent(db, A, { type: "invoice.paid" });

      const gift = await storeEvent(db, A, {
        type: "payment_intent.succeeded",
      });

      const other = await storeEvent(db, A, { type: "invoice.updated" });

      for (const [day, event] of [monthly, gift, other].entries()) {
        await db.query(
          "UPDATE public.stripe_connect_events SET received_at=timestamptz '2000-01-01'+make_interval(days=>$2) WHERE id=$1",
          [event.id, day],
        );
      }

      await parkOtherWork([A.tenant]);

      async function payments(limit: number) {
        await role(db, "service_role");

        const rows = (
          await db.query(
            "SELECT id FROM public.money_due_work($1) WHERE kind='payment_event'",
            [limit],
          )
        ).rows.map(readRowId);

        await role(db, null);

        return rows;
      }

      await expect(payments(1)).resolves.toEqual([gift.id]);
      await expect(payments(2)).resolves.toEqual([gift.id, other.id]);
      await role(db, "service_role");
      expect(
        (
          await db.query(
            "SELECT id FROM public.recurring_due_work(1000) WHERE tenant_id=$1 AND kind='invoice_event'",
            [A.tenant],
          )
        ).rows.map(readRowId),
      ).toEqual([monthly.id]);
      await role(db, null);
    }));

  it("moves an operation that cannot be claimed out of the head of the due queue", () =>
    inTx(db, async () => {
      const first = await fixture();
      const second = await fixture();

      await db.query(
        "UPDATE public.recurring_provider_ops SET status='parked',park_reason='outcome_unknown',parked_at=now(),unknown_out=true WHERE id=$1",
        [first.op],
      );

      const stuck = [
        await first.queue(2, "set_payment_method", { pm_id: "pm_A" }),
        await first.queue(3, "cancel_subscription"),
      ];

      for (const [day, id] of [...stuck, second.op].entries()) {
        await db.query(
          "UPDATE public.recurring_provider_ops SET next_at=timestamptz '2000-01-01'+make_interval(days=>$2) WHERE id=$1",
          [id, day],
        );
      }

      await parkOtherWork([first.A.tenant, second.A.tenant]);

      async function due() {
        await role(db, "service_role");

        const rows = (
          await db.query(
            "SELECT id FROM public.recurring_due_work(2) WHERE kind='recurring_op'",
          )
        ).rows.map(readRowId);

        await role(db, null);

        return rows;
      }

      await expect(due()).resolves.toEqual(stuck);

      for (const id of stuck) {
        await expect(claim(id)).resolves.toMatchObject({ outcome: "blocked" });
      }

      await expect(due()).resolves.toContain(second.op);
      await enterAs(db, "service_role", second.A.tenant);
      await expect(claim(second.op)).resolves.toMatchObject({
        outcome: "claimed",
      });
      await enterAs(db, "service_role", first.A.tenant);
      await role(db, null);

      await db.query(
        "UPDATE public.tenants SET status='suspended' WHERE id=$1",
        [first.A.tenant],
      );

      const later = await first.queue(4, "update_item_amount", {
        term_rev: 1,
      });

      await expect(claim(later)).resolves.toMatchObject({
        outcome: "inactive",
      });
      await expect(claim(later)).resolves.toMatchObject({ outcome: "not_due" });
    }));

  it("lets a donor's cancellation past an earlier parked or uncertain change, but not past one being sent", () =>
    inTx(db, async () => {
      const { op, success, queue } = await fixture();

      await claim(op);
      await report(op, 1, success);
      const change = await queue(2, "set_payment_method", { pm_id: "pm_A" });
      const stop = await queue(3, "cancel_subscription");

      await db.query(
        "UPDATE public.recurring_provider_ops SET status='sending',attempts=1,lease_at=now()+interval '1 minute' WHERE id=$1",
        [change],
      );
      await expect(claim(stop)).resolves.toMatchObject({ outcome: "blocked" });

      for (const state of [
        "status='parked',park_reason='outcome_unknown',parked_at=now(),unknown_out=true",
        "status='retry_wait',park_reason=NULL,parked_at=NULL,unknown_out=true",
      ]) {
        await db.query(
          `UPDATE public.recurring_provider_ops SET ${state},lease_at=NULL WHERE id=$1`,
          [change],
        );
        await db.query(
          "UPDATE public.recurring_provider_ops SET next_at=now() WHERE id=$1",
          [stop],
        );
        await expect(claim(stop)).resolves.toMatchObject({
          outcome: "claimed",
          request: { sub_id: "sub_A" },
        });
        await db.query(
          "UPDATE public.recurring_provider_ops SET status='queued',attempts=0,lease_at=NULL,sent_at=NULL,send_deadline=NULL WHERE id=$1",
          [stop],
        );
      }
    }));

  it("lets a cancellation past an unsent change that waits behind a parked one, and drops that change", () =>
    inTx(db, async () => {
      const { op, success, queue } = await fixture();

      await claim(op);
      await report(op, 1, success);
      const parked = await queue(2, "set_payment_method", { pm_id: "pm_A" });
      const waiting = await queue(3, "update_item_amount", { term_rev: 2 });
      const stop = await queue(4, "cancel_subscription");

      await db.query(
        "UPDATE public.recurring_provider_ops SET status='parked',park_reason='outcome_unknown',parked_at=now(),unknown_out=true,attempts=1,sent_at=now() WHERE id=$1",
        [parked],
      );

      await expect(claim(waiting)).resolves.toMatchObject({
        outcome: "blocked",
      });
      await expect(claim(stop)).resolves.toMatchObject({
        outcome: "claimed",
        request: { sub_id: "sub_A" },
      });
      expect(
        (
          await db.query(
            "SELECT id, status FROM public.recurring_provider_ops WHERE id = ANY($1::uuid[]) ORDER BY cohort_seq",
            [[parked, waiting]],
          )
        ).rows,
      ).toEqual([
        { id: parked, status: "parked" },
        { id: waiting, status: "abandoned" },
      ]);
    }));

  it("retries a lost card update only with the same terms and key inside the original deadline", () =>
    inTx(db, async () => {
      const { op, success, queue } = await fixture();
      await claim(op);
      await report(op, 1, success);

      const id = await queue(2, "set_payment_method", {
        pm_id: "pm_A",
        setup_intent_id: "seti_A",
      });

      const first = requireClaim(await claim(id));
      expect(first).toMatchObject({
        outcome: "claimed",
        attempt: 1,
        request: {
          sub_id: "sub_A",
          customer_id: "cus_A",
          pm_id: "pm_A",
          setup_intent_id: "seti_A",
        },
      });
      await expect(
        report(id, 1, {
          result: "unknown",
          errorCode: "stripe_unconfirmed",
        }),
      ).resolves.toMatchObject({
        status: "retry_wait",
      });
      await db.query(
        "UPDATE public.recurring_provider_ops SET next_at=now() WHERE id=$1",
        [id],
      );
      const second = requireClaim(await claim(id));
      expect(second).toMatchObject({
        outcome: "claimed",
        attempt: 2,
        provider_account_id: first.provider_account_id,
        idem_key: first.idem_key,
        send_deadline: first.send_deadline,
      });
      expect(second.request).toEqual(first.request);
      await report(id, 2, {
        result: "not_performed",
        errorCode: "lease_budget_spent",
      });
      await db.query(
        "UPDATE public.recurring_provider_ops SET next_at=now(), send_deadline=now() WHERE id=$1",
        [id],
      );
      await expect(claim(id)).resolves.toMatchObject({ outcome: "parked" });

      const row = await db.query(
        "SELECT attempts, unknown_out, park_reason FROM public.recurring_provider_ops WHERE id=$1",
        [id],
      );

      expect(row.rows).toEqual([
        { attempts: 2, unknown_out: true, park_reason: "outcome_unknown" },
      ]);
    }));

  it("sends a card change with the gift's own customer and the stored setup, and a refused one never blocks the next operation", () =>
    inTx(db, async () => {
      const { op, success, queue } = await fixture();

      await claim(op);
      await report(op, 1, success);

      const card = await queue(2, "set_payment_method", {
        pm_id: "pm_A",
        setup_intent_id: "seti_A",
        customer_id: "cus_Caller",
      });

      const stop = await queue(3, "cancel_subscription");

      await expect(claim(card)).resolves.toMatchObject({
        outcome: "claimed",
        request: {
          sub_id: "sub_A",
          customer_id: "cus_A",
          setup_intent_id: "seti_A",
          pm_id: "pm_A",
        },
      });
      await expect(
        report(card, 1, {
          result: "refused",
          errorCode: "setup_unverified",
        }),
      ).resolves.toMatchObject({ status: "refused" });
      await expect(claim(stop)).resolves.toMatchObject({ outcome: "claimed" });
    }));
});
