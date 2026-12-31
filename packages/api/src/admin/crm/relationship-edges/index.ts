import { hasContextCapability } from "@asym/auth/context";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";
import { parseEdgeQuery } from "./query";
import { relationshipPage } from "./page";
import { requireCrmAccess } from "../../../crm/auth/access";
import { withOperation } from "../../../shared/with-operation";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const actor = requireCrmAccess(auth, {
      action: "crm.relationship.read",
      resourceType: "relationship",
    });

    const page = await relationshipPage({
      ...parseEdgeQuery(new URL(request.url).searchParams),
      tenantId: actor.tenantId,
      canReadGiving: hasContextCapability(auth, "contributions.view_detail"),
      sessionClient,
    });

    return NextResponse.json(
      { ...page, requestId },
      { headers: SESSION_CACHE_HEADERS },
    );
  },
  { capability: "admin.crm.manage" },
);
