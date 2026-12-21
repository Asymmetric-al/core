import { NextResponse } from "next/server";
import { z } from "zod";

import { paymentTaxTimeZoneAnswerSchema } from "./answer";
import type { PaymentTaxTimeZoneAnswer } from "./answer";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ensureJsonBody,
  logApiError,
  toErrorResponse,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const taxTimeZoneBodySchema = z.object({
  legalEntityId: z
    .string()
    .regex(UUID_PATTERN, "Valid legalEntityId is required."),
  timeZone: z
    .string()
    .trim()
    .min(1, "Choose the legal entity's tax time zone.")
    .max(64),
  reason: z
    .string()
    .trim()
    .min(3, "A reason of 3 to 500 characters is required.")
    .max(500),
});

const INVALID_TIME_ZONE = "legal_entity_tax_time_zone_invalid";

function mapStatus(code: string | undefined): number {
  if (code === "42501") {
    return 403;
  }

  if (code === "P0002") {
    return 404;
  }

  if (code === "22023" || code === "22P02") {
    return 400;
  }

  if (
    code === "40001" ||
    code === "23505" ||
    code === "23514" ||
    code === "55000"
  ) {
    return 409;
  }

  return 500;
}

function safeTaxTimeZoneErrorMessage(
  status: number,
  message: string | undefined,
): string {
  if (status === 403) {
    return "You do not have permission to update legal entity tax time zones.";
  }

  if (status === 404) {
    return "Legal entity not found.";
  }

  if (status === 400 && message === INVALID_TIME_ZONE) {
    return "That is not a time zone the database knows. Choose one from the list.";
  }

  if (status === 400) {
    return "Invalid tax time zone payload.";
  }

  if (status === 409) {
    return "Conflict while updating the legal entity tax time zone.";
  }

  return "Failed to update the legal entity tax time zone.";
}

export const PATCH = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const rawBody = await ensureJsonBody(request);
      const parsed = taxTimeZoneBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return NextResponse.json(
          {
            error:
              parsed.error.issues[0]?.message ??
              "Invalid tax time zone payload.",
            requestId,
          },
          { status: 400 },
        );
      }

      const { data, error } = await sessionClient.rpc(
        "set_legal_entity_tax_time_zone",
        {
          p_tenant_id: auth.tenantId,
          p_legal_entity_id: parsed.data.legalEntityId,
          p_time_zone: parsed.data.timeZone,
          p_reason: parsed.data.reason,
        },
      );

      if (error) {
        const staffRefusal = databaseStaffRefusal(error);

        if (staffRefusal) {
          return staffRefusal;
        }

        const status = mapStatus(error.code);

        if (status >= 500) {
          logApiError("admin.payment_accounts.tax_time_zone", error);
        }

        return NextResponse.json(
          {
            error: safeTaxTimeZoneErrorMessage(status, error.message),
            requestId,
          },
          { status },
        );
      }

      const answer = paymentTaxTimeZoneAnswerSchema.safeParse({
        result: data,
        requestId,
      });

      if (!answer.success) {
        return NextResponse.json(
          {
            error: safeTaxTimeZoneErrorMessage(500, undefined),
            requestId,
          },
          { status: 500 },
        );
      }

      return NextResponse.json(answer.data satisfies PaymentTaxTimeZoneAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to update the legal entity tax time zone.",
        requestId,
      );
    }
  },
  { freshProof: true, capability: "payments.manage_account" },
);
