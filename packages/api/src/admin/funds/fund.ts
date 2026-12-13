import {
  ORGANIZATION_FUNDS_CAPABILITY,
  UUID_PATTERN,
  extractFundId,
  isValidName,
  isValidOptionalNote,
  noStoreJson,
  rpcErrorResponse,
  updateOrganizationFundBodySchema,
} from "./contract";
import type { OrganizationFundSessionClient } from "./contract";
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

      let nextName: string | null = null;

      if (parsed.data.name !== undefined) {
        const name = isValidName(parsed.data.name);

        if (!name.ok) {
          return noStoreJson(
            {
              error:
                "A non-blank fund name of 1 to 160 characters is required.",
              requestId,
            },
            400,
          );
        }

        nextName = name.text;
      }

      let nextPublicNote: string | null = null;
      let clearPublicNote = false;

      if (parsed.data.publicNote !== undefined) {
        if (parsed.data.publicNote === null) {
          clearPublicNote = true;
        } else {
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

          if (note.text === null) {
            clearPublicNote = true;
          } else {
            nextPublicNote = note.text;
          }
        }
      }

      const client = sessionClient as unknown as OrganizationFundSessionClient;

      const { data, error } = await client.rpc("update_organization_fund", {
        p_tenant_id: auth.tenantId,
        p_fund_id: fundId,
        p_name: nextName,
        p_public_note: nextPublicNote,
        p_restriction_class: parsed.data.restrictionClass ?? null,
        p_clear_public_note: clearPublicNote,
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
