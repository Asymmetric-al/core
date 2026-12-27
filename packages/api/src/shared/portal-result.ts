import { ApiHttpError, toApiHttpError } from "./http-errors";

type SupabaseError = {
  code?: string;
  message: string;
};

export type SupabaseResult<T> = {
  data: T | null;
  error: SupabaseError | null;
};

export function requirePortalRow<T>(
  result: SupabaseResult<T>,
  fallbackMessage: string,
): T {
  if (result.error?.code === "PGRST116") {
    throw new ApiHttpError(404, fallbackMessage);
  }

  if (result.error) {
    throw toApiHttpError(result.error, fallbackMessage);
  }

  if (result.data === null) {
    throw new ApiHttpError(404, fallbackMessage);
  }

  return result.data;
}
