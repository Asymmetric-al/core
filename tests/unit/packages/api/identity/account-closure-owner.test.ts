import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuthRequests } from "../../../auth/next-auth-request";
import { readOwner } from "../../../../../packages/api/src/identity/account-closure/owner";

const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const OTHER = "7c3b2d1e-0f9a-4b8c-9d7e-6f5a4b3c2d1e";
const SESSION = "0c9b8a7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";
const requests = createAuthRequests();
const provider = vi.fn<(url: string) => void>();

const answer = vi.fn<() => Response>();

const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

interface Claims {
  sub: string;
  session_id?: string;
}

const answers = (body: { id?: string; message?: string }, status: number) =>
  answer.mockReturnValue(Response.json(body, { status }));

function read(claims: Claims | null) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ exp, ...claims })}.c2lnbmF0dXJl`;

  const session = part({
    access_token: token,
    refresh_token: "fixture",
    expires_at: exp,
    user: { id: USER },
  });

  const headers = {
    host: "app.asymmetric.al",
    ...(claims && {
      cookie: `__Host-sb-project-auth-token=base64-${session}`,
    }),
  };

  return new Promise<Awaited<ReturnType<typeof readOwner>>>(
    (resolve, reject) => {
      requests
        .inRequest(
          new Request("https://app.asymmetric.al/", { headers }),
          async () => {
            resolve(await readOwner());

            return new Response(null);
          },
        )
        .catch(reject);
    },
  );
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.example.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fixture");
  provider.mockReset();
  answers({ id: USER }, 200);
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const { url } = new Request(input, init);

      provider(url);

      return answer().clone();
    }),
  );
});

afterEach(async () => {
  await requests.settle();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("whose account a request may close", () => {
  it("is the login and session that the auth server verified", async () => {
    await expect(read({ sub: USER, session_id: SESSION })).resolves.toEqual({
      userId: USER,
      sessionId: SESSION,
    });
    expect(provider).toHaveBeenCalledWith(
      "https://project.example.test/auth/v1/user",
    );
  });

  it("is nobody without a session, or with a token that names another login or no session", async () => {
    await expect(read(null)).resolves.toBeNull();
    await expect(read({ sub: OTHER, session_id: SESSION })).resolves.toBeNull();
    await expect(read({ sub: USER })).resolves.toBeNull();
    answers({ message: "ended" }, 403);
    await expect(read({ sub: USER, session_id: SESSION })).resolves.toBeNull();
  });

  it("is unknown while the auth server does not answer", async () => {
    answers({ message: "down" }, 503);
    await expect(read({ sub: USER, session_id: SESSION })).resolves.toBe(
      "unavailable",
    );
  });
});
