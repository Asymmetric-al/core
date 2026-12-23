import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { createStripeRecurringAdapter } from "../../packages/api/src/donate/recurring-operations/stripe-adapter.ts";
import { SKIP_RESUME_DAYS } from "../../packages/api/src/donate/recurring-operations/skip-window.ts";
import { createStripeClient } from "../../packages/api/src/stripe/client.ts";
import {
  StripeLiveModeRefusedError,
  assertStripeTestModeKey,
} from "../../packages/api/src/stripe/test-mode-key.ts";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { redactor } from "./run-giving-stripe-test-proof.mts";

export const PROOF_FLAG = "RECURRING_CONTROLS_STRIPE_TEST_PROOF";
export const PROOF_ACCOUNT_MARK = "core_proof";

type StripeClient = ReturnType<typeof createStripeClient>;

type Adapter = ReturnType<typeof createStripeRecurringAdapter>;

type Subscription = Awaited<
  ReturnType<StripeClient["subscriptions"]["retrieve"]>
>;

type Invoice = Awaited<
  ReturnType<StripeClient["invoices"]["list"]>
>["data"][number];

type Account = Awaited<
  ReturnType<StripeClient["accounts"]["list"]>
>["data"][number];

export type Check = { fact: string; held: boolean; seen: string };

export type CaseResult = {
  name: string;
  checks: Check[];
  error?: string;
};

export type ProofDeps = {
  createStripe: (secretKey: string) => StripeClient;
  createAdapter: (secretKey: string) => Adapter;
  pause: (ms: number) => Promise<void>;
  print: (text: string) => void;
};

const START = "2027-01-10T15:00:00Z";
const FIRST_RENEWAL = "2027-02-10T15:00:00Z";
const SECOND_RENEWAL = "2027-03-10T15:00:00Z";
const GIVING_TZ = "America/New_York";
const LINE_CENTS = [5000, 2500];
const GIFT_CENTS = 7500;
const CLOCK_POLLS = 200;

const firstPayment = z.object({
  latest_invoice: z.object({
    payments: z.object({
      data: z.tuple([
        z.object({ payment: z.object({ payment_intent: z.string() }) }),
      ]),
    }),
  }),
});

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

const isoOf = (moment: number | null | undefined) =>
  moment === null || moment === undefined
    ? "none"
    : new Date(moment * 1000).toISOString();

export function readProofSettings(env: NodeJS.ProcessEnv) {
  if (env[PROOF_FLAG] !== "1") {
    throw new Error(
      `${PROOF_FLAG}=1 is required: this proof calls Stripe's TEST API and runs only when asked`,
    );
  }

  return { secretKey: assertStripeTestModeKey(env.STRIPE_SECRET_KEY ?? "") };
}

export function chooseProofAccount(
  accounts: readonly Pick<Account, "id" | "metadata">[],
) {
  const chosen = accounts.findLast((entry) =>
    Boolean(entry.metadata?.[PROOF_ACCOUNT_MARK]),
  );

  if (!chosen) {
    throw new Error(
      `No connected TEST account carries the metadata ${PROOF_ACCOUNT_MARK}: the proof writes to no other account`,
    );
  }

  return chosen.id;
}

function fact(name: string, held: boolean, seen: unknown): Check {
  return { fact: name, held, seen: String(seen) };
}

