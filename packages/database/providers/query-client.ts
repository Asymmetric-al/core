import {
  QueryCache,
  QueryClient,
  environmentManager,
  hashKey,
} from "@tanstack/react-query";
import { getDocumentScope } from "../document-scope";
import { runDetached } from "../detached";
import { isTransientLoadFailure, readErrorStatus } from "../load-failure";
import { isWorkerRecordNotSetUpError } from "../worker-record-state";

import type { QueryKey } from "@tanstack/react-query";

const NON_RETRIABLE_STATUS_CODES = new Set([401, 403]);
const LIST_REFUSAL_STATUS_CODES = new Set([401, 403, 404, 410]);

function shouldRetryQuery(failureCount: number, error: Error): boolean {
  if (isWorkerRecordNotSetUpError(error)) {
    return false;
  }

  const status = readErrorStatus(error);

  if (status !== undefined && NON_RETRIABLE_STATUS_CODES.has(status)) {
    return false;
  }

  return failureCount < 3;
}

/**
 * Every cache key carries the document's person, tenant and assignment (plan
 * 5.2; AL-2675), so a row cached under another scope, or before the scope was
 * fixed, is never served to a scoped page. Applied to every query through the
 * client's defaults, so hooks, infinite queries and the query-backed
 * collections need not repeat the scope in their keys, and prefix
 * invalidation, which matches the key and not its hash, keeps working.
 */
export function documentScopedQueryKeyHash(queryKey: QueryKey): string {
  const scope = getDocumentScope();

  return hashKey([
    scope
      ? {
          person: scope.userId,
          tenant: scope.tenantId,
          assignment: scope.assignmentId,
        }
      : null,
    ...queryKey,
  ]);
}

function makeQueryClient() {
  const queryCache = new QueryCache({
    onError(error, failed) {
      const list = failed.meta?.withdrawOnRefusal;

      if (list === undefined || isTransientLoadFailure(error)) {
        return;
      }

      const status = readErrorStatus(error);

      const affected =
        status !== undefined && LIST_REFUSAL_STATUS_CODES.has(status)
          ? queryCache.findAll({
              predicate: (entry) => entry.meta?.withdrawOnRefusal === list,
            })
          : [failed];

      for (const query of affected) {
        if (query !== failed) {
          runDetached(query.cancel({ silent: true }));
        }

        query.setState({
          data: undefined,
          dataUpdatedAt: 0,
          error,
          errorUpdatedAt: failed.state.errorUpdatedAt,
          status: "error",
          fetchStatus: "idle",
        });
      }
    },
  });

  return new QueryClient({
    queryCache,
    defaultOptions: {
      queries: {
        queryKeyHashFn: documentScopedQueryKeyHash,
        staleTime: 60 * 1000,
        gcTime: 5 * 60 * 1000,
        refetchOnWindowFocus: false,
        retry: shouldRetryQuery,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

let browserQueryClient: QueryClient | undefined;

export function getQueryClient() {
  if (environmentManager.isServer()) {
    return makeQueryClient();
  }

  browserQueryClient ??= makeQueryClient();

  return browserQueryClient;
}
