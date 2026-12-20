import { requestScopeOf } from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import { readStaffSession } from "@asym/auth/staff-session";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";

import { staffRefusalResponse } from "./staff-refusal";
import { createRequestSessionClient } from "../shared/request-session-client";
import type { RequestSessionClient } from "../shared/request-session-client";

const acceptedProofMethods = new Set(["password"]);

export async function requireFreshProof(
  request: Request,
  auth: AuthenticatedContext,
  client?: RequestSessionClient,
) {
  const sessionClient =
    client ?? (await createRequestSessionClient(request, requestScopeOf(auth)));

  const decision = await readStaffSession(sessionClient, auth.tenantId);

  if (
    decision.state === "active" &&
    decision.userId === auth.userId &&
    decision.proof &&
    acceptedProofMethods.has(decision.proof)
  ) {
    return null;
  }

  if (decision.state === "unavailable") {
    return NextResponse.json(
      {
        code: "SESSION_UNAVAILABLE",
        error: "Session verification is unavailable.",
      },
      { status: 503, headers: SESSION_CACHE_HEADERS },
    );
  }

  if (decision.state === "expired") {
    return staffRefusalResponse("SESSION_EXPIRED");
  }

  if (decision.state !== "active" || decision.userId !== auth.userId) {
    return NextResponse.json(
      { code: "FORBIDDEN", error: "Staff access required." },
      { status: 403, headers: SESSION_CACHE_HEADERS },
    );
  }

  return staffRefusalResponse("FRESH_PROOF_REQUIRED");
}
