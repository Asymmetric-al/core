import { createHash } from "node:crypto";

import { getAuthContext, requestScopeOf } from "@asym/auth/context";
import { buildTenantPrefix } from "@asym/auth/tenant-address";
import { withAppBasePath } from "@asym/database/app-base-path";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ensureJsonBody, logApiError } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { CONNECTION_REFUSED } from "./connection-answer";
import { QUICKBOOKS_CALLBACK_PATH, leaveCallback } from "./connection-return";
import { outsideBooksFor } from "./connection-setup";
import {
  BLOCKED,
  NO_STORE,
  failed,
  notFound,
  refuse,
  scopeOf,
} from "./responses";
import { createAccountingOperationsService } from "./service";

import type { PolicyBlock } from "./answer";
import type {
  AccountingConnectionAnswer,
  ConnectResult,
} from "./connection-answer";
import type { ConnectionStepFailed, FinishConnectionResult } from "./service";
import type { NextRequest } from "next/server";

const SCOPE_COOKIE = "asym-accounting-connect";

const stateOf = (address: string) => new URL(address).searchParams.get("state");

const scopeCookieName = (state: string | null) =>
  `${SCOPE_COOKIE}-${createHash("sha256")
    .update(state ?? "")
    .digest("hex")
    .slice(0, 16)}`;

const SCOPE_SECONDS = 600;

const CONNECTION_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you connect a company.",
};

const cookieScopeSchema = z.tuple([z.guid(), z.guid()]);

const answer = (body: AccountingConnectionAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

const scopeCookie = (request: NextRequest, state: string | null) => ({
  name: scopeCookieName(state),
  httpOnly: true,
  maxAge: SCOPE_SECONDS,
  path: withAppBasePath(QUICKBOOKS_CALLBACK_PATH),
  sameSite: "lax" as const,
  secure: request.nextUrl.protocol === "https:",
});

const readReturningAuth: typeof getAuthContext = async (request, options) => {
  const cookies = new Headers(request?.headers).get("cookie") ?? "";
  const name = scopeCookieName(request ? stateOf(request.url) : null);

  const value = cookies
    .split(";")
    .map((pair) => pair.trim())
    .find((pair) => pair.startsWith(`${name}=`))
    ?.slice(name.length + 1);

  const scope = cookieScopeSchema.safeParse(value?.split("."));

  return await getAuthContext(request, {
    ...options,
    roleClass: "staff",
    allowAbsentScopeGeneration: true,
    expectedTenantId: scope.data?.[0],
    proposedAssignmentId: scope.data?.[1],
  });
};

function stepRefused(operation: string, result: ConnectionStepFailed) {
  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "invalid": {
      return refuse(400, "invalid", "Check the request and try again.");
    }

    case "refused": {
      return refuse(409, result.reason, CONNECTION_REFUSED[result.reason]);
    }

    case "semantic_conflict": {
      return refuse(
        409,
        "semantic_conflict",
        "This request was already used for something else. Reload the page and try again.",
      );
    }

    case "blocked": {
      return refuse(409, result.reason, CONNECTION_BLOCKED[result.reason]);
    }

    case "unavailable":
    case "unconfirmed": {
      return failed(
        operation,
        result.cause,
        "We couldn’t tell whether this was saved. Check the page before you try again.",
      );
    }

    default: {
      return result satisfies never;
    }
  }
}

function finishedAs(result: FinishConnectionResult): ConnectResult {
  switch (result.outcome) {
    case "review":
    case "not_permitted_or_not_found": {
      return result.outcome;
    }

    case "refused": {
      if (result.cause !== undefined) {
        logApiError("admin.accounting.finish_connection", result.cause);
      }

      return result.reason;
    }

    case "invalid": {
      return "provider_error";
    }

    case "semantic_conflict":
    case "blocked": {
      return "wrong_scope";
    }

    case "unavailable":
    case "unconfirmed": {
      logApiError("admin.accounting.finish_connection", result.cause);

      return "unavailable";
    }

    default: {
      return result satisfies never;
    }
  }
}

function unfinishedAs(status: number): ConnectResult {
  if (status === 401) {
    return "wrong_session";
  }

  return status === 403 || status === 404
    ? "not_permitted_or_not_found"
    : "unavailable";
}

export function createConnectionRoutes(outsideFor: typeof outsideBooksFor) {
  const finish = withOperation(
    async ({ auth, request, requestId, sessionClient }) => {
      const service = createAccountingOperationsService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
        outsideFor(request),
      );

      return leaveCallback(
        request,
        finishedAs(
          await service.finishConnection(scopeOf(request.nextUrl.searchParams)),
        ),
        buildTenantPrefix(auth.tenantId, auth.assignment?.staffRole ?? null),
      );
    },
    { capability: "accounting.manage_setup", roleClasses: ["staff"] },
    { readAuth: readReturningAuth },
  );

  return {
    GET: withOperation(
      async ({ auth, request, requestId, sessionClient }) => {
        const service = createAccountingOperationsService(
          { tenantId: auth.tenantId, correlationId: requestId },
          sessionClient,
          outsideFor(request),
        );

        const result = await service.getConnection(
          scopeOf(request.nextUrl.searchParams),
        );

        switch (result.outcome) {
          case "not_permitted_or_not_found": {
            return notFound();
          }

          case "unavailable": {
            return failed(
              "admin.accounting.read_connection",
              result.cause,
              "The connection to your accounting software couldn’t be read. Try again.",
            );
          }

          case "found": {
            return answer({ state: "found", connection: result.connection });
          }

          case "blocked": {
            return answer({ state: "blocked", reason: result.reason });
          }

          default: {
            return result satisfies never;
          }
        }
      },
      { capability: "accounting.view", roleClasses: ["staff"] },
    ),

    BEGIN: withOperation(
      async ({ auth, request, requestId, sessionClient }) => {
        const service = createAccountingOperationsService(
          { tenantId: auth.tenantId, correlationId: requestId },
          sessionClient,
          outsideFor(request),
        );

        const result = await service.beginConnection(
          await ensureJsonBody(request),
        );

        if (result.outcome !== "applied") {
          return stepRefused("admin.accounting.begin_connection", result);
        }

        const response = NextResponse.json(result, { headers: NO_STORE });
        const scope = requestScopeOf(auth);

        if (scope) {
          response.cookies.set({
            ...scopeCookie(request, stateOf(result.authorizationUrl)),
            value: `${scope.tenantId}.${scope.assignmentId}`,
          });
        }

        return response;
      },
      {
        freshProof: true,
        capability: "accounting.manage_setup",
        roleClasses: ["staff"],
      },
    ),

    async CALLBACK(request: NextRequest) {
      const finished = await finish(request);

      const response =
        finished.status === 303
          ? finished
          : leaveCallback(request, unfinishedAs(finished.status));

      response.cookies.set({
        ...scopeCookie(request, stateOf(request.url)),
        value: "",
        maxAge: 0,
      });

      return response;
    },

    CONFIRM: withOperation(
      async ({ auth, request, requestId, sessionClient }) => {
        const service = createAccountingOperationsService(
          { tenantId: auth.tenantId, correlationId: requestId },
          sessionClient,
          outsideFor(request),
        );

        const result = await service.confirmConnection(
          await ensureJsonBody(request),
        );

        return "connectionId" in result
          ? NextResponse.json(result, { headers: NO_STORE })
          : stepRefused("admin.accounting.confirm_connection", result);
      },
      { capability: "accounting.manage_setup", roleClasses: ["staff"] },
    ),
  };
}

export const { GET, BEGIN, CALLBACK, CONFIRM } =
  createConnectionRoutes(outsideBooksFor);
