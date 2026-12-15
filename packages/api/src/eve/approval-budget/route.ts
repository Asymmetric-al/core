import { NextResponse } from "next/server";

import type { EveApprovalBudgetAnswer } from "./answer";
import {
  createEveBudgetEmergencyOverride,
  decideEvePolicyApproval,
  executeEvePolicyTracer,
  requestEvePolicyApproval,
} from "./control";
import { mutateEveApprovalBudgetSchema } from "./schema";
import { loadEveApprovalBudgetAdminView } from "./store";
import type { EvePolicyConsultResult } from "./types";
import { ensureJsonBody, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

type ApprovalBudgetMutationResult =
  | EvePolicyConsultResult
  | { approvalId: string }
  | { decided: true }
  | { overrideId: string };

export const GET = withOperation(
  async ({ auth, requestId, sessionClient }) => {
    try {
      return NextResponse.json({
        ...(await loadEveApprovalBudgetAdminView({
          tenantId: auth.tenantId,
          sessionClient,
        })),
        requestId,
      } satisfies EveApprovalBudgetAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load Eve approval and budget policy.",
        requestId,
      );
    }
  },
  { tenantAdministrator: true, platformOperator: true },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      const mutation = mutateEveApprovalBudgetSchema.parse(
        await ensureJsonBody(request),
      );

      let result: ApprovalBudgetMutationResult;

      if (mutation.action === "execute") {
        result = await executeEvePolicyTracer({
          auth,
          sessionClient,
          ...mutation,
        });
      } else if (mutation.action === "request_approval") {
        result = {
          approvalId: await requestEvePolicyApproval({
            auth,
            sessionClient,
            ...mutation,
          }),
        };
      } else if (mutation.action === "decide_approval") {
        await decideEvePolicyApproval({ auth, sessionClient, ...mutation });
        result = { decided: true };
      } else {
        result = {
          overrideId: await createEveBudgetEmergencyOverride({
            ...mutation,
            sessionClient,
          }),
        };
      }

      return NextResponse.json({
        ...(await loadEveApprovalBudgetAdminView({
          tenantId: auth.tenantId,
          sessionClient,
        })),
        mutation: { action: mutation.action, result },
        requestId,
      } satisfies EveApprovalBudgetAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to apply Eve approval and budget policy.",
        requestId,
      );
    }
  },
  { tenantAdministrator: true, platformOperator: true },
);
