import { frontNotFound } from "@asym/auth/front";
import {
  isOperationsAddress,
  operationsNamesFromEnv,
} from "@asym/auth/operator-area";
import { NextResponse } from "next/server";

import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "./request-session-client";
import type { RequestSessionClient } from "./request-session-client";

import type { NextRequest } from "next/server";

const AREA_CACHE_CONTROL = "private, no-store, no-transform, max-age=0";

export interface OperatorRouteContext {
  params?: Promise<Record<string, string | string[] | undefined>>;
}

export interface OperatorOperationContext {
  operatorId: string;
  sessionClient: RequestSessionClient;
  request: NextRequest;
  requestId: string;
  routeContext?: OperatorRouteContext;
}

function isNextPrerenderControlFlowError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const digest =
    "digest" in error ? (error as { digest?: unknown }).digest : undefined;

  if (
    digest === "NEXT_PRERENDER_INTERRUPTED" ||
    digest === "HANGING_PROMISE_REJECTION"
  ) {
    return true;
  }

  return (
    error instanceof Error && error.message.includes("bail out of prerendering")
  );
}

function applyOperatorHeaders<T extends NextResponse>(response: T): T {
  response.headers.set("Cache-Control", AREA_CACHE_CONTROL);
  response.headers.set("CDN-Cache-Control", "no-store");
  response.headers.set("Vercel-CDN-Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");

  return response;
}

function operatorJsonError(
  status: number,
  code: string,
  error: string,
  requestId: string,
): NextResponse {
  return applyOperatorHeaders(
    NextResponse.json({ error, code, requestId }, { status }),
  );
}

export function withOperatorOperation<
  RouteContext extends OperatorRouteContext = OperatorRouteContext,
>(
  handler: (
    ctx: OperatorOperationContext,
    routeContext?: RouteContext,
  ) => Promise<NextResponse>,
  options?: { getEnv?: () => Record<string, string | undefined> },
): (
  request: NextRequest,
  routeContext?: RouteContext,
) => Promise<NextResponse> {
  return async function operatorRouteHandler(
    request: NextRequest,
    routeContext?: RouteContext,
  ) {
    const requestId = crypto.randomUUID();

    try {
      void request.headers.get("cookie");

      if (
        !isOperationsAddress(
          request.headers,
          operationsNamesFromEnv((options?.getEnv ?? (() => process.env))()),
        )
      ) {
        return frontNotFound();
      }

      if (!requestCarriesSupabaseSession(request)) {
        return operatorJsonError(
          401,
          "UNAUTHENTICATED",
          "Operator authentication is required.",
          requestId,
        );
      }

      const sessionClient = await createRequestSessionClient(request, null);

      const {
        data: { user },
        error: userError,
      } = await sessionClient.auth.getUser();

      if (userError || !user) {
        return operatorJsonError(
          401,
          "UNAUTHENTICATED",
          "Operator authentication is required.",
          requestId,
        );
      }

      const { data, error } = await sessionClient.rpc(
        "platform_operator_session",
      );

      if (error) {
        if (error.code === "42501") {
          return operatorJsonError(
            403,
            "FORBIDDEN",
            "Platform operator session with a second factor is required.",
            requestId,
          );
        }

        return operatorJsonError(
          503,
          "UNAVAILABLE",
          "Platform operator verification is temporarily unavailable.",
          requestId,
        );
      }

      const operatorId =
        data !== null && typeof data === "object" && "operator_id" in data
          ? (data as { operator_id: unknown }).operator_id
          : null;

      if (typeof operatorId !== "string" || operatorId !== user.id) {
        return operatorJsonError(
          403,
          "FORBIDDEN",
          "Platform operator session with a second factor is required.",
          requestId,
        );
      }

      const response = await handler(
        {
          operatorId,
          sessionClient,
          request,
          requestId,
          routeContext,
        },
        routeContext,
      );

      return applyOperatorHeaders(response);
    } catch (error) {
      if (isNextPrerenderControlFlowError(error)) {
        throw error;
      }

      return operatorJsonError(
        500,
        "INTERNAL_ERROR",
        "The operator request failed.",
        requestId,
      );
    }
  };
}
