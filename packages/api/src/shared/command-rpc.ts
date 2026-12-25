import { ApiHttpError } from "./api-http-error";

export interface CommandRpcError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
}

interface CommandFallbacks {
  notFound?: string;
  fallback: string;
  hints?: CommandMessages;
}

interface CommandStatuses {
  readonly [code: string]: 400 | 403 | 404 | 409 | undefined;
}

interface CommandMessages {
  readonly [code: string]: string | undefined;
}

const COMMAND_STATUS: CommandStatuses = {
  "42501": 403,
  P0002: 404,
  "22004": 400,
  "22023": 400,
  "22P02": 400,
  "23503": 409,
  "23505": 409,
  "40001": 409,
};

const SAFE_COMMAND_MESSAGE: CommandMessages = {
  "42501": "You do not have permission to perform this action.",
  P0002: "Record not found.",
  "22P02": "Invalid request.",
  "23503": "Conflict with an existing record.",
  "23505": "Conflict with an existing record.",
  "40001": "Conflict with an existing record.",
};

export function commandHttpError(
  error: CommandRpcError,
  messages: CommandFallbacks,
): ApiHttpError {
  const code = error.code ?? undefined;
  const status = code ? (COMMAND_STATUS[code] ?? 500) : 500;

  if (status === 404 && messages.notFound) {
    return new ApiHttpError(404, messages.notFound, undefined, code);
  }

  if (status >= 500) {
    return new ApiHttpError(500, messages.fallback);
  }

  const named =
    error.hint && messages.hints && Object.hasOwn(messages.hints, error.hint)
      ? messages.hints[error.hint]
      : undefined;

  const safeMessage =
    named || (code && SAFE_COMMAND_MESSAGE[code]) || messages.fallback;

  return new ApiHttpError(status, safeMessage, undefined, code);
}

export async function runCommand<T>(
  call: PromiseLike<{ data: T; error: CommandRpcError | null }>,
  messages: CommandFallbacks,
): Promise<T> {
  const { data, error } = await call;

  if (error) {
    throw commandHttpError(error, messages);
  }

  return data;
}
