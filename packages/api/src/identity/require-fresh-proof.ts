import { requestScopeOf, type AuthenticatedContext } from "@asym/auth/context";
import { readStaffSession } from "@asym/auth/staff-session";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";

import {
  createRequestSessionClient,
  type RequestSessionClient,
} from "../shared/request-session-client";

export async function requireFreshProof(
  request: Request,
  auth: AuthenticatedContext,
  client?: RequestSessionClient,
  method?: "totp",
) {
  const sessionClient =
    client ?? (await createRequestSessionClient(request, requestScopeOf(auth)));
  const decision = await readStaffSession(sessionClient, auth.tenantId);
  if (
    decision.state === "active" &&
    decision.userId === auth.userId &&
    decision.proof &&
    (!method || method === decision.proof)
  )
    return null;
  if (decision.state === "unavailable")
    return NextResponse.json(
      {
        code: "SESSION_UNAVAILABLE",
        error: "Session verification is unavailable.",
      },
      { status: 503, headers: SESSION_CACHE_HEADERS },
    );
  if (decision.state === "expired")
    return NextResponse.json(
      { code: "SESSION_EXPIRED", error: "Sign in again." },
      { status: 401, headers: SESSION_CACHE_HEADERS },
    );
  return NextResponse.json(
    {
      code: "FRESH_PROOF_REQUIRED",
      error: "Confirm your identity to continue.",
    },
    { status: 403, headers: SESSION_CACHE_HEADERS },
  );
}
