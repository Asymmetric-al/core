import { rpcArgs } from "@asym/database/types";

import {
  ORGANIZATION_FUNDS_CAPABILITY,
  createOrganizationFundBodySchema,
  isValidName,
  isValidOptionalNote,
  noStoreJson,
  rpcErrorResponse,
} from "./contract";
import { ensureJsonBody, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const ORG_FUND_SELECT =
  "id, tenant_id, legal_entity_id, name, currency, fund_kind, public_visibility, restriction_class, public_note, is_active, shortcut_rank, deductibility_policy, goods_services_fmv, quid_pro_quo, in_kind_description, fund_code, created_at, updated_at";

export const GET = withOperation(
  async ({ auth, sessionClient, requestId }) => {
    try {
      const { data, error } = await sessionClient
        .from("funds")
        .select(ORG_FUND_SELECT)
        .eq("tenant_id", auth.tenantId)
        .eq("fund_kind", "organization")
        .is("system_purpose", null)
        .order("shortcut_rank", { ascending: true, nullsFirst: false })
        .order("name", { ascending: true });

      if (error) {
        return rpcErrorResponse(
          error,
          "Failed to list organization-level funds.",
          requestId,
        );
      }

      const fixed = await sessionClient.rpc("organization_fund_fixed_codes", {
        p_tenant_id: auth.tenantId,
      });

      if (fixed.error) {
        return rpcErrorResponse(
          fixed.error,
          "Failed to list organization-level funds.",
          requestId,
        );
      }

      const fixedIds = new Set(fixed.data);

      return noStoreJson({
        funds: (data ?? []).map((fund) => ({
          ...fund,
          fund_code_fixed: fixedIds.has(fund.id),
        })),
        requestId,
      });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to list organization-level funds.",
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
      const parsed = createOrganizationFundBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return noStoreJson(
          {
            error:
              parsed.error.issues[0]?.message ??
              "Invalid organization-level fund payload.",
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

      const { data, error } = await sessionClient.rpc(
        "create_organization_fund",
        rpcArgs("create_organization_fund", {
          p_tenant_id: auth.tenantId,
          p_legal_entity_id: parsed.data.legalEntityId ?? null,
          p_name: name.text,
          p_restriction_class: parsed.data.restrictionClass ?? "unrestricted",
          p_public_visibility: parsed.data.publicVisibility ?? "hidden",
          p_public_note: note.text,
        }),
      );

      if (error) {
        return rpcErrorResponse(
          error,
          "Failed to create organization-level fund.",
          requestId,
        );
      }

      return noStoreJson({ fund: data, requestId }, 201);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to create organization-level fund.",
        requestId,
      );
    }
  },
  { capability: ORGANIZATION_FUNDS_CAPABILITY },
);
