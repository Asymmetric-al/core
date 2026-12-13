const NOT_THERE_STATUSES: ReadonlySet<unknown> = new Set([401, 403, 404]);

const NOT_THERE_CODES: ReadonlySet<unknown> = new Set([
  "refresh_token_not_found",
  "refresh_token_already_used",
  "session_expired",
]);

export class SessionUnavailableError extends Error {
  readonly status = 503;

  constructor() {
    super("Session verification is unavailable.");
    this.name = "SessionUnavailableError";
  }
}

const COMPACT_JWS = /^[\w-]+\.[\w-]+\.[\w-]+$/;

export function rejectedUserRead(error: unknown) {
  return {
    data: { user: null },
    error: error || new SessionUnavailableError(),
    rejected: true,
  };
}

export function cannotBeAToken(bearerToken: string | null): boolean {
  return bearerToken !== null && !COMPACT_JWS.test(bearerToken);
}

export function providerDidNotAnswer(error: unknown): boolean {
  if (!error) {
    return false;
  }

  const { name, status, code } = error as Record<string, unknown>;

  if (name === "AuthSessionMissingError" || name === "AuthInvalidJwtError") {
    return false;
  }

  return !(
    name === "AuthApiError" &&
    (NOT_THERE_STATUSES.has(status) || NOT_THERE_CODES.has(code))
  );
}
