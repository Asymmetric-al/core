import { frontNotFound, withoutFrontHeaders } from "@asym/auth/front";
import { agentPassThrough } from "@asym/auth/middleware";
import { organizationNameRefusal } from "@asym/auth/organization-name";
import {
  lookUpVerifiedName,
  verifiedNameUnavailable,
} from "@asym/auth/verified-name";

import { publicRequestHost } from "./public-release-request";

import type { NextRequest, NextResponse } from "next/server";

export async function answerAgentPath(
  request: NextRequest,
): Promise<NextResponse> {
  const host = publicRequestHost(request.headers);

  if (host === null) {
    return organizationNameRefusal();
  }

  const name = await lookUpVerifiedName(host, "website");

  if (name.kind === "unavailable") {
    return verifiedNameUnavailable();
  }

  return name.kind === "admitted"
    ? agentPassThrough(withoutFrontHeaders(request))
    : frontNotFound();
}
