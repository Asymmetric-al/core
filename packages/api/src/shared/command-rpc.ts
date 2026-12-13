import { ApiHttpError } from "./api-http-error";

export interface CommandRpcError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}

const COMMAND_STATUS: Readonly<Record<string, number>> = {
  "42501": 403,
  P0002: 404,
  "22004": 400,
  "22023": 400,
  "22P02": 400,
  "23505": 409,
  "40001": 409,
};

export function commandHttpError(
  error: CommandRpcError,
  messages: { notFound?: string; fallback: string },
): ApiHttpError {
  const code = error.code ?? undefined;
  const status = (code && COMMAND_STATUS[code]) || 500;

  if (status === 404 && messages.notFound)
    return new ApiHttpError(404, messages.notFound, undefined, code);

  if (status >= 500) return new ApiHttpError(500, messages.fallback);

  return new ApiHttpError(
    status,
    error.message || messages.fallback,
    undefined,
    code,
  );
}

export async function runCommand<T>(
  call: PromiseLike<{ data: unknown; error: CommandRpcError | null }>,
  messages: { notFound?: string; fallback: string },
): Promise<T> {
  const { data, error } = await call;

  if (error) throw commandHttpError(error, messages);

  return data as T;
}
