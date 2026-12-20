import { z } from "zod";

const STATUS_BY_POSTGRES_ERROR_CODE = new Map([["42501", 403]]);

const POSTGREST_AUTH_ERROR_CODES = new Set([
  "PGRST301",
  "PGRST302",
  "PGRST303",
]);

const httpErrorStatusSchema = z.number().int().min(400).max(599);

const failureSchema = z.object({
  status: httpErrorStatusSchema.optional().catch(undefined),
  response: z
    .object({ status: httpErrorStatusSchema })
    .optional()
    .catch(undefined),
  code: z.string().optional().catch(undefined),
  error: z.unknown().optional(),
  cause: z.unknown().optional(),
});

function getStatusForErrorCode(code: string): number | undefined {
  if (POSTGREST_AUTH_ERROR_CODES.has(code)) {
    return 401;
  }

  return STATUS_BY_POSTGRES_ERROR_CODE.get(code);
}

export function readErrorStatus(cause: unknown): number | undefined {
  const failure = failureSchema.safeParse(cause);

  if (!failure.success) {
    return undefined;
  }

  const { status, response, code, error, cause: nextCause } = failure.data;

  if (status !== undefined) {
    return status;
  }

  if (response !== undefined) {
    return response.status;
  }

  if (code !== undefined) {
    return getStatusForErrorCode(code);
  }

  if (error !== cause) {
    const nestedErrorStatus = readErrorStatus(error);

    if (nestedErrorStatus !== undefined) {
      return nestedErrorStatus;
    }
  }

  if (nextCause !== cause) {
    return readErrorStatus(nextCause);
  }

  return undefined;
}

const PASSING_FAILURE_STATUSES = new Set([408, 425, 429]);

function isRejectedAnswer(error: Error): boolean {
  return error instanceof z.ZodError || error.cause instanceof z.ZodError;
}

function isPassingFailure(error: Error): boolean {
  const status = readErrorStatus(error);

  if (status === undefined) {
    return (
      error instanceof TypeError ||
      error.cause instanceof TypeError ||
      isRejectedAnswer(error)
    );
  }

  return status >= 500 || PASSING_FAILURE_STATUSES.has(status);
}

export interface LoadFailure {
  blocking: Error | null;
  retained: Error | null;
}

const HEALTHY: LoadFailure = { blocking: null, retained: null };

export function readLoadFailure(
  error: Error | null,
  { hasRows }: { hasRows: boolean },
): LoadFailure {
  if (error === null) {
    return HEALTHY;
  }

  if (hasRows && isPassingFailure(error)) {
    return { blocking: null, retained: error };
  }

  return { blocking: error, retained: null };
}
