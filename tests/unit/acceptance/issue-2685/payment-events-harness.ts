import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Pool, escapeIdentifier } from "pg";
import { z } from "zod";

import type { MoneyScheduleRpc } from "../../../../packages/api/src/donate/money-schedule";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { createStripeClient } from "../../../../packages/api/src/stripe/client";
import { createStripePaymentEventsWebhookHandler } from "../../../../packages/api/src/stripe/payment-events-webhook";
import type { InvoicePaymentsReader } from "../../../../packages/api/src/stripe/payment-events-webhook";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readRow, readRows } from "../issue-2681/postgres-result";
import { readFailure } from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";
import { invoiceFor } from "./al813-skip-harness";
import type { Gift } from "./al813-skip-harness";

const SECRET = "whsec_fr54_payment_events_secret";

const stripe = createStripeClient("sk_test_dummy");

const requestBody = z.record(z.string(), z.json());

type Statement = { text: string; values: unknown[] };

export type StatementRunner = {
  query: (text: string, values: unknown[]) => Promise<{ rows: unknown[] }>;
};

export const stripeId = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;

const sent = (value: unknown) =>
  isRecord(value) ? JSON.stringify(value) : value;

const named = (names: string[]) =>
  names
    .map((name, index) => `${escapeIdentifier(name)} => $${index + 1}`)
    .join(", ");

const targetOf = (input: RequestInfo | URL) =>
  postgrestRequestUrl(input).pathname.slice("/rest/v1/".length);

export const serviceRolePool = (connectionString: string) =>
  new Pool({ connectionString, max: 20, options: "-c role=service_role" });

export async function runStatement(
  pool: StatementRunner,
  { text, values }: Statement,
) {
  return readRows((await pool.query(text, values)).rows);
}

async function statementFor(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Statement> {
  const { searchParams } = postgrestRequestUrl(input);
  const target = targetOf(input);

  if (init?.method === "GET") {
    const filters = [...searchParams].filter(([name]) => name !== "select");

    const tests = filters.map(([name, test], index) => {
      if (!test.startsWith("eq.")) {
        throw new Error(`Unexpected filter: ${name}=${test}`);
      }

      return `${escapeIdentifier(name)} = $${index + 1}`;
    });

    return {
      text: `SELECT ${searchParams.get("select")} FROM public.${escapeIdentifier(target)} WHERE ${tests.join(" AND ")}`,
      values: filters.map(([, test]) => test.slice(3)),
    };
  }

  const args = await parsePostgrestJsonBody(init, requestBody);
  const values = Object.values(args).map(sent);

  if (target.startsWith("rpc/")) {
    return {
      text: `SELECT public.${escapeIdentifier(target.slice(4))}(${named(Object.keys(args))}) AS r`,
      values,
    };
  }

  const columns = Object.keys(args).map((name) => escapeIdentifier(name));

  return {
    text: `INSERT INTO public.${escapeIdentifier(target)} (${columns.join(", ")})
           VALUES (${values.map((_value, index) => `$${index + 1}`).join(", ")})
           RETURNING ${searchParams.get("select")}`,
    values,
  };
}

export function serviceClient(
  pool: StatementRunner,
  seen: (target: string) => void | Promise<void> = () => undefined,
) {
  return createFakeSupabaseClient(async (input, init) => {
    const target = targetOf(input);

    try {
      const rows = await runStatement(pool, await statementFor(input, init));
      await seen(target);

      if (init?.method === "GET") {
        return Response.json(rows);
      }

      const row = readRow(rows[0]);

      return target.startsWith("rpc/")
        ? Response.json(row.r)
        : Response.json(row, { status: 201 });
    } catch (error) {
      const { code, message } = readFailure(error);

      return Response.json(
        { code, message },
        { status: code === "23505" ? 409 : 400 },
      );
    }
  });
}

export function scheduleRpc(pool: Pool, eventId: string): MoneyScheduleRpc {
  return async (fn, args) => {
    if (fn === "purge_intake_attempts" || fn === "money_due_work") {
      return { data: [], error: null };
    }

    const listing = fn === "recurring_due_work";
    const values = Object.values(args).map(sent);

    try {
      const rows = await runStatement(pool, {
        text: listing
          ? `SELECT pg_catalog.to_jsonb(w) AS r FROM public.recurring_due_work(${named(Object.keys(args))}) AS w WHERE w.id = $${values.length + 1}`
          : `SELECT public.${escapeIdentifier(fn)}(${named(Object.keys(args))}) AS r`,
        values: listing ? [...values, eventId] : values,
      });

      return {
        data: listing ? rows.map(({ r }) => r) : rows[0]?.r,
        error: null,
      };
    } catch (error) {
      const { code, message } = readFailure(error);

      return { data: null, error: { code, message: message ?? "" } };
    }
  };
}

export type ProviderEvent = {
  id: string;
  type: string;
  created: number;
  account: string;
  object: JsonObject;
};

export function providerEvent(
  side: Side,
  type: string,
  object: JsonObject,
  created: number,
): ProviderEvent {
  return { id: stripeId("evt"), type, created, account: side.account, object };
}

type Billed = Pick<Gift, "side" | "sub" | "customer" | "lines">;

export type Renewal<Kind extends Billed = Gift> = {
  gift: Kind;
  invoice: ReturnType<typeof invoiceFor>;
  pi: string;
  paidAt: number;
  cents: number;
  paid: ProviderEvent;
};

export function renewalOf<Kind extends Billed>(
  gift: Kind,
  date: string,
  secondsToPay: number,
): Renewal<Kind> {
  const invoice = invoiceFor(gift, date);
  const paidAt = invoice.created + secondsToPay;

  const paid = providerEvent(
    gift.side,
    "invoice.paid",
    {
      ...invoice,
      amount_paid: invoice.amount_due,
      status_transitions: { paid_at: paidAt },
    },
    paidAt + 90,
  );

  return {
    gift,
    invoice,
    pi: stripeId("pi"),
    paidAt,
    cents: invoice.amount_due,
    paid,
  };
}

export const paidWith = (invoice: string, pi: string) => ({
  id: invoice,
  object: "invoice",
  payments: {
    object: "list",
    data: [
      {
        id: stripeId("inpay"),
        object: "invoice_payment",
        status: "paid",
        payment: { type: "payment_intent", payment_intent: pi },
      },
    ],
  },
});

export function deliverer(
  client: ReturnType<typeof serviceClient>,
  retrieveInvoiceWithPayments: InvoicePaymentsReader["retrieveInvoiceWithPayments"],
) {
  const post = createStripePaymentEventsWebhookHandler({
    getWebhookSecret: () => SECRET,
    adminClientFactory: () => ({ client, error: null }),
    sendCancel: async () => undefined,
    invoiceReader: () => ({ retrieveInvoiceWithPayments }),
  });

  return async ({ id, type, created, account, object }: ProviderEvent) => {
    const payload = JSON.stringify({
      id,
      object: "event",
      api_version: "2026-10-28.acacia",
      account,
      created,
      livemode: false,
      type,
      data: { object },
    });

    const response = await post(
      new NextRequest(
        "https://admin.asymmetric.al/api/webhooks/stripe-payment-events",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "stripe-signature": stripe.webhooks.generateTestHeaderString({
              payload,
              secret: SECRET,
            }),
          },
          body: payload,
        },
      ),
    );

    return {
      status: response.status,
      outcome: readRow(await response.json()).outcome,
    };
  };
}
