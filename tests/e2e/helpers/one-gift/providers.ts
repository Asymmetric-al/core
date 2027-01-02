import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { z } from "zod";

import { PROVIDERS_URL } from "./settings";

class MissingObjectError extends Error {
  override name = "MissingObjectError";
}

const id = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 22)}`;

const seconds = (at = Date.now()) => Math.floor(at / 1000);

type Metadata = Record<string, string>;

export type FakePayment = {
  id: string;
  account: string;
  amount: number;
  secret: string;
  status: "requires_payment_method" | "succeeded";
  metadata: Metadata;
  invoice: string | null;
  created: number;
  charge: { id: string; object: "charge"; created: number } | null;
};

export type FakeRefund = {
  id: string;
  account: string;
  amount: number;
  payment: string;
  metadata: Metadata;
  created: number;
};

export type FakeItem = { id: string; line: string; cents: number };

export type FakeSubscription = {
  id: string;
  account: string;
  customer: string;
  product: string;
  created: number;
  firstInvoice: string;
  items: FakeItem[];
};

export type FakeInvoice = {
  id: string;
  account: string;
  subscription: string;
  payment: string;
};

export type CapturedMail = {
  key: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  attachments: { filename: string; content: Buffer }[];
};

const fileBytes = z.union([
  z.string().transform((text) => Buffer.from(text, "base64")),
  z
    .object({ type: z.literal("Buffer"), data: z.array(z.number()) })
    .transform(({ data }) => Buffer.from(data)),
]);

const address = z
  .string()
  .transform((to) => (/<([^>]+)>$/.exec(to)?.[1] ?? to).toLowerCase());

const mailSchema = z.object({
  from: z.string(),
  to: z.union([address.transform((to) => [to]), z.array(address)]),
  subject: z.string(),
  text: z.string().default(""),
  html: z.string().default(""),
  attachments: z
    .array(z.object({ filename: z.string(), content: fileBytes }))
    .nullish()
    .transform((files) => files ?? []),
});

type Reply = { status: number; body: unknown; unknown?: true };

type Ask = {
  method: string;
  path: string;
  query: URLSearchParams;
  raw: string;
  form: URLSearchParams;
  header: (name: string) => string;
};

const ok = (body: unknown): Reply => ({ status: 200, body });

const stripeRefusal = (status: number, code: string): Reply => ({
  status,
  body: {
    error: { type: "invalid_request_error", code, message: `Fake: ${code}` },
  },
});

const unknownCall = (): Reply => ({
  ...stripeRefusal(404, "unknown_call"),
  unknown: true,
});

function metadataOf(form: URLSearchParams, prefix = "metadata") {
  const metadata: Metadata = {};

  for (const [name, value] of form) {
    if (name.startsWith(`${prefix}[`)) {
      metadata[name.slice(prefix.length + 1, -1)] = value;
    }
  }

  return metadata;
}

function wholeCents(form: URLSearchParams, name: string) {
  return z.coerce.number().int().positive().parse(form.get(name));
}

function found<T extends { account: string }>(
  kept: Map<string, T>,
  key: string | undefined,
  account: string,
): T {
  const value = key ? kept.get(key) : undefined;

  if (!value || value.account !== account) {
    throw new MissingObjectError();
  }

  return value;
}

function paymentObject(payment: FakePayment, expanded = false) {
  return {
    id: payment.id,
    object: "payment_intent",
    amount: payment.amount,
    amount_received: payment.status === "succeeded" ? payment.amount : 0,
    currency: "usd",
    livemode: false,
    status: payment.status,
    client_secret: payment.secret,
    metadata: payment.metadata,
    created: payment.created,
    customer: null,
    latest_charge: expanded ? payment.charge : (payment.charge?.id ?? null),
    ...(payment.invoice && {
      payment_details: { order_reference: payment.invoice },
    }),
  };
}

function refundObject(refund: FakeRefund) {
  return {
    id: refund.id,
    object: "refund",
    amount: refund.amount,
    currency: "usd",
    payment_intent: refund.payment,
    status: "succeeded",
    metadata: refund.metadata,
    created: refund.created,
    charge: null,
    reason: null,
  };
}

function stripeFake() {
  const payments = new Map<string, FakePayment>();
  const refunds = new Map<string, FakeRefund>();
  const subscriptions = new Map<string, FakeSubscription>();
  const invoices = new Map<string, FakeInvoice>();
  const products = new Map<string, { account: string; name: string }>();
  const answers = new Map<string, { digest: string; reply: Reply }>();

  function pay(account: string, amount: number, metadata: Metadata) {
    const payment: FakePayment = {
      id: id("pi"),
      account,
      amount,
      metadata,
      secret: "",
      status: "requires_payment_method",
      invoice: null,
      created: seconds(),
      charge: null,
    };

    payment.secret = [payment.id, "secret", "fixture"].join("_");
    payments.set(payment.id, payment);

    return payment;
  }

  function charge(payment: FakePayment) {
    payment.status = "succeeded";
    payment.charge = { id: id("ch"), object: "charge", created: seconds() };

    return payment;
  }

  function bill(subscription: FakeSubscription) {
    const payment = pay(
      subscription.account,
      subscription.items.reduce((sum, { cents }) => sum + cents, 0),
      {},
    );

    const invoice: FakeInvoice = {
      id: id("in"),
      account: subscription.account,
      subscription: subscription.id,
      payment: payment.id,
    };

    payment.invoice = invoice.id;
    invoices.set(invoice.id, invoice);

    return invoice;
  }

  function invoicePayments(invoice: FakeInvoice) {
    const payment = found(payments, invoice.payment, invoice.account);

    return {
      object: "list",
      has_more: false,
      data: [
        {
          id: `inpay_${invoice.id.slice(3)}`,
          object: "invoice_payment",
          status: payment.status === "succeeded" ? "paid" : "open",
          payment: { type: "payment_intent", payment_intent: payment.id },
        },
      ],
    };
  }

  function invoiceObject(invoice: FakeInvoice) {
    const payment = found(payments, invoice.payment, invoice.account);

    const subscription = found(
      subscriptions,
      invoice.subscription,
      invoice.account,
    );

    const start = seconds();

    return {
      id: invoice.id,
      object: "invoice",
      livemode: false,
      currency: "usd",
      amount_due: payment.amount,
      amount_paid: payment.status === "succeeded" ? payment.amount : 0,
      customer: subscription.customer,
      created: start,
      billing_reason:
        subscription.firstInvoice === invoice.id
          ? "subscription_create"
          : "subscription_cycle",
      status: payment.status === "succeeded" ? "paid" : "open",
      status_transitions: {
        paid_at: payment.status === "succeeded" ? start : null,
      },
      confirmation_secret: {
        type: "payment_intent",
        client_secret: payment.secret,
      },
      payments: invoicePayments(invoice),
      parent: {
        type: "subscription_details",
        subscription_details: { subscription: subscription.id },
      },
      lines: {
        object: "list",
        has_more: false,
        data: subscription.items.map((item) => ({
          id: id("il"),
          object: "line_item",
          amount: item.cents,
          currency: "usd",
          period: { start, end: start + 30 * 86_400 },
          parent: {
            type: "subscription_item_details",
            subscription_item_details: { subscription_item: item.id },
          },
        })),
      },
    };
  }

  function subscriptionObject(subscription: FakeSubscription) {
    return {
      id: subscription.id,
      object: "subscription",
      livemode: false,
      customer: subscription.customer,
      status: "incomplete",
      billing_cycle_anchor: subscription.created,
      pause_collection: null,
      latest_invoice: invoiceObject(
        found(invoices, subscription.firstInvoice, subscription.account),
      ),
      items: {
        object: "list",
        has_more: false,
        data: subscription.items.map((item) => ({
          id: item.id,
          object: "subscription_item",
          subscription: subscription.id,
          metadata: { asym_line: item.line },
          current_period_start: subscription.created,
          current_period_end: subscription.created + 30 * 86_400,
          price: {
            id: `price_${item.id.slice(3)}`,
            livemode: false,
            unit_amount: item.cents,
            currency: "usd",
            product: subscription.product,
          },
        })),
      },
    };
  }

  function create(path: string, form: URLSearchParams, account: string) {
    if (path === "/v1/payment_intents") {
      return ok(
        paymentObject(
          pay(account, wholeCents(form, "amount"), metadataOf(form)),
        ),
      );
    }

    if (path === "/v1/refunds") {
      const payment = found(
        payments,
        form.get("payment_intent") ?? undefined,
        account,
      );

      const taken = [...refunds.values()]
        .filter((refund) => refund.payment === payment.id)
        .reduce((sum, refund) => sum + refund.amount, 0);

      const amount = wholeCents(form, "amount");

      if (payment.status !== "succeeded" || taken + amount > payment.amount) {
        return stripeRefusal(400, "charge_already_refunded");
      }

      const refund: FakeRefund = {
        id: id("re"),
        account,
        amount,
        payment: payment.id,
        metadata: metadataOf(form),
        created: seconds(),
      };

      refunds.set(refund.id, refund);

      return ok(refundObject(refund));
    }

    if (path === "/v1/products") {
      const product = form.get("id") ?? id("prod");

      if (products.has(`${account}/${product}`)) {
        return stripeRefusal(400, "resource_already_exists");
      }

      const name = form.get("name") ?? "";
      products.set(`${account}/${product}`, { account, name });

      return ok({
        id: product,
        object: "product",
        name,
        active: true,
        livemode: false,
      });
    }

    if (path === "/v1/customers") {
      return ok({ id: id("cus"), object: "customer", livemode: false });
    }

    if (path === "/v1/subscriptions") {
      const items: FakeItem[] = [];

      while (form.has(`items[${items.length}][price_data][unit_amount]`)) {
        const at = `items[${items.length}]`;
        items.push({
          id: id("si"),
          line: form.get(`${at}[metadata][asym_line]`) ?? "",
          cents: wholeCents(form, `${at}[price_data][unit_amount]`),
        });
      }

      const subscription: FakeSubscription = {
        id: id("sub"),
        account,
        customer: form.get("customer") ?? "",
        product: form.get("items[0][price_data][product]") ?? "",
        created: seconds(),
        firstInvoice: "",
        items,
      };

      subscriptions.set(subscription.id, subscription);
      subscription.firstInvoice = bill(subscription).id;

      return ok(subscriptionObject(subscription));
    }

    return null;
  }

  function read(path: string, query: URLSearchParams, account: string) {
    const [, version, kind, key] = path.split("/");

    const expanded = [...query].some(
      ([name, value]) =>
        name.startsWith("expand") && value.endsWith("latest_charge"),
    );

    if (version === "v2") {
      const connected = /^\/v2\/core\/accounts\/(acct_\w+)$/.exec(path)?.[1];

      return connected
        ? ok({
            id: connected,
            object: "v2.core.account",
            livemode: false,
            closed: false,
            dashboard: "full",
            metadata: {},
            configuration: {
              merchant: {
                capabilities: { card_payments: { status: "active" } },
              },
            },
          })
        : null;
    }

    if (kind === "payment_intents" && key) {
      return ok(paymentObject(found(payments, key, account), expanded));
    }

    if (kind === "invoices" && key) {
      return ok(invoiceObject(found(invoices, key, account)));
    }

    if (kind === "subscriptions" && key) {
      return ok(subscriptionObject(found(subscriptions, key, account)));
    }

    if (kind === "products" && key) {
      const product = products.get(`${account}/${key}`);

      return product
        ? ok({
            id: key,
            object: "product",
            name: product.name,
            active: true,
            livemode: false,
          })
        : stripeRefusal(404, "resource_missing");
    }

    const list = (data: unknown[]) =>
      ok({ object: "list", url: path, has_more: false, data });

    if (kind === "refunds") {
      const payment = query.get("payment_intent");

      return list(
        [...refunds.values()].flatMap((refund) =>
          refund.account === account &&
          (payment === null || refund.payment === payment)
            ? [refundObject(refund)]
            : [],
        ),
      );
    }

    if (kind === "payment_intents") {
      return list(
        [...payments.values()].flatMap((payment) =>
          payment.account === account ? [paymentObject(payment, expanded)] : [],
        ),
      );
    }

    if (kind === "disputes") {
      return list([]);
    }

    return null;
  }

  function answer(ask: Ask): Reply {
    const account = ask.header("stripe-account");

    try {
      if (ask.method !== "POST") {
        return read(ask.path, ask.query, account) ?? unknownCall();
      }

      const key = ask.header("idempotency-key");
      const kept = key ? answers.get(`${account}/${key}`) : undefined;
      const digest = `${ask.path}?${ask.raw}`;

      if (kept) {
        return kept.digest === digest
          ? kept.reply
          : {
              status: 400,
              body: {
                error: { type: "idempotency_error", message: "Fake: reused" },
              },
            };
      }

      const reply = create(ask.path, ask.form, account) ?? unknownCall();

      if (key) {
        answers.set(`${account}/${key}`, { digest, reply });
      }

      return reply;
    } catch (error) {
      if (error instanceof MissingObjectError) {
        return stripeRefusal(404, "resource_missing");
      }

      throw error;
    }
  }

  return {
    answer,
    payments,
    refunds,
    subscriptions,
    confirm(secret: string) {
      const payment = [...payments.values()].find(
        (candidate) => candidate.secret === secret,
      );

      if (!payment) {
        throw new Error("The browser confirmed a payment Stripe never made.");
      }

      return charge(payment);
    },
    renew(subscription: FakeSubscription) {
      const invoice = bill(subscription);
      charge(found(payments, invoice.payment, invoice.account));

      return invoice;
    },
    paymentObject,
    refundObject,
    invoiceObject,
    invoice: (key: string) => invoices.get(key),
  };
}

function mailFake() {
  const captured: CapturedMail[] = [];
  const requests: { key: string; to: string[] }[] = [];
  const answers = new Map<string, { digest: string; id: string }>();

  let held: {
    address: string;
    taken: (mail: CapturedMail) => void;
  } | null = null;

  return {
    captured,
    requests,
    holdNext: (recipient: string) =>
      new Promise<CapturedMail>((resolve) => {
        held = { address: recipient, taken: resolve };
      }),
    to: (recipient: string) =>
      captured.filter((mail) => mail.to.includes(recipient)),
    requestsTo: (recipient: string) =>
      requests.filter((request) => request.to.includes(recipient)),
    answer(ask: Ask): Reply | null {
      if (ask.method !== "POST" || ask.path !== "/emails") {
        return unknownCall();
      }

      const mail = mailSchema.parse(JSON.parse(ask.raw));
      const key = ask.header("idempotency-key") || randomUUID();
      const digest = createHash("sha256").update(ask.raw).digest("hex");
      const kept = answers.get(key);

      requests.push({ key, to: mail.to });

      if (kept) {
        return kept.digest === digest
          ? ok({ id: kept.id })
          : {
              status: 409,
              body: { statusCode: 409, name: "invalid_idempotent_request" },
            };
      }

      const message = { ...mail, key };
      const messageId = randomUUID();
      answers.set(key, { digest, id: messageId });
      captured.push(message);

      if (held && mail.to.includes(held.address)) {
        const { taken } = held;
        held = null;
        taken(message);

        return null;
      }

      return ok({ id: messageId });
    },
  };
}

function pdfFake() {
  const printed: string[] = [];

  return {
    printed,
    print(raw: string) {
      printed.push(raw);

      return Buffer.from(`%PDF-1.7\n${raw}\n%%EOF`);
    },
  };
}

function challengeFake() {
  const open = new Set<string>();

  return {
    issue() {
      const token = id("challenge");
      open.add(token);

      return token;
    },
    answer: (ask: Ask) =>
      ok(
        open.delete(ask.form.get("response") ?? "")
          ? {
              success: true,
              metadata: { result_with_testing_key: true },
            }
          : { success: false, "error-codes": ["timeout-or-duplicate"] },
      ),
  };
}

async function bodyOf(request: IncomingMessage) {
  let body = "";

  for await (const chunk of request.setEncoding("utf-8")) {
    body += String(chunk);
  }

  return body;
}

export async function startProviders() {
  const stripe = stripeFake();
  const mail = mailFake();
  const pdf = pdfFake();
  const challenge = challengeFake();
  const unexpected: string[] = [];

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", PROVIDERS_URL);
    const [, provider = ""] = url.pathname.split("/");
    const raw = await bodyOf(request);

    const multipart = (request.headers["content-type"] ?? "").startsWith(
      "multipart/",
    );

    const received: Ask = {
      method: request.method ?? "GET",
      path: url.pathname.slice(provider.length + 1),
      query: url.searchParams,
      raw,
      form: new URLSearchParams(multipart ? "" : raw),
      header: (name) => String(request.headers[name] ?? ""),
    };

    if (provider === "docraptor") {
      response
        .writeHead(200, { "content-type": "application/pdf" })
        .end(pdf.print(raw));

      return;
    }

    const answers = new Map<string, (ask: Ask) => Reply | null>([
      ["stripe", (ask) => stripe.answer(ask)],
      ["resend", (ask) => mail.answer(ask)],
      ["turnstile", (ask) => challenge.answer(ask)],
    ]);

    const answer = answers.get(provider);

    const reply = answer ? answer(received) : unknownCall();

    if (!reply) {
      return;
    }

    if (reply.unknown) {
      unexpected.push(`${received.method} ${url.pathname}`);
    }

    response
      .writeHead(reply.status, {
        "content-type": "application/json",
        "request-id": id("req"),
      })
      .end(JSON.stringify(reply.body));
  }

  const server = createServer();

  async function serve(request: IncomingMessage, response: ServerResponse) {
    try {
      await handle(request, response);
    } catch (error) {
      unexpected.push(`${request.method} ${request.url}: ${String(error)}`);
      console.error(unexpected.at(-1));
      response.writeHead(500).end();
    }
  }

  server.on("request", (request, response) => {
    serve(request, response).catch(() => response.destroy());
  });

  const { port, hostname } = new URL(PROVIDERS_URL);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(port), hostname, resolve);
  });

  return {
    stripe,
    mail,
    pdf,
    challenge,
    unexpected,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
    },
  };
}

export type Providers = Awaited<ReturnType<typeof startProviders>>;
