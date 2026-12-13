import { NextResponse } from "next/server";
import { z } from "zod";

import type { PaymentTaxIdAnswer } from "./answer";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ensureJsonBody,
  logApiError,
  toErrorResponse,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const taxIdBodySchema = z.object({
  legalEntityId: z
    .string()
    .regex(UUID_PATTERN, "Valid legalEntityId is required."),
  taxId: z.string().trim().min(1, "A non-empty taxId is required.").max(64),
  reason: z
    .string()
    .trim()
    .min(3, "A reason of 3 to 500 characters is required.")
    .max(500),
});

type QueryError = { code?: string; message: string } | null;

interface TaxIdSessionClient {
  rpc(
    fn: "set_legal_entity_tax_id",
    args: {
      p_tenant_id: string;
      p_legal_entity_id: string;
      p_tax_id: string;
      p_reason: string;
    },
  ): Promise<
    | { data: PaymentTaxIdAnswer["result"]; error: null }
    | { data: null; error: NonNullable<QueryError> }
  >;
}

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

function safeTaxIdErrorMessage(status: number): string {
  if (status === 403) {
    return "You do not have permission to update legal entity tax IDs.";
  }

  if (status === 404) {
    return "Legal entity not found.";
  }

  if (status === 400) {
    return "Invalid tax ID payload.";
  }

  if (status === 409) {
    return "Conflict while updating legal entity tax ID.";
  }

  return "Failed to update legal entity tax ID.";
}

export const PATCH = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const rawBody = await ensureJsonBody(request);
      const parsed = taxIdBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return NextResponse.json(
          {
            error: parsed.error.issues[0]?.message ?? "Invalid tax ID payload.",
            requestId,
          },
          { status: 400 },
        );
      }

      const session = sessionClient as unknown as TaxIdSessionClient;

      const { data, error } = await session.rpc("set_legal_entity_tax_id", {
        p_tenant_id: auth.tenantId,
        p_legal_entity_id: parsed.data.legalEntityId,
        p_tax_id: parsed.data.taxId,
        p_reason: parsed.data.reason,
      });

      if (error) {
        const staffRefusal = databaseStaffRefusal(error);

        if (staffRefusal) {
          return staffRefusal;
        }

        const status = mapStatus(error.code);

        if (status >= 500) {
          logApiError("admin.payment_accounts.tax_id", error);
        }

        return NextResponse.json(
          {
            error: safeTaxIdErrorMessage(status),
            requestId,
          },
          { status },
        );
      }

      return NextResponse.json({
        result: data,
        requestId,
      } satisfies PaymentTaxIdAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to update legal entity tax ID.",
        requestId,
      );
    }
  },
  { freshProof: true, capability: "payments.manage_account" },
);
