import { generateKeyPairSync, sign } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPasswordRecovery } from "../../../packages/auth/auth-screen";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const jar = vi.hoisted(() => new Map<string, string>());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The real recovery client reads signed session material from a mutable cookie jar. Next supplies no request store for this direct screen read.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({
    getAll: () => Array.from(jar, ([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      jar.set(name, value);
    },
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Next connection() throws without a render request. Isolate that framework call so the recovery screen exercises the real client, key set and token checks.
vi.mock("next/server", async (importActual) => ({
  ...(await importActual<typeof import("next/server")>()),
  connection: async () => undefined,
}));

const USER_ID = "0d7c5e3a-1b2f-4c6d-8e9a-0b1c2d3e4f5a";
const EMAIL = "recover@example.test";
let kid = "";
const now = () => Math.floor(Date.now() / 1000);

const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });

function token(alg: "ES256" | "HS256") {
  const header = part(
    alg === "ES256" ? { alg, typ: "JWT", kid } : { alg, typ: "JWT" },
  );

  const payload = part({
    sub: USER_ID,
    email: EMAIL,
    aud: "authenticated",
    role: "authenticated",
    session_id: "recovery-session",
    exp: now() + 3600,
    amr: [{ method: "recovery", timestamp: now() - 30 }],
  });

  const signature =
    alg === "ES256"
      ? sign("sha256", Buffer.from(`${header}.${payload}`), {
          key: keys.privateKey,
          dsaEncoding: "ieee-p1363",
        }).toString("base64url")
      : Buffer.from("fixture-signature").toString("base64url");

  return `${header}.${payload}.${signature}`;
}

function withRecoverySession(alg: "ES256" | "HS256") {
  const session = {
    access_token: token(alg),
    token_type: "bearer",
    expires_in: 3600,
    expires_at: now() + 3600,
    refresh_token: "fixture-refresh",
    user: { id: USER_ID, email: EMAIL, aud: "authenticated" },
  };

  jar.set(
    "sb-recovery-fixture-auth-token",
    `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
  );
}

function provider(answer: (url: string) => Response | Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (input: RequestInfo | URL) =>
        await answer(input instanceof Request ? input.url : String(input)),
    ),
  );
}

const jwks = (key: import("node:crypto").JsonWebKey) =>
  Response.json({ keys: [{ kid, alg: "ES256", use: "sig", ...key }] });

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://recovery-fixture.supabase.co",
    "fixture-anon-key",
  );

  jar.clear();
  kid = `fixture-signing-key-${Math.random().toString(36).slice(2)}`;

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("reading a recovery session through the real client (fix round R3)", () => {
  it("reads a recovery session whose key set the provider serves (guard)", async () => {
    withRecoverySession("ES256");
    provider(() => jwks(keys.publicKey.export({ format: "jwk" })));
    await expect(readPasswordRecovery()).resolves.toMatchObject({
      email: EMAIL,
    });
  });

  it("reads the link as unavailable, never expired, when the key set answers an error page with no status the client can read", async () => {
    withRecoverySession("ES256");
    provider(
      () =>
        new Response("<html>not found</html>", {
          status: 404,
          headers: { "content-type": "text/html" },
        }),
    );
    await expect(readPasswordRecovery()).resolves.toBe("unavailable");
  });

  it("reads the link as unavailable, never expired, when the key set answers a structured JSON 404 the client reads as a numeric 4xx (issue 2877, item 9 of 29 November)", async () => {
    withRecoverySession("ES256");
    const asked: string[] = [];
    provider((url) => {
      asked.push(url);

      return url.includes("/.well-known/jwks.json")
        ? Response.json(
            { code: 404, error_code: "not_found", msg: "Not found" },
            { status: 404 },
          )
        : Response.json({ id: USER_ID, email: EMAIL, aud: "authenticated" });
    });
    await expect(readPasswordRecovery()).resolves.toBe("unavailable");
    expect(asked.some((url) => url.includes("/.well-known/jwks.json"))).toBe(
      true,
    );
  });

  it("reads the link as unavailable when the network to the provider fails", async () => {
    withRecoverySession("ES256");
    provider(() => {
      throw new TypeError("fetch failed");
    });
    await expect(readPasswordRecovery()).resolves.toBe("unavailable");
  });

  it("reads the link as unavailable, never a server error, when reading the key throws", async () => {
    withRecoverySession("ES256");
    provider(() => jwks({ kty: "EC", crv: "P-256", x: "not-a-key", y: "x" }));
    await expect(readPasswordRecovery()).resolves.toBe("unavailable");
  });

  it("still reads a session the provider says is gone as expired (guard)", async () => {
    withRecoverySession("HS256");
    provider(() =>
      Response.json(
        {
          code: 403,
          error_code: "session_not_found",
          msg: "Session from session_id claim in JWT does not exist",
        },
        { status: 403 },
      ),
    );
    await expect(readPasswordRecovery()).resolves.toBeNull();
  });
});
