import { generateKeyPairSync, sign } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { POST } from "../../../packages/api/src/auth/password";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const fixture = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  recoveryUnused: vi.fn(),
  advanceEpoch: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({
    getAll: () => Array.from(fixture.jar, ([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      fixture.jar.set(name, value);
    },
  }),
}));

vi.mock("../../../packages/api/src/identity/protected-links", () => ({
  loginRecoveryUnused: fixture.recoveryUnused,
  advanceLoginLinkEpoch: fixture.advanceEpoch,
}));

const USER_ID = "3a6c9e1f-2b4d-4f6a-8c0e-1f3a5c7e9b2d";
const EMAIL = "recover@example.test";

const USER = {
  id: USER_ID,
  aud: "authenticated",
  role: "authenticated",
  email: EMAIL,
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-11-01T00:00:00Z",
};

const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
const now = () => Math.floor(Date.now() / 1000);

const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

let kid = "";

function recoveryToken(): string {
  const header = part({ alg: "ES256", typ: "JWT", kid });

  const payload = part({
    sub: USER_ID,
    email: EMAIL,
    aud: "authenticated",
    role: "authenticated",
    session_id: "recovery-session",
    exp: now() + 3600,
    amr: [{ method: "recovery", timestamp: now() - 30 }],
  });

  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), {
    key: keys.privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");

  return `${header}.${payload}.${signature}`;
}

function withRecoverySession() {
  const session = {
    access_token: recoveryToken(),
    token_type: "bearer",
    expires_in: 3600,
    expires_at: now() + 3600,
    refresh_token: "fixture-refresh",
    user: USER,
  };

  fixture.jar.set(
    "sb-key-set-fixture-auth-token",
    `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
  );
}

function provider(keySet: () => Response) {
  const saves: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? "GET";

      if (url.includes("/.well-known/jwks.json")) {
        return keySet();
      }

      if (url.endsWith("/auth/v1/user") && method === "GET") {
        return Response.json(USER);
      }

      if (url.endsWith("/auth/v1/user") && method === "PUT") {
        saves.push(z.string().parse(init?.body ?? ""));

        return Response.json(USER);
      }

      if (url.includes("/auth/v1/logout")) {
        return new Response(null, { status: 204 });
      }

      return Response.json({}, { status: 404 });
    }),
  );

  return saves;
}

const change = () =>
  POST(
    new Request("http://localhost:3000/api/auth/password", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.9",
      },
      body: JSON.stringify({ newPassword: "a long new phrase" }),
    }),
  );

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://key-set-fixture.supabase.co",
    "fixture-anon-key",
  );

  fixture.jar.clear();
  kid = `fixture-signing-key-${Math.random().toString(36).slice(2)}`;
  fixture.recoveryUnused.mockReset().mockResolvedValue(true);
  fixture.advanceEpoch.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AL-2671 N4 2a fix round F7: the password route reads a recovery window through the same key-set watch as the reset screen", () => {
  it("answers unavailable, saving nothing, when the provider's key set answers a structured 404 it cannot read", async () => {
    withRecoverySession();

    const saves = provider(() =>
      Response.json(
        { code: 404, error_code: "not_found", msg: "not found" },
        { status: 404 },
      ),
    );

    const response = await change();
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: "PASSWORD_UNAVAILABLE",
    });
    expect(saves).toEqual([]);
  });

  it("saves through a recovery window whose key set the provider serves (guard)", async () => {
    withRecoverySession();

    const saves = provider(() =>
      Response.json({
        keys: [
          {
            kid,
            alg: "ES256",
            use: "sig",
            ...keys.publicKey.export({ format: "jwk" }),
          },
        ],
      }),
    );

    const response = await change();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(saves).toHaveLength(1);
  });
});
