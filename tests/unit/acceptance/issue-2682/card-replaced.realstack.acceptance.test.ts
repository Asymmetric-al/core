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
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { asCaller, requiredFixture } from "../issue-2681/wp8a-rest2a-harness";
import { asService, giftDay, rowsOf } from "../issue-2685/al813-skip-harness";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import type { Monthly } from "../issue-2685/al695-signup-terms-harness";
import {
  deliverer,
  providerEvent,
  renewalOf,
  serviceClient,
  stripeId,
} from "../issue-2685/payment-events-harness";
import type {
  ProviderEvent,
  Renewal,
} from "../issue-2685/payment-events-harness";
import { donorScreen } from "./donor-screen";
import { rpcOver } from "./rpc";
import type { SampleOrganization } from "./sample-organization";
import { tellStory } from "./story";
import type { Story } from "./story";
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
  const charged: string[] = [];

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

    if (what === "invoices" && request.method === "POST") {
      return Response.json(
        { error: { type: "api_error", message: "Try again later." } },
        { status: 503 },
      );
    }

    return Response.json(answerTo(what, id, [...searchParams.values()]));
  };

  function simulatePaidInvoice(sub: string, invoice: JsonObject, pi: string) {
    const { id: method, card } = requiredFixture(cards.get(sub));
    charged.push(`${sub} ${readInteger(invoice.amount_paid)} on ${card.last4}`);
    invoices.set(readText(invoice.id), (expand) => ({
      ...invoice,
      parent: {
        type: "subscription_details",
        subscription_details: {
          subscription: expand.includes(CARD_OF)
            ? {
                id: sub,
                object: "subscription",
                default_payment_method: requiredFixture(cards.get(sub)),
              }
            : sub,
        },
      },
      payments: {
        object: "list",
        data: [
          {
            id: `inpay_${pi.slice(3)}`,
            object: "invoice_payment",
            status: "paid",
            payment: {
              type: "payment_intent",
              payment_intent: expand.includes(PAID_WITH)
                ? { id: pi, object: "payment_intent", payment_method: method }
                : pi,
            },
          },
        ],
      },
    }));
  }

  return { answer, told, charged, cards, simulatePaidInvoice };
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

const OCCURRENCES = {
  draft: "invoiced",
  open: "invoiced",
  payment_failed: "failed",
  paid: "paid",
} as const;

type ReportedPayment = Pick<Renewal<Monthly>, "paid" | "paidAt" | "pi"> & {
  opening?: ProviderEvent[];
  daysLate?: number;
};

function daysAfter(date: string, days: number) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);

  return day.toISOString().slice(0, 10);
}

function billsFor(today: string, gift: Monthly, day: number, cents: number) {
  return (
    month: "signup" | -1 | 0 | 1,
    { paid, paidAt, pi, opening = [], daysLate = 0 }: ReportedPayment,
    status: keyof typeof OCCURRENCES = "paid",
  ) => {
    const signup = month === "signup";
    const date = monthsFromNext(today, day, signup ? -2 : month);
    const id = signup ? gift.firstInvoice : readText(paid.object.id);
    const settled = status === "paid";
    const events = settled ? [...opening, paid] : opening;

    return {
      group_id: gift.group,
      sub_id: gift.sub,
      invoice_id: id,
      reason: signup ? "subscription_create" : "subscription_cycle",
      scheduled_date: signup ? today : date,
      occurrence: OCCURRENCES[status],
      expected_cents: cents,
      invoice_status: status,
      due_cents: cents,
      paid_cents: settled ? cents : 0,
      pi_id: settled ? pi : null,
      effects: events.map((event) => ({
        kind: event.type.slice("invoice.".length),
        at: event.created,
        event: event.id,
        invoice: id,
        cents,
      })),
      donation: settled
        ? {
            status: "completed",
            payment: pi,
            cents,
            gift_payment: pi,
            gift_cents: cents,
            gift_date: daysAfter(date, daysLate),
            paid_at: paidAt,
            event: paid.id,
          }
        : null,
    };
  };
}

type Bill = ReturnType<ReturnType<typeof billsFor>>;