async function proofRun(
  stripe: StripeClient,
  account: string,
  name: string,
  pause: ProofDeps["pause"],
) {
  const options = { stripeAccount: account };

  const clock = await stripe.testHelpers.testClocks.create(
    { frozen_time: seconds(START), name: `core al813 ${name}` },
    options,
  );

  let product: string | undefined;

  async function end() {
    const undone = await Promise.allSettled([
      stripe.testHelpers.testClocks.del(clock.id, {}, options),
      ...(product
        ? [stripe.products.update(product, { active: false }, options)]
        : []),
    ]);

    if (undone.some((entry) => entry.status === "rejected")) {
      throw new Error(
        `${name}: the test clock ${clock.id} or its product was not cleaned up`,
      );
    }
  }

  async function begin() {
    const customer = await stripe.customers.create(
      { test_clock: clock.id },
      options,
    );

    const made = await stripe.products.create(
      { name: "Core monthly gift proof" },
      options,
    );

    product = made.id;

    const created = await stripe.subscriptions.create(
      {
        customer: customer.id,
        payment_behavior: "default_incomplete",
        payment_settings: {
          payment_method_types: ["card"],
          save_default_payment_method: "on_subscription",
        },
        items: LINE_CENTS.map((cents) => ({
          price_data: {
            product: made.id,
            currency: "usd",
            unit_amount: cents,
            recurring: { interval: "month" as const },
          },
        })),
        expand: ["latest_invoice.payments"],
      },
      options,
    );

    const intent =
      firstPayment.parse(created).latest_invoice.payments.data[0].payment
        .payment_intent;

    await stripe.paymentIntents.confirm(
      intent,
      { payment_method: "pm_card_visa", return_url: "https://example.org" },
      options,
    );

    return { customer: customer.id, subscription: created.id };
  }

  async function advance(iso: string) {
    await stripe.testHelpers.testClocks.advance(
      clock.id,
      { frozen_time: seconds(iso) },
      options,
    );

    for (let poll = 0; poll < CLOCK_POLLS; poll += 1) {
      const now = await stripe.testHelpers.testClocks.retrieve(
        clock.id,
        {},
        options,
      );

      if (now.status === "ready") {
        return;
      }

      if (now.status === "internal_failure") {
        throw new Error(`${name}: Stripe could not move the test clock`);
      }

      await pause(1500);
    }

    throw new Error(`${name}: the test clock did not become ready`);
  }

  async function read(gift: { customer: string; subscription: string }) {
    const [subscription, invoices, charges] = await Promise.all([
      stripe.subscriptions.retrieve(gift.subscription, {}, options),
      stripe.invoices.list(
        { subscription: gift.subscription, limit: 20 },
        options,
      ),
      stripe.charges.list({ customer: gift.customer, limit: 50 }, options),
    ]);

    return {
      subscription,
      invoices: invoices.data,
      paid: charges.data.filter((entry) => entry.status === "succeeded").length,
    };
  }

  return { options, end, begin, advance, read };
}

type Run = Awaited<ReturnType<typeof proofRun>>;

type State = Awaited<ReturnType<Run["read"]>>;

const invoiceOf = (state: State, renewal: string): Invoice | undefined =>
  state.invoices.find((entry) => entry.created === seconds(renewal));

const paidInvoice = (invoice: Invoice | undefined) =>
  invoice?.status === "paid" && invoice.amount_paid === GIFT_CENTS;

const voidInvoice = (invoice: Invoice | undefined) =>
  invoice?.status === "void" && invoice.amount_paid === 0;

const describeInvoice = (invoice: Invoice | undefined) =>
  invoice
    ? `${invoice.status}, due ${invoice.amount_due}, paid ${invoice.amount_paid}`
    : "no invoice";

const describePause = (subscription: Subscription) =>
  subscription.pause_collection
    ? `${subscription.pause_collection.behavior} until ${isoOf(subscription.pause_collection.resumes_at)}`
    : "none";

type CaseTools = {
  run: Run;
  stripe: StripeClient;
  skip: (
    gift: { subscription: string },
    date: string,
  ) => ReturnType<Adapter["skipOccurrence"]>;
};

