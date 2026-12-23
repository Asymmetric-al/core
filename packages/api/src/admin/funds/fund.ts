import { rpcArgs } from "@asym/database/types";

import {
  ORGANIZATION_FUNDS_CAPABILITY,
  UUID_PATTERN,
  extractFundId,
  isValidName,
  isValidOptionalNote,
  noStoreJson,
  rpcErrorResponse,
  setOrganizationFundCodeBodySchema,
  updateOrganizationFundBodySchema,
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

      if (rawBody instanceof Object && "fundCode" in rawBody) {
        const code = setOrganizationFundCodeBodySchema.safeParse(rawBody);

        if (!code.success) {
          return noStoreJson(
            {
              error:
                code.error.issues[0]?.message ?? "Invalid fund code payload.",
              requestId,
            },
            400,
          );
        }

        const saved = await sessionClient.rpc("set_organization_fund_code", {
          p_tenant_id: auth.tenantId,
          p_fund_id: fundId,
          p_fund_code: code.data.fundCode,
        });

        if (saved.error) {
          return rpcErrorResponse(
            saved.error,
            "Failed to change the fund's code.",
            requestId,
          );
        }

        return noStoreJson({ fund: saved.data, requestId });
      }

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

      const { data, error } = await sessionClient.rpc(
        "update_organization_fund",
        rpcArgs("update_organization_fund", {
          p_tenant_id: auth.tenantId,
          p_fund_id: fundId,
          p_name: nextName,
          p_public_note: nextPublicNote,
          p_restriction_class: parsed.data.restrictionClass ?? null,
          p_clear_public_note: clearPublicNote,
        }),
      );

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
