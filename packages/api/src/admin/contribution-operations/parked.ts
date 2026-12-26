import { rpcArgs } from "@asym/database/types";
import type { Json } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ApiHttpError,
  ensureJsonBody,
  toErrorResponse,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const authority = { capability: "contributions.use_provider_actions" } as const;

const cursor = z
  .strictObject({
    before: z.iso.datetime({ offset: true }).optional(),
    id: z.guid().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(50),
  })
  .refine(
    ({ before, id }) => Boolean(before) === Boolean(id),
    "Supply both cursor fields.",
  );

const destinationLookup = z
  .strictObject({
    kind: z.enum(["operation", "event_case"]),
    id: z.guid(),
    generation: z.coerce.number().int().nonnegative(),
    event: z.guid().optional(),
    target: z.enum(["fund", "missionary"]),
    candidates: z
      .string()
      .transform((value) => value.split(","))
      .pipe(z.array(z.guid()).min(1).max(100)),
  })
  .refine(
    ({ kind, event }) => kind === "event_case" || Boolean(event),
    "An operation's destinations need its payment event.",
  );

const allocation = z.union([
  z.strictObject({ fund_id: z.guid(), amount: z.number().int().positive() }),
  z.strictObject({
    missionary_id: z.guid(),
    amount: z.number().int().positive(),
  }),
]);

const digest = z.string().regex(/^[0-9a-f]{64}$/);

const messageChoice = z.union([
  z.strictObject({
    seen: digest,
    as: z.enum([
      "already_recorded",
      "refunds_fit",
      "outside_core",
      "no_money_moved",
      "superseded",
    ]),
  }),
  z.strictObject({ seen: digest, identify: z.literal(true).optional() }),
]);

const decision = z
  .strictObject({
    kind: z.enum(["operation", "event_case", "event"]),
    id: z.guid(),
    generation: z.number().int().nonnegative(),
    action: z.enum(["adopt", "retry", "abandon"]),
    reason: z.string().trim().min(3).max(500),
    confirmed: z.literal(true),
    eventId: z.guid().optional(),
    lines: z.array(allocation).min(1).max(100).optional(),
    message: messageChoice.optional(),
  })
  .refine(
    (b) => b.action === "adopt" || !b.lines,
    "Allocations are only used to adopt a collection.",
  )
  .refine(
    ({ action, eventId, kind, message }) =>
      !message ||
      (kind === "event" &&
        eventId === undefined &&
        action === ("as" in message ? "abandon" : "retry")),
    "The choice doesn't fit this decision.",
  );

const messageRefusals = new Map([
  ["PARKED_ALREADY_DECIDED", "Someone already decided on this message."],
  [
    "PARKED_MESSAGE_HOLDS_MONEY",
    "This message may name money that Core doesn't hold, so it can't be settled. Correct the gift or record the payment, then try again.",
  ],
  [
    "PARKED_REFUND_NOT_SHOWN",
    "The gift doesn't show this refund. Review its latest details.",
  ],
  [
    "PARKED_WAITS_FOR_PAYMENT",
    "Giving waits for the payment and takes this message up by itself once the payment is recorded.",
  ],
]);

