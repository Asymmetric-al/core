import type { Json } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { mapFundAndTaxErrorStatus } from "../shared/database-error-status";
import { cardFeeSettingSchema } from "./answer";
import type { CardFeeSetting, PaymentCardFeeAnswer } from "./answer";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ensureJsonBody,
  logApiError,
  toErrorResponse,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const REASON = "A reason of 3 to 500 characters is required.";

const cardFeeBodySchema = cardFeeSettingSchema.extend({
  reason: z.string(REASON).trim().min(3, REASON).max(500, REASON),
});

const settingRow = z.object({
  tenant_id: z.string(),
  choice: z.string(),
  rate_bps: z.number(),
  revision: z.number(),
});

export function cardFeeSettingOf(
  data: Json | undefined,
  tenantId: string,
): CardFeeSetting | null {
  const row = settingRow.safeParse(data);

  if (!row.success || row.data.tenant_id !== tenantId) {
    return null;
  }

  const { choice, rate_bps: rateBps, revision } = row.data;

  return (
    cardFeeSettingSchema.safeParse({ choice, rateBps, revision }).data ?? null
  );
}

const FAILED = "Failed to save the card processing fee.";

const REFUSALS = new Map([
  [400, "Choose one of the three answers and a rate above 0 and at most 5%."],
  [403, "You do not have permission to change the card processing fee."],
  [
    409,
    "Somebody else saved another answer first. Nothing of yours was saved.",
  ],
]);

export const PATCH = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const parsed = cardFeeBodySchema.safeParse(await ensureJsonBody(request));

      if (!parsed.success) {
        const [issue] = parsed.error.issues;

        return NextResponse.json(
          {
            error:
              issue?.path[0] === "reason" ? issue.message : REFUSALS.get(400),
            requestId,
          },
          { status: 400 },
        );
      }

      const { choice, rateBps, revision, reason } = parsed.data;

      const { data, error } = await sessionClient.rpc("set_card_fee_setting", {
        p_tenant_id: auth.tenantId,
        p_choice: choice,
        p_rate_bps: rateBps,
        p_expected_revision: revision,
        p_reason: reason,
      });

      if (error) {
        const staffRefusal = databaseStaffRefusal(error);

        if (staffRefusal) {
          return staffRefusal;
        }

        const status = mapFundAndTaxErrorStatus(error.code);

        if (status >= 500) {
          logApiError("admin.payment_accounts.card_fee", error);
        }

        return NextResponse.json(
          { error: REFUSALS.get(status) ?? FAILED, requestId },
          { status },
        );
      }

      const saved = cardFeeSettingOf(data, auth.tenantId);
      const answer = z.object({ changed: z.boolean() }).safeParse(data);

      if (
        !answer.success ||
        saved?.choice !== choice ||
        saved.rateBps !== rateBps
      ) {
        return NextResponse.json({ error: FAILED, requestId }, { status: 500 });
      }

      return NextResponse.json({
        result: { ...saved, changed: answer.data.changed },
        requestId,
      } satisfies PaymentCardFeeAnswer);
    } catch (error) {
      return toErrorResponse(error, FAILED, requestId);
    }
  },
  { freshProof: true, capability: "payments.manage_account" },
);
