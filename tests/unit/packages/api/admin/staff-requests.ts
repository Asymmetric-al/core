import { afterEach, beforeEach, vi } from "vitest";
import { z } from "zod";
import { callerFetch } from "./organization-funds-fixture";
import type { Caller } from "./organization-funds-fixture";
import type { JsonObject } from "@asym/database/types";

export function offlineRequests(
  handle: (url: URL, request: Request) => Promise<Response>,
) {
  const requests = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL) {
      throw new Error("Unexpected staff request destination");
    }

    return await handle(url, request);
  });

  beforeEach(() => {
    vi.stubGlobal("fetch", requests);
  });
  afterEach(() => {
    vi.unstubAllGlobals();

    for (const result of requests.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected staff request", { cause: result.value });
      }
    }
  });
}

export function staffRequests(
  token: string,
  handle: (url: URL, request: Request) => Promise<Response>,
) {
  let caller: Caller | null = null;
  beforeEach(() => {
    caller = null;
  });
  offlineRequests(async (url, request) => {
    if (!caller) {
      if (
        url.pathname !== "/auth/v1/user" ||
        request.method !== "GET" ||
        request.headers.get("authorization") !== `Bearer ${token}`
      ) {
        throw new Error("Unexpected signed-out request");
      }

      return Response.json(
        { message: "Invalid session", code: "bad_jwt" },
        { status: 401 },
      );
    }

    if (
      url.pathname === "/auth/v1/user" ||
      url.pathname === "/rest/v1/profiles" ||
      url.pathname === "/rest/v1/rpc/current_user_assignments"
    ) {
      const method = url.pathname.endsWith("current_user_assignments")
        ? "POST"
        : "GET";

      if (request.method !== method) {
        throw new Error("Unexpected identity method");
      }
    }

    return await callerFetch(caller, handle, token)(request);
  });

  return {
    select(actor: Caller | null) {
      caller = actor;
    },
    headers() {
      return {
        authorization: `Bearer ${token}`,
        "x-asym-role-class": caller?.role ?? "staff",
      };
    },
  };
}

const idRows = z.array(z.looseObject({ id: z.string() }));

const pageQuery = z.strictObject({
  order: z.literal("id.asc"),
  limit: z.string().regex(/^\d+$/).transform(Number),
  id: z
    .string()
    .regex(/^gt\./)
    .transform((filter) => filter.slice(3))
    .optional(),
});

function pageOf(data: unknown, query: z.infer<typeof pageQuery>) {
  const { id: afterId, limit } = query;

  return idRows
    .parse(data ?? [])
    .filter((row) => afterId === undefined || row.id > afterId)
    .sort((left, right) => (left.id < right.id ? -1 : 1))
    .slice(0, limit);
}

export async function staffRpc(
  url: URL,
  request: Request,
  userId: string,
  tenantId: string,
  rpc: (
    name: string,
    args: JsonObject,
  ) => Promise<{ data: unknown; error: unknown }>,
) {
  const query = url.search
    ? pageQuery.safeParse(Object.fromEntries(url.searchParams))
    : null;

  if (
    request.method !== "POST" ||
    !url.pathname.startsWith("/rest/v1/rpc/") ||
    query?.success === false
  ) {
    throw new Error(`Unexpected RPC ${url.pathname}`);
  }

  const name = url.pathname.slice("/rest/v1/rpc/".length);
  const args = z.record(z.string(), z.json()).parse(await request.json());

  if (args.p_tenant_id !== tenantId) {
    throw new Error(`Unexpected tenant for ${name}`);
  }

  if (name === "check_staff_session") {
    return Response.json({
      state: "active",
      user_id: userId,
      session_id: "session",
      proof: "password",
    });
  }

  const result = await rpc(name, args);

  const data =
    query && result.error === null
      ? pageOf(result.data, query.data)
      : result.data;

  return Response.json(result.error ?? data, {
    status: result.error === null ? 200 : 400,
  });
}