function response(
  data: Json,
  error: { code: string; hint?: string | null } | null,
) {
  if (error) {
    const refusal = databaseStaffRefusal(error);

    if (refusal) {
      return refusal;
    }

    if (error.code === "42501" || error.code === "22004") {
      throw new ApiHttpError(
        403,
        "Provider actions require a permitted staff assignment.",
      );
    }

    if (error.code === "55000" && error.hint === "PARKED_GENERATION_CHANGED") {
      throw new ApiHttpError(
        409,
        "This payment changed. Review its latest details.",
        undefined,
        "PARKED_GENERATION_CHANGED",
      );
    }

    const messageRefusal =
      error.code === "55000" && error.hint
        ? messageRefusals.get(error.hint)
        : undefined;

    if (messageRefusal && error.hint) {
      throw new ApiHttpError(409, messageRefusal, undefined, error.hint);
    }

    if (error.code === "55000" && error.hint === "PARKED_BINDING_INACTIVE") {
      throw new ApiHttpError(
        409,
        "The original payment account cannot retry this operation in its current state.",
      );
    }

    if (error.code === "55000" && error.hint === "PARKED_DISPUTE_EXPOSURE") {
      throw new ApiHttpError(
        409,
        "The collection cannot cover the existing dispute. Leave it parked for finance review.",
      );
    }

    if (error.code === "55000" && error.hint === "PARKED_PAYMENT_CANCELED") {
      throw new ApiHttpError(
        409,
        "The provider reported this payment as canceled, so nothing was posted. Check it, then dismiss the case with a reason.",
      );
    }

    if (
      error.code === "55000" &&
      error.hint === "PARKED_PAYMENT_AWAITS_INVOICE"
    ) {
      throw new ApiHttpError(
        409,
        "This payment belongs to an invoice, so it cannot be recorded as a one-time gift. Core records the gift when it processes the paid invoice. If the invoice is already paid in Stripe and no gift appears, resend its invoice.paid event from Stripe.",
        undefined,
        "PARKED_PAYMENT_AWAITS_INVOICE",
      );
    }

    if (
      error.code === "55000" &&
      error.hint === "PARKED_PAYMENT_MONTHLY_CUSTOMER"
    ) {
      throw new ApiHttpError(
        409,
        "This customer has a monthly gift, so this payment may belong to one of its invoices and cannot be recorded as a one-time gift. Check the payment in Stripe. If an invoice was paid and no gift appears, resend its invoice.paid event from Stripe.",
        undefined,
        "PARKED_PAYMENT_AWAITS_INVOICE",
      );
    }

    if (error.code === "55000" && error.hint === "PARKED_OPERATION_OPEN") {
      throw new ApiHttpError(
        409,
        "A payment operation that is still open may own this payment. Resolve that operation first, then record this payment.",
      );
    }

    if (error.code === "55000" && error.hint === "PARKED_INVOICE_UNKNOWN") {
      throw new ApiHttpError(
        409,
        "Core does not know yet whether this payment belongs to an invoice. Try again after the next comparison with Stripe.",
      );
    }

    if (error.code === "P0002") {
      throw new ApiHttpError(404, "Item or evidence unavailable.");
    }

    if (["55000", "40001", "40P01", "23505", "55P03"].includes(error.code)) {
      throw new ApiHttpError(
        409,
        "The item changed or the evidence does not support this decision. Refresh and review it.",
      );
    }

    if (["22023", "22P02", "23514"].includes(error.code)) {
      throw new ApiHttpError(
        400,
        "Check your allocations, evidence and confirmation.",
      );
    }

    throw new ApiHttpError(500, "Could not access parked provider work.");
  }

  return NextResponse.json(data, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export const parkedGET = withOperation(
  async ({ request, requestId, sessionClient }) => {
    try {
      const query = Object.fromEntries(new URL(request.url).searchParams);

      if ("target" in query) {
        const pick = destinationLookup.parse(query);

        const result = await sessionClient.rpc(
          "parked_allocation_destinations",
          {
            p_kind: pick.kind,
            p_id: pick.id,
            p_generation: pick.generation,
            p_event: pick.event ?? null,
            p_target: pick.target,
            p_candidates: pick.candidates,
          },
        );

        return response(result.data, result.error);
      }

      const page = cursor.parse(query);

      const result = await sessionClient.rpc(
        "parked_provider_work",
        rpcArgs("parked_provider_work", {
          p_before: page.before ?? null,
          p_id: page.id ?? null,
          p_limit: page.limit,
        }),
      );

      return response(result.data, result.error);
    } catch (error) {
      return toErrorResponse(
        error,
        "Could not load parked provider work.",
        requestId,
      );
    }
  },
  authority,
);

export const parkedPOST = withOperation(
  async ({ request, requestId, sessionClient }) => {
    try {
      const body = decision.parse(await ensureJsonBody(request));

      const result = await sessionClient.rpc(
        "resolve_parked_provider_work",
        rpcArgs("resolve_parked_provider_work", {
          p_kind: body.kind,
          p_id: body.id,
          p_generation: body.generation,
          p_action: body.action,
          p_reason: body.reason,
          p_confirmed: body.confirmed,
          p_event: body.eventId ?? null,
          p_lines: body.message ?? body.lines ?? null,
        }),
      );

      return response(result.data, result.error);
    } catch (error) {
      return toErrorResponse(
        error,
        "Could not resolve parked provider work.",
        requestId,
      );
    }
  },
  authority,
);
