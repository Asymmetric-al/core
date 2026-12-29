import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { z } from "zod";

import { runDetached } from "./detached";

import type { Query, QueryCache, QueryKey } from "@tanstack/react-query";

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

export class ListAccessRefusalError extends Error {
  override readonly name = "ListAccessRefusalError";
}

export function readRefusalKind(
  error: Error | null | undefined,
): "forbidden" | "unavailable" | null {
  const status = error ? readErrorStatus(error) : undefined;

  if (
    error instanceof ListAccessRefusalError ||
    status === 401 ||
    status === 403
  ) {
    return "forbidden";
  }

  return status === 404 || status === 410 ? "unavailable" : null;
}

const TRANSIENT_FAILURE_STATUSES = new Set([408, 425, 429]);

function isRejectedAnswer(error: Error): boolean {
  return (
    error instanceof z.ZodError ||
    error.cause instanceof z.ZodError ||
    error.cause instanceof SyntaxError
  );
}

export function isTransientLoadFailure(error: Error): boolean {
  const status = readErrorStatus(error);

  if (status === undefined) {
    return (
      error instanceof TypeError ||
      error.cause instanceof TypeError ||
      isRejectedAnswer(error)
    );
  }

  return status >= 500 || TRANSIENT_FAILURE_STATUSES.has(status);
}

export function withdrawFailedRead(
  queryCache: QueryCache,
  failed: Query<unknown, unknown>,
  error: Error,
  errorUpdatedAt: number,
) {
  const list = failed.meta?.withdrawOnRefusal;

  if (
    (list === undefined && failed.meta?.withdrawWithList === undefined) ||
    isTransientLoadFailure(error)
  ) {
    return;
  }

  const affected =
    list !== undefined && readRefusalKind(error) !== null
      ? queryCache.findAll({
          predicate: (entry) =>
            entry.meta?.withdrawOnRefusal === list ||
            entry.meta?.withdrawWithList === list,
        })
      : [failed];

  for (const query of affected) {
    if (query.state.fetchStatus !== "idle") {
      runDetached(query.cancel({ silent: true }));
    }

    query.setState({
      data: undefined,
      dataUpdatedAt: 0,
      error,
      errorUpdatedAt,
      status: "error",
      fetchStatus: "idle",
    });
  }
}

export function useListLoadOptions(list: QueryKey, retryLimit = 3) {
  const { queryHash, retry } = useQueryClient().defaultQueryOptions({
    queryKey: list,
  });

  return {
    meta: { withdrawOnRefusal: queryHash },
    retry: (count: number, error: Error) =>
      retry !== false && count < retryLimit && isTransientLoadFailure(error),
  };
}

const interruptedReads = new WeakMap<Query, number>();

function refreshInterrupted({ state }: Query) {
  return state.fetchStatus === "paused" || state.fetchFailureCount > 0;
}

export function useInterruptedRefresh(key: QueryKey, enabled = true) {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const { queryHash } = client.defaultQueryOptions({ queryKey: key });

  const subscribe = useCallback(
    (notify: () => void) => {
      if (!enabled) {
        return () => undefined;
      }

      function rememberInterruption() {
        const query = cache.get(queryHash);

        if (query?.state.data !== undefined && refreshInterrupted(query)) {
          interruptedReads.set(query, query.state.dataUpdateCount);
        }
      }

      rememberInterruption();

      return cache.subscribe((event) => {
        if (event.type === "updated" && event.query.queryHash === queryHash) {
          rememberInterruption();
          notify();
        }
      });
    },
    [cache, enabled, queryHash],
  );

  return useSyncExternalStore(
    subscribe,
    () => {
      const query = enabled ? cache.get(queryHash) : undefined;

      return (
        query !== undefined &&
        query.state.data !== undefined &&
        (refreshInterrupted(query) ||
          interruptedReads.get(query) === query.state.dataUpdateCount)
      );
    },
    () => false,
  );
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

  if (hasRows && isTransientLoadFailure(error)) {
    return { blocking: null, retained: error };
  }

  return { blocking: error, retained: null };
}

export function readKeptLoad<T>(query: {
  data: T | undefined;
  error: Error | null;
}) {
  const { blocking, retained } = readLoadFailure(query.error, {
    hasRows: query.data !== undefined,
  });

  return {
    data: blocking ? undefined : query.data,
    loadError: blocking,
    refreshError: retained,
  };
}
