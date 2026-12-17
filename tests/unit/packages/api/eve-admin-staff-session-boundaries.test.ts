import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authorizeEveAdminRouteRequest,
  EveRouteAuthError,
} from "../../../../packages/api/src/eve/session-ownership/route-auth";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const TENANT_B = "00000000-0000-4000-8000-0000000000b1";
const userId = "30000000-0000-4000-8000-000000000001";

const staffAndDonor = [
  {
    id: "20000000-0000-4000-8000-000000000001",
    user_id: userId,
    tenant_id: TENANT_A,
    role: "staff",
    staff_role: "development",
    is_tenant_admin: true,
    updated_at: "1",
  },
  {
    id: "20000000-0000-4000-8000-000000000002",
    user_id: userId,
    tenant_id: TENANT_B,
    role: "donor",
    staff_role: null,
    is_tenant_admin: false,
    updated_at: "1",
  },
];

const sessionReads = vi.fn();

const transport = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);

  if (
    url.origin !== "https://project.supabase.co" ||
    request.headers.get("authorization") !== "Bearer fixture-token"
  ) {
    throw new Error("Expected the assistant caller");
  }

  switch (`${request.method} ${url.pathname}`) {
    case "GET /auth/v1/user": {
      return Response.json({ id: userId, email: "admin@hope-missions.org" });
    }

    case "GET /rest/v1/profiles": {
      if (url.searchParams.get("user_id") !== `eq.${userId}`) {
        throw new Error("Wrong profile");
      }

      return Response.json({ id: "profile" });
    }

    case "POST /rest/v1/rpc/current_user_assignments": {
      return Response.json(staffAndDonor);
    }

    case "POST /rest/v1/rpc/check_staff_session": {
      sessionReads(request.headers.get("authorization"), await request.json());

      return Response.json({ state: "expired" });
    }

    default: {
      throw new Error(`Unexpected assistant request ${url.pathname}`);
    }
  }
});

function assistant(headers: Record<string, string>) {
  return new Request("https://eve.test/eve/v1/session", {
    method: "POST",
    headers,
  });
}

describe("the assistant's own session check (AL-2671 N5 part 2 PR 1b, test 10)", () => {
  beforeEach(() => {
    const restore = stubSupabasePublicEnv(
      "https://project.supabase.co",
      "public-key",
    );

    vi.stubGlobal("fetch", transport);

    return () => {
      vi.unstubAllGlobals();
      restore();

      if (
        transport.mock.settledResults.length !== 4 ||
        transport.mock.settledResults.some(
          (result) => result.type !== "fulfilled",
        )
      ) {
        throw new Error("Expected only identity, assignment and session reads");
      }
    };
  });

  it("refuses with 401 a person who is also a donor once their staff session has expired, even with two spaces before the bearer token", async () => {
    const refusal = await authorizeEveAdminRouteRequest(
      assistant({ authorization: "Bearer  fixture-token" }),
    ).catch((error: unknown) => error);

    assert.instanceOf(refusal, EveRouteAuthError);
    expect(refusal.status).toBe(401);
    expect(sessionReads).toHaveBeenCalledExactlyOnceWith(
      "Bearer fixture-token",
      { p_tenant_id: null, p_touch: false },
    );
  });

  it.each([
    ["a prefetch", { "sec-purpose": "prefetch" }],
    [
      "a request carrying the activity signal's headers",
      {
        origin: "https://eve.test",
        "sec-fetch-site": "same-origin",
        "x-asym-activity": "1",
      },
    ],
  ] as const)(
    "%s reads the staff session without renewing its idle time",
    async (_label, headers) => {
      await authorizeEveAdminRouteRequest(
        assistant({ authorization: "Bearer fixture-token", ...headers }),
      ).catch(() => {});
      expect(sessionReads).toHaveBeenCalledExactlyOnceWith(
        "Bearer fixture-token",
        { p_tenant_id: null, p_touch: false },
      );
    },
  );
});
