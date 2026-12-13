import { AsyncLocalStorage } from "node:async_hooks";

import { SUPPORT_HUB_DEMO_TENANT_ID } from "./adapter/fixtures";

import type { RequestSessionClient } from "../../shared/request-session-client";

export interface SupportHubRequestContext {
  tenantId: string;
  sessionClient?: RequestSessionClient;
}

const supportHubRequestStorage =
  new AsyncLocalStorage<SupportHubRequestContext>();

/**
 * Tenant id bound by `runWithSupportHubTenant` (route handlers after auth,
 * and the inbound email router). The Supabase adapter scopes every query to
 * it and throws `SUPPORT_HUB_TENANT_REQUIRED` when none is bound; the
 * in-memory test adapter falls back to the demo seed tenant.
 */
export function getSupportHubRequestTenantId(): string | undefined {
  return supportHubRequestStorage.getStore()?.tenantId;
}

export function getSupportHubRequestSessionClient():
  | RequestSessionClient
  | undefined {
  return supportHubRequestStorage.getStore()?.sessionClient;
}

export function runWithSupportHubRequestContext<T>(
  context: SupportHubRequestContext,
  fn: () => Promise<T>,
): Promise<T> {
  return supportHubRequestStorage.run(context, fn);
}

/**
 * Runs `fn` with the Support Hub tenant scope so adapter reads/mutations see
 * only that tenant's rows. Must wrap every handler body after auth succeeds.
 */
export function runWithSupportHubTenant<T>(
  tenantId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const existing = supportHubRequestStorage.getStore();
  return supportHubRequestStorage.run(
    {
      tenantId,
      sessionClient:
        existing?.tenantId === tenantId ? existing.sessionClient : undefined,
    },
    fn,
  );
}

/** Seed tenant of the in-memory test fixtures (`./adapter/fixtures.ts`). */
export { SUPPORT_HUB_DEMO_TENANT_ID };
