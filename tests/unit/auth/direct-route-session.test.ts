import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import { NextRequest } from "next/server";
import {
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { withSupportHubAccess } from "../../../packages/api/src/admin/support-hub/route-helpers";
import * as preferences from "../../../packages/api/src/feed-preferences";
import * as comments from "../../../packages/api/src/posts/comments";

const mocks = vi.hoisted(() => ({
  createRequestSessionClient: vi.fn(),
  handler: vi.fn(),
}));

const unexpected: string[] = [];

function caller(status: 401 | 503) {
  const send = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);

    if (
      request.method === "GET" &&
      request.url === "https://example.supabase.co/auth/v1/user" &&
      request.headers.get("apikey") === "anon-key" &&
      request.headers.get("authorization") === "Bearer unit.test.token"
    ) {
      return Response.json(
        { message: status === 401 ? "Signed out" : "Unavailable" },
        { status },
      );
    }

    unexpected.push(request.url);
    throw new Error("Unexpected route session request");
  });

  vi.stubGlobal("fetch", send);

  return new NextRequest("http://localhost", {
    headers: { authorization: "Bearer unit.test.token" },
  });
}

beforeEach(() => stubSupabasePublicEnv());

afterEach(() => {
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
});

vi.mock(
  "../../../packages/api/src/shared/request-session-client",
  async (original) => ({
    ...(await original()),
    createRequestSessionClient: mocks.createRequestSessionClient,
  }),
);

describe.each([
  ["feed preferences GET", preferences.GET],
  ["feed preferences POST", preferences.POST],
  [
    "Support Hub",
    (request: Request) => withSupportHubAccess(request, mocks.handler),
  ],
  [
    "post comments",
    (request: NextRequest) =>
      comments.GET(request, { params: Promise.resolve({ postId: "post" }) }),
  ],
] as const)("%s", (_name, handle) => {
  it("returns a no-store session 503 instead of a generic failure before opening a data client", async () => {
    const response = await handle(caller(503));

    expect(fetch).toHaveBeenCalledOnce();
    assert.isDefined(response);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: "SESSION_UNAVAILABLE",
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
    expect(response.headers.get("expires")).toBe("0");
    expect(mocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(mocks.handler).not.toHaveBeenCalled();
  });

  it("preserves 401 for a signed-out caller", async () => {
    const response = await handle(caller(401));

    expect(fetch).toHaveBeenCalledOnce();
    assert.isDefined(response);
    expect(response.status).toBe(401);
    expect(mocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(mocks.handler).not.toHaveBeenCalled();
  });
});
