import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openCoreSession } from "../../../../apps/admin/src/cms/tenancy/core-session";

import type { PayloadRequest } from "payload";

const USER = "00000000-0000-4000-8000-0000000000a1";

const ACTOR = {
  id: USER,
  collection: "principal-links",
  tenantId: "00000000-0000-0000-0000-000000000002",
  assignmentId: "00000000-0000-4000-8000-0000000000b1",
  staffRole: "development",
  isTenantAdmin: false,
};

const names: string[] = [];

const fakeClient = vi.fn(
  (
    _url: string,
    _key: string,
    options: { cookieOptions: { name: string } },
  ) => {
    names.push(options.cookieOptions.name);

    return {
      auth: {
        getSession: async () => ({
          data: { session: { user: { id: USER } } },
          error: null,
        }),
      },
      from: vi.fn(),
      rpc: vi.fn(),
    };
  },
);

function payloadRequest(url: string, cookie: string): PayloadRequest {
  return Object.assign(new Request(url, { headers: { cookie } }), {
    user: ACTOR,
    payload: {},
    context: {},
  }) as unknown as PayloadRequest;
}

beforeEach(() => {
  names.length = 0;
  fakeClient.mockClear();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AL-2671 N6 PR 1: Web Studio names the session cookie from its request as every server site does", () => {
  it("a request that carries no Host header is judged by its own address: loopback HTTP keeps the plain name", async () => {
    const session = await openCoreSession(
      payloadRequest(
        "http://127.0.0.1:3001/web-studio/api/web-studio/media/register",
        "sb-127-auth-token=base64-e30",
      ),
      { createClient: fakeClient as never },
    );

    expect(names).toEqual(["sb-127-auth-token"]);
    expect(session?.tenantId).toBe(ACTOR.tenantId);
  });

  it("over HTTPS with no Host header the name carries __Host-, as it does with one", async () => {
    await openCoreSession(
      payloadRequest(
        "https://admin.example.org/web-studio/api/web-studio/media/register",
        "__Host-sb-127-auth-token=base64-e30",
      ),
      { createClient: fakeClient as never },
    );
    expect(names).toEqual(["__Host-sb-127-auth-token"]);
  });
});
