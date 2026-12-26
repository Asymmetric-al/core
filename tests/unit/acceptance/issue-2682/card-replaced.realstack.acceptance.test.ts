import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect, onTestFinished, vi } from "vitest";

import { VerifiedDonorCommitment } from "../../../../packages/api/src/donate/recurring-contract";
import { runRecurringOperation } from "../../../../packages/api/src/donate/recurring-operations/run";
import { createStripeRecurringAdapter } from "../../../../packages/api/src/donate/recurring-operations/stripe-adapter";
import {
  createSetupAdapter,
  donorRecurring,
} from "../../../../packages/api/src/donor-portal/recurring";
import { createInvoiceReader } from "../../../../packages/api/src/stripe/payment-events-webhook";
import {
  createFakeStripeClient,
  FAKE_STRIPE_KEY,
} from "../../../../packages/api/tests/fixtures/fake-stripe-client";
import type { JsonObject } from "@asym/database/types";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { asCaller, requiredFixture } from "../issue-2681/wp8a-rest2a-harness";
import { asService, giftDay } from "../issue-2685/al813-skip-harness";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import type { Monthly } from "../issue-2685/al695-signup-terms-harness";
import {
  deliverer,
  providerEvent,
  renewalOf,
  serviceClient,
  stripeId,
} from "../issue-2685/payment-events-harness";
import { donorScreen } from "./donor-screen";
import { rpcOver } from "./rpc";
import type { SampleOrganization } from "./sample-organization";
import { tellStory } from "./story";
import { asServiceRole } from "./webhook-client";

const CARD_OF =
  "parent.subscription_details.subscription.default_payment_method";

const PAID_WITH = "payments.data.payment.payment_intent";

const cardOf = (last4: string, customer: string) => ({
  id: stripeId("pm"),
  object: "payment_method",
  type: "card",
  customer,
  card: { brand: "visa", last4, exp_month: 5, exp_year: 2031 },
});

type Card = ReturnType<typeof cardOf>;

function stripeWith(account: string, newCard: Card) {
  const cards = new Map<string, Card>();
  const invoices = new Map<string, (expand: string[]) => JsonObject>();
  const setup = stripeId("seti");
  const told: string[] = [];

  function answerTo(what: string, id: string, expand: string[]) {
    if (what === "setup_intents") {
      return {
        id: setup,
        object: "setup_intent",
        livemode: false,
        client_secret: `${setup}_secret`,
        status: "succeeded",
        usage: "off_session",
        customer: newCard.customer,
        payment_method: expand.includes("payment_method")
          ? newCard
          : newCard.id,
      };
    }

    if (what === "payment_methods" && id === newCard.id) {
      return newCard;
    }

    if (what === "subscriptions" && cards.has(id)) {
      return {
        id,
        object: "subscription",
        livemode: false,
        default_payment_method: requiredFixture(cards.get(id)).id,
      };
    }

    return requiredFixture(invoices.get(id))(expand);
  }

  const answer = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { pathname, searchParams } = new URL(request.url);
    const [what = "", id = ""] = pathname.replace("/v1/", "").split("/");

    if (request.headers.get("stripe-account") !== account) {
      throw new Error(`Asked in another Stripe account: ${pathname}`);
    }

    if (request.method === "POST") {
      const body = decodeURIComponent(await request.text());
      told.push([what, id, body].filter(Boolean).join(" "));

      if (what === "subscriptions" && body.includes(newCard.id)) {
        cards.set(id, newCard);
      }
    }

    return Response.json(answerTo(what, id, [...searchParams.values()]));
  };

  function chargeWith(sub: string, invoice: JsonObject, pi: string) {
    const card = requiredFixture(cards.get(sub));

    invoices.set(readText(invoice.id), (expand) => ({
      ...invoice,
      parent: {
        type: "subscription_details",
        subscription_details: {
          subscription: expand.includes(CARD_OF)
            ? { id: sub, object: "subscription", default_payment_method: card }
            : sub,
        },
      },
      payments: {
        object: "list",
        data: [
          {
            id: stripeId("inpay"),
            object: "invoice_payment",
            status: "paid",
            payment: {
              type: "payment_intent",
              payment_intent: expand.includes(PAID_WITH)
                ? { id: pi, object: "payment_intent", payment_method: card.id }
                : pi,
            },
          },
        ],
      },
    }));
  }

  return { answer, told, cards, setup, chargeWith };
}

