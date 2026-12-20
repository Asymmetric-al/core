import {
  identityFromEveSessionAuthSnapshot,
  resolveAdminEveSessionIdentityWithClient,
} from "./identity";
import { assertEveSessionOwnership, claimEveSessionOwnership } from "./store";
import { ApiHttpError } from "../../shared/api-http-error";
import { confirmPlatformOperator } from "../../shared/platform-operator";

import type { EveAdminSessionIdentity, EveSessionAuthSnapshot } from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export type EveRouteAuthFailure =
  | "forbidden"
  | "not_operator"
  | "ownership_denied"
  | "service_unavailable"
  | "unauthenticated";

export class EveRouteAuthError extends Error {
  readonly reason: EveRouteAuthFailure;
  readonly status: 401 | 403 | 503;

  constructor(reason: EveRouteAuthFailure, status: 401 | 403 | 503) {
    super(reason);
    this.reason = reason;
    this.status = status;
    this.name = "EveRouteAuthError";
  }
}

export function getEveSessionIdFromRoute(request: Request): string | null {
  const segments = new URL(request.url).pathname.split("/").filter(Boolean);
  const sessionIndex = segments.indexOf("session");

  const candidate =
    sessionIndex !== -1 && segments.length > sessionIndex + 1
      ? segments[sessionIndex + 1]
      : null;

  return candidate ? decodeURIComponent(candidate) : null;
}

async function requireEveOperator(
  request: Request,
  userId: string,
  client: RequestSessionClient | undefined,
): Promise<void> {
  if (!client) {
    throw new EveRouteAuthError("service_unavailable", 503);
  }

  let operator: boolean;

  try {
    operator = await confirmPlatformOperator({
      request,
      userId,
      scope: null,
      client,
    });
  } catch {
    throw new EveRouteAuthError("service_unavailable", 503);
  }

  if (!operator) {
    throw new EveRouteAuthError("not_operator", 403);
  }
}

export async function authorizeEveAdminRouteRequestWithSession(
  request: Request,
  options?: {
    sessionClient?: RequestSessionClient;
    supabaseAdmin?: AdminSupabaseClient;
  },
): Promise<{
  identity: EveAdminSessionIdentity;
  sessionClient?: RequestSessionClient;
}> {
  const resolution = await resolveAdminEveSessionIdentityWithClient(request);

  if (!resolution.ok) {
    throw new EveRouteAuthError(
      resolution.reason,
      resolution.reason === "unauthenticated" ? 401 : 403,
    );
  }

  const sessionClient = options?.sessionClient ?? resolution.sessionClient;
  await requireEveOperator(
    resolution.sessionRequest ?? request,
    resolution.identity.actorId,
    sessionClient,
  );
  const sessionId = getEveSessionIdFromRoute(request);

  if (!sessionId) {
    return { identity: resolution.identity, sessionClient };
  }

  if (!sessionClient && !options?.supabaseAdmin) {
    throw new EveRouteAuthError("service_unavailable", 503);
  }

  try {
    await assertEveSessionOwnership({
      identity: resolution.identity,
      sessionId,
      sessionClient,
      supabaseAdmin: options?.supabaseAdmin,
    });
  } catch (error) {
    if (error instanceof ApiHttpError && error.status === 403) {
      throw new EveRouteAuthError("ownership_denied", 403);
    }

    throw error;
  }

  return { identity: resolution.identity, sessionClient };
}

export async function authorizeEveAdminRouteRequest(
  request: Request,
  options?: {
    sessionClient?: RequestSessionClient;
    supabaseAdmin?: AdminSupabaseClient;
  },
): Promise<EveAdminSessionIdentity> {
  const resolved = await authorizeEveAdminRouteRequestWithSession(
    request,
    options,
  );

  return resolved.identity;
}

export async function claimEveSessionFromAuthSnapshot(input: {
  auth: EveSessionAuthSnapshot | null;
  sessionId: string;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
}): Promise<void> {
  const identity = identityFromEveSessionAuthSnapshot(input.auth);

  if (!identity) {
    return;
  }

  if (!input.sessionClient && !input.supabaseAdmin) {
    throw new EveRouteAuthError("service_unavailable", 503);
  }

  await claimEveSessionOwnership({
    identity,
    sessionId: input.sessionId,
    sessionClient: input.sessionClient,
    supabaseAdmin: input.supabaseAdmin,
  });
}
