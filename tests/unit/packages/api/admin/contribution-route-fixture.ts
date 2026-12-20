import "next/dist/server/node-environment-baseline";
import { isRecord } from "../../../../../packages/api/src/shared/json-coerce";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { createServerClient } from "@supabase/ssr";
import { AuthClient } from "@supabase/supabase-js";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { IncrementalCache } from "next/dist/server/lib/incremental-cache";
import type { NextRequest } from "next/server";
import { afterEach, expect, vi } from "vitest";
import { z } from "zod";
import {
  runWithOperationResources,
  withOperation,
} from "../../../../../packages/api/src/shared/with-operation";
import { withRequestStore } from "../../../../../packages/api/tests/unit/next-request-store";
import { callerFetch } from "./organization-funds-fixture";
import type { Caller } from "./organization-funds-fixture";
import type { SessionRpc } from "./staff-clients";
import type { Database, JsonObject } from "@asym/database/types";

import { contributionActionHandler } from "../../../../../packages/api/src/admin/contribution-operations/route";

export function actionWithDetail(
  load: Parameters<typeof contributionActionHandler>[0],
) {
  return withOperation(contributionActionHandler(load), {
    capability: "admin.gifts.manage",
  });
}

const failures: unknown[] = [];

export const unexpectedTransport = vi.fn(
  (method: string, path: string): never => {
    throw new Error(`Unexpected contribution request ${method} ${path}`);
  },
);

const sdk = createServerClient<Database>(
  "http://127.0.0.1:54321",
  "test-anon-key",
  {
    cookies: { getAll: () => [] },
  },
);

function hasSessionMethods(
  value: unknown,
): value is Pick<typeof sdk, "rpc" | "from"> {
  return isRecord(value) && value.rpc === sdk.rpc && value.from === sdk.from;
}

function observeRpc() {
  const prototype = Reflect.getPrototypeOf(sdk);

  if (!hasSessionMethods(prototype)) {
    throw new Error("Missing Supabase session methods");
  }

  return {
    rpc: vi.spyOn<SessionRpc, "rpc">(prototype, "rpc"),
    from: vi.spyOn(prototype, "from"),
  };
}

let raw: ReturnType<typeof observeRpc> | undefined;
const wire: [string, unknown, { count: "exact" }?][] = [];

function checkedFetch(handle: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handle(input, init);
    } catch (error) {
      failures.push(error);
      throw error;
    }
  };
}

export function stubCaller(
  caller: Caller,
  read: typeof fetch,
  token = "fixture",
) {
  raw ??= observeRpc();

  const scoped = callerFetch(
    caller,
    async (url, request) =>
      await read(url, {
        method: request.method,
        headers: request.headers,
        body: request.method === "POST" ? await request.text() : undefined,
      }),
    token,
  );

  vi.stubGlobal(
    "fetch",
    checkedFetch(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (
        url.origin !== "http://127.0.0.1:54321" ||
        request.method !==
          (url.pathname.startsWith("/rest/v1/rpc/") ? "POST" : "GET")
      ) {
        unexpectedTransport(request.method, url.pathname);
      }

      if (
        request.method === "POST" &&
        url.pathname !== "/rest/v1/rpc/current_user_assignments"
      ) {
        const parameters: unknown = await request.clone().json();
        const name = url.pathname.slice("/rest/v1/rpc/".length);
        wire.push(
          request.headers.get("prefer") === "count=exact"
            ? [name, parameters, { count: "exact" }]
            : [name, parameters],
        );
      }

      return await scoped(request);
    }),
  );

  return raw;
}

export function stubCommands(
  caller: Caller,
  commands: readonly string[],
  rpc: (
    name: string,
    args: JsonObject,
  ) => Promise<{ data: unknown; error: unknown }>,
  token = "fixture",
) {
  stubCaller(
    caller,
    async (input, init) => {
      const { pathname } = new URL(
        input instanceof Request ? input.url : input,
      );

      const name = commands.find(
        (command) => pathname === `/rest/v1/rpc/${command}`,
      );

      if (!name || init?.method !== "POST") {
        throw new Error(`Unexpected contribution command ${pathname}`);
      }

      const args = z
        .record(z.string(), z.json())
        .parse(await new Request(input, init).json());

      const { data, error } = await rpc(name, args);

      return Response.json(error ?? data, {
        status: error === null ? 200 : 400,
      });
    },
    token,
  );
}

export function observeClients() {
  const events = vi.spyOn(AuthClient.prototype, "onAuthStateChange");

  return () => new Set(events.mock.contexts).size;
}

export const getAdminClient = vi.fn<
  typeof import("@asym/database/supabase/admin").getAdminClient
>(() => {
  const failure = new Error("Unexpected service-role client");
  failures.push(failure);
  throw failure;
});

export const invalidations: [string, unknown][] = [];

const preview = {
  previewModeId: "unit",
  previewModeSigningKey: "unit",
  previewModeEncryptionKey: "unit",
};

const prerenderManifest = {
  version: 4 as const,
  routes: {},
  dynamicRoutes: {},
  notFoundRoutes: [],
  preview,
};

export function inContributionRequest<T>(
  request: NextRequest,
  run: () => Promise<T>,
) {
  return runWithOperationResources({ getAdminClient, createAuditLogger }, () =>
    withRequestStore(request, async () => {
      const work = workAsyncStorage.getStore();

      if (!work) {
        throw new Error("Missing request work store");
      }

      const incrementalCache = new IncrementalCache({
        dev: false,
        flushToDisk: false,
        requestHeaders: {},
        previewProps: preview,
        prerenderManifest,
      });

      const tags: NonNullable<typeof work.pendingRevalidatedTags> = [];
      const lookups = vi.spyOn(tags, "findIndex");

      const context = {
        ...work,
        incrementalCache,
        pendingRevalidatedTags: tags,
      };

      const result = await workAsyncStorage.run(context, run);

      expect(lookups).toHaveBeenCalledTimes(tags.length);

      for (const { tag, profile } of tags) {
        invalidations.push([tag, profile]);
      }

      return result;
    }),
  );
}

afterEach(() => {
  const commands = raw?.rpc.mock;

  const calls =
    commands?.calls.filter(
      ([name], i) =>
        name !== "current_user_assignments" &&
        commands.results[i]?.type === "return",
    ) ?? [];

  raw = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  getAdminClient.mockReset();
  unexpectedTransport.mockClear();
  invalidations.length = 0;

  const requests = wire.splice(0);

  if (failures.length) {
    throw new AggregateError(
      failures.splice(0),
      "Unexpected contribution transport",
    );
  }

  expect(calls).toStrictEqual(requests);
});
