import type { Client } from "pg";

import { readCommand, readRows, readText } from "../issue-2681/postgres-result";
import {
  asCaller,
  person,
  requiredFixture,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { dayFrom, member } from "../issue-2685/al813-skip-harness";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import {
  deliverer,
  paidWith,
  providerEvent,
  renewalOf,
  serviceClient,
} from "../issue-2685/payment-events-harness";
import { donorScreen } from "./donor-screen";
import { readPrinted, readPrintedLines, receiptWorker } from "./receipt-worker";
import type { SampleOrganization } from "./sample-organization";
import { tellStory } from "./story";
import { asServiceRole } from "./webhook-client";

async function run(db: Client, sample: SampleOrganization) {
  const { kit, ours, finance } = sample;
  const receipts = receiptWorker(db, sample);
  const monthly = monthlyKit(db);

  const recipient = await person(db, ours, {
    link: true,
    worker: true,
    partyName: "Ruth Example",
  });

  const missionary = await member(
    db,
    ours.tenant,
    recipient.user,
    "missionary",
  );

  const gift = await monthly.signUp(ours, [
    { missionary: requiredFixture(recipient.worker), cents: 7319 },
  ]);

  const first = renewalOf(gift, dayFrom(-35), 60);
  const renewal = renewalOf(gift, dayFrom(-5), 60);

  const payments = new Map([
    [gift.firstInvoice, first.pi],
    [renewal.invoice.id, renewal.pi],
  ]);

  const stripeReports = deliverer(
    serviceClient(asServiceRole(db)),
    async ({ invoiceId }) =>
      await Promise.resolve(
        paidWith(invoiceId, requiredFixture(payments.get(invoiceId))),
      ),
  );

  async function postWhatWaits() {
    const waiting = await kit.rows(
      "select donation_id from public.staged_gifts where tenant_id=$1 and status<>'posted'",
      [ours.tenant],
    );

    for (const row of waiting) {
      await monthly.post(ours, finance, readText(row.donation_id));
    }
  }

  async function everybodySees() {
    await postWhatWaits();
    const pages = await receipts.work();

    const support = await asCaller(
      db,
      missionary,
      "select amount_cents::int as cents, is_recurring as monthly from public.missionary_recent_gifts()",
    );

    await role(db, null);

    return {
      donor: await donorScreen(db, gift.donor),
      missionary: readRows(support.rows),
      printed: pages.map((page) => [
        readPrinted(page)["Gift amount"],
        ...readPrintedLines(page),
      ]),
    };
  }

  const signedUp = await stripeReports(
    providerEvent(
      ours,
      "invoice.paid",
      {
        ...first.paid.object,
        id: gift.firstInvoice,
        billing_reason: "subscription_create",
      },
      first.paid.created,
    ),
  );

  const firstMonth = await everybodySees();

  const paymentReported = await stripeReports(
    providerEvent(
      ours,
      "payment_intent.succeeded",
      {
        id: renewal.pi,
        object: "payment_intent",
        amount: renewal.cents,
        amount_received: renewal.cents,
        currency: "usd",
        livemode: false,
        metadata: {},
        payment_details: { order_reference: renewal.invoice.id },
        status: "succeeded",
      },
      renewal.paidAt + 10,
    ),
  );

  const reported = await stripeReports(renewal.paid);
  const secondMonth = await everybodySees();

  const sameReportAgain = await stripeReports(renewal.paid);

  const anotherReportOfIt = await stripeReports(
    providerEvent(
      ours,
      "invoice.paid",
      renewal.paid.object,
      renewal.paid.created + 5,
    ),
  );

  const afterItWasReportedAgain = await everybodySees();

  const staffList = await asCaller(
    db,
    finance,
    "select public.parked_provider_work(null,null,50) r",
  );

  return {
    answers: [
      signedUp,
      paymentReported,
      reported,
      sameReportAgain,
      anotherReportOfIt,
    ].map(({ status, outcome }) => `${status} ${String(outcome)}`),
    firstMonth,
    secondMonth,
    afterItWasReportedAgain,
    waitsForStaff: readCommand(staffList.rows[0]).items,
  };
}

const GIFT = { given: 7319, refunded: 0, kept: [["Ruth Example", 7319]] };

const SUPPORT = { cents: 7319, monthly: true };

const RECEIPT = ["$73.19", "Ruth Example $73.19"];

tellStory({
  title: "a renewal of 73.19 a month to one missionary arrives twice",
  expected: {
    answers: [
      "200 applied",
      "200 handled_by_invoice",
      "200 applied",
      "200 processed",
      "200 already_recorded",
    ],
    firstMonth: { donor: [GIFT], missionary: [SUPPORT], printed: [RECEIPT] },
    secondMonth: {
      donor: [GIFT, GIFT],
      missionary: [SUPPORT, SUPPORT],
      printed: [RECEIPT],
    },
    afterItWasReportedAgain: {
      donor: [GIFT, GIFT],
      missionary: [SUPPORT, SUPPORT],
      printed: [],
    },
    waitsForStaff: [],
  },
  run,
  fault: "Core forgets which invoice and which payment it has already booked",
  plant: async (db) => {
    await db.query(`
      drop index public.recurring_invoice_effects_terminal;
      create function private.planted_forgetting() returns trigger
      language plpgsql security definer set search_path = '' as $$
      declare
        forgotten text := pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '');
      begin
        perform pg_catalog.set_config('session_replication_role', 'replica', true);
        update public.recurring_invoices
           set invoice_id = 'in_' || forgotten, pi_id = 'pi_' || forgotten
         where id = new.id;
        update public.recurring_occurrences
           set period_start = period_start - interval '1 day' * (select count(*) from public.recurring_invoices)
         where id = new.occurrence_id;
        update public.donations
           set stripe_payment_intent_id = 'pi_' || forgotten
         where id = new.donation_id;
        perform pg_catalog.set_config('session_replication_role', 'origin', true);
        return null;
      end $$;
      create trigger zz_planted_forgetting after update of donation_id on public.recurring_invoices
        for each row when (new.donation_id is not null and new.reason = 'subscription_cycle')
        execute function private.planted_forgetting()`);
  },
  expectedWithFault: {
    afterItWasReportedAgain: {
      donor: [GIFT, GIFT, GIFT],
      missionary: [SUPPORT, SUPPORT, SUPPORT],
      printed: [RECEIPT],
    },
  },
});
