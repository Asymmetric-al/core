import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ApiHttpError } from "../shared/api-http-error";
import {
  ensureJsonBody,
  toApiHttpError,
  WORKER_RECORD_NOT_SET_UP_HINT,
} from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

const SUBMISSION_KEY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const partnerSchema = z
  .object({
    name: z.string().max(1000),
    phone: z.string().max(1000).nullable().optional(),
    type: z.enum(["Individual", "Organization", "Church"]),
    frequency: z.enum(["Monthly", "One-Time", "Annually", "Irregular"]),
    location: z.string().max(1000),
  })
  .strict();

const KEY_CONFLICT_HINT = "add_partner_key";

const REFUSALS = new Map<string, readonly [status: number, message: string]>([
  ["42501", [403, "Forbidden: this assignment cannot add partners here."]],
  ["22023", [400, "Check the partner's details and try again."]],
]);

const addPartnerResultSchema = z.object({
  donorId: z.string(),
  partyId: z.string(),
  commandLogId: z.string(),
  duplicate: z.boolean(),
});

export type AddPartnerResult = z.infer<typeof addPartnerResultSchema>;

function readSubmissionKey(request: Request): string {
  const sent = request.headers.get("idempotency-key")?.trim();

  if (!sent || !SUBMISSION_KEY.test(sent)) {
    throw new ApiHttpError(400, "Idempotency-Key must be a UUID.");
  }

  return sent.toLowerCase();
}

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const idempotencyKey = readSubmissionKey(request);
    const partner = partnerSchema.parse(await ensureJsonBody(request));

    const { data, error } = await sessionClient.rpc(
      "add_partner",
      rpcArgs("add_partner", {
        p_tenant_id: auth.tenantId,
        p_idempotency_key: idempotencyKey,
        p_name: partner.name,
        p_phone: partner.phone?.trim() ? partner.phone : null,
        p_type: partner.type,
        p_frequency: partner.frequency,
        p_location: partner.location,
        p_request_id: requestId,
      }),
    );

    if (error) {
      if (error.hint === WORKER_RECORD_NOT_SET_UP_HINT) {
        throw toApiHttpError(error);
      }

      if (error.code === "23505" && error.hint === KEY_CONFLICT_HINT) {
        throw new ApiHttpError(
          409,
          "This form was already used for a different partner. Press Add Partner again.",
        );
      }

      const refusal = error.code ? REFUSALS.get(error.code) : undefined;

      if (refusal) {
        throw new ApiHttpError(refusal[0], refusal[1]);
      }

      throw new Error(error.message || "add_partner failed.");
    }

    const parsed = addPartnerResultSchema.safeParse(data);

    if (!parsed.success) {
      throw new Error("add_partner answered without the stored pair.");
    }

    const result = parsed.data;

    return NextResponse.json(
      { ...result, requestId },
      { status: result.duplicate ? 200 : 201 },
    );
  },
  { capability: "partners.add", roleClasses: ["missionary"] },
);
