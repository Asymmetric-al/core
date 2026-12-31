const REQUEST_ERRORS = {
  invalid_request: "A field is missing, repeated or not in the right form.",
  invalid_client: "This program can't connect this way.",
  invalid_grant: "This code or token is not valid.",
  invalid_scope: "The request names a right that doesn't exist.",
  invalid_target: "The resource is not an organization's address.",
  unsupported_grant_type: "Use authorization_code or refresh_token.",
  unsupported_response_type: "Use the response type code.",
} as const;

const REFUSALS = {
  credential: {
    error: "invalid_grant",
    description: "This connection is no longer valid. Connect again.",
    status: 400,
  },
  right: {
    error: "invalid_scope",
    description: "This agent can't use any of its rights now.",
    status: 400,
  },
  later: {
    error: "temporarily_unavailable",
    description: "Too many tries for this connection. Try again later.",
    status: 429,
  },
  paused: {
    error: "temporarily_unavailable",
    description: "This connection can't be used right now. Try again later.",
    status: 503,
  },
  off: {
    error: "temporarily_unavailable",
    description: "Agent connections are switched off. Try again later.",
    status: 503,
  },
} as const;

export type OAuthErrorCode = keyof typeof REQUEST_ERRORS;

function errorAnswer(
  answer: { error: string; description: string; status: number },
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    { error: answer.error, error_description: answer.description },
    {
      status: answer.status,
      headers: { "Cache-Control": "no-store", ...headers },
    },
  );
}

export function oauthErrorResponse(code: OAuthErrorCode): Response {
  const answer = { error: code, description: REQUEST_ERRORS[code] };

  return code === "invalid_client"
    ? errorAnswer(
        { ...answer, status: 401 },
        { "WWW-Authenticate": 'Basic realm="Core"' },
      )
    : errorAnswer({ ...answer, status: 400 });
}

export function refusalResponse(kind: "credential" | "right"): Response {
  return errorAnswer(REFUSALS[kind]);
}

export function pauseResponse(
  kind: "later" | "paused" | "off",
  retryAfterSeconds: number,
): Response {
  return errorAnswer(REFUSALS[kind], {
    "Retry-After": String(retryAfterSeconds),
  });
}
