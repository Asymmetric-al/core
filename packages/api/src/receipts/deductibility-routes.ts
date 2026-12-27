import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  deductibilityAnswerSchema,
  deductibilityDefaultSchema,
  resolveDeductibility,
} from "./deductibility";
import {
  deductibilityDefaultsSchema,
  giftDeductibilityInputsSchema,
  savedDeductibilityAnswerSchema,
  savedDeductibilityDefaultSchema,
} from "./deductibility-answers";
import type { GiftDeductibilityView } from "./deductibility-answers";
import { databaseStaffRefusal } from "../identity/staff-refusal";
import {
  ApiHttpError,
  ensureJsonBody,
  logApiError,
  toErrorResponse,
} from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";
import type { OperationRouteContext } from "../shared/with-operation";

const FUND_CAPABILITY = "contributions.manage_settings";

const GIFT_CAPABILITY = "contributions.apply_corrections";

const NO_STORE = { "Cache-Control": "no-store" };

const REASON_REQUIRED = "Give a reason of 3 to 500 characters.";

const ANSWER_REQUIRED =
  "Choose an answer. For goods or services, describe them and give their fair market value. For a gift in kind, describe it.";

const NOT_FOUND = "This couldn’t be found. Reload the page.";

const CHANGED = "Someone changed this at the same time. Reload and try again.";

const SAVE_FAILED = "The answer couldn’t be saved.";

const READ_FAILED = "The answers couldn’t be read.";

const reasonSchema = z
  .string({ error: REASON_REQUIRED })
  .trim()
  .min(3, REASON_REQUIRED)
  .max(500, REASON_REQUIRED);

const fundBodySchema = z.strictObject({
  answer: deductibilityAnswerSchema.nullable(),
  reason: reasonSchema,
});

const lineBodySchema = fundBodySchema.extend({
  lineId: z.guid("Choose a line of the gift."),
});

const defaultBodySchema = z.strictObject({
  legalEntityId: z.guid("Choose a legal entity.").nullable(),
  policy: deductibilityDefaultSchema.nullable(),
  reason: reasonSchema,
});

interface DatabaseError {
  code?: string;
  message: string;
}

const REFUSALS = new Map([
  ["42501", { status: 403, error: "You do not have permission to do this." }],
  ["P0002", { status: 404, error: NOT_FOUND }],
  ["22023", { status: 400, error: ANSWER_REQUIRED }],
  ["40001", { status: 409, error: CHANGED }],
  ["40P01", { status: 409, error: CHANGED }],
  ["55P03", { status: 409, error: CHANGED }],
]);

function refuse(error: DatabaseError, failed: string, requestId: string) {
  const staffRefusal = databaseStaffRefusal(error);

  if (staffRefusal) {
    return staffRefusal;
  }

  const refusal = REFUSALS.get(error.code ?? "");

  if (!refusal) {
    logApiError("receipts.deductibility", error);
  }

  return NextResponse.json(
    { error: refusal?.error ?? failed, requestId },
    { status: refusal?.status ?? 500, headers: NO_STORE },
  );
}

function unreadable(error: z.ZodError, failed: string, requestId: string) {
  logApiError("receipts.deductibility", error);

  return NextResponse.json(
    { error: failed, requestId },
    { status: 500, headers: NO_STORE },
  );
}

async function readBody<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
): Promise<z.output<Schema>> {
  const parsed = schema.safeParse(await ensureJsonBody(request));

  if (!parsed.success) {
    const issue = parsed.error.issues[0];

    throw new ApiHttpError(
      400,
      issue && issue.path[0] !== "answer" && issue.path[0] !== "policy"
        ? issue.message
        : ANSWER_REQUIRED,
    );
  }

  return parsed.data;
}

async function pathId(
  routeContext: OperationRouteContext | undefined,
  name: string,
): Promise<string> {
  const id = z.guid().safeParse((await routeContext?.params)?.[name]);

  if (!id.success) {
    throw new ApiHttpError(404, NOT_FOUND);
  }

  return id.data;
}

function answerWith<Schema extends z.ZodObject>(
  result: { data: unknown; error: DatabaseError | null },
  schema: Schema,
  failed: string,
  requestId: string,
) {
  if (result.error) {
    return refuse(result.error, failed, requestId);
  }

  const answer = schema.safeParse(result.data);

  return answer.success
    ? NextResponse.json({ ...answer.data, requestId }, { headers: NO_STORE })
    : unreadable(answer.error, failed, requestId);
}

