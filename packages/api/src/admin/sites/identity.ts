import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";

import {
  SITES_CAPABILITY,
  commandRefusal,
  readBody,
  siteIdentityFromCommand,
  siteIdentityBodySchema,
  sitesFailure,
  withNoStore,
} from "./contract";
import { withOperation } from "../../shared/with-operation";

export const POST = withNoStore(
  withOperation(
    async ({ auth, request, sessionClient, requestId }) => {
      const body = await readBody(
        request,
        siteIdentityBodySchema,
        (data) => data.name,
      );

      if (!body.ok) {
        return body.response;
      }

      const { data, error } = await sessionClient.rpc(
        "set_site_identity",
        rpcArgs("set_site_identity", {
          p_tenant_id: auth.tenantId,
          p_site_id: body.data.siteId,
          p_name: body.data.name ?? null,
          p_footer_credit: body.data.footerCredit ?? null,
        }),
      );

      if (error) {
        return await commandRefusal(
          "identity",
          error,
          {
            P0002: "SITE_NOT_FOUND",
            "22023": "INVALID_REQUEST",
            "23514": "INVALID_NAME",
            "23502": "INVALID_NAME",
          },
          requestId,
        );
      }

      const site = siteIdentityFromCommand(data, auth.tenantId);

      if (!site) {
        return await sitesFailure("identity", null, requestId);
      }

      return NextResponse.json({ site }, { status: 200 });
    },
    { freshProof: true, capability: SITES_CAPABILITY },
  ),
);
