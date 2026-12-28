import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  existingDonor,
  giftIntake,
  outcomeOf,
  recordReference,
  requiredFixture,
  seedTwoTenants,
  staff,
  uniqueEmail,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";
import {
  dayFrom,
  giftDay,
  monthAfter,
  rowsOf,
  skippableGift,
} from "./al813-skip-harness";
import {
  deliverer,
  paidWith,
  providerEvent,
  renewalOf,
  runStatement,
  serviceClient,
  serviceRolePool,
  stripeId,
} from "./payment-events-harness";
import type { ProviderEvent, Renewal } from "./payment-events-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const PAID_AT = 1_790_000_000;

const END_STATE = {
  gifts:
    "SELECT status, amount::integer, refund_amount::integer, gift_date::text FROM public.donations WHERE tenant_id = $1",
  staged:
    "SELECT amount::integer, status, receipt_status FROM public.staged_gifts WHERE tenant_id = $1",
  posted:
    "SELECT amount::integer, receipt_eligibility FROM public.posted_gifts WHERE tenant_id = $1",
  entries:
    "SELECT entry_kind, amount_delta_cents::integer AS cents FROM public.posted_gift_entries WHERE tenant_id = $1",
  refunds:
    "SELECT state, amount::integer FROM private.gift_refunds WHERE tenant_id = $1",
  disputes:
    "SELECT status, amount_cents::integer AS cents, reserved_cents::integer AS reserved FROM public.gift_disputes WHERE tenant_id = $1",
  commitments:
    "SELECT commitment_status, ended_reason FROM public.recurring_groups WHERE tenant_id = $1",
  occurrences:
    "SELECT scheduled_date::text AS day, status FROM public.recurring_occurrences WHERE tenant_id = $1",
  invoices:
    "SELECT invoice_status, paid_cents::integer AS paid, donation_id IS NOT NULL AS has_gift FROM public.recurring_invoices WHERE tenant_id = $1",
  effects:
    "SELECT effect_kind, amount_cents::integer AS cents FROM public.recurring_invoice_effects WHERE tenant_id = $1",
  receipts:
    "SELECT facts_version, fact_reason, total_amount_cents::integer AS cents FROM public.gift_receipt_facts WHERE tenant_id = $1",
  files:
    "SELECT status, pending_reason FROM public.gift_receipt_files WHERE tenant_id = $1",
  donors:
    "SELECT designated_cents::integer AS cents, gift_count::integer AS gifts, ready FROM private.donor_giving WHERE tenant_id = $1",
  months:
    "SELECT month_start::text AS month, sum(designated_cents)::integer AS cents, sum(gift_count)::integer AS gifts FROM private.giving_month WHERE tenant_id = $1 GROUP BY 1",
  followUps:
    "SELECT issue_type, urgency, status, summary FROM public.mission_control_attention_items WHERE tenant_id = $1",
  requests:
    "SELECT request_kind, status FROM public.recurring_provider_ops WHERE tenant_id = $1",
  events:
    "SELECT event_type, processing_status FROM public.stripe_connect_events WHERE tenant_id = $1",
  leases:
    "SELECT sync_lease_event_id IS NOT NULL AS held FROM public.payment_provider_accounts WHERE tenant_id = $1",
};

type Scenario = {
  side: Side;
  events: ProviderEvent[];
  renewals: Renewal[];
};

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const arranged = <T>(items: T[], order: number[]) =>
  order.map((index) => requiredFixture(items[index]));

