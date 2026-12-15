import {
  QueryClient,
  environmentManager,
  hashKey,
} from "@tanstack/react-query";
import { z } from "zod";

import { getDocumentScope } from "../document-scope";
import { isWorkerRecordNotSetUpError } from "../worker-record-state";

import type { QueryKey } from "@tanstack/react-query";

const NON_RETRIABLE_STATUS_CODES = new Set([401, 403]);

// `throwOnError()` from postgrest-js throws PostgrestError with `code` but no `status`.
// Keep explicit code mapping for auth/perms classification in retry logic.
const STATUS_BY_ERROR_CODE = new Map([
  ["42501", 403], // Postgres insufficient_privilege
]);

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

  return STATUS_BY_ERROR_CODE.get(code);
}

function getErrorStatus(cause: unknown): number | undefined {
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
    const nestedErrorStatus = getErrorStatus(error);

    if (nestedErrorStatus !== undefined) {
      return nestedErrorStatus;
    }
  }

  if (nextCause !== cause) {
    return getErrorStatus(nextCause);
  }

  return undefined;
}

function shouldRetryQuery(failureCount: number, error: Error): boolean {
  if (isWorkerRecordNotSetUpError(error)) {
    return false;
  }

  const status = getErrorStatus(error);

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
  return new QueryClient({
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
