import {
  ORGANIZATION_FUNDS_CAPABILITY,
  noStoreJson,
  pinFundBodySchema,
  rpcErrorResponse,
  shortcutsBodySchema,
} from "./contract";
import type { OrganizationFundSessionClient } from "./contract";
import { ensureJsonBody, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

export const PUT = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const rawBody = await ensureJsonBody(request);
      const parsed = shortcutsBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return noStoreJson(
          {
            error:
              parsed.error.issues[0]?.message ?? "Invalid shortcuts payload.",
            requestId,
          },
          400,
        );
      }

      const normalized = parsed.data.fundIds.map((id) => id.toLowerCase());

      if (new Set(normalized).size !== normalized.length) {
        return noStoreJson(
          { error: "Duplicate fund IDs are not allowed.", requestId },
          400,
        );
      }

      const client = sessionClient as unknown as OrganizationFundSessionClient;

      const { data, error } = await client.rpc(
        "set_organization_fund_shortcuts",
        {
          p_tenant_id: auth.tenantId,
          p_fund_ids: parsed.data.fundIds,
        },
      );

      if (error) {
        return rpcErrorResponse(
          error,
          "Failed to save organization fund shortcuts.",
          requestId,
        );
      }

      return noStoreJson({ shortcuts: data, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to save organization fund shortcuts.",
        requestId,
      );
    }
  },
  { capability: ORGANIZATION_FUNDS_CAPABILITY },
);

export const POST = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const rawBody = await ensureJsonBody(request);
      const parsed = pinFundBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return noStoreJson(
          {
            error: parsed.error.issues[0]?.message ?? "Invalid pin payload.",
            requestId,
          },
          400,
        );
      }

      const client = sessionClient as unknown as OrganizationFundSessionClient;

      const { data, error } = await client.rpc("pin_organization_fund", {
        p_tenant_id: auth.tenantId,
        p_fund_id: parsed.data.fundId,
      });

      if (error) {
        return rpcErrorResponse(
          error,
          "Failed to pin organization-level fund.",
          requestId,
        );
      }

      return noStoreJson({ result: data, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to pin organization-level fund.",
        requestId,
      );
    }
  },
  { capability: ORGANIZATION_FUNDS_CAPABILITY },
);