describe.skipIf(!ADMIN_URL)(
  "AL-2671: the payment events of one gift end in one state, whatever order they arrive in (real stack, committed)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const pools = [serviceRolePool(ADMIN_URL), serviceRolePool(ADMIN_URL)];
    const [pool] = pools;
    const service = requiredFixture(pool);

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in a payment event test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await Promise.all(pools.map((open) => open.end()));
      await endClean(db);
    });

    async function committed<T>(work: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        const result = await work();
        await db.query("COMMIT");

        return result;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function organization() {
      const { A, B } = await seedTwoTenants(db);
      const admin = await staff(db, A, "admin");
      await rowsOf(
        db,
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [A.entity],
      );
      outcomeOf(
        await asCaller(
          db,
          admin,
          "SELECT public.set_auto_posting_enabled($1, true, 'Post eligible gifts') AS r",
          [A.tenant],
        ),
      );

      return { A, B };
    }

    const cardGift = (refunded = [2500, 2500]) =>
      committed(async (): Promise<Scenario> => {
        const { A } = await organization();
        const email = uniqueEmail();
        await existingDonor(db, A, { name: "Order Donor", email });

        const { donationId } = await giftIntake(db, A, {
          lines: [{ amount: 10_000 }],
          contact: { email, first: "Order", last: "Donor" },
        });

        const pi = stripeId("pi");
        const charge = stripeId("ch");
        await recordReference(db, donationId, pi);

        const intent = (status: string, received: number) =>
          providerEvent(
            A,
            `payment_intent.${status}`,
            {
              id: pi,
              object: "payment_intent",
              amount: 10_000,
              amount_received: received,
              currency: "usd",
              livemode: false,
              metadata: {},
              status,
            },
            PAID_AT,
          );

        const charged = (type: string) =>
          providerEvent(
            A,
            type,
            {
              id: charge,
              object: "charge",
              amount: 10_000,
              currency: "usd",
              livemode: false,
              payment_intent: pi,
              status: "succeeded",
            },
            PAID_AT,
          );

        const against = {
          payment_intent: pi,
          charge,
          currency: "usd",
          livemode: false,
        };

        const refund = (amount: number, after: number) =>
          providerEvent(
            A,
            "refund.created",
            {
              ...against,
              id: stripeId("re"),
              object: "refund",
              amount,
              status: "succeeded",
            },
            PAID_AT + after,
          );

        const disputeId = stripeId("dp");

        const dispute = (type: string, status: string, after: number) =>
          providerEvent(
            A,
            `charge.dispute.${type}`,
            {
              ...against,
              id: disputeId,
              object: "dispute",
              amount: 5000,
              status,
            },
            PAID_AT + after,
          );

        return {
          side: A,
          renewals: [],
          events: [
            intent("processing", 0),
            intent("succeeded", 10_000),
            charged("charge.succeeded"),
            charged("charge.updated"),
            ...refunded.map((amount, index) => refund(amount, 20 + index * 20)),
            dispute("created", "needs_response", 60),
            dispute("closed", "won", 80),
          ],
        };
      });

    const monthlyGift = () =>
      committed(async (): Promise<Scenario> => {
        const sides = await organization();
        const last = dayFrom(-3);
        const anchorDay = Number(last.slice(8));

        const first = giftDay(
          Number(last.slice(0, 4)),
          Number(last.slice(5, 7)) - 3,
          anchorDay,
        );

        const gift = await skippableGift(db, {
          sides,
          anchorDay,
          cents: [4100, 3500],
          startedDaysAgo: 100,
        });

        const paidFirst = renewalOf(gift, first, 60);
        const failed = renewalOf(gift, monthAfter(first, anchorDay), 60);
        const paidLast = renewalOf(gift, last, 60);

        const subscription = (
          type: string,
          status: string,
          { invoice, paidAt }: Renewal,
        ) =>
          providerEvent(
            gift.side,
            `customer.subscription.${type}`,
            {
              id: gift.sub,
              object: "subscription",
              customer: gift.customer,
              livemode: false,
              status,
              items: {
                object: "list",
                data: gift.lines.map(({ item }) => ({
                  id: item,
                  object: "subscription_item",
                  current_period_start: invoice.created,
                  current_period_end: invoice.created + 30 * 86_400,
                })),
              },
              cancellation_details: {
                reason: status === "active" ? null : "cancellation_requested",
              },
            },
            paidAt + 120,
          );

        return {
          side: gift.side,
          renewals: [paidFirst, paidLast],
          events: [
            paidFirst.paid,
            subscription("updated", "active", paidFirst),
            providerEvent(
              gift.side,
              "invoice.payment_failed",
              failed.invoice,
              failed.paidAt,
            ),
            paidLast.paid,
            subscription("deleted", "canceled", paidLast),
          ],
        };
      });

    const readerOf =
      ({ renewals }: Scenario) =>
      async ({ invoiceId }: { invoiceId: string }) => {
        const { pi } = requiredFixture(
          renewals.find(({ invoice }) => invoice.id === invoiceId),
        );

        return paidWith(invoiceId, pi);
      };

    function instances(scenario: Scenario) {
      const senders = pools.map((open) =>
        deliverer(serviceClient(open), readerOf(scenario)),
      );

      return (event: ProviderEvent, index: number) =>
        requiredFixture(senders[index % senders.length])(event);
    }

    async function deliverUntilAccepted(
      scenario: Scenario,
      events: ProviderEvent[],
    ) {
      const send = instances(scenario);
      let left = events;

      for (let round = 0; left.length > 0; round += 1) {
        expect(round).toBeLessThan(20);

        const answers = await Promise.all(left.map(send));
        left = left.filter((_event, index) => answers[index]?.status !== 200);
      }
    }

    async function call(name: string, ...values: unknown[]) {
      const [row] = await runStatement(service, {
        text: `SELECT public.${name}(${values.map((_value, index) => `$${index + 1}`).join(", ")}) AS r`,
        values,
      });

      return readRow(readRow(row).r);
    }

    async function workOff({ tenant }: Side) {
      const due = await rowsOf(
        db,
        "SELECT kind, id FROM public.money_due_work(500) WHERE tenant_id = $1 AND kind IN ('refund_event', 'dispute_event')",
        [tenant],
      );

      for (const row of due) {
        const lane = readText(row.kind).replace("_event", "");
        const id = readRowId(row);
        const claim = await call(`claim_deferred_${lane}`, id);
        await call(`reduce_deferred_${lane}`, id, readInteger(claim.attempt));
      }

      const staged = await rowsOf(
        db,
        "SELECT id FROM public.staged_gifts WHERE tenant_id = $1 ORDER BY id",
        [tenant],
      );

      for (const row of staged) {
        await call("auto_post_staged_gift", readRowId(row));
      }
    }

    async function endState({ side }: Scenario) {
      await workOff(side);
      const state: [string, ReturnType<typeof readRows>][] = [];

      for (const [name, sql] of Object.entries(END_STATE)) {
        const [row] = await rowsOf(
          db,
          `SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)), '[]') AS rows FROM (${sql}) AS x`,
          [side.tenant],
        );

        const { rows } = readRow(row);

        if (!Array.isArray(rows)) {
          throw new TypeError("Expected a list of rows");
        }

        state.push([name, readRows(rows)]);
      }

      return Object.fromEntries(state);
    }

    async function oneByOne(scenario: Scenario) {
      for (const event of scenario.events) {
        await deliverUntilAccepted(scenario, [event]);
      }

      return await endState(scenario);
    }

    const attempts = async ({ tenant }: Side) =>
      await rowsOf(
        db,
        "SELECT DISTINCT process_attempts FROM public.stripe_connect_events WHERE tenant_id = $1",
        [tenant],
      );

    const cardEnd = {
      gifts: [
        expect.objectContaining({
          status: "completed",
          amount: 10_000,
          refund_amount: 5000,
        }),
      ],
      refunds: [
        { state: "confirmed", amount: 2500 },
        { state: "confirmed", amount: 2500 },
      ],
      disputes: [{ status: "won", cents: 5000, reserved: 0 }],
      donors: [{ cents: 5000, gifts: 1, ready: true }],
      receipts: [expect.objectContaining({ cents: 5000 })],
      followUps: [
        expect.objectContaining({ issue_type: "payment_refund_review" }),
      ],
      leases: [{ held: false }],
    };

    const monthlyEnd = {
      commitments: [
        { commitment_status: "cancelled", ended_reason: "provider_cancelled" },
      ],
      posted: [
        { amount: 7600, receipt_eligibility: "eligible" },
        { amount: 7600, receipt_eligibility: "eligible" },
      ],
      invoices: [
        { invoice_status: "payment_failed", paid: 0, has_gift: false },
        { invoice_status: "paid", paid: 7600, has_gift: true },
        { invoice_status: "paid", paid: 7600, has_gift: true },
      ],
      followUps: [],
      leases: [{ held: false }],
    };

    it.each([
      {
        name: "a card payment, two refunds and a dispute that was won",
        prepare: () => cardGift(),
        end: cardEnd,
        orders: [
          [0, 1, 2, 3, 4, 5, 6, 7],
          [7, 5, 6, 4, 3, 1, 2, 0],
          [4, 1, 7, 0, 5, 3, 6, 2],
        ],
      },
      {
        name: "a monthly gift that was paid, failed, was paid again and ended",
        prepare: monthlyGift,
        end: monthlyEnd,
        orders: [
          [0, 1, 2, 3, 4],
          [4, 3, 2, 1, 0],
          [2, 4, 0, 3, 1],
        ],
      },
    ])(
      "ends as in the natural order when two instances get every event twice at once: $name",
      async ({ prepare, end, orders }) => {
        const expected = await oneByOne(await prepare());
        expect(expected).toMatchObject(end);

        for (const order of orders) {
          const scenario = await prepare();
          const events = arranged(scenario.events, order);
          await deliverUntilAccepted(scenario, [
            ...events,
            ...events.toReversed(),
          ]);

          await expect(attempts(scenario.side)).resolves.toEqual([
            { process_attempts: 1 },
          ]);
          await expect(endState(scenario)).resolves.toEqual(expected);
        }
      },
      60_000,
    );

    it.each([{ posted: true }, { posted: false }])(
      "books a refund that did not fit beside the dispute once the dispute is won, in every order and with the worker between any two messages (gift posted first: $posted)",
      async ({ posted }) => {
        const [refund, opened, won] = [4, 5, 6];

        for (const order of [
          [refund, opened, won],
          [refund, won, opened],
          [opened, refund, won],
          [opened, won, refund],
          [won, refund, opened],
          [won, opened, refund],
        ]) {
          const scenario = await cardGift([7500]);
          await deliverUntilAccepted(
            scenario,
            arranged(scenario.events, [0, 1, 2, 3]),
          );

          if (posted) {
            await workOff(scenario.side);
          }

          for (const event of arranged(scenario.events, order)) {
            await deliverUntilAccepted(scenario, [event]);
            await workOff(scenario.side);
          }

          await workOff(scenario.side);
          const state = await endState(scenario);
          expect(state).toMatchObject({
            gifts: [expect.objectContaining({ refund_amount: 7500 })],
            staged: [expect.objectContaining({ status: "posted" })],
            refunds: [{ state: "confirmed", amount: 7500 }],
            disputes: [{ status: "won", cents: 5000, reserved: 0 }],
            donors: [{ cents: 2500, gifts: 1, ready: true }],
            months: [expect.objectContaining({ cents: 2500, gifts: 1 })],
            followUps: [
              expect.objectContaining({ issue_type: "payment_refund_review" }),
            ],
          });

          const { rows: receipts } = await db.query(
            "SELECT total_amount_cents::integer AS cents FROM public.gift_receipt_facts WHERE tenant_id = $1 ORDER BY facts_version DESC LIMIT 1",
            [scenario.side.tenant],
          );

          expect(receipts).toEqual([{ cents: 2500 }]);
          expect(state.events).not.toContainEqual(
            expect.objectContaining({ processing_status: "deferred" }),
          );
        }
      },
      60_000,
    );

    async function losesItsSession(scenario: Scenario, event: ProviderEvent) {
      const own = serviceRolePool(ADMIN_URL);
      const ended: unknown[] = [];
      own.on("error", () => undefined);

      const client = serviceClient(own, async (target) => {
        if (target !== "rpc/claim_provider_event") {
          return;
        }

        const session = await own.query("SELECT pg_backend_pid() AS pid");

        const gone = await db.query(
          "SELECT pg_terminate_backend($1, 5000) AS ended",
          [readInteger(readRow(session.rows[0]).pid)],
        );

        ended.push(readRow(gone.rows[0]).ended);
        await own.end();
      });

      const answer = await deliverer(client, readerOf(scenario))(event);
      expect(ended).toEqual([true]);
      expect(answer.status).toBe(503);
    }

    const storedEvents = async ({ side }: Scenario, status: string) => {
      const [row] = await rowsOf(
        db,
        "SELECT count(*)::integer AS count FROM public.stripe_connect_events WHERE tenant_id = $1 AND processing_status = $2",
        [side.tenant, status],
      );

      return readInteger(readRow(row).count);
    };

    const endLease = ({ side }: Scenario) =>
      rowsOf(
        db,
        `WITH freed AS (
           UPDATE public.payment_provider_accounts SET sync_lease_expires_at = now() - interval '1 second'
            WHERE tenant_id = $1 RETURNING sync_lease_event_id)
         UPDATE public.stripe_connect_events AS e SET lease_expires_at = now() - interval '1 second'
           FROM freed WHERE e.id = freed.sync_lease_event_id`,
        [side.tenant],
      );

    it.each([
      { name: "card payment", prepare: () => cardGift(), lost: 1 },
      { name: "refund", prepare: () => cardGift(), lost: 4 },
      { name: "paid invoice", prepare: monthlyGift, lost: 3 },
    ])(
      "finishes a $name once when its instance loses the database after taking it, and lets no other event of the account pass before the lease ends",
      async ({ prepare, lost }) => {
        const expected = await oneByOne(await prepare());
        const scenario = await prepare();
        const event = requiredFixture(scenario.events[lost]);
        const others = scenario.events.filter(({ id }) => id !== event.id);
        await losesItsSession(scenario, event);

        const meanwhile = deliverUntilAccepted(scenario, others);

        await vi.waitFor(
          async () =>
            await expect(storedEvents(scenario, "received")).resolves.toBe(
              others.length,
            ),
          { timeout: 4000, interval: 20 },
        );

        const send = instances(scenario);
        await expect(send(event, 0)).resolves.toEqual({
          status: 503,
          outcome: "lease_active",
        });
        await pause(200);
        await expect(storedEvents(scenario, "received")).resolves.toBe(
          others.length,
        );

        await endLease(scenario);
        await Promise.all([
          meanwhile,
          deliverUntilAccepted(scenario, [event, event]),
        ]);

        const [taken] = await rowsOf(
          db,
          "SELECT process_attempts FROM public.stripe_connect_events WHERE stripe_event_id = $1",
          [event.id],
        );

        expect(taken).toEqual({ process_attempts: 2 });
        await expect(endState(scenario)).resolves.toEqual(expected);
      },
      60_000,
    );
  },
);
