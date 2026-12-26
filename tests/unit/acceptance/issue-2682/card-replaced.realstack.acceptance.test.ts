import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect, onTestFinished, vi } from "vitest";

import { VerifiedDonorCommitment } from "../../../../packages/api/src/donate/recurring-contract";
import type { VerifiedDonorCommitmentRow } from "../../../../packages/api/src/donate/recurring-contract";
import { runRecurringOperation } from "../../../../packages/api/src/donate/recurring-operations/run";
import { createStripeRecurringAdapter } from "../../../../packages/api/src/donate/recurring-operations/stripe-adapter";
import { donorRecurring } from "../../../../packages/api/src/donor-portal/recurring";
import { asCaller, requiredFixture } from "../issue-2681/wp8a-rest2a-harness";
import { asService, dayFrom } from "../issue-2685/al813-skip-harness";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import type { Monthly } from "../issue-2685/al695-signup-terms-harness";
import {
  deliverer,
  paidWith,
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

const cardOf = (last4: string, customer: string) => ({
  id: stripeId("pm"),
  object: "payment_method",
  type: "card",
  customer,
  card: { brand: "visa", last4, exp_month: 5, exp_year: 2031 },
});

type Card = ReturnType<typeof cardOf>;

function stripeWith(newCard: Card) {
  const cards = new Map<string, Card>();
  const setup = stripeId("seti");
  const asked: string[] = [];

  const answer = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(new Request(input).url);
    const body = new URLSearchParams(await new Response(init?.body).text());
    asked.push(`${init?.method} ${pathname}`);

    if (pathname.startsWith("/v1/setup_intents")) {
      return Response.json({
        id: setup,
        object: "setup_intent",
        livemode: false,
        client_secret: `${setup}_secret`,
        status: "succeeded",
        usage: "off_session",
        customer: newCard.customer,
        payment_method: newCard,
      });
    }

    const id = pathname.replace("/v1/subscriptions/", "");

    if (
      !cards.has(id) ||
      body.get("default_payment_method") !== newCard.id ||
      body.get("proration_behavior") !== "none"
    ) {
      throw new Error(`Unexpected request to Stripe: ${pathname}`);
    }

    cards.set(id, newCard);

    return Response.json({
      id,
      object: "subscription",
      livemode: false,
      default_payment_method: newCard.id,
    });
  };

  return { answer, asked, cards, setup };
}

