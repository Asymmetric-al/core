import { ApiHttpError } from "./api-http-error";

export interface CommandRpcError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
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
  messages: { notFound?: string; fallback: string },
): ApiHttpError {
  const code = error.code ?? undefined;
  const status = code ? (COMMAND_STATUS[code] ?? 500) : 500;

  if (status === 404 && messages.notFound) {
    return new ApiHttpError(404, messages.notFound, undefined, code);
  }

  if (status >= 500) {
    return new ApiHttpError(500, messages.fallback);
  }

  const safeMessage = (code && SAFE_COMMAND_MESSAGE[code]) || messages.fallback;

  return new ApiHttpError(status, safeMessage, undefined, code);
}

export async function runCommand<T>(
  call: PromiseLike<{ data: unknown; error: CommandRpcError | null }>,
  messages: { notFound?: string; fallback: string },
): Promise<T> {
  const { data, error } = await call;

  if (error) {
    throw commandHttpError(error, messages);
  }

  return data as T;
}