export const fundPOST = withOperation(
  async ({ auth, request, sessionClient, requestId }, routeContext) => {
    try {
      const fundId = await pathId(routeContext, "fundId");
      const body = await readBody(request, fundBodySchema);

      return answerWith(
        await sessionClient.rpc(
          "set_fund_deductibility",
          rpcArgs("set_fund_deductibility", {
            p_tenant_id: auth.tenantId,
            p_fund_id: fundId,
            p_answer: body.answer,
            p_reason: body.reason,
          }),
        ),
        savedDeductibilityAnswerSchema,
        SAVE_FAILED,
        requestId,
      );
    } catch (error) {
      return toErrorResponse(error, SAVE_FAILED, requestId);
    }
  },
  { capability: FUND_CAPABILITY },
);

export const defaultsGET = withOperation(
  async ({ auth, sessionClient, requestId }) => {
    try {
      return answerWith(
        await sessionClient.rpc("deductibility_defaults", {
          p_tenant_id: auth.tenantId,
        }),
        deductibilityDefaultsSchema,
        READ_FAILED,
        requestId,
      );
    } catch (error) {
      return toErrorResponse(error, READ_FAILED, requestId);
    }
  },
  { capability: FUND_CAPABILITY },
);

export const defaultsPUT = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const body = await readBody(request, defaultBodySchema);

      return answerWith(
        await sessionClient.rpc(
          "set_deductibility_default",
          rpcArgs("set_deductibility_default", {
            p_tenant_id: auth.tenantId,
            p_legal_entity_id: body.legalEntityId,
            p_policy: body.policy,
            p_reason: body.reason,
          }),
        ),
        savedDeductibilityDefaultSchema,
        SAVE_FAILED,
        requestId,
      );
    } catch (error) {
      return toErrorResponse(error, SAVE_FAILED, requestId);
    }
  },
  { capability: FUND_CAPABILITY },
);

export const giftGET = withOperation(
  async ({ auth, sessionClient, requestId }, routeContext) => {
    try {
      const donationId = await pathId(routeContext, "contributionId");

      const { data, error } = await sessionClient.rpc(
        "gift_deductibility_inputs",
        { p_tenant_id: auth.tenantId, p_donation_id: donationId },
      );

      if (error) {
        return refuse(error, READ_FAILED, requestId);
      }

      const read = giftDeductibilityInputsSchema.safeParse(data);

      if (!read.success) {
        return unreadable(read.error, READ_FAILED, requestId);
      }

      const inputs = read.data;

      const resolved = resolveDeductibility({
        ...inputs,
        lines: inputs.lines.map((line) => ({ ...line, designation: null })),
      });

      const facts = new Map(
        resolved.lines.map((line) => [line.line_id, line] as const),
      );

      const view = {
        receipt: inputs.receipt,
        currency: inputs.currency,
        deductible_total: resolved.deductible_total,
        is_confirmed: resolved.is_confirmed,
        lines: inputs.lines.flatMap(({ fund: _fund, ...line }) => {
          const lineFacts = facts.get(line.line_id);

          return lineFacts ? [{ ...line, facts: lineFacts }] : [];
        }),
      } satisfies GiftDeductibilityView;

      return NextResponse.json({ ...view, requestId }, { headers: NO_STORE });
    } catch (error) {
      return toErrorResponse(error, READ_FAILED, requestId);
    }
  },
  { capability: GIFT_CAPABILITY },
);

export const giftLinePOST = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const body = await readBody(request, lineBodySchema);

      return answerWith(
        await sessionClient.rpc(
          "set_gift_line_deductibility",
          rpcArgs("set_gift_line_deductibility", {
            p_tenant_id: auth.tenantId,
            p_line_id: body.lineId,
            p_answer: body.answer,
            p_reason: body.reason,
          }),
        ),
        savedDeductibilityAnswerSchema,
        SAVE_FAILED,
        requestId,
      );
    } catch (error) {
      return toErrorResponse(error, SAVE_FAILED, requestId);
    }
  },
  { capability: GIFT_CAPABILITY },
);
