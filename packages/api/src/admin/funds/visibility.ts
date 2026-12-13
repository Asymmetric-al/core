import {
  ORGANIZATION_FUNDS_CAPABILITY,
  UUID_PATTERN,
  extractFundId,
  isValidOptionalNote,
  noStoreJson,
  rpcErrorResponse,
  visibilityBodySchema,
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
      const parsed = visibilityBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return noStoreJson(
          {
            error:
              parsed.error.issues[0]?.message ?? "Invalid visibility payload.",
            requestId,
          },
          400,
        );
      }

      const reason = isValidOptionalNote(parsed.data.reason);

      if (!reason.ok) {
        return noStoreJson(
          {
            error:
              "Reason must be at most 500 characters with no control or formatting characters.",
            requestId,
          },
          400,
        );
      }

      const client = sessionClient as unknown as OrganizationFundSessionClient;

      const { data, error } = await client.rpc(
        "set_organization_fund_visibility",
        {
          p_tenant_id: auth.tenantId,
          p_fund_id: fundId,
          p_public_visibility: parsed.data.publicVisibility,
          p_reason: reason.text,
        },
      );

      if (error) {
        return rpcErrorResponse(
          error,
          "Failed to update fund visibility.",
          requestId,
        );
      }

      return noStoreJson({ fund: data, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to update fund visibility.",
        requestId,
      );
    }
  },
  { capability: ORGANIZATION_FUNDS_CAPABILITY },
);
