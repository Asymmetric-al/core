import { z } from "zod";
import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "../../../../../packages/api/src/donor-portal";

type Row = Record<string, Json>;

type RpcError = { code?: string; hint?: string; message: string };

const m = vi.hoisted(() => ({
  calls: [] as Row[],
  updateError: null as null | RpcError,
  refresh: vi.fn(),
}));

vi.mock("../../../../../packages/api/src/donor-portal/service", () => ({
  resolveDonorPortalContext: async () => ({
    profile: { id: "p-1", avatar_url: null },
    donor: { id: "d-1", avatar_url: null },
  }),
  getDonorPortalSnapshot: m.refresh,
}));

const T = "aaaaaaaa-0000-4000-8000-00000000000a";
const U = "dddddddd-0000-4000-8000-00000000000d";

const actor = {
  userId: U,
  tenantId: T,
  email: null,
  profileId: "p-1",
  role: "donor",
  assignment: {
    assignmentId: "11111111-1111-4111-8111-111111111111",
    userId: U,
    tenantId: T,
    membershipRole: "donor",
    staffRole: null,
    isTenantAdmin: false,
    revision: "1",
  },
};

const transportErrors: unknown[] = [];

function installTransport() {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const token = request.headers.get("authorization");

        const auth = actor;
        const assignment = auth.assignment;

        if (
          url.origin !== "http://127.0.0.1:54321" ||
          token !== "Bearer test-token"
        ) {
          throw new Error("Unexpected caller or missing assignment");
        }

        if (request.method === "GET" && url.pathname === "/auth/v1/user") {
          return Response.json({ id: auth.userId, email: auth.email });
        }

        if (
          request.method === "GET" &&
          url.pathname === "/rest/v1/profiles" &&
          url.searchParams.get("user_id") === `eq.${auth.userId}` &&
          url.searchParams.get("select") === "id"
        ) {
          return Response.json({ id: auth.profileId });
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/current_user_assignments"
        ) {
          return Response.json([
            {
              id: assignment.assignmentId,
              user_id: assignment.userId,
              tenant_id: assignment.tenantId,
              role: assignment.membershipRole,
              staff_role: assignment.staffRole,
              is_tenant_admin: assignment.isTenantAdmin,
              updated_at: assignment.revision,
            },
          ]);
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/update_donor_portal_profile" &&
          request.headers.get("x-asym-tenant") === T &&
          request.headers.get("x-asym-assignment") === assignment.assignmentId
        ) {
          const args = z
            .record(z.string(), z.json())
            .parse(await request.json());

          m.calls.push(args);

          return m.updateError
            ? Response.json(m.updateError, { status: 404 })
            : Response.json(null);
        }

        throw new Error(
          `Unexpected donor profile request: ${request.method} ${url.pathname}`,
        );
      } catch (error) {
        transportErrors.push(error);
        throw error;
      }
    },
  );
}

function checkTransport() {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  if (transportErrors.length > 0) {
    throw new AggregateError(
      transportErrors.splice(0),
      "Unexpected donor profile transport",
    );
  }
}

async function patch(body: Row) {
  const res = await PATCH(
    new NextRequest("https://app.test/api/donor/portal", {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test-token",
        "x-asym-role-class": "donor",
      },
      body: JSON.stringify(body),
    }),
  );

  const payload: unknown = await res.json();

  return { status: res.status, body: payload };
}

beforeEach(() => {
  installTransport();
  m.calls = [];
  m.updateError = null;
  m.refresh.mockReset();
  vi.spyOn(console, "error").mockReturnValue(undefined);
});

afterEach(checkTransport);

describe("a donor profile save for a login whose profile row is gone (AL-2671 lane A4, audit C1 #8)", () => {
  it("answers the command's typed profile_not_found refusal as its own not-found answer", async () => {
    m.updateError = {
      code: "P0002",
      hint: "profile_not_found",
      message: "Profile not found for this account",
    };
    const r = await patch({ firstName: "Ada" });

    const expectedPatch: unknown = expect.objectContaining({
      first_name: "Ada",
    });

    expect(m.calls).toEqual([
      expect.objectContaining({
        p_tenant_id: T,
        p_profile_patch: expectedPatch,
      }),
    ]);
    const requestId: unknown = expect.any(String);
    expect(r).toEqual({
      status: 404,
      body: {
        error: "Your account profile was not found. Nothing was saved.",
        code: "profile_not_found",
        requestId,
      },
    });
    expect(m.refresh).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("keeps the donor-record answer for a not-found refusal without that hint", async () => {
    m.updateError = { code: "P0002", message: "Donor profile not found" };
    const r = await patch({ doNotEmail: true });
    const requestId: unknown = expect.any(String);
    expect(r).toEqual({
      status: 404,
      body: { error: "Donor profile not found", requestId },
    });
    expect(m.refresh).not.toHaveBeenCalled();
  });
});
