import { createAuthRequests } from "../../../auth/next-auth-request";
import { z } from "zod";
import { randomUUID } from "node:crypto";

import { createRequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import { readMediaVariant } from "@asym/api/storage/media-store";
import { getMedia } from "@asym/api/media/route";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type * as AuthContextModule from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";

const mocks = {
  getAuthContext: vi.fn<typeof AuthContextModule.getAuthContext>(),
};

const requests = createAuthRequests();
const reached: string[] = [];
const rejected: unknown[] = [];

const tenantA = randomUUID();
const assignmentA = randomUUID();
const assetId = randomUUID();

const refused: AuthContext = {
  userId: randomUUID(),
  email: null,
  tenantId: null,
  role: null,
  memberships: [],
  assignment: null,
  assignmentDenial: "not_owned_or_inactive",
  scopeRefused: true,
  profileId: randomUUID(),
  isAuthenticated: false,
};

async function get() {
  const session = Buffer.from(
    JSON.stringify({
      access_token: "media-reader",
      refresh_token: "media-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      expires_in: 3600,
      token_type: "bearer",
      user: { id: refused.userId },
    }),
  ).toString("base64url");

  const request = new NextRequest(
    `http://localhost:3000/api/media/${assetId}`,
    { headers: { cookie: `sb-127-auth-token=base64-${session}` } },
  );

  const response = await requests.inRequest(
    request,
    async () =>
      await getMedia(
        request,
        { params: Promise.resolve({ assetId }) },
        {
          readVariant: readMediaVariant,
          readAuth: mocks.getAuthContext,
          openSession: createRequestSessionClient,
        },
      ),
  );

  return { request, response };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthContext.mockResolvedValue(refused);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);
        reached.push(url.pathname);

        if (
          url.origin !== "http://127.0.0.1:54321" ||
          request.headers.get("authorization") !== "Bearer media-reader"
        ) {
          throw new Error("Expected the image reader session");
        }

        if (url.pathname === "/auth/v1/user" && request.method === "GET") {
          return Response.json({ id: refused.userId });
        }

        if (
          url.pathname === "/rest/v1/rpc/resolve_staff_media_access" &&
          request.method === "POST"
        ) {
          const body: unknown = await request.json();
          z.strictObject({ p_asset_id: z.literal(assetId) }).parse(body);

          return Response.json([
            { tenant_id: tenantA, assignment_id: assignmentA },
          ]);
        }

        throw new Error(`Unexpected media request ${url.pathname}`);
      } catch (error) {
        rejected.push(error);
        throw error;
      }
    },
  );
});

afterEach(async () => {
  await requests.settle();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  assert.deepEqual(rejected.splice(0), []);
  assert.deepEqual(reached.splice(0), [
    "/auth/v1/user",
    "/rest/v1/rpc/resolve_staff_media_access",
  ]);
});

describe("the media route's <img> GET and the generation claim", () => {
  it("on, lets the resolver accept an absent claim, still bound to the asset's tenant and row", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    const { request, response } = await get();
    expect(mocks.getAuthContext).toHaveBeenCalledWith(request, {
      roleClass: "staff",
      expectedTenantId: tenantA,
      proposedAssignmentId: assignmentA,
      allowAbsentScopeGeneration: true,
    });
    expect(response.status).toBe(404);
  });

  it.each([undefined, "0"])(
    "off (switch %j), passes today's options exactly (guard)",
    async (value) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("CORE_APP_BASE_PATH", "");
      const { request } = await get();
      expect(mocks.getAuthContext).toHaveBeenCalledWith(request, {
        roleClass: "staff",
        expectedTenantId: tenantA,
        proposedAssignmentId: assignmentA,
      });
    },
  );
});
