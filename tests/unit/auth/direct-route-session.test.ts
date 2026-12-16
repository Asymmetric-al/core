import { SessionUnavailableError } from "@asym/auth/provider-answer";
import { NextRequest } from "next/server";
import { assert, describe, expect, it, vi } from "vitest";

import { withSupportHubAccess } from "../../../packages/api/src/admin/support-hub/route-helpers";
import * as preferences from "../../../packages/api/src/feed-preferences";
import * as comments from "../../../packages/api/src/posts/comments";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  createRequestSessionClient: vi.fn(),
  handler: vi.fn(),
}));

vi.mock("@asym/auth/context", async (original) => ({
  ...(await original()),
  getAuthContext: mocks.getAuthContext,
}));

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
    mocks.getAuthContext.mockRejectedValueOnce(new SessionUnavailableError());
    const response = await handle(new NextRequest("http://localhost"));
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
    mocks.getAuthContext.mockResolvedValueOnce({ isAuthenticated: false });
    const response = await handle(new NextRequest("http://localhost"));
    assert.isDefined(response);
    expect(response.status).toBe(401);
    expect(mocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(mocks.handler).not.toHaveBeenCalled();
  });
});
