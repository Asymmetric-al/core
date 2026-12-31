import "server-only";

import {
  makeSecret,
  oauthErrorResponse,
  parseTokenRequest,
} from "../agent-access";
import type { TokenRequest } from "../agent-access";
import { agentConnectionsIssuer } from "../agent-access/connections-open";
import { exchangeAgentCode, exchangeAgentRefresh } from "../agents/database";
import type { AgentExchange, NewTokenDigests } from "../agents/database";
import { refuseUnlessCoreName } from "../auth/core-name-only";
import { logApiError } from "../shared/http-errors";
import { offAnswer, pausedAnswer, refusedExchangeAnswer } from "./answers";

const NEW_TOKEN_HEADERS = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
} as const;

type Issued = Extract<AgentExchange, { outcome: "issued" }>;

function secondsLeft(until: string): number {
  return Math.max(0, Math.floor((Date.parse(until) - Date.now()) / 1000));
}

async function exchange(
  { shown, ...request }: TokenRequest,
  issue: NewTokenDigests | null,
): Promise<AgentExchange | null> {
  if (!shown) {
    return null;
  }

  const asked = request.ok ? request.asked : null;

  if (shown.kind === "code") {
    return await exchangeAgentCode(
      shown.digest,
      asked?.grant === "code" ? asked : null,
      issue,
    );
  }

  return await exchangeAgentRefresh(
    shown.digest,
    asked?.grant === "refresh" ? asked : null,
    issue,
  );
}

function tokenAnswer(
  { scope, accessExpiresAt }: Issued,
  accessToken: string,
  refreshToken: string,
): Response {
  return Response.json(
    {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: secondsLeft(accessExpiresAt),
      refresh_token: refreshToken,
      scope: scope.join(" "),
    },
    { headers: NEW_TOKEN_HEADERS },
  );
}

async function answer(request: TokenRequest): Promise<Response> {
  const open = agentConnectionsIssuer() !== null;

  if (!open || !request.ok) {
    const judged = await exchange(request, null);

    if (judged?.outcome === "busy") {
      return pausedAnswer();
    }

    return open && !request.ok
      ? oauthErrorResponse(request.error)
      : offAnswer();
  }

  const access = makeSecret("access");
  const refresh = makeSecret("refresh");

  const exchanged = await exchange(request, {
    access: access.digest,
    refresh: refresh.digest,
  });

  if (!exchanged) {
    return oauthErrorResponse("invalid_request");
  }

  return exchanged.outcome === "issued"
    ? tokenAnswer(exchanged, access.value, refresh.value)
    : refusedExchangeAnswer(exchanged);
}

export async function POST(request: Request): Promise<Response> {
  const refused = refuseUnlessCoreName(request);

  if (refused) {
    return refused;
  }

  try {
    return await answer(await parseTokenRequest(request));
  } catch (error) {
    logApiError("oauth.token", error);

    return pausedAnswer();
  }
}
