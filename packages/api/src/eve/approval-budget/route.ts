import { requestScopeOf } from "@asym/auth/context";
import { NextResponse } from "next/server";

import { type EveApprovalBudgetAnswer } from "./answer";
import {
  createEveBudgetEmergencyOverride,
  decideEvePolicyApproval,
  executeEvePolicyTracer,
  requestEvePolicyApproval,
} from "./control";
import { mutateEveApprovalBudgetSchema } from "./schema";
import { loadEveApprovalBudgetAdminView } from "./store";
import { ApiHttpError } from "../../shared/api-http-error";
import { ensureJsonBody, toErrorResponse } from "../../shared/http-errors";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../../shared/request-session-client";
import { withPlatformOperation } from "../../shared/with-operation";

export const GET = withPlatformOperation(
  async ({ auth, requestId, supabaseAdmin }) => {
    try {
      return NextResponse.json({
        ...(await loadEveApprovalBudgetAdminView({
          tenantId: auth.tenantId,
          supabaseAdmin,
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
  { tenantAdministrator: true },
);
export const POST = withPlatformOperation(
  async ({ auth, request, requestId, supabaseAdmin }) => {
    try {
      const mutation = mutateEveApprovalBudgetSchema.parse(
        await ensureJsonBody(request),
      );
      let result: unknown;
      if (mutation.action === "execute")
        result = await executeEvePolicyTracer({
          auth,
          supabaseAdmin,
          ...mutation,
        });
      else if (mutation.action === "request_approval")
        result = {
          approvalId: await requestEvePolicyApproval({
            auth,
            supabaseAdmin,
            ...mutation,
          }),
        };
      else if (mutation.action === "decide_approval") {
        await decideEvePolicyApproval({ auth, supabaseAdmin, ...mutation });
        result = { decided: true };
      } else {
        const scope = requestScopeOf(auth);
        if (!scope) throw new ApiHttpError(403, "Active assignment required");
        if (!requestCarriesSupabaseSession(request))
          throw new ApiHttpError(
            401,
            "A Supabase session is required.",
            undefined,
            "SESSION_REQUIRED",
          );
        result = {
          overrideId: await createEveBudgetEmergencyOverride({
            ...mutation,
            sessionClient: await createRequestSessionClient(request, scope),
          }),
        };
      }
      return NextResponse.json({
        ...(await loadEveApprovalBudgetAdminView({
          tenantId: auth.tenantId,
          supabaseAdmin,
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
  { tenantAdministrator: true },
);
