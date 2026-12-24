import { getAuthContext, requestScopeOf } from "@asym/auth/context";
import { buildTenantPrefix } from "@asym/auth/tenant-address";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ensureJsonBody, logApiError } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { BLOCKED } from "./answer";
import {
  connectionProviderSchema,
  connectionRefusedWords,
} from "./connection-answer";
import {
  leaveCallback,
  returningFrom,
  scopeCookie,
  scopeCookieName,
  stateOf,
} from "./connection-return";
import { outsideBooksFor } from "./connection-setup";
import {
  NO_STORE,
  answerFailure,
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
  ConnectionProvider,
} from "./connection-answer";
import type { ConnectionStepFailed, FinishConnectionResult } from "./service";
import type { Json } from "@asym/database/types";
import type { NextRequest } from "next/server";

const SCOPE_SECONDS = 600;

const CONNECTION_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you connect a company.",
};

const cookieScopeSchema = z.tuple([z.guid(), z.guid()]);

const answer = (body: AccountingConnectionAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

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

const providerIn = (body: Json): ConnectionProvider => {
  const named = z
    .object({ provider: connectionProviderSchema })
    .safeParse(body);

  return named.success ? named.data.provider : "quickbooks_online";
};

const stepRefused = (
  operation: string,
  result: ConnectionStepFailed,
  provider: ConnectionProvider,
) =>
  result.outcome === "refused"
    ? refuse(
        409,
        result.reason,
        connectionRefusedWords(provider, result.reason, result.legalEntityName),
      )
    : answerFailure(operation, result, CONNECTION_BLOCKED);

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

      const provider = returningFrom(request) ?? "quickbooks_online";

      return leaveCallback(
        request,
        finishedAs(
          await service.finishConnection(
            scopeOf(request.nextUrl.searchParams),
            provider,
          ),
        ),
        provider,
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

        const body = await ensureJsonBody(request);
        const provider = providerIn(body);
        const result = await service.beginConnection(body);

        if (result.outcome !== "applied") {
          return stepRefused(
            "admin.accounting.begin_connection",
            result,
            provider,
          );
        }

        const response = NextResponse.json(result, { headers: NO_STORE });
        const scope = requestScopeOf(auth);

        if (scope) {
          response.cookies.set({
            ...scopeCookie(request, stateOf(result.authorizationUrl), provider),
            value: `${scope.tenantId}.${scope.assignmentId}`,
            maxAge: SCOPE_SECONDS,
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

    CALLBACK: async (request: NextRequest) => {
      const finished = await finish(request);

      return finished.status === 303
        ? finished
        : leaveCallback(
            request,
            unfinishedAs(finished.status),
            returningFrom(request) ?? "quickbooks_online",
          );
    },

    CONFIRM: withOperation(
      async ({ auth, request, requestId, sessionClient }) => {
        const service = createAccountingOperationsService(
          { tenantId: auth.tenantId, correlationId: requestId },
          sessionClient,
          outsideFor(request),
        );

        const body = await ensureJsonBody(request);
        const result = await service.confirmConnection(body);

        return "connectionId" in result
          ? NextResponse.json(result, { headers: NO_STORE })
          : stepRefused(
              "admin.accounting.confirm_connection",
              result,
              providerIn(body),
            );
      },
      { capability: "accounting.manage_setup", roleClasses: ["staff"] },
    ),
  };
}

export const { GET, BEGIN, CALLBACK, CONFIRM } =
  createConnectionRoutes(outsideBooksFor);
