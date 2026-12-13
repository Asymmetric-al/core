import {
  getAuthContext,
  requestScopeOf,
  requireCapability,
  type AuthenticatedContext,
} from "@asym/auth/context";
import { getAdminClient } from "@asym/database/supabase/admin";
import { type NextRequest, NextResponse } from "next/server";

import { type AdminContributionsListAnswer } from "./answers";
import { parseAdminContributionsParams } from "./query";
import { listAdminContributions } from "./service";
import { toErrorResponse } from "../../shared/http-errors";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../../shared/request-session-client";

function requireAdminSupabase() {
  const { client, error } = getAdminClient();
  if (!client) {
    throw new Error(error || "Admin client unavailable");
  }

  return client;
}

export async function GET(request: NextRequest) {
  try {
    const supabaseAdmin = requireAdminSupabase();
    const auth = await getAuthContext(request);
    requireCapability(auth, "admin.gifts.manage");
    const ctx = auth as AuthenticatedContext;

    const params = parseAdminContributionsParams(
      new URL(request.url).searchParams,
    );
    const scope = requestScopeOf(ctx);
    const postedClient =
      scope && requestCarriesSupabaseSession(request)
        ? await createRequestSessionClient(request, scope)
        : undefined;
    const result = await listAdminContributions(
      supabaseAdmin,
      ctx.tenantId,
      params,
      postedClient ? { postedClient } : undefined,
    );

    return NextResponse.json(result satisfies AdminContributionsListAnswer);
  } catch (error) {
    return toErrorResponse(error, "Failed to load contributions.");
  }
}
