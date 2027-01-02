import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { runMoneySchedule } from "../../../../packages/api/src/donate/money-schedule";
import type { InvoicePaymentsReader } from "../../../../packages/api/src/stripe/payment-events-webhook";
import { readInteger, readRow, readRowId } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  endClean,
  readFailure,
  requiredFixture,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest1-harness";
import type { Fixture, Side } from "../issue-2681/wp8a-p2r1a-harness";
import { dayFrom, rowsOf, skippableGift } from "./al813-skip-harness";
import {
  deliverer,
  paidWith,
  providerEvent,
  renewalOf,
  runStatement,
  scheduleRpc,
  serviceClient,
  serviceRolePool,
  stripeId,
} from "./payment-events-harness";
import type { ProviderEvent, Renewal } from "./payment-events-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const READ_MS = 400;

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

type Reader = InvoicePaymentsReader["retrieveInvoiceWithPayments"];

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-54: payment events of one connected account that arrive together (real stack, committed)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const pool = serviceRolePool(ADMIN_URL);
    const client = serviceClient(pool);
    const day = dayFrom(-3);

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in a payment event test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await pool.end();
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

    const organizations = () => committed(() => seedTwoTenants(db));

    const renewals = (
      { A, B }: Fixture,
      count: number,
      firstCents: number,
    ): Promise<Renewal[]> =>
      committed(async () => {
        const made: Renewal[] = [];

        await db.query(
          "SET LOCAL enable_seqscan = off; SET LOCAL jit = off; DISCARD PLANS",
        );

        for (let n = 0; n < count; n += 1) {
          const gift = await skippableGift(db, {
            sides: { A, B },
            cents: [firstCents + n, 3500 + 2 * n],
            anchorDay: Number(day.slice(8)),
          });

          made.push(renewalOf(gift, day, 60 + n));
        }

        return made;
      });

    async function oneRenewal() {
      const fx = await organizations();
      const [renewal] = await renewals(fx, 1, 4100);

      return { fx, renewal: requiredFixture(renewal) };
    }

    const slowly =
      (made: Renewal[]): Reader =>
      async ({ account, invoiceId }) => {
        await pause(READ_MS);

        const { pi } = requiredFixture(
          made.find(
            ({ invoice, gift }) =>
              invoice.id === invoiceId && gift.side.account === account,
          ),
        );

        return paidWith(invoiceId, pi);
      };

    async function books(sides: Side[]) {
      const rows = await rowsOf(
        db,
        `SELECT i.tenant_id, i.invoice_id, i.invoice_status, i.pi_id, i.paid_cents::integer AS paid_cents,
                e.processing_status, e.process_attempts,
                (SELECT count(*)::integer FROM public.recurring_invoice_effects AS fx
                  WHERE fx.tenant_id = i.tenant_id AND fx.invoice_id = i.invoice_id AND fx.effect_kind = 'paid') AS paid_effects,
                (SELECT count(*)::integer FROM public.staged_gifts AS g
                  WHERE g.stripe_payment_intent_id = i.pi_id) AS gifts,
                (SELECT sum(g.amount)::integer FROM public.staged_gifts AS g
                  WHERE g.stripe_payment_intent_id = i.pi_id) AS gift_cents,
                (SELECT max(extract(epoch FROM g.paid_at))::integer FROM public.staged_gifts AS g
                  WHERE g.stripe_payment_intent_id = i.pi_id) AS paid_at
           FROM public.recurring_invoices AS i
           JOIN public.stripe_connect_events AS e
             ON e.tenant_id = i.tenant_id AND e.event_type = 'invoice.paid'
            AND e.raw_payload #>> '{data,object,id}' = i.invoice_id
          WHERE i.tenant_id = ANY($1::uuid[])
          ORDER BY i.invoice_id COLLATE "C"`,
        [sides.map(({ tenant }) => tenant)],
      );

      const [gifts] = await rowsOf(
        db,
        "SELECT count(*)::integer AS count FROM public.staged_gifts WHERE tenant_id = ANY($1::uuid[])",
        [sides.map(({ tenant }) => tenant)],
      );

      return { rows, gifts: readInteger(readRow(gifts).count) };
    }

    const postedOnce = (made: Renewal[], attempts: unknown = 1) =>
      made
        .map(({ gift, invoice, pi, cents, paidAt }) => ({
          tenant_id: gift.side.tenant,
          invoice_id: invoice.id,
          invoice_status: "paid",
          pi_id: pi,
          paid_cents: cents,
          processing_status: "processed",
          process_attempts: attempts,
          paid_effects: 1,
          gifts: 1,
          gift_cents: cents,
          paid_at: paidAt,
        }))
        .toSorted((a, b) => (a.invoice_id < b.invoice_id ? -1 : 1));

    async function stored({ id }: ProviderEvent) {
      const [row] = await rowsOf(
        db,
        `SELECT e.id, e.processing_status, e.process_attempts, e.last_error_code, a.sync_lease_event_id
           FROM public.stripe_connect_events AS e
           JOIN public.payment_provider_accounts AS a
             ON a.tenant_id = e.tenant_id AND a.provider_account_id = e.provider_account_id AND a.livemode = e.livemode
          WHERE e.stripe_event_id = $1`,
        [id],
      );

      return row;
    }

    const failuresDueNow = ({ tenant }: Side) =>
      rowsOf(
        db,
        "UPDATE public.stripe_connect_events SET next_attempt_at = now() WHERE tenant_id = $1 AND processing_status = 'failed'",
        [tenant],
      );

    async function untilAccepted(
      send: (
        event: ProviderEvent,
      ) => Promise<{ status: number; outcome: unknown }>,
      events: ProviderEvent[],
      side: Side,
    ) {
      let left = events;
      let rounds = 0;

      while (left.length > 0) {
        rounds += 1;
        expect(rounds).toBeLessThan(20);

        const answers = await Promise.all(
          left.map(async (event) => ({ event, answer: await send(event) })),
        );

        left = answers.flatMap(({ event, answer }) =>
          answer.status === 200 ? [] : [event],
        );
        await failuresDueNow(side);
      }
    }

    it("takes 10 renewals of one organization and 3 of another at once, refuses none, and posts each once with its own amount and payment time", async () => {
      const fx = await organizations();
      const mine = await renewals(fx, 10, 4000);
      const theirs = await renewals({ A: fx.B, B: fx.A }, 3, 9000);
      const all = [...mine, ...theirs];
      const send = deliverer(client, slowly(all));

      const answers = await Promise.all(all.map(({ paid }) => send(paid)));

      expect(answers).toEqual(
        all.map(() => ({ status: 200, outcome: "applied" })),
      );

      const { rows, gifts } = await books([fx.A, fx.B]);
      expect(rows).toEqual(postedOnce(all));
      expect(gifts).toBe(13);
    }, 120_000);

    it("loses and doubles nothing when 100 renewals arrive at once and Stripe delivers a refused one again", async () => {
      const fx = await organizations();
      const made = await renewals(fx, 100, 5000);
      const send = deliverer(client, slowly(made));

      await untilAccepted(
        send,
        made.map(({ paid }) => paid),
        fx.A,
      );

      const { rows, gifts } = await books([fx.A]);
      expect(rows).toEqual(postedOnce(made));
      expect(gifts).toBe(100);
    }, 180_000);

    it("posts one gift when one event is delivered ten times at once, and answers a later delivery without another read", async () => {
      const { fx, renewal } = await oneRenewal();
      const read = vi.fn(slowly([renewal]));
      const send = deliverer(client, read);

      const answers = await Promise.all(
        Array.from({ length: 10 }, () => send(renewal.paid)),
      );

      expect(answers).toContainEqual({ status: 200, outcome: "applied" });
      expect(
        answers.filter(({ outcome }) => outcome === "applied"),
      ).toHaveLength(1);

      const reads = read.mock.calls.length;
      await expect(send(renewal.paid)).resolves.toEqual({
        status: 200,
        outcome: "processed",
      });
      expect(read).toHaveBeenCalledTimes(reads);

      const { rows, gifts } = await books([fx.A]);
      expect(rows).toEqual(postedOnce([renewal]));
      expect(gifts).toBe(1);
    }, 60_000);

    const subscriptionOf = ({ gift, paidAt }: Renewal) =>
      providerEvent(
        gift.side,
        "customer.subscription.updated",
        {
          id: gift.sub,
          object: "subscription",
          status: "active",
          customer: gift.customer,
          livemode: false,
        },
        paidAt + 30,
      );

    const paymentOf = ({ gift, invoice, pi, cents, paidAt }: Renewal) =>
      providerEvent(
        gift.side,
        "payment_intent.succeeded",
        {
          id: pi,
          object: "payment_intent",
          amount: cents,
          amount_received: cents,
          currency: "usd",
          livemode: false,
          metadata: {},
          payment_details: { order_reference: invoice.id },
          status: "succeeded",
        },
        paidAt + 10,
      );

    async function finalState(side: Side, made: Renewal[]) {
      const rows = await rowsOf(
        db,
        `SELECT c.group_id, l.p_status, r.commitment_status, o.status AS occurrence,
                o.expected_cents::integer AS expected_cents, i.invoice_status, i.paid_cents::integer AS paid_cents,
                g.amount::integer AS amount, g.status AS gift_status, extract(epoch FROM g.paid_at)::integer AS paid_at,
                g.gift_date::text AS gift_date,
                (SELECT array_agg(s.amount::integer ORDER BY s.amount) FROM public.staged_gift_allocations AS s
                  WHERE s.staged_gift_id = g.id) AS allocations
           FROM public.recurring_cohorts AS c
           JOIN public.recurring_groups AS r ON r.id = c.group_id
           JOIN public.recurring_execution_legs AS l ON l.cohort_id = c.id
           LEFT JOIN public.recurring_occurrences AS o ON o.cohort_id = c.id
           LEFT JOIN public.recurring_invoices AS i ON i.occurrence_id = o.id
           LEFT JOIN public.staged_gifts AS g ON g.donation_id = i.donation_id
          WHERE c.tenant_id = $1`,
        [side.tenant],
      );

      return made.map(({ gift, paidAt }) =>
        rows.flatMap(({ group_id, paid_at, ...row }) =>
          group_id === gift.group
            ? [{ ...row, paid_late: readInteger(paid_at) - paidAt }]
            : [],
        ),
      );
    }

    it("ends in the same state whatever order a renewal's three events arrive in", async () => {
      const inOrder = await organizations();
      const shuffled = await organizations();
      const first = await renewals(inOrder, 20, 6000);
      const second = await renewals(shuffled, 20, 6000);
      const one = deliverer(client, slowly(first));
      const many = deliverer(client, slowly(second));

      const naturally = async (made: Renewal) => {
        for (const event of [
          paymentOf(made),
          subscriptionOf(made),
          made.paid,
        ]) {
          await untilAccepted(one, [event], inOrder.A);
        }
      };

      for (const made of first) {
        await naturally(made);
      }

      const mixed = second
        .flatMap((made) => [made.paid, paymentOf(made), subscriptionOf(made)])
        .map((event, index) => ({ event, at: (index * 37) % 60 }))
        .toSorted((a, b) => a.at - b.at)
        .map(({ event }) => event);

      await untilAccepted(many, mixed, shuffled.A);

      const expected = await finalState(inOrder.A, first);
      expect(expected).toHaveLength(20);
      expect(expected[7]).toEqual([
        expect.objectContaining({
          invoice_status: "paid",
          paid_cents: 9521,
          amount: 9521,
          allocations: [3514, 6007],
          paid_late: 0,
        }),
      ]);
      await expect(finalState(shuffled.A, second)).resolves.toEqual(expected);
      expect((await books([shuffled.A])).gifts).toBe(20);
    }, 180_000);

    it("holds nothing while it reads: a worker that dies there blocks no other event, and the sweep finishes the event", async () => {
      const { fx, renewal } = await oneRenewal();
      const [other] = await renewals(fx, 1, 7000);
      const next = requiredFixture(other);
      const reading = Promise.withResolvers<null>();
      const release = Promise.withResolvers<null>();

      const stuck = deliverer(client, async ({ invoiceId }) => {
        reading.resolve(null);
        await release.promise;

        return paidWith(invoiceId, renewal.pi);
      })(renewal.paid);

      await reading.promise;
      const waiting = await stored(renewal.paid);
      expect(waiting).toMatchObject({
        processing_status: "received",
        process_attempts: 0,
        sync_lease_event_id: null,
      });

      await expect(
        deliverer(client, slowly([next]))(next.paid),
      ).resolves.toEqual({ status: 200, outcome: "applied" });

      const unused = vi.fn();

      const { parts } = await runMoneySchedule({
        rpc: scheduleRpc(pool, readRowId(waiting)),
        accountReader: unused,
        paymentAdapter: unused,
        recurringAdapter: () => ({
          createSubscription: unused,
          updateItemAmount: unused,
          setPaymentMethod: unused,
          cancelSubscription: unused,
          disableInvoiceAutoAdvance: unused,
          skipOccurrence: unused,
          pauseCollection: unused,
          resumeCollection: unused,
          checkCollection: unused,
          changeNextDate: unused,
          endLines: unused,
          retrieveInvoiceWithPayments: slowly([renewal]),
          retrieveInvoiceClientSecret: unused,
        }),
      });

      expect(parts.find(({ part }) => part === "events")).toMatchObject({
        handled: 1,
        failures: 0,
      });

      release.resolve(null);
      await expect(stuck).resolves.toEqual({
        status: 200,
        outcome: "processed",
      });

      const { rows, gifts } = await books([fx.A]);
      expect(rows).toEqual(postedOnce([renewal, next]));
      expect(gifts).toBe(2);
    }, 60_000);

    it("frees the account when a dead worker's lease ends, posts the event on its second attempt, and refuses the first attempt's late apply", async () => {
      const { fx, renewal } = await oneRenewal();
      const [other] = await renewals(fx, 1, 8000);
      const next = requiredFixture(other);

      const id = await committed(async () => {
        const [row] = await rowsOf(
          db,
          `INSERT INTO public.stripe_connect_events
             (tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at, payload_sha256, raw_payload)
           VALUES ($1, $2, 'invoice.paid', false, $3, to_timestamp($4), repeat('0', 64), $5) RETURNING id`,
          [
            fx.A.tenant,
            renewal.paid.id,
            fx.A.account,
            renewal.paid.created,
            JSON.stringify({
              id: renewal.paid.id,
              object: "event",
              account: fx.A.account,
              created: renewal.paid.created,
              livemode: false,
              type: "invoice.paid",
              data: { object: renewal.paid.object },
            }),
          ],
        );

        return readRowId(row);
      });

      const [dead] = await runStatement(pool, {
        text: "SELECT public.claim_provider_event($1, 2) AS r",
        values: [id],
      });

      const claim = readRow(readRow(dead).r);
      expect(claim).toMatchObject({ claimed: true, attempt: 1 });

      const send = deliverer(client, slowly([renewal, next]));
      await expect(send(next.paid)).resolves.toEqual({
        status: 200,
        outcome: "applied",
      });

      const [takeover] = await rowsOf(
        db,
        "SELECT processed_at >= $2::timestamptz AS after_the_lease FROM public.stripe_connect_events WHERE stripe_event_id = $1",
        [next.paid.id, claim.lease_expires_at],
      );

      expect(takeover).toEqual({ after_the_lease: true });

      await expect(send(renewal.paid)).resolves.toEqual({
        status: 200,
        outcome: "applied",
      });

      const before = await books([fx.A]);

      const late = await runStatement(pool, {
        text: "SELECT public.apply_invoice(p_event => $1, p_attempt => 1, p_payments => $2) AS r",
        values: [id, JSON.stringify(paidWith(renewal.invoice.id, renewal.pi))],
      }).catch((error: unknown) => readFailure(error).code);

      expect(late).toBe("55000");
      await expect(books([fx.A])).resolves.toEqual(before);
      expect(before.gifts).toBe(2);
      expect(
        before.rows.map(({ invoice_id, process_attempts }) => [
          invoice_id,
          process_attempts,
        ]),
      ).toEqual(
        [
          [renewal.invoice.id, 2],
          [next.invoice.id, 1],
        ].toSorted(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
      );
    }, 60_000);

    it("discards the read and posts nothing when the account is disconnected while it runs", async () => {
      const { fx, renewal } = await oneRenewal();

      const send = deliverer(client, async ({ invoiceId }) => {
        await rowsOf(
          db,
          "UPDATE public.payment_account_bindings SET status = 'disconnected', disconnected_at = now() WHERE id = $1",
          [fx.A.binding],
        );

        return paidWith(invoiceId, renewal.pi);
      });

      await expect(send(renewal.paid)).resolves.toEqual({
        status: 503,
        outcome: "invoice_read_unavailable",
      });
      await expect(stored(renewal.paid)).resolves.toMatchObject({
        processing_status: "failed",
        process_attempts: 1,
        last_error_code: "invoice_read_unavailable",
        sync_lease_event_id: null,
      });
      await expect(books([fx.A])).resolves.toEqual({ rows: [], gifts: 0 });
    }, 60_000);

    const cardOf = (id: string, exp_year: number) => ({
      id,
      object: "payment_method",
      type: "card",
      card: { brand: "visa", last4: "4242", exp_month: 4, exp_year },
    });

    const storeCard = ({ gift }: Renewal, method: string) =>
      rowsOf(
        db,
        "UPDATE public.recurring_cohorts SET default_pm_id = $2, pm_brand = 'visa', pm_last4 = '4242', pm_exp_month = 4, pm_exp_year = 2028 WHERE id = $1",
        [gift.cohort, method],
      );

    const cardsShown = (made: Renewal[]) =>
      Promise.all(
        made.map(async ({ gift }) => {
          const [cohort] = await rowsOf(
            db,
            "SELECT default_pm_id, pm_brand, pm_last4, pm_exp_month, pm_exp_year FROM public.recurring_cohorts WHERE id = $1",
            [gift.cohort],
          );

          return cohort;
        }),
      );

    const shown = (default_pm_id: string, pm_exp_year: number) => ({
      default_pm_id,
      pm_brand: "visa",
      pm_last4: "4242",
      pm_exp_month: 4,
      pm_exp_year,
    });

    async function payWhileCardsChange(
      { paid, paidAt, pi }: Renewal,
      method: string,
      changes: ProviderEvent[],
    ) {
      const report = deliverer(client, async () => {
        throw new Error("A card event reads no invoice");
      });

      const send = deliverer(client, async ({ invoiceId }) => {
        for (const change of changes) {
          await expect(report(change)).resolves.toMatchObject({ status: 200 });
        }

        return {
          ...paidWith(invoiceId, pi),
          payment_method: cardOf(method, 2027),
        };
      });

      await expect(send({ ...paid, created: paidAt })).resolves.toEqual({
        status: 200,
        outcome: "applied",
      });
    }

    it.each([
      {
        name: "newer than the payment, for the stored card",
        stored: "this card",
        changes: [{ seconds: 600, year: 2033 }],
        year: 2033,
      },
      {
        name: "of the payment's own second, for the stored card",
        stored: "this card",
        changes: [{ seconds: 0, year: 2033 }],
        year: 2033,
      },
      {
        name: "newer than the payment, for a gift without a stored card",
        stored: "no card",
        changes: [{ seconds: 600, year: 2033 }],
        year: 2033,
      },
      {
        name: "of the payment's own second, for a gift without a stored card",
        stored: "no card",
        changes: [{ seconds: 0, year: 2033 }],
        type: "payment_method.updated",
        year: 2033,
      },
      {
        name: "newer than the payment, for a gift that showed another card",
        stored: "another card",
        changes: [{ seconds: 600, year: 2033 }],
        year: 2033,
      },
      {
        name: "newer than the payment, the newest delivered first",
        stored: "no card",
        changes: [
          { seconds: 600, year: 2033 },
          { seconds: 300, year: 2031 },
        ],
        year: 2033,
      },
      {
        name: "newer than the payment, two of one second, for a gift without a stored card",
        stored: "no card",
        changes: [
          { seconds: 600, year: 2031 },
          { seconds: 600, year: 2033 },
        ],
        year: 2033,
      },
      {
        name: "newer than the payment, two of one second, for the stored card",
        stored: "this card",
        changes: [
          { seconds: 600, year: 2031 },
          { seconds: 600, year: 2033 },
        ],
        year: 2033,
      },
      {
        name: "older than the payment, for the stored card",
        stored: "this card",
        changes: [{ seconds: -600, year: 2026 }],
        year: 2027,
      },
      {
        name: "older than the payment, for a gift without a stored card",
        stored: "no card",
        changes: [{ seconds: -600, year: 2026 }],
        year: 2027,
      },
    ])(
      "shows the newest card details when a card changes while the invoice is read: $name",
      async ({
        stored: before,
        changes,
        type = "payment_method.automatically_updated",
        year,
      }) => {
        const { fx, renewal } = await oneRenewal();
        const method = stripeId("pm");

        if (before !== "no card") {
          await storeCard(
            renewal,
            before === "this card" ? method : stripeId("pm"),
          );
        }

        await payWhileCardsChange(
          renewal,
          method,
          changes.map((change) =>
            providerEvent(
              fx.A,
              type,
              cardOf(method, change.year),
              renewal.paidAt + change.seconds,
            ),
          ),
        );

        await expect(cardsShown([renewal])).resolves.toEqual([
          shown(method, year),
        ]);
      },
      60_000,
    );

    it("takes no card details from another gift's card, nor from another organization's account", async () => {
      const { fx, renewal } = await oneRenewal();
      const [other] = await renewals(fx, 1, 7000);
      const neighbour = requiredFixture(other);
      const method = stripeId("pm");
      const theirs = stripeId("pm");
      await storeCard(neighbour, theirs);

      await payWhileCardsChange(renewal, method, [
        providerEvent(
          fx.A,
          "payment_method.updated",
          cardOf(theirs, 2033),
          renewal.paidAt + 600,
        ),
        providerEvent(
          fx.B,
          "payment_method.updated",
          cardOf(method, 2034),
          renewal.paidAt + 600,
        ),
      ]);

      await expect(cardsShown([renewal, neighbour])).resolves.toEqual([
        shown(method, 2027),
        shown(theirs, 2033),
      ]);
    }, 60_000);

    it.each([
      {
        name: "Core has stored and not applied",
        livemode: false,
        status: "received",
        year: 2027,
      },
      {
        name: "of the same account's live mode",
        livemode: true,
        status: "processed",
        year: 2027,
      },
      {
        name: "Core has applied, in the gift's own mode",
        livemode: false,
        status: "processed",
        year: 2033,
      },
    ])(
      "compares a payment's card with a card event $name: the gift shows $year",
      async ({ livemode, status, year }) => {
        const { fx, renewal } = await oneRenewal();
        const method = stripeId("pm");

        if (livemode) {
          await rowsOf(
            db,
            `WITH twin AS (
               INSERT INTO public.payment_onboarding_intents
                 (tenant_id, legal_entity_id, livemode, version, status, reason, created_by, assignment_id,
                  provider_account_id, confirmed_at, confirmed_by_event)
               SELECT tenant_id, legal_entity_id, true, 1, 'confirmed', 'Live twin', gen_random_uuid(), gen_random_uuid(),
                      provider_account_id, now(), 'evt_fr54_live'
                 FROM public.payment_provider_accounts
                WHERE tenant_id = $1 AND provider_account_id = $2
               RETURNING *)
             INSERT INTO public.payment_provider_accounts
               (tenant_id, legal_entity_id, provider_account_id, livemode, onboarding_intent_id, confirmed_at)
             SELECT tenant_id, legal_entity_id, provider_account_id, true, id, now() FROM twin`,
            [fx.A.tenant, fx.A.account],
          );
        }

        await rowsOf(
          db,
          `INSERT INTO public.stripe_connect_events
             (tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at, payload_sha256, raw_payload, processing_status, processed_at)
           VALUES ($1, $2, 'payment_method.updated', $3, $4, to_timestamp($5), repeat('0', 64), $6, $7, CASE WHEN $7 = 'processed' THEN now() END)`,
          [
            fx.A.tenant,
            stripeId("evt"),
            livemode,
            fx.A.account,
            renewal.paidAt + 600,
            JSON.stringify({ data: { object: cardOf(method, 2033) } }),
            status,
          ],
        );

        await payWhileCardsChange(renewal, method, []);

        await expect(cardsShown([renewal])).resolves.toEqual([
          shown(method, year),
        ]);
      },
      60_000,
    );
  },
);
