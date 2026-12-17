import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";

import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./admin/organization-funds-fixture";

/**
 * Council on the joined release, JB14: the metrics route looked a missionary
 * up by id or profile and took one row (`maybeSingle()`) before it checked
 * the tenant. A person with a missionary record in two organizations then got
 * PostgREST's "more than one row" error, a 500, on the service-key path. The
 * lookup is filtered by the resolved tenant first.
 */

const TENANT = "00000000-0000-4000-8000-0000000000e1";
const OTHER_TENANT = "00000000-0000-4000-8000-0000000000e2";
const PROFILE = "00000000-0000-4000-8000-0000000000e9";
const USER = "00000000-0000-4000-9000-0000000000e1";

type Row = Record<string, string>;

const TABLES = new Map<string, Row[]>([
  [
    "missionaries",
    [
      { id: "m-first", tenant_id: TENANT, profile_id: PROFILE },
      { id: "m-second", tenant_id: OTHER_TENANT, profile_id: PROFILE },
    ],
  ],
]);

const caller = {
  ...administrator,
  tenantId: TENANT,
  userId: USER,
  profileId: PROFILE,
  email: null,
  role: "missionary",
  staffRole: null,
  isTenantAdmin: false,
  assignmentId: "00000000-0000-4000-8000-00000000e0e1",
} as const;

const { GET } =
  await import("../../../../packages/api/src/missionaries/metrics");

const resolve = vi.fn();

beforeEach(() => {
  const transport = vi.fn(
    callerFetch(
      caller,
      async (url, request) => {
        if (request.method !== "POST") {
          throw new Error("Expected a workspace RPC");
        }

        switch (url.pathname) {
          case "/rest/v1/rpc/missionary_own_workspace_record": {
            const missionaries = TABLES.get("missionaries");
            assert.isDefined(missionaries);
            const tenant = request.headers.get("x-asym-tenant");
            resolve(tenant, url.searchParams.get("select"));

            return Response.json(
              missionaries.filter((row) => row.tenant_id === tenant),
            );
          }

          case "/rest/v1/rpc/missionary_posted_effective_lines":
          case "/rest/v1/rpc/posted_gift_effective_lines_for_tenant":
          case "/rest/v1/rpc/missionary_own_legacy_gifts": {
            return Response.json([]);
          }

          default: {
            throw new Error(`Unexpected metrics request ${url.pathname}`);
          }
        }
      },
      "caller-token",
    ),
  );

  vi.stubGlobal("fetch", transport);

  return () => {
    vi.unstubAllGlobals();

    for (const result of transport.mock.settledResults) {
      if (result.type === "rejected") {
        throw new Error("Unexpected offline request", { cause: result.value });
      }
    }
  };
});

describe("the missionary metrics route for a person with a missionary record in two organizations", () => {
  it("finds the record of the resolved organization, through the workspace's resolver, instead of answering 500", async () => {
    const response = await GET(
      new NextRequest(`http://localhost/api/missionaries/${PROFILE}/metrics`, {
        headers: callerHeaders(caller, "caller-token"),
      }),
      { params: Promise.resolve({ id: PROFILE }) },
    );

    expect(response.status).toBe(200);
    expect(resolve).toHaveBeenCalledExactlyOnceWith(TENANT, "id");
  });
});
