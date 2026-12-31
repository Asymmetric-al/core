import { NextResponse } from "next/server";
import { z } from "zod";

import { mapFundAndTaxErrorStatus } from "../shared/database-error-status";
import {
  MISSIONARY_STATEMENT_LIMIT,
  missionaryStatementOf,
  paymentMissionaryStatementAnswerSchema,
  statementLength,
} from "./answer";
import type { PaymentMissionaryStatementAnswer } from "./answer";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ensureJsonBody,
  logApiError,
  toErrorResponse,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const REASON = "A reason of 3 to 500 characters is required.";
const ENTITY = "Choose the legal entity these words are for.";
const LENGTH = `Write at most ${MISSIONARY_STATEMENT_LIMIT} characters.`;
const VERSION = "Reload this page, then save the words again.";
const FAILED = "Failed to save what donors read.";

const NAMES_A_PERSON =
  "These words can’t be used. Write them without a person’s name.";

const statementBodySchema = z.object({
  legalEntityId: z
    .string(ENTITY)
    .regex(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
      ENTITY,
    ),
  statement: z
    .string(LENGTH)
    .refine(
      (typed) => statementLength(typed) <= MISSIONARY_STATEMENT_LIMIT,
      LENGTH,
    )
    .transform(missionaryStatementOf),
  version: z.int(VERSION).min(0, VERSION),
  reason: z.string(REASON).trim().min(3, REASON).max(500, REASON),
});

const REFUSALS = new Map([
  [
    400,
    `${LENGTH} If you pasted them, remove characters that can’t be seen, or type the words here.`,
  ],
  [403, "You do not have permission to change what donors read."],
  [404, "Legal entity not found."],
  [409, "Somebody else saved other words first. Yours were not saved."],
]);

export const PATCH = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const parsed = statementBodySchema.safeParse(
        await ensureJsonBody(request),
      );

      if (!parsed.success) {
        const refusal = parsed.error.issues[0]?.message ?? FAILED;

        return NextResponse.json(
          { error: refusal, requestId },
          { status: 400 },
        );
      }

      const { legalEntityId, version, reason } = parsed.data;
      const statement = parsed.data.statement || null;

      const { data, error } = await sessionClient.rpc(
        "set_missionary_gift_statement",
        {
          p_tenant_id: auth.tenantId,
          p_legal_entity_id: legalEntityId,
          p_statement: statement,
          p_expected_version: version,
          p_reason: reason,
        },
      );

      if (error) {
        const staffRefusal = databaseStaffRefusal(error);

        if (staffRefusal) {
          return staffRefusal;
        }

        if (error.message === "missionary_statement_names_person") {
          return NextResponse.json(
            { error: NAMES_A_PERSON, requestId },
            { status: 400 },
          );
        }

        const status = mapFundAndTaxErrorStatus(error.code);

        if (status >= 500) {
          logApiError("admin.payment_accounts.missionary_statement", error);
        }

        return NextResponse.json(
          { error: REFUSALS.get(status) ?? FAILED, requestId },
          { status },
        );
      }

      const answer = paymentMissionaryStatementAnswerSchema.safeParse({
        result: data,
        requestId,
      });

      const saved = answer.data?.result;

      if (
        !answer.success ||
        saved?.tenant_id !== auth.tenantId ||
        saved.legal_entity_id !== legalEntityId.toLowerCase() ||
        saved.missionary_statement !== statement
      ) {
        return NextResponse.json({ error: FAILED, requestId }, { status: 500 });
      }

      return NextResponse.json(
        answer.data satisfies PaymentMissionaryStatementAnswer,
      );
    } catch (error) {
      return toErrorResponse(error, FAILED, requestId);
    }
  },
  { freshProof: true, capability: "payments.manage_account" },
);
