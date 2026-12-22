import { getAuthContext } from "@asym/auth/context";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Caller } from "./admin/organization-funds-fixture";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./admin/organization-funds-fixture";
import {
  createMetricsGet,
  GET,
} from "../../../../packages/api/src/missionaries/metrics";

/**
 * WP2b, AL-2675 (council round 1 on slice B, SB14): the missionary metrics
 * route reads on the service-key client when the environment has one, and
 * otherwise on the caller's own session. That fallback is a session client
 * like every other, so its Data API requests carry the tenant and the
 * assignment the resolver selected, never the caller's headers. After the
 * second release a read with neither returns nothing.
 */
const TENANT = "00000000-0000-4000-8000-0000000000b1";
const ROW = "00000000-0000-4000-8000-00000000b0b1";

const h = vi.hoisted(() => ({
  from: vi.fn<(table: string) => void>(),
  rpc: vi.fn<(name: string, args: unknown) => void>(),
  clientOptions: new Array<{ global?: { headers?: Record<string, string> } }>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The route must construct exactly one scoped session reader. Capture its initial headers because a wire trace cannot count unused clients or expose constructor options.
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: { global?: { headers?: Record<string, string> } },
  ) => {
    h.clientOptions.push(options);

    const chain = {
      select: () => chain,
      eq: () => chain,
      limit: async () => ({ data: [], error: null }),
      maybeSingle: async () => ({ data: null, error: null }),
    };

    return {
      from(table: string) {
        h.from(table);

        return chain;
      },
      rpc(name: string, args: unknown) {
        h.rpc(name, args);

        return chain;
      },
    };
  },
}));

const staff = {
  ...administrator,
  tenantId: TENANT,
  assignmentId: ROW,
  userId: "00000000-0000-4000-9000-0000000000b1",
  profileId: "00000000-0000-4000-8000-0000000000b9",
  email: null,
  staffRole: "development",
} satisfies Caller;

const token = "caller-token";

const auth = vi.fn(
  callerFetch(
    staff,
    async () => {
      throw new Error("Unexpected metrics request");
    },
    token,
  ),
);

beforeEach(() => {
  h.clientOptions.length = 0;
  vi.stubGlobal("fetch", auth);
});

afterEach(() => {
  vi.unstubAllGlobals();

  const failed = auth.mock.settledResults.filter(
    (result) => result.type !== "fulfilled",
  );

  if (failed.length > 0) {
    throw new Error("Unexpected metrics request", { cause: failed });
  }
});

function expectReader(response: Response) {
  expect(response.status).toBe(404);
  expect(h.from).toHaveBeenCalledExactlyOnceWith("missionaries");
  expect(h.rpc).toHaveBeenCalledExactlyOnceWith(
    "staff_resolve_metrics_worker",
    { p_identifier: "m-1" },
  );

  const readers = h.clientOptions.filter(
    (options) => options.global?.headers?.["x-asym-tenant"],
  );

  expect(readers).toHaveLength(1);
  expect(readers[0]?.global?.headers).toMatchObject({
    "x-asym-tenant": TENANT,
    "x-asym-assignment": ROW,
  });
}

describe("the missionary metrics route without a service-key client", () => {
  it("reads on a session client that sends the resolved tenant and assignment, not the caller's", async () => {
    const url = "http://localhost/api/missionaries/m-1/metrics";
    const context = { params: Promise.resolve({ id: "m-1" }) };
    const headers = callerHeaders(staff, token);

    const selected = createMetricsGet(
      async (request) =>
        await getAuthContext(request, {
          expectedTenantId: TENANT,
          proposedAssignmentId: ROW,
        }),
    );

    const response = await selected(
      new NextRequest(url, {
        headers: {
          ...headers,
          // A forged pair: the route must send the resolved row instead.
          "x-asym-tenant": "00000000-0000-4000-8000-0000000000ff",
          "x-asym-assignment": "00000000-0000-4000-8000-00000000ffff",
        },
      }),
      context,
    );

    expectReader(response);
    expect(auth).toHaveBeenCalledTimes(3);
    h.from.mockClear();
    h.rpc.mockClear();
    h.clientOptions.length = 0;

    expectReader(await GET(new NextRequest(url, { headers }), context));
    expect(auth).toHaveBeenCalledTimes(6);
  });
});
