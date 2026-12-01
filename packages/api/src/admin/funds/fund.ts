import {
  ORGANIZATION_FUNDS_CAPABILITY,
  UUID_PATTERN,
  extractFundId,
  isValidName,
  isValidOptionalNote,
  noStoreJson,
  rpcErrorResponse,
  updateOrganizationFundBodySchema,
  type OrganizationFundSessionClient,
} from "./contract";
import { ensureJsonBody, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

export const PATCH = withOperation(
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
      const parsed = updateOrganizationFundBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        return noStoreJson(
          {
            error:
              parsed.error.issues[0]?.message ?? "Invalid fund update payload.",
            requestId,
          },
          400,
        );
      }

      const name = isValidName(parsed.data.name);
      if (!name.ok) {
        return noStoreJson(
          {
            error: "A non-blank fund name of 1 to 160 characters is required.",
            requestId,
          },
          400,
        );
      }

      const note = isValidOptionalNote(parsed.data.publicNote);
      if (!note.ok) {
        return noStoreJson(
          {
            error:
              "Public note must be at most 500 characters with no control or formatting characters.",
            requestId,
          },
          400,
        );
      }

      const client = sessionClient as unknown as OrganizationFundSessionClient;
      const { data, error } = await client.rpc("update_organization_fund", {
        p_tenant_id: auth.tenantId,
        p_fund_id: fundId,
        p_name: name.text,
        p_public_note: note.text,
        p_restriction_class: parsed.data.restrictionClass ?? null,
      });

      if (error) {
        return rpcErrorResponse(
          error,
          "Failed to update organization-level fund.",
          requestId,
        );
      }

      return noStoreJson({ fund: data, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to update organization-level fund.",
        requestId,
      );
    }
  },
  { capability: ORGANIZATION_FUNDS_CAPABILITY },
);