async function invoiceState(db: Client, tenant: string, expected: Bill[]) {
  const invoices = await rowsOf(
    db,
    `select i.group_id, l.sub_id, i.invoice_id, i.reason, i.invoice_status, i.pi_id,
            i.due_cents::int, i.paid_cents::int, o.scheduled_date::text,
            o.status as occurrence, o.expected_cents::int,
            (select jsonb_agg(jsonb_build_object(
               'kind', fx.effect_kind, 'at', extract(epoch from fx.provider_at),
               'event', e.stripe_event_id, 'invoice', fx.invoice_id, 'cents', fx.amount_cents)
               order by fx.provider_at)
               from public.recurring_invoice_effects fx
               left join public.stripe_connect_events e on (e.tenant_id, e.id) = (fx.tenant_id, fx.event_id)
              where (fx.tenant_id, fx.inv_row_id) = (i.tenant_id, i.id)) as effects,
            case when i.donation_id is not null then jsonb_build_object(
              'status', d.status, 'payment', d.stripe_payment_intent_id, 'cents', d.amount,
              'gift_payment', g.stripe_payment_intent_id, 'gift_cents', g.amount,
              'gift_date', g.gift_date, 'paid_at', extract(epoch from g.paid_at),
              'event', g.stripe_event_id) end as donation
       from public.recurring_invoices i
       left join public.recurring_execution_legs l on (l.tenant_id, l.id) = (i.tenant_id, i.leg_id)
       left join public.recurring_occurrences o
         on (o.tenant_id, o.id, o.leg_id) = (i.tenant_id, i.occurrence_id, i.leg_id)
       left join public.donations d on (d.tenant_id, d.id) = (i.tenant_id, i.donation_id)
       left join public.staged_gifts g on (g.tenant_id, g.donation_id) = (d.tenant_id, d.id)
      where i.tenant_id = $1 order by i.invoice_id collate "C"`,
    [tenant],
  );

  expect(
    invoices,
    "Each scheduled gift keeps its own invoice, dated effects and single payment through replacement and replay",
  ).toEqual(
    expected.toSorted((a, b) => (a.invoice_id < b.invoice_id ? -1 : 1)),
  );

  const [totals] = await rowsOf(
    db,
    `select (select count(*)::int from public.recurring_occurrences where tenant_id = $1) as occurrences,
            (select count(*)::int from public.donations where tenant_id = $1) as donations,
            count(*)::int as gifts, count(distinct stripe_payment_intent_id)::int as payments,
            sum(amount)::int as cents
       from public.staged_gifts where tenant_id = $1`,
    [tenant],
  );

  return readRow(totals);
}

const HOUR = 3600;

const WAITING = {
  draft: { told: 1, daysLate: 0 },
  open: { told: 2, daysLate: 0 },
  payment_failed: { told: 3, daysLate: 2 },
} as const;

type Waiting = keyof typeof WAITING;

