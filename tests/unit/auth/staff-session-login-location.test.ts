import { NextRequest } from "next/server";
import { assert, describe, expect, it } from "vitest";

import { staffSessionRefusal } from "../../../packages/auth/staff-session";

const policy = {
  secure: false,
  name: "sb-fixture-auth-token",
  verifierName: "sb-fixture-auth-token-code-verifier",
  signalName: "asym-session",
};

const expired = {
  rpc: async () => ({ data: { state: "expired" }, error: null }),
};

function requestFor(url: string, host: string, basePath?: string): NextRequest {
  if (basePath === undefined) {
    return new NextRequest(url, { headers: { host } });
  }

  return new NextRequest(url, { headers: { host }, nextConfig: { basePath } });
}

async function loginLocationFor(
  url: string,
  host: string,
  basePath?: string,
): Promise<string | null> {
  const request = requestFor(url, host, basePath);

  const response = await staffSessionRefusal(request, expired, {
    api: false,
    policy,
    touch: false,
  });

  expect(response?.status).toBe(307);

  return response?.headers.get("location") ?? null;
}

describe("an expired staff session's page redirect, which says why and keeps the way back on its own name", () => {
  it.each([
    [
      "a loopback name keeps its scheme and port",
      "http://localhost:3000/settings",
      "localhost:3000",
      undefined,
      "http://localhost:3000/login?reason=expired&next=%2Fsettings",
    ],
    [
      "a loopback name under a base path keeps the base path",
      "http://localhost:3000/admin/settings",
      "localhost:3000",
      "/admin",
      "http://localhost:3000/admin/login?reason=expired&next=%2Fsettings",
    ],
    [
      "a Core name is sent to https on the same name",
      "http://admin.asymmetric.al/settings",
      "admin.asymmetric.al",
      undefined,
      "https://admin.asymmetric.al/login?reason=expired&next=%2Fsettings",
    ],
    [
      "a Core name under a base path is sent to https with the base path",
      "http://give.asymmetric.al/admin/settings",
      "give.asymmetric.al",
      "/admin",
      "https://give.asymmetric.al/admin/login?reason=expired&next=%2Fsettings",
    ],
    [
      "a name outside Core goes to the platform sign-in, with no way back",
      "http://evil.example/settings",
      "evil.example",
      "/admin",
      "https://admin.asymmetric.al/login?reason=expired",
    ],
  ] as const)("%s", async (_label, url, host, basePath, location) => {
    await expect(loginLocationFor(url, host, basePath)).resolves.toBe(location);
  });

  it.each([
    [
      "the page that expired, never an address the page's own next names",
      "http://localhost:3000/settings?next=https%3A%2F%2Fevil.example",
      "/settings?next=https%3A%2F%2Fevil.example",
    ],
    [
      "nothing for a page address that is not a plain path here, and nothing from its next",
      "http://localhost:3000//evil.example/settings?next=https%3A%2F%2Fevil.example",
      null,
    ],
  ])("keeps as the way back %s", async (_label, url, next) => {
    const location = await loginLocationFor(url, "localhost:3000");
    assert.isNotNull(location);

    expect(new URL(location).searchParams.get("next")).toBe(next);
  });
});
