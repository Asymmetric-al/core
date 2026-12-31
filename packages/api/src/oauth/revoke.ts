import "server-only";

import { oauthErrorResponse, parseRevokeRequest } from "../agent-access";
import { endAgentConnectionByToken } from "../agents/database";
import { refuseUnlessCoreName } from "../auth/core-name-only";
import { logApiError } from "../shared/http-errors";
import { pausedAnswer } from "./answers";

const done = () =>
  new Response(null, { status: 200, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
  const refused = refuseUnlessCoreName(request);

  if (refused) {
    return refused;
  }

  try {
    const parsed = await parseRevokeRequest(request);

    if (!parsed.ok) {
      return oauthErrorResponse(parsed.error);
    }

    const { digest, clientId } = parsed.asked;

    return digest &&
      (await endAgentConnectionByToken(digest, clientId)) === "busy"
      ? pausedAnswer()
      : done();
  } catch (error) {
    logApiError("oauth.revoke", error);

    return pausedAnswer();
  }
}