const CASES = {
  async "a skipped gift is voided and the next one is taken"({ run, skip }) {
    const gift = await run.begin();
    await run.advance("2027-01-20T12:00:00Z");
    const before = await run.read(gift);
    const answer = await skip(gift, "2027-02-10");
    const again = await skip(gift, "2027-02-10");
    const set = await run.read(gift);
    await run.advance("2027-02-10T17:30:00Z");
    const skipped = await run.read(gift);
    await run.advance("2027-02-24T17:00:00Z");
    const resumed = await run.read(gift);
    await run.advance("2027-03-10T17:30:00Z");
    const next = await run.read(gift);
    const resumesAt = seconds(FIRST_RENEWAL) + SKIP_RESUME_DAYS * 86_400;

    return [
      fact("the skip is set", answer.result === "succeeded", answer.result),
      fact(
        "asking twice changes nothing",
        again.result === "succeeded",
        again.result,
      ),
      fact(
        "collection stops until 14 days after the date",
        set.subscription.pause_collection?.behavior === "void" &&
          set.subscription.pause_collection.resumes_at === resumesAt,
        describePause(set.subscription),
      ),
      fact(
        "the gift stays active with the same day of the month",
        set.subscription.status === "active" &&
          next.subscription.status === "active" &&
          next.subscription.billing_cycle_anchor ===
            before.subscription.billing_cycle_anchor,
        `${next.subscription.status}, ${isoOf(next.subscription.billing_cycle_anchor)}`,
      ),
      fact(
        "the skipped date's invoice is void with nothing paid",
        voidInvoice(invoiceOf(skipped, FIRST_RENEWAL)) && skipped.paid === 1,
        describeInvoice(invoiceOf(skipped, FIRST_RENEWAL)),
      ),
      fact(
        "nothing is taken when collection starts again",
        resumed.subscription.pause_collection === null &&
          voidInvoice(invoiceOf(resumed, FIRST_RENEWAL)) &&
          resumed.paid === 1,
        `${describePause(resumed.subscription)}, ${resumed.paid} payment`,
      ),
      fact(
        "the gift after it is one ordinary payment",
        paidInvoice(invoiceOf(next, SECOND_RENEWAL)) && next.paid === 2,
        describeInvoice(invoiceOf(next, SECOND_RENEWAL)),
      ),
    ];
  },

  async "a pause that ends too early still charges"({ run, stripe }) {
    const gift = await run.begin();
    await run.advance("2027-01-20T12:00:00Z");
    await stripe.subscriptions.update(
      gift.subscription,
      {
        pause_collection: {
          behavior: "void",
          resumes_at: seconds(FIRST_RENEWAL) + 20 * 60,
        },
      },
      run.options,
    );
    await run.advance("2027-02-10T17:30:00Z");
    const after = await run.read(gift);
    const invoice = invoiceOf(after, FIRST_RENEWAL);

    return [
      fact(
        "a pause ending 20 minutes after the date takes the gift",
        paidInvoice(invoice) && after.paid === 2,
        describeInvoice(invoice),
      ),
    ];
  },

  async "a skip asked after the date began is refused"({ run, skip }) {
    const gift = await run.begin();
    await run.advance("2027-02-10T15:20:00Z");
    const answer = await skip(gift, "2027-02-10");
    const set = await run.read(gift);
    await run.advance("2027-02-10T17:30:00Z");
    const after = await run.read(gift);
    const invoice = invoiceOf(after, FIRST_RENEWAL);

    return [
      fact(
        "the skip is refused",
        answer.result === "refused" &&
          answer.errorCode === "renewal_date_changed",
        JSON.stringify(answer),
      ),
      fact(
        "collection was not touched",
        set.subscription.pause_collection === null,
        describePause(set.subscription),
      ),
      fact(
        "the gift is taken as usual",
        paidInvoice(invoice) && after.paid === 2,
        describeInvoice(invoice),
      ),
    ];
  },

  async "a gift with a failed payment can skip its next date"({
    run,
    stripe,
    skip,
  }) {
    const gift = await run.begin();

    async function useCard(card: string) {
      const method = await stripe.paymentMethods.attach(
        card,
        { customer: gift.customer },
        run.options,
      );

      await stripe.subscriptions.update(
        gift.subscription,
        { default_payment_method: method.id },
        run.options,
      );

      return method.id;
    }

    await useCard("pm_card_chargeCustomerFail");
    await run.advance("2027-02-10T17:30:00Z");
    const failed = await run.read(gift);
    const answer = await skip(gift, "2027-03-10");
    const set = await run.read(gift);
    const owed = invoiceOf(set, FIRST_RENEWAL);

    if (!owed) {
      throw new Error("the failed date has no invoice");
    }

    const working = await useCard("pm_card_visa");
    await stripe.invoices.pay(
      owed.id,
      { payment_method: working },
      run.options,
    );
    const recovered = await run.read(gift);
    await run.advance("2027-03-10T17:30:00Z");
    const after = await run.read(gift);

    return [
      fact(
        "the failed payment leaves the gift past due",
        failed.subscription.status === "past_due",
        failed.subscription.status,
      ),
      fact("the skip is set", answer.result === "succeeded", answer.result),
      fact(
        "the failed gift is not forgiven by the skip",
        owed.status === "open",
        describeInvoice(owed),
      ),
      fact(
        "the failed gift can still be paid, and the skip stays set",
        paidInvoice(invoiceOf(recovered, FIRST_RENEWAL)) &&
          recovered.subscription.pause_collection?.behavior === "void",
        `${describeInvoice(invoiceOf(recovered, FIRST_RENEWAL))}, ${describePause(recovered.subscription)}`,
      ),
      fact(
        "the skipped date's invoice is void with nothing paid",
        after.subscription.status === "active" &&
          voidInvoice(invoiceOf(after, SECOND_RENEWAL)) &&
          after.paid === 2,
        `${after.subscription.status}, ${describeInvoice(invoiceOf(after, SECOND_RENEWAL))}`,
      ),
    ];
  },
} satisfies Record<string, (tools: CaseTools) => Promise<Check[]>>;

