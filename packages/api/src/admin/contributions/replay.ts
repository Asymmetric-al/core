import { NextResponse } from "next/server";
import { z } from "zod";

import { rejectRetiredCrmPostingRetry } from "../../giving/staged-gifts";
import { revalidateAdminContributionsCache } from "../../shared/cache-tags";
import {
  ApiHttpError,
  ensureJsonBody,
  toErrorResponse,
} from "../../shared/http-errors";
import { withPlatformOperation } from "../../shared/with-operation";
import {
  claimStripeRawEvent,
  completeStripeRawEvent,
  recordStripeRawEventFailure,
} from "../../stripe/event-store";
import {
  getRawPayloadEvent,
  loadStripeRawEventForReplay,
  markStripeRawEventForReplay,
} from "../../stripe/replay";
import { handleStripeWebhookEvent } from "../../stripe/webhooks";

const replaySchema = z
  .object({
    stripeEventId: z.string().min(1).optional(),
    stagedGiftId: z.string().uuid().optional(),
    receiptSendId: z.string().uuid().optional(),
  })
  .refine(
    (value) =>
      [value.stripeEventId, value.stagedGiftId, value.receiptSendId].filter(
        Boolean,
      ).length === 1,
    {
      message:
        "Provide exactly one replay target: stripeEventId, stagedGiftId, or receiptSendId.",
    },
  );

export const POST = withPlatformOperation(
  async ({ auth, request, requestId, supabaseAdmin }) => {
    try {
      const body = replaySchema.parse(await ensureJsonBody(request));

      if (body.stripeEventId) {
        const rawEvent = await loadStripeRawEventForReplay({
          supabaseAdmin,
          stripeEventId: body.stripeEventId,
          tenantId: auth.tenantId,
        });
        await markStripeRawEventForReplay({
          supabaseAdmin,
          rawEventId: rawEvent.id,
        });
        const claim = await claimStripeRawEvent({
          supabaseAdmin,
          rawEventId: rawEvent.id,
        });
        if (!claim.claimed) {
          throw new ApiHttpError(409, "Stripe raw event is not replayable.");
        }

        const event = getRawPayloadEvent(rawEvent);
        let outcome;
        try {
          outcome = await handleStripeWebhookEvent(supabaseAdmin, event, {
            rawEventId: rawEvent.id,
            stripeEventId: rawEvent.stripeEventId,
          });
          await completeStripeRawEvent({
            supabaseAdmin,
            rawEventId: rawEvent.id,
            lockId: claim.lockId,
            status: outcome.handled ? "processed" : "ignored",
            outcome: {
              action: outcome.action,
              donationId: outcome.donationId,
              handled: outcome.handled,
              paymentIntentId: outcome.paymentIntentId,
              reason: outcome.reason,
              stagedGiftId: outcome.stagedGiftId,
            },
            stagedGiftId: outcome.stagedGiftId ?? null,
          });
        } catch (error) {
          await recordStripeRawEventFailure({
            supabaseAdmin,
            rawEventId: rawEvent.id,
            lockId: claim.lockId,
            error,
          });
          throw error;
        }

        if (outcome.mutated) {
          revalidateAdminContributionsCache(auth.tenantId);
        }

        return NextResponse.json({ replayed: outcome, requestId });
      }

      if (body.stagedGiftId) {
        rejectRetiredCrmPostingRetry();
      }

      if (body.receiptSendId) {
        const { data, error } = await supabaseAdmin
          .from("email_send_logs")
          .select("id, tenant_id, status, idempotency_key")
          .eq("id", body.receiptSendId)
          .eq("tenant_id", auth.tenantId)
          .maybeSingle();
        if (error) {
          throw new Error(error.message);
        }
        if (!data) {
          throw new ApiHttpError(404, "Receipt send log not found.");
        }

        return NextResponse.json({
          replayed: {
            receiptSendId: body.receiptSendId,
            status: "not_verified",
            reason:
              "Receipt resend requires a connected tenant Resend key and provider proof; original send log was found for operator review.",
          },
          requestId,
        });
      }

      throw new ApiHttpError(400, "Missing replay target.");
    } catch (error) {
      return toErrorResponse(error, "Failed to replay giving item.", requestId);
    }
  },
  { capability: "contributions.use_provider_actions" },
);
