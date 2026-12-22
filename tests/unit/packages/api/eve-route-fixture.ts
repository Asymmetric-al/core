import { createAuthRequests } from "../../auth/next-auth-request";
import { createAuditLogger } from "@asym/lib/audit/logger";
import type { NextRequest } from "next/server";
import { afterEach, vi } from "vitest";
import { z } from "zod";

import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { callerFetch } from "./admin/organization-funds-fixture";
import type { Caller } from "./admin/organization-funds-fixture";

const requests = createAuthRequests();
const transports: ReturnType<typeof vi.fn<typeof fetch>>[] = [];

export function offlineEveFetch(send: typeof fetch) {
  const transport = vi.fn(send);
  transports.push(transport);

  return transport;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  const completed = transports.splice(0);

  if (adminClient.mock.calls.length > 0) {
    throw new Error("Unexpected privileged operation");
  }

  await requests.settle();

  for (const transport of completed) {
    for (const result of transport.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected offline Eve request", {
          cause: result.value,
        });
      }
    }
  }
});

export function eveCookie(userId: string, secure = true) {
  const session = Buffer.from(
    JSON.stringify({
      access_token: "session",
      refresh_token: "fixture-refresh",
      expires_at: 4_102_444_800,
      token_type: "bearer",
      user: { id: userId },
    }),
  ).toString("base64url");

  return `${secure ? "__Host-" : ""}sb-127-auth-token=base64-${session}`;
}

export const adminClient = vi.fn((): never => {
  throw new Error("Unexpected privileged Eve client");
});

export function eveRequest(
  request: NextRequest,
  handle: (request: NextRequest) => Promise<Response>,
) {
  return requests.inRequest(request, () =>
    runWithOperationResources(
      { createAuditLogger, getAdminClient: adminClient },
      () => handle(request),
    ),
  );
}

export function emptyAdminClient() {
  return createFakeSupabaseClient(
    offlineEveFetch(async () => {
      throw new Error("Unexpected privileged Eve request");
    }),
  );
}

export function stubEveSession(
  caller: Caller,
  handle: (url: URL, request: Request) => Promise<Response>,
  hasAssignment: () => boolean = () => true,
) {
  const send = callerFetch(caller, handle, "session");

  const transport = offlineEveFetch(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const write = url.pathname.startsWith("/rest/v1/rpc/");

    if (
      url.origin !== "http://127.0.0.1:54321" ||
      request.headers.get("apikey") !== "test-anon-key" ||
      request.method !== (write ? "POST" : "GET")
    ) {
      throw new Error(
        `Unexpected Eve request ${request.method} ${url.pathname}`,
      );
    }

    if (
      url.pathname.startsWith("/rest/v1/rpc/") &&
      url.pathname !== "/rest/v1/rpc/tenant_member_directory" &&
      url.search
    ) {
      throw new Error(`Unexpected Eve RPC query ${url.pathname}`);
    }

    if (url.pathname === "/rest/v1/rpc/current_user_assignments") {
      z.strictObject({}).parse(await request.clone().json());

      if (!hasAssignment()) {
        return Response.json([]);
      }
    }

    if (
      !hasAssignment() &&
      url.pathname === "/rest/v1/rpc/platform_operator_session"
    ) {
      if (
        request.headers.has("x-asym-tenant") ||
        request.headers.has("x-asym-assignment") ||
        request.headers.get("authorization") !== "Bearer session"
      ) {
        throw new Error("Expected an unscoped operator check");
      }

      return await handle(url, request);
    }

    return await send(request);
  });

  vi.stubGlobal("fetch", transport);

  return transport;
}
