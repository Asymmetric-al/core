const NOT_THERE_STATUSES: ReadonlySet<unknown> = new Set([401, 403, 404]);

const NOT_THERE_CODES: ReadonlySet<unknown> = new Set([
  "refresh_token_not_found",
  "refresh_token_already_used",
  "session_expired",
]);

export class SessionUnavailableError extends Error {
  readonly status = 503;

  constructor(options?: ErrorOptions) {
    super("Session verification is unavailable.", options);
    this.name = "SessionUnavailableError";
  }
}

const COMPACT_JWS = /^[\w-]+\.[\w-]+\.[\w-]+$/;

function holdsFields(value: unknown): value is object {
  return (
    (typeof value === "object" && value !== null) || typeof value === "function"
  );
}

function rejectionOf(cause: unknown): object {
  if (holdsFields(cause)) {
    return cause;
  }

  const answered = Boolean(cause);

  return answered
    ? new SessionUnavailableError({ cause })
    : new SessionUnavailableError();
}

export function rejectedUserRead(cause: unknown) {
  return {
    data: { user: null },
    error: rejectionOf(cause),
    rejected: true,
  };
}

export function cannotBeAToken(bearerToken: string | null): boolean {
  return bearerToken !== null && !COMPACT_JWS.test(bearerToken);
}

export function providerDidNotAnswer(cause: unknown): boolean {
  const answered = Boolean(cause);

  if (!answered) {
    return false;
  }

  if (!holdsFields(cause)) {
    return true;
  }

  const name = "name" in cause ? cause.name : undefined;
  const status = "status" in cause ? cause.status : undefined;
  const code = "code" in cause ? cause.code : undefined;

  if (name === "AuthSessionMissingError" || name === "AuthInvalidJwtError") {
    return false;
  }

  return !(
    name === "AuthApiError" &&
    (NOT_THERE_STATUSES.has(status) || NOT_THERE_CODES.has(code))
  );
}