const BANQUET_DAY = 5;

const WELLS_DAY = 20;

function monthsFromNext(today: string, day: number, months: number) {
  const [year, month, date] = today.split("-").map(Number);
  const passed = requiredFixture(date) >= day ? 1 : 0;

  return giftDay(
    requiredFixture(year),
    requiredFixture(month) - 1 + passed + months,
    day,
  );
}

async function run(db: Client, sample: SampleOrganization) {
  const { ours } = sample;
  const monthly = monthlyKit(db);
  const giver = await monthly.newGiver(ours);

  const [clock] = await monthly.rows(
    "select to_char(now() at time zone 'UTC', 'YYYY-MM-DD') as today",
  );

  const today = readText(readRow(clock).today);

  const givenOn = async (gift: Monthly, day: number) =>
    await monthly.rows(
      `insert into public.recurring_schedule_epochs
         (tenant_id, cohort_id, epoch_num, cadence, giving_tz, anchor_date, anchor_day, effective_date)
       select e.tenant_id, e.cohort_id, e.epoch_num + 1, e.cadence, e.giving_tz, $2::date, $3, $2::date
         from public.recurring_schedule_epochs e
         join public.recurring_cohorts c on c.id = e.cohort_id
        where c.group_id = $1`,
      [gift.group, monthsFromNext(today, day, -2), day],
    );

  const banquet = await monthly.signUp(
    ours,
    [{ fund: ours.fund, cents: 4000 }],
    { giver },
  );

  const oldCard = cardOf("4242", banquet.customer);
  const newCard = cardOf("1881", banquet.customer);
  const provider = stripeWith(ours.account, newCard);

  const stripe = createFakeStripeClient(provider.answer);

  const stripeReports = deliverer(
    serviceClient(asServiceRole(db)),
    createInvoiceReader(stripe).retrieveInvoiceWithPayments,
  );

  async function stripeCharges(
    gift: Monthly,
    day: number,
    months: number,
    reason = "subscription_cycle",
  ) {
    const { paid, invoice, pi } = renewalOf(
      gift,
      monthsFromNext(today, day, months),
      60,
    );

    const id = reason === "subscription_cycle" ? invoice.id : gift.firstInvoice;
    const object = { ...paid.object, id, billing_reason: reason };
    provider.chargeWith(gift.sub, object, pi);

    const { outcome } = await stripeReports(
      providerEvent(ours, "invoice.paid", object, paid.created),
    );

    expect(outcome).toBe("applied");
  }

  async function signedUp(gift: Monthly, day: number) {
    await givenOn(gift, day);
    provider.cards.set(gift.sub, oldCard);
    await stripeCharges(gift, day, -2, "subscription_create");
  }

  await signedUp(banquet, BANQUET_DAY);

  const wells = await monthly.signUp(
    ours,
    [{ fund: await monthly.orgFund(ours, { name: "Wells" }), cents: 2500 }],
    { giver },
  );

  await signedUp(wells, WELLS_DAY);
  await stripeCharges(banquet, BANQUET_DAY, -1);
  await stripeCharges(wells, WELLS_DAY, -1);

  const portal = donorRecurring({
    tenantId: ours.tenant,
    rpc: rpcOver(
      async (sql, values) => await asCaller(db, banquet.donor, sql, values),
    ),
    adapter: createSetupAdapter(stripe),
  });

  const gifts = async () =>
    VerifiedDonorCommitment.array().parse(await portal.list());

  const seen = async (gift: Monthly, day: number) => {
    const shown = requiredFixture(
      (await gifts()).find(({ group_id }) => group_id === gift.group),
    );

    return {
      cents: shown.amount_cents,
      card: shown.pm_last4,
      change: shown.card_change,
      next:
        shown.next_date === monthsFromNext(today, day, 0)
          ? `the next day ${day}`
          : shown.next_date,
    };
  };

  const donorReads = async () => ({
    banquet: await seen(banquet, BANQUET_DAY),
    wells: await seen(wells, WELLS_DAY),
  });

  const atFirst = await donorReads();

  const { revision } = requiredFixture(
    (await gifts()).find(({ group_id }) => group_id === banquet.group),
  );

  const setup = await portal.setup(banquet.group, { revision });
  await portal.confirm(banquet.group, {
    revision,
    key: randomUUID(),
    setupId: setup.setupId,
    setupIntentId: setup.setupIntentId,
  });

  const askedToChange = await donorReads();

  const waiting = await asService(
    db,
    "select id from public.recurring_due_work(1000) where kind='recurring_op' and tenant_id=$1",
    [ours.tenant],
  );

  vi.stubGlobal("fetch", provider.answer);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });

  for (const op of readRows(waiting.rows)) {
    await runRecurringOperation({
      rpc: rpcOver(async (sql, values) => await asService(db, sql, values)),
      adapter: createStripeRecurringAdapter({ secretKey: FAKE_STRIPE_KEY }),
      opId: readRowId(op),
    });
  }

  const changed = await donorReads();
  await stripeCharges(banquet, BANQUET_DAY, 0);
  await stripeCharges(wells, WELLS_DAY, 0);

  const named = (request: string) =>
    request
      .replace(banquet.sub, "banquet")
      .replace(wells.sub, "wells")
      .replace(newCard.id, "the new card")
      .replace(banquet.customer, "the donor");

  return {
    oneCustomer: wells.customer === banquet.customer,
    atFirst,
    askedToChange,
    changed,
    afterTheNextPayments: await donorReads(),
    paid: (await donorScreen(db, banquet.donor))
      .flatMap(({ kept }) => kept.map(([name, cents]) => `${name} ${cents}`))
      .toSorted(),
    stripeWasTold: provider.told.map(named),
  };
}