async function run(db: Client, sample: SampleOrganization, waitingAs: Waiting) {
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

  async function simulatePayment(
    gift: Monthly,
    day: number,
    months: number,
    reason = "subscription_cycle",
  ) {
    const { paid, paidAt, invoice, pi } = renewalOf(
      gift,
      monthsFromNext(today, day, months),
      60,
    );

    const id = reason === "subscription_cycle" ? invoice.id : gift.firstInvoice;
    const object = { ...paid.object, id, billing_reason: reason };
    provider.simulatePaidInvoice(gift.sub, object, pi);

    const event = providerEvent(ours, "invoice.paid", object, paid.created);
    const { outcome } = await stripeReports(event);

    expect(outcome).toBe("applied");

    return { paid: event, pi, paidAt };
  }

  async function signedUp(gift: Monthly, day: number) {
    await givenOn(gift, day);
    provider.cards.set(gift.sub, oldCard);

    return await simulatePayment(gift, day, -2, "subscription_create");
  }

  const banquetSignup = await signedUp(banquet, BANQUET_DAY);

  const wells = await monthly.signUp(
    ours,
    [{ fund: await monthly.orgFund(ours, { name: "Wells" }), cents: 2500 }],
    { giver },
  );

  const wellsSignup = await signedUp(wells, WELLS_DAY);
  const previousBanquet = await simulatePayment(banquet, BANQUET_DAY, -1);
  const previousWells = await simulatePayment(wells, WELLS_DAY, -1);

  const banquetBill = billsFor(today, banquet, BANQUET_DAY, 4000);
  const wellsBill = billsFor(today, wells, WELLS_DAY, 2500);

  const history = [
    banquetBill("signup", banquetSignup),
    wellsBill("signup", wellsSignup),
    banquetBill(-1, previousBanquet),
    wellsBill(-1, previousWells),
  ];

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

  const { told, daysLate } = WAITING[waitingAs];

  const { invoice, pi, paid, paidAt } = renewalOf(
    banquet,
    monthsFromNext(today, BANQUET_DAY, 0),
    HOUR + daysLate * 24 * HOUR,
  );

  const unpaid = { ...invoice, status: "open" };

  const lifecycle = [
    providerEvent(ours, "invoice.created", invoice, invoice.created),
    providerEvent(ours, "invoice.finalized", unpaid, invoice.created + 30),
    ...(waitingAs === "payment_failed"
      ? [
          providerEvent(
            ours,
            "invoice.payment_failed",
            unpaid,
            invoice.created + 60,
          ),
        ]
      : []),
  ];

  const reports: Awaited<ReturnType<typeof stripeReports>>[] = [];

  async function reported(events: ProviderEvent[]) {
    for (const event of events) {
      reports.push(await stripeReports(event));
    }
  }

  const earlier = lifecycle.slice(0, told);
  await reported(earlier);
  const pending = { pi, paid, paidAt, daysLate };

  const unsettled = [
    ...history,
    banquetBill(0, { ...pending, opening: earlier }, waitingAs),
  ];

  const beforeChange = await invoiceState(db, ours.tenant, unsettled);
  const whileWaiting = await donorReads();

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
  const afterChange = await invoiceState(db, ours.tenant, unsettled);
  const chargedByTheChange = provider.charged.length - history.length;
  await reported(lifecycle.slice(told));
  provider.simulatePaidInvoice(banquet.sub, paid.object, pi);

  const again = (event: ProviderEvent) => ({
    ...event,
    id: stripeId("evt"),
    created: event.created + 5,
  });

  await reported([paid, paid, again(paid), again(previousBanquet.paid)]);

  const throughReplay = [
    ...history,
    banquetBill(0, { ...pending, opening: lifecycle }),
  ];

  const afterReplay = await invoiceState(db, ours.tenant, throughReplay);
  const readAgain = await donorReads();
  const nextWells = await simulatePayment(wells, WELLS_DAY, 0);
  const throughNextPayments = [...throughReplay, wellsBill(0, nextWells)];
  const nextBooks = await invoiceState(db, ours.tenant, throughNextPayments);
  const afterTheNextPayments = await donorReads();
  const followingBanquet = await simulatePayment(banquet, BANQUET_DAY, 1);
  const followingWells = await simulatePayment(wells, WELLS_DAY, 1);

  const named = (request: string) =>
    request
      .replace(banquet.sub, "banquet")
      .replace(wells.sub, "wells")
      .replace(newCard.id, "the new card")
      .replace(invoice.id, "the failed invoice")
      .replace(banquet.customer, "the donor");

  return {
    oneCustomer: wells.customer === banquet.customer,
    atFirst,
    askedToChange,
    reports: reports.map(
      ({ status, outcome }) => `${status} ${String(outcome)}`,
    ),
    beforeChange,
    whileWaiting,
    afterChange,
    changed,
    chargedByTheChange,
    afterReplay,
    readAgain,
    nextBooks,
    afterTheNextPayments,
    followingMonth: await donorReads(),
    finalBooks: await invoiceState(db, ours.tenant, [
      ...throughNextPayments,
      banquetBill(1, followingBanquet),
      wellsBill(1, followingWells),
    ]),
    paid: (await donorScreen(db, banquet.donor)).toSorted(
      (a, b) => b.given - a.given,
    ),
    stripeWasTold: provider.told.map(named),
    stripeCharged: provider.charged.map(named),
    providerWork: await monthly.rows(
      `select request_kind, status from public.recurring_provider_ops
        where tenant_id = $1 order by request_kind`,
      [ours.tenant],
    ),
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

const BANQUET_GIFT = {
  given: 4000,
  refunded: 0,
  kept: [["Spring banquet", 4000]],
};

const WELLS_GIFT = { given: 2500, refunded: 0, kept: [["Wells", 2500]] };

const UNPAID = {
  occurrences: 5,
  donations: 4,
  gifts: 4,
  payments: 4,
  cents: 13_000,
};

const FORM =
  "setup_intents customer=the donor&payment_method_types[0]=card&usage=off_session";

const newCardOn = (gift: string) =>
  `subscriptions ${gift} default_payment_method=the new card&proration_behavior=none`;

const BOTH_GIFTS: unknown = expect.arrayContaining([
  newCardOn("banquet"),
  newCardOn("wells"),
]);

const STOP = {
  lifecycle: ["payment_failed"],
  told: ["invoices the failed invoice auto_advance=false"],
  work: [
    { request_kind: "disable_invoice_auto_advance", status: "retry_wait" },
  ],
};

const replacedWhile = (
  waitingAs: Waiting,
  title: string,
  { lifecycle = [], told = [], work = [] }: Partial<typeof STOP>,
): Story => ({
  title: `one of two monthly gifts sharing a card gets a new one while its invoice ${title}`,
  expected: {
    oneCustomer: true,
    atFirst: { banquet: banquetOn("4242", null), wells: WELLS },
    askedToChange: { banquet: banquetOn("4242", "pending"), wells: WELLS },
    reports: [
      "200 recorded",
      "200 recorded",
      ...lifecycle.map(() => "200 recorded"),
      "200 applied",
      "200 processed",
      "200 already_recorded",
      "200 already_recorded",
    ],
    beforeChange: UNPAID,
    whileWaiting: { banquet: banquetOn("4242", "pending"), wells: WELLS },
    afterChange: UNPAID,
    changed: { banquet: banquetOn("1881", "succeeded"), wells: WELLS },
    chargedByTheChange: 0,
    readAgain: { banquet: banquetOn("1881", "succeeded"), wells: WELLS },
    afterReplay: {
      occurrences: 5,
      donations: 5,
      gifts: 5,
      payments: 5,
      cents: 17_000,
    },
    nextBooks: {
      occurrences: 6,
      donations: 6,
      gifts: 6,
      payments: 6,
      cents: 19_500,
    },
    afterTheNextPayments: {
      banquet: banquetOn("1881", "succeeded"),
      wells: WELLS,
    },
    followingMonth: { banquet: banquetOn("1881", "succeeded"), wells: WELLS },
    finalBooks: {
      occurrences: 8,
      donations: 8,
      gifts: 8,
      payments: 8,
      cents: 26_000,
    },
    paid: [
      BANQUET_GIFT,
      BANQUET_GIFT,
      BANQUET_GIFT,
      BANQUET_GIFT,
      WELLS_GIFT,
      WELLS_GIFT,
      WELLS_GIFT,
      WELLS_GIFT,
    ],
    stripeWasTold: [FORM, ...told, newCardOn("banquet")],
    stripeCharged: [
      "banquet 4000 on 4242",
      "wells 2500 on 4242",
      "banquet 4000 on 4242",
      "wells 2500 on 4242",
      "banquet 4000 on 1881",
      "wells 2500 on 4242",
      "banquet 4000 on 1881",
      "wells 2500 on 4242",
    ],
    providerWork: [
      { request_kind: "create_subscription", status: "linked" },
      { request_kind: "create_subscription", status: "linked" },
      ...work,
      { request_kind: "set_payment_method", status: "linked" },
    ],
  },
  run: async (db, sample) => await run(db, sample, waitingAs),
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
    stripeCharged: [
      "banquet 4000 on 4242",
      "wells 2500 on 4242",
      "banquet 4000 on 4242",
      "wells 2500 on 4242",
      "banquet 4000 on 1881",
      "wells 2500 on 1881",
      "banquet 4000 on 1881",
      "wells 2500 on 1881",
    ],
  },
});

tellStory(replacedWhile("draft", "is a draft", {}));

tellStory(replacedWhile("open", "is open", {}));

tellStory(
  replacedWhile(
    "payment_failed",
    "has failed and Stripe retries it before Core can stop that",
    STOP,
  ),
);
