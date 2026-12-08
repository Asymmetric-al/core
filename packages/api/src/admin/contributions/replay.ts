import { NextResponse } from "next/server";
import { z } from "zod";

import { rejectRetiredCrmPostingRetry } from "../../giving/staged-gifts";
import {
  ApiHttpError,
  ensureJsonBody,
  toErrorResponse,
} from "../../shared/http-errors";
import { withPlatformOperation } from "../../shared/with-operation";
import { STRIPE_REPLAY_RETIRED_REASON } from "../contribution-operations/viewer-action-availability";

const replaySchema = z
  .object({
    stagedGiftId: z.string().uuid().optional(),
    receiptSendId: z.string().uuid().optional(),
  })
  .refine(
    (value) =>
      [value.stagedGiftId, value.receiptSendId].filter(Boolean).length === 1,
    {
      message:
        "Provide exactly one replay target: stagedGiftId or receiptSendId.",
    },
  );

export const POST = withPlatformOperation(
  async ({ auth, request, requestId, supabaseAdmin }) => {
    try {
      const raw = await ensureJsonBody(request);
      if (typeof raw === "object" && raw !== null && "stripeEventId" in raw)
        throw new ApiHttpError(410, STRIPE_REPLAY_RETIRED_REASON);
      const body = replaySchema.parse(raw);

      if (body.stagedGiftId) {
        rejectRetiredCrmPostingRetry();
      }

      if (body.receiptSendId) {
        const { data, error } = await supabaseAdmin
          .from("email_send_logs")
          .select("id, tenant_id, status, idempotency_key")
          .in("purpose", ["receipt", "updated_receipt"])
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