export const PROOF_CASES = Object.keys(CASES);

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export async function runCases(
  deps: Pick<ProofDeps, "pause"> & { stripe: StripeClient; adapter: Adapter },
  account: string,
): Promise<CaseResult[]> {
  return await Promise.all(
    Object.entries(CASES).map(async ([name, prove]) => {
      const result: CaseResult = { name, checks: [] };
      const errors: string[] = [];
      let run: Run | undefined;

      try {
        run = await proofRun(deps.stripe, account, name, deps.pause);
        result.checks = await prove({
          run,
          stripe: deps.stripe,
          skip: (gift, date) =>
            deps.adapter.skipOccurrence({
              account,
              timeoutMs: 30_000,
              idempotencyKey: `proof:${gift.subscription}:${date}`,
              params: {
                sub_id: gift.subscription,
                gift_date: date,
                giving_tz: GIVING_TZ,
                confirm_only: false,
              },
            }),
        });
      } catch (error) {
        errors.push(messageOf(error));
      }

      try {
        await run?.end();
      } catch (error) {
        errors.push(messageOf(error));
      }

      if (errors.length > 0) {
        result.error = errors.join("; ");
      }

      return result;
    }),
  );
}

export function report(results: readonly CaseResult[]) {
  return results
    .flatMap((entry) => [
      `# ${entry.name}`,
      ...entry.checks.map(
        (check) =>
          `${check.held ? "ok" : "NOT OK"}: ${check.fact} (${check.seen})`,
      ),
      ...(entry.error ? [`ERROR: ${entry.error}`] : []),
    ])
    .join("\n");
}

export const passed = (results: readonly CaseResult[]) =>
  results.length > 0 &&
  results.every(
    (entry) =>
      !entry.error &&
      entry.checks.length > 0 &&
      entry.checks.every((check) => check.held),
  );

const defaults: ProofDeps = {
  createStripe: (secretKey) =>
    createStripeClient(secretKey, { maxNetworkRetries: 2 }),
  createAdapter: (secretKey) => createStripeRecurringAdapter({ secretKey }),
  pause: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
  print: (text) => {
    process.stdout.write(`${text}\n`);
  },
};

export async function main(
  env: NodeJS.ProcessEnv,
  root: string,
  overrides: Partial<ProofDeps> = {},
): Promise<number> {
  const deps = { ...defaults, ...overrides };
  const { secretKey } = readProofSettings(env);
  const redact = redactor([secretKey]);
  const stripe = deps.createStripe(secretKey);

  try {
    const accounts = await stripe.accounts.list({ limit: 100 });
    const account = chooseProofAccount(accounts.data);

    const balance = await stripe.balance.retrieve(
      {},
      { stripeAccount: account },
    );

    if (balance.livemode) {
      throw new StripeLiveModeRefusedError();
    }

    const results = await runCases(
      { stripe, adapter: deps.createAdapter(secretKey), pause: deps.pause },
      account,
    );

    const text = redact(report(results));

    const dir = path.join(
      root,
      ".e2e-logs",
      "recurring-controls-stripe-test",
      new Date().toISOString().replaceAll(/[-:]|\.\d{3}/g, ""),
    );

    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "summary.txt"), `${text}\n`);
    deps.print(text);

    return passed(results) ? 0 : 1;
  } catch (error) {
    if (error instanceof StripeLiveModeRefusedError) {
      throw error;
    }

    throw new Error(redact(messageOf(error)), { cause: error });
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = await main(process.env, process.cwd());
  } catch (error) {
    process.stderr.write(`${messageOf(error)}\n`);
    process.exitCode = 1;
  }
}
