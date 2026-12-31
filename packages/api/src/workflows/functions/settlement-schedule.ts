import { toJsonObject } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";
import { serverEnv } from "@asym/env";
import type Stripe from "stripe";
import { z } from "zod";

import { SettlementEvidenceMalformedError } from "../../admin/accounting/settlement-malformed-error";
import {
  runSettlementSchedule,
  settlementTransactionId,
} from "../../admin/accounting/settlement-schedule";
import type {
  SettlementReader,
  SettlementRpc,
  SettlementRun,
  SettlementWindow,
} from "../../admin/accounting/settlement-schedule";
import { digestCanonicalValue } from "../../document-cutover/canonical";
import { createStripeClient } from "../../stripe/client";
import { ACCOUNT_READ_DEADLINE_MS } from "../../stripe/payment-event-types";
import { assertStripeTestModeKey } from "../../stripe/test-mode-key";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";

const wholeNumber = z.number().int();
const moment = z.number().int().min(0).max(99_999_999_999);
const word = z.string().regex(/^[a-z][a-z0-9_]{0,99}$/);
const currency = z.string().regex(/^[a-z]{3}$/);
const reference = z.string().regex(/^[A-Za-z0-9_]{1,255}$/);
const payoutKey = z.string().regex(/^po_[A-Za-z0-9_]{1,250}$/);

const objectId = z
  .union([
    reference,
    z.object({ id: reference }).transform((object) => object.id),
  ])
  .nullish()
  .transform((id) => id ?? null);

const absentText = reference.nullish().transform((text) => text ?? null);

const source = z
  .union([
    reference.transform((id) => ({ id })),
    z.object({
      id: reference,
      object: z.string().optional(),
      livemode: z.boolean().optional(),
      payment_intent: objectId.optional(),
    }),
  ])
  .nullable();

const balanceTransaction = z
  .object({
    id: settlementTransactionId,
    amount: wholeNumber,
    fee: wholeNumber,
    net: wholeNumber,
    currency,
    balance_type: word,
    type: word,
    reporting_category: word,
    status: word,
    created: moment,
    available_on: moment,
    exchange_rate: z.number().nullable(),
    source,
    fee_details: z.array(
      z.object({
        amount: wholeNumber,
        currency,
        type: word,
      }),
    ),
  })
  .transform(({ source: from, fee_details, exchange_rate, ...facts }) => ({
    ...facts,
    exchange_rate: exchange_rate === null ? null : String(exchange_rate),
    source_id: from?.id ?? null,
    source_kind: from && "object" in from ? (from.object ?? null) : null,
    source_livemode:
      from && "livemode" in from ? (from.livemode ?? null) : null,
    payment_intent:
      from && "payment_intent" in from ? (from.payment_intent ?? null) : null,
    fee_parts: fee_details,
  }));

const providerPayout = z.object({
  id: payoutKey,
  amount: wholeNumber,
  currency,
  status: word,
  automatic: z.boolean(),
  method: word,
  type: word,
  source_type: word,
  reconciliation_status: word,
  created: moment,
  arrival_date: moment,
  livemode: z.boolean(),
  balance_transaction: objectId,
  failure_balance_transaction: objectId,
  original_payout: objectId,
  reversed_by: objectId,
  failure_code: absentText,
  destination: objectId,
});

const unreadablePayout = z
  .object({
    id: payoutKey,
    created: moment,
    livemode: z.unknown(),
  })
  .refine(({ livemode }) => livemode !== true)
  .transform(({ id, created }) => ({ id, created, unread: "malformed" }));

const namedObject = z.object({
  id: z.union([payoutKey, settlementTransactionId]),
});

async function evidence<Facts extends JsonObject>(
  facts: z.ZodType<Facts>,
  received: Stripe.BalanceTransaction | Stripe.Payout,
  hashed: (received: JsonObject) => JsonObject,
) {
  const parsed = facts.safeParse(received);

  if (!parsed.success) {
    const named = namedObject.safeParse(received);

    throw new SettlementEvidenceMalformedError(
      named.success ? named.data.id : null,
    );
  }

  return {
    ...parsed.data,
    sha256: await digestCanonicalValue(hashed(toJsonObject(received))),
  };
}

const component = (received: Stripe.BalanceTransaction) =>
  evidence(balanceTransaction, received, ({ status: _status, ...rest }) => ({
    ...rest,
    source: objectId.parse(rest.source),
  }));

const payout = (received: Stripe.Payout) =>
  evidence(providerPayout, received, (rest) => rest);

async function listedPayout(received: Stripe.Payout) {
  try {
    return await payout(received);
  } catch (error) {
    const unread = unreadablePayout.safeParse(received);

    if (
      !(error instanceof SettlementEvidenceMalformedError) ||
      !unread.success
    ) {
      throw error;
    }

    return unread.data;
  }
}