const banquetOn = (card: string, change: string | null) => ({
  cents: 4000,
  card,
  change,
  next: "the next day 5",
});

const WELLS = {
  cents: 2500,
  card: "4242",
  change: null,
  next: "the next day 20",
};

const FORM =
  "setup_intents customer=the donor&payment_method_types[0]=card&usage=off_session";

const newCardOn = (gift: string) =>
  `subscriptions ${gift} default_payment_method=the new card&proration_behavior=none`;

const BOTH_GIFTS: unknown = expect.arrayContaining([
  newCardOn("banquet"),
  newCardOn("wells"),
]);

tellStory({
  title:
    "one card is replaced: two monthly gifts share it, and the donor changes one",
  expected: {
    oneCustomer: true,
    atFirst: { banquet: banquetOn("4242", null), wells: WELLS },
    askedToChange: { banquet: banquetOn("4242", "pending"), wells: WELLS },
    changed: { banquet: banquetOn("1881", "succeeded"), wells: WELLS },
    afterTheNextPayments: {
      banquet: banquetOn("1881", "succeeded"),
      wells: WELLS,
    },
    paid: [
      "Spring banquet 4000",
      "Spring banquet 4000",
      "Spring banquet 4000",
      "Wells 2500",
      "Wells 2500",
      "Wells 2500",
    ],
    stripeWasTold: [FORM, newCardOn("banquet")],
  },
  run,
  fault: "a new card is put on every monthly gift of the same donor",
  plant: async (db) => {
    await db.query(`
      create function private.planted_card() returns trigger
      language plpgsql security definer set search_path = '' as $$
      begin
        insert into public.recurring_provider_ops
        select (pg_catalog.jsonb_populate_record(new, pg_catalog.jsonb_build_object(
                 'id', pg_catalog.gen_random_uuid(), 'group_id', c.group_id, 'cohort_id', c.id,
                 'cohort_seq', 1000, 'idem_key', new.idem_key || ':planted',
                 'req_params', new.req_params || pg_catalog.jsonb_build_object('sub_id', l.sub_id)))).*
          from public.recurring_cohorts mine
          join public.recurring_cohorts c on c.customer_id = mine.customer_id and c.id <> mine.id
          join public.recurring_execution_legs l on l.cohort_id = c.id and l.is_current
         where mine.id = new.cohort_id;
        return null;
      end $$;
      create trigger zz_planted_card after insert on public.recurring_provider_ops
        for each row when (new.request_kind = 'set_payment_method' and pg_catalog.pg_trigger_depth() = 0)
        execute function private.planted_card()`);
  },
  expectedWithFault: {
    askedToChange: { wells: { card: "4242", change: "pending" } },
    changed: {
      banquet: { card: "1881" },
      wells: { card: "1881", change: "succeeded" },
    },
    afterTheNextPayments: { wells: { card: "1881" } },
    stripeWasTold: BOTH_GIFTS,
  },
});
