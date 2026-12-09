import {
  authorizeEveAdminRouteRequestWithSession,
  claimEveSessionFromAuthSnapshot,
  EveRouteAuthError,
  getEveSessionIdFromRoute,
  identityFromEveSessionAuthSnapshot,
  toEveSessionAuthSnapshot,
} from "@asym/api/eve/session-ownership";
import { isCoreName } from "@asym/auth/core-names";
import { verifiedStampedOriginForRequest } from "@asym/auth/front-stamp";
import {
  API_SCOPE_CLAIM_HEADERS,
  mutationMediaType,
  trustedMutationSource,
} from "@asym/auth/request-headers";
import { isServeUnderPathsEnabled } from "@asym/database/app-base-path";
import {
  ForbiddenError,
  UnauthenticatedError,
  type AuthFn,
} from "eve/channels/auth";

import {
  bindAdminSessionClient,
  bindAdminSnapshotClient,
  getAdminSessionClient,
  getAdminSnapshotClient,
} from "./session-client-registry";

import type {
  HttpRouteDefinition,
  RouteDefinition,
  SendFn,
} from "eve/channels";
import type { EveChannel, EveChannelEvents } from "eve/channels/eve";

function isCoreFrontOrigin(origin: string): boolean {
  try {
    return isCoreName(new URL(origin).host, process.env);
  } catch {
    return false;
  }
}

function isLoopbackVerificationRequest(request: Request): boolean {
  if (process.argv[2] !== "eval") {
    return false;
  }

  const hostname = new URL(request.url).hostname;
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "::1" ||
    hostname.startsWith("127.")
  );
}

// Every write method (fix check M3). Eve 0.25.1's client sends
// `content-type: application/json` on each POST, the bodyless cancel call
// included, so a cookie-carrying write needs no empty-write exception.
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function sameOriginSubject(
  request: Request,
  stampedOrigin: string | null,
): Request {
  if (!stampedOrigin) return request;
  const headers = new Headers(request.headers);
  headers.set("host", new URL(stampedOrigin).host);
  return new Request(request.url, { method: request.method, headers });
}

function sanitizeEveAuthRequest(request: Request): Request {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    const lower = name.toLowerCase();
    if (
      lower.startsWith("x-asym-") &&
      !API_SCOPE_CLAIM_HEADERS.includes(lower)
    ) {
      headers.delete(name);
    }
  }
  return new Request(request.url, { method: request.method, headers });
}

export const adminEveRouteAuth: AuthFn<Request> = async (request) => {
  const stampedOrigin = await verifiedStampedOriginForRequest(
    request,
    "/admin",
    {
      key: process.env.FRONT_STAMP_KEY,
      previousKey: process.env.FRONT_STAMP_KEY_PREVIOUS,
    },
  );
  const loopbackEval = isLoopbackVerificationRequest(request);

  if (
    isServeUnderPathsEnabled() &&
    !loopbackEval &&
    (!stampedOrigin || !isCoreFrontOrigin(stampedOrigin))
  ) {
    throw new ForbiddenError({
      message: "Eve admin routes require a verified front stamp.",
    });
  }

  if (
    WRITE_METHODS.has(request.method) &&
    request.headers.has("cookie") &&
    (!trustedMutationSource(sameOriginSubject(request, stampedOrigin)) ||
      mutationMediaType(request) !== "application/json")
  ) {
    throw new ForbiddenError({
      message: "Eve session writes require same-origin JSON.",
    });
  }

  // Preserve #425's offline deterministic eval without trusting Host alone.
  // Eve runs local evals in this process with the `eval` CLI command, and the
  // following localDev() authenticator independently rechecks loopback.
  if (loopbackEval) {
    return null;
  }

  try {
    const sanitized = sanitizeEveAuthRequest(request);
    const { identity, sessionClient } =
      await authorizeEveAdminRouteRequestWithSession(sanitized);
    const snapshot = toEveSessionAuthSnapshot(identity);
    if (sessionClient) {
      bindAdminSnapshotClient(snapshot, {
        client: sessionClient,
        tenantId: identity.tenantId,
        userId: identity.actorId,
      });
      const routeSessionId = getEveSessionIdFromRoute(sanitized);
      if (routeSessionId) {
        bindAdminSessionClient({
          client: sessionClient,
          sessionId: routeSessionId,
          tenantId: identity.tenantId,
          userId: identity.actorId,
        });
      }
    }
    return snapshot;
  } catch (error) {
    if (!(error instanceof EveRouteAuthError)) {
      throw error;
    }

    if (error.status === 401) {
      throw new UnauthenticatedError({
        code: "authentication_required",
        message: "A verified admin session is required.",
      });
    }

    throw new ForbiddenError({
      message:
        error.status === 503
          ? "Eve session authorization is unavailable."
          : error.reason === "not_operator"
            ? "Eve requires a platform operator whose session passed a second factor."
            : "The current admin does not own this Eve session.",
    });
  }
};

export const adminEveSessionEvents: EveChannelEvents = {
  async "turn.started"(_data, _channel, context) {
    const identity = identityFromEveSessionAuthSnapshot(
      context.session.auth.current,
    );
    const sessionClient = identity
      ? (getAdminSnapshotClient(context.session.auth.current, {
          tenantId: identity.tenantId,
          userId: identity.actorId,
        }) ??
        getAdminSessionClient({
          sessionId: context.session.id,
          tenantId: identity.tenantId,
          userId: identity.actorId,
        }))
      : undefined;
    await claimEveSessionFromAuthSnapshot({
      auth: context.session.auth.current,
      sessionClient,
      sessionId: context.session.id,
    });
  },
};

const SESSION_CREATE_ROUTE_PATH = "/eve/v1/session";
const SESSION_CONTINUE_ROUTE_PATH = "/eve/v1/session/:sessionId";

function wrapRouteForSessionClaim(
  route: HttpRouteDefinition,
  claimAlways: boolean,
): HttpRouteDefinition {
  const originalHandler = route.handler;
  return {
    ...route,
    handler(request, args) {
      const originalSend = args.send;
      const send: SendFn = async (input, options) => {
        const session = await originalSend(input, options);
        const identity = identityFromEveSessionAuthSnapshot(options.auth);
        const boundClient = identity
          ? (getAdminSnapshotClient(options.auth, {
              tenantId: identity.tenantId,
              userId: identity.actorId,
            }) ??
            getAdminSessionClient({
              sessionId: session.id,
              tenantId: identity.tenantId,
              userId: identity.actorId,
            }))
          : undefined;
        if (boundClient && identity) {
          bindAdminSessionClient({
            client: boundClient,
            sessionId: session.id,
            tenantId: identity.tenantId,
            userId: identity.actorId,
          });
        }
        if (claimAlways || session.id !== args.params.sessionId) {
          await claimEveSessionFromAuthSnapshot({
            auth: options.auth,
            sessionClient: boundClient,
            sessionId: session.id,
          });
        }
        return session;
      };
      return originalHandler(request, {
        ...args,
        send,
      });
    },
  };
}

export function withAdminSessionCreationClaim(channel: EveChannel): EveChannel {
  const routes: readonly RouteDefinition[] = channel.routes.map((route) => {
    if (route.transport === "websocket" || route.method !== "POST") {
      return route;
    }
    if (route.path === SESSION_CREATE_ROUTE_PATH) {
      return wrapRouteForSessionClaim(route, true);
    }
    if (route.path === SESSION_CONTINUE_ROUTE_PATH) {
      return wrapRouteForSessionClaim(route, false);
    }
    return route;
  });

  return {
    ...channel,
    routes,
  };
}