const answeredRequest = z
  .object({ lastResponse: z.object({ requestId: z.string() }) })
  .transform(({ lastResponse }) => lastResponse.requestId)
  .nullable()
  .catch(null);

const missingObject = z.object({
  statusCode: z.literal(404),
  code: z.literal("resource_missing"),
});

async function retrieve<Received>(
  read: () => Promise<Received>,
  facts: (received: Received) => Promise<JsonObject>,
) {
  let received;

  try {
    received = await read();
  } catch (error) {
    if (missingObject.safeParse(error).success) {
      return { item: null, requestId: null };
    }

    throw error;
  }

  return {
    item: await facts(received),
    requestId: answeredRequest.parse(received),
  };
}

function listParams(window: SettlementWindow) {
  const created =
    window.createdGte === null
      ? { lt: window.createdLt }
      : { gte: window.createdGte, lt: window.createdLt };

  return window.startingAfter
    ? { limit: 100, created, starting_after: window.startingAfter }
    : { limit: 100, created };
}

export function settlementReaderFor(secretKey: string): SettlementReader {
  const stripe = createStripeClient(assertStripeTestModeKey(secretKey), {
    timeout: ACCOUNT_READ_DEADLINE_MS,
    maxNetworkRetries: 0,
  });

  return {
    listBalance: async (account, window) => {
      const listed = await stripe.balanceTransactions.list(
        { ...listParams(window), expand: ["data.source"] },
        { stripeAccount: account },
      );

      return {
        items: await Promise.all(listed.data.map(component)),
        hasMore: listed.has_more,
        requestId: answeredRequest.parse(listed),
      };
    },
    retrieveBalanceTransaction: (account, id) =>
      retrieve(
        () =>
          stripe.balanceTransactions.retrieve(
            id,
            { expand: ["source"] },
            { stripeAccount: account },
          ),
        component,
      ),
    listPayouts: async (account, window) => {
      const listed = await stripe.payouts.list(listParams(window), {
        stripeAccount: account,
      });

      return {
        items: await Promise.all(listed.data.map(listedPayout)),
        hasMore: listed.has_more,
        requestId: answeredRequest.parse(listed),
      };
    },
    listPayoutMembers: async (account, payoutId, startingAfter) => {
      const params: Stripe.BalanceTransactionListParams = {
        limit: 100,
        payout: payoutId,
        expand: ["data.source"],
      };

      if (startingAfter) {
        params.starting_after = startingAfter;
      }

      const listed = await stripe.balanceTransactions.list(params, {
        stripeAccount: account,
      });

      return {
        items: await Promise.all(listed.data.map(component)),
        hasMore: listed.has_more,
        requestId: answeredRequest.parse(listed),
      };
    },
    retrievePayout: (account, payoutId) =>
      retrieve(
        () =>
          stripe.payouts.retrieve(payoutId, undefined, {
            stripeAccount: account,
          }),
        payout,
      ),
  };
}

function settlementRpc(): SettlementRpc {
  const client = requireWorkflowAdminClient("settlement_schedule");

  return (fn, args, { signal }) => client.rpc(fn, args).abortSignal(signal);
}

const runWithAdminClient = async () =>
  await runSettlementSchedule({
    rpc: settlementRpc(),
    reader: () => settlementReaderFor(serverEnv.STRIPE_SECRET_KEY ?? ""),
  });

class SettlementScheduleFailedError extends Error {
  constructor(failed: SettlementRun["failed"]) {
    super(`settlement_evidence_failed ${failed.join(" ")}`);
    this.name = "SettlementScheduleFailedError";
  }
}

export async function settlementScheduleHandler(
  enabled = String(serverEnv.SETTLEMENT_EVIDENCE_ENABLED) === "true",
  run: () => Promise<SettlementRun> = runWithAdminClient,
): Promise<SettlementRun | { enabled: false }> {
  if (!enabled) {
    return { enabled: false };
  }

  const result = await run();

  if (result.failed.length > 0) {
    throw new SettlementScheduleFailedError(result.failed);
  }

  return result;
}

const SLOT_MS = 60 * 60 * 1000;

export async function runSettlementTick<Result>(
  tick: () => Promise<Result>,
  at = Date.now(),
): Promise<Result | { failed: string }> {
  try {
    return await tick();
  } catch (error) {
    const failed =
      error instanceof SettlementScheduleFailedError
        ? error.message
        : `run_stopped ${error instanceof Error ? error.name : "unknown"}`;

    console.error("[settlement-schedule] run_failed", { failed });

    if (Math.floor(at / SLOT_MS) % 2 === 0) {
      throw error;
    }

    return { failed };
  }
}

export const settlementSchedule = inngest.createFunction(
  {
    id: "settlement-schedule",
    triggers: [{ cron: "43 * * * *" }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async ({ event }) =>
    await runSettlementTick(() => settlementScheduleHandler(), event.ts),
);
