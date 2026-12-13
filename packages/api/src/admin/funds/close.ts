import {
  ORGANIZATION_FUNDS_CAPABILITY,
  UUID_PATTERN,
  closeFundBodySchema,
  extractFundId,
  isValidRequiredReason,
  noStoreJson,
  rpcErrorResponse,
} from "./contract";
import type { OrganizationFundSessionClient } from "./contract";
import { ensureJsonBody, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

export const POST = withOperation(
  async ({ auth, request, sessionClient, requestId }, routeContext) => {
    try {
      const fundId = await extractFundId(routeContext);

      if (!UUID_PATTERN.test(fundId)) {
        return noStoreJson(
          { error: "Valid fundId is required.", requestId },
          400,
        );
      }

      const rawBody = await ensureJsonBody(request);
      const parsed = closeFundBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return noStoreJson(
          {
            error:
              parsed.error.issues[0]?.message ?? "Invalid close fund payload.",
            requestId,
          },
          400,
        );
      }

      const reason = isValidRequiredReason(parsed.data.reason);

      if (!reason.ok) {
        return noStoreJson(
          {
            error:
              "A non-blank reason of 3 to 500 characters is required to close a fund.",
            requestId,
          },
          400,
        );
      }

      const client = sessionClient as unknown as OrganizationFundSessionClient;

      const { data, error } = await client.rpc("close_organization_fund", {
        p_tenant_id: auth.tenantId,
        p_fund_id: fundId,
        p_reason: reason.text,
      });

      if (error) {
        return rpcErrorResponse(
          error,
          "Failed to close organization-level fund.",
          requestId,
        );
      }

      return noStoreJson({ fund: data, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to close organization-level fund.",
        requestId,
      );
    }
  },
  { capability: ORGANIZATION_FUNDS_CAPABILITY },
);