async function run(db: Client, sample: SampleOrganization) {
  const { ours } = sample;
  const monthly = monthlyKit(db);
  const giver = await monthly.newGiver(ours);

  const banquet = await monthly.signUp(
    ours,
    [{ fund: ours.fund, cents: 4000 }],
    { giver },
  );

  const oldCard = cardOf("4242", banquet.customer);
  const stripe = stripeWith(cardOf("1881", banquet.customer));
  const payments = new Map<string, { pi: string; card: Card }>();

  const stripeReports = deliverer(
    serviceClient(asServiceRole(db)),
    async ({ invoiceId }) => {
      const { pi, card } = requiredFixture(payments.get(invoiceId));

      return await Promise.resolve({
        ...paidWith(invoiceId, pi),
        payment_method: card,
      });
    },
  );

  async function stripeCharges(gift: Monthly, daysAgo: number) {
    const { paid, invoice, pi } = renewalOf(gift, dayFrom(-daysAgo), 60);
    const card = stripe.cards.get(gift.sub);
    const id = card ? invoice.id : gift.firstInvoice;
    payments.set(id, { pi, card: card ?? oldCard });

    if (!card) {
      stripe.cards.set(gift.sub, oldCard);
    }

    const { outcome } = await stripeReports(
      providerEvent(
        ours,
        "invoice.paid",
        {
          ...paid.object,
          id,
          billing_reason: card ? "subscription_cycle" : "subscription_create",
        },
        paid.created,
      ),
    );

    expect(outcome).toBe("applied");
  }

  await stripeCharges(banquet, 65);

  const wells = await monthly.signUp(
    ours,
    [{ fund: await monthly.orgFund(ours, { name: "Wells" }), cents: 2500 }],
    { giver },
  );

  await stripeCharges(wells, 64);

  const adapter = createStripeRecurringAdapter({
    secretKey: "sk_test_provider_fake",
  });

  const portal = donorRecurring({
    tenantId: ours.tenant,
    rpc: rpcOver(
      async (sql, values) => await asCaller(db, banquet.donor, sql, values),
    ),
    adapter,
  });

  const monthlyGift = async ({ group }: Monthly) =>
    requiredFixture(
      VerifiedDonorCommitment.array()
        .parse(await portal.list())
        .find((gift) => gift.group_id === group),
    );

  const before = {
    banquet: await monthlyGift(banquet),
    wells: await monthlyGift(wells),
  };

  const seen = (
    gift: VerifiedDonorCommitmentRow,
    earlier: VerifiedDonorCommitmentRow,
  ) => ({
    cents: gift.amount_cents,
    card: gift.pm_last4,
    change: gift.card_change,
    sameDay: gift.next_date === earlier.next_date,
  });

  const donorReads = async () => ({
    banquet: seen(await monthlyGift(banquet), before.banquet),
    wells: seen(await monthlyGift(wells), before.wells),
  });

  const { revision } = before.banquet;
  const atFirst = await donorReads();
  vi.stubGlobal("fetch", stripe.answer);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });

  const setup = await portal.setup(banquet.group, { revision });

  const saved = await portal.confirm(banquet.group, {
    revision,
    key: randomUUID(),
    setupId: setup.setupId,
    setupIntentId: setup.setupIntentId,
  });

  const askedToChange = await donorReads();
  await stripeCharges(banquet, 35);

  await runRecurringOperation({
    rpc: rpcOver(async (sql, values) => await asService(db, sql, values)),
    adapter,
    opId: saved.op_id,
  });

  const changed = await donorReads();
  await stripeCharges(wells, 34);
  await stripeCharges(banquet, 5);
  await stripeCharges(wells, 4);

  const named = (request: string) =>
    request
      .replace(banquet.sub, "banquet")
      .replace(wells.sub, "wells")
      .replace(stripe.setup, "card form");

  return {
    oneCustomer: wells.customer === banquet.customer,
    atFirst,
    askedToChange,
    changed,
    aMonthLater: await donorReads(),
    paid: (await donorScreen(db, banquet.donor)).flatMap(({ kept }) => kept),
    chargedTo: [...payments.values()].map(({ card }) => card.card.last4),
    askedOfStripe: stripe.asked.map(named),
  };
}

const banquetOn = (card: string, change: string | null) => ({
  cents: 4000,
  card,
  change,
  sameDay: true,
});

const WELLS = { cents: 2500, card: "4242", change: null, sameDay: true };

tellStory({
  title:
    "one card is replaced: two monthly gifts share it, and the donor changes one",
  expected: {
    oneCustomer: true,
    atFirst: { banquet: banquetOn("4242", null), wells: WELLS },
    askedToChange: { banquet: banquetOn("4242", "pending"), wells: WELLS },
    changed: { banquet: banquetOn("1881", "succeeded"), wells: WELLS },
    aMonthLater: { banquet: banquetOn("1881", "succeeded"), wells: WELLS },
    paid: [
      ["Wells", 2500],
      ["Spring banquet", 4000],
      ["Wells", 2500],
      ["Spring banquet", 4000],
      ["Wells", 2500],
      ["Spring banquet", 4000],
    ],
    chargedTo: ["4242", "4242", "4242", "4242", "1881", "4242"],
    askedOfStripe: [
      "POST /v1/setup_intents",
      "GET /v1/setup_intents/card form",
      "GET /v1/setup_intents/card form",
      "POST /v1/subscriptions/banquet",
    ],
  },
  run,
  fault: "a new card replaces the old one on every monthly gift that uses it",
  plant: async (db) => {
    await db.query(`
      create function private.planted_card() returns trigger
      language plpgsql security definer set search_path = '' as $$
      begin
        update public.recurring_cohorts
           set default_pm_id = new.default_pm_id, pm_last4 = new.pm_last4
         where tenant_id = new.tenant_id and customer_id = new.customer_id
           and default_pm_id = old.default_pm_id;
        return null;
      end $$;
      create trigger zz_planted_card after update of default_pm_id on public.recurring_cohorts
        for each row when (old.default_pm_id is distinct from new.default_pm_id)
        execute function private.planted_card()`);
  },
  expectedWithFault: {
    changed: {
      banquet: { card: "1881" },
      wells: { card: "1881" },
    },
  },
});
