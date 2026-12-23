import { NextRequest } from "next/server";
import { z } from "zod";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { GET, POST } from "../../../../packages/api/src/auth/activity";
import {
  sessionCookiePolicy,
  sessionSignalOfCookies,
} from "../../../../packages/database/session-cookie";

const { context } = vi.hoisted(() => ({
  context: { request: new Request("https://admin.asymmetric.al/") },
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The activity handler reads cookies and headers through Next.js request storage. Vitest has no active Next.js request for the cookie and bearer cases.
vi.mock("next/headers", () => ({
  headers: async () => context.request.headers,
  cookies: async () => new NextRequest(context.request).cookies,
}));

type Answer = { data: unknown; error: unknown };

const h = {
  rpc: vi.fn<(name: string, args: unknown) => Promise<Answer>>(),
  bearer:
    vi.fn<(token: string, tenantId: null, touch: false) => Promise<Answer>>(),
  logout: vi.fn<() => Response>(),
};

const transport = vi.fn<typeof fetch>();

const requestArgs = z.strictObject({
  p_tenant_id: z.null(),
  p_touch: z.literal(false),
});

const idleEndsAt = "2026-12-05T11:00:00+00:00";
const endsAt = "2026-12-05T20:00:00+00:00";
const checkedAt = "2026-12-05T10:00:00+00:00";

const SESSION_COOKIE = "__Host-sb-127-auth-token=base64-e30";
const LOGOUT = "http://127.0.0.1:54321/auth/v1/logout?scope=local";

const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const EXP = Math.floor(Date.now() / 1000) + 3600;

const TOKEN = [
  part({ alg: "HS256", typ: "JWT" }),
  part({ sub: "user", session_id: "session", exp: EXP }),
  "c2ln",
].join(".");

const SIGNED_IN = {
  name: "__Host-sb-127-auth-token",
  value: `base64-${part({
    access_token: TOKEN,
    refresh_token: "refresh",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: EXP,
    user: { id: "user" },
  })}`,
};

async function signedInSignal() {
  const policy = sessionCookiePolicy(
    { protocol: "https:", host: "admin.asymmetric.al" },
    { url: "http://127.0.0.1:54321", env: {} },
  );

  assert.isNotNull(policy);

  return await sessionSignalOfCookies(policy, [SIGNED_IN]);
}

function request(method: "GET" | "POST", headers?: Record<string, string>) {
  context.request = new Request(
    "https://admin.asymmetric.al/api/auth/activity",
    {
      method,
      headers: {
        host: "admin.asymmetric.al",
        ...(headers ?? { cookie: SESSION_COOKIE }),
      },
    },
  );

  return context.request;
}

const notExecutable = {
  data: null,
  error: {
    code: "42501",
    message: "permission denied for function check_staff_session",
  },
};

beforeEach(() => {
  h.rpc.mockReset().mockResolvedValue({
    data: {
      state: "active",
      user_id: "user",
      session_id: "session",
      proof: null,
      idle_ends_at: idleEndsAt,
      ends_at: endsAt,
      checked_at: checkedAt,
    },
    error: null,
  });
  h.bearer.mockReset();
  h.logout.mockReset().mockReturnValue(new Response(null, { status: 204 }));
  transport.mockImplementation(async (input, init) => {
    const call = new Request(input, init);

    if (call.method === "POST" && call.url === LOGOUT) {
      return h.logout();
    }

    const auth = call.headers.get("authorization");

    if (
      call.method !== "POST" ||
      call.url !== "http://127.0.0.1:54321/rest/v1/rpc/check_staff_session" ||
      (auth !== "Bearer token" &&
        auth !== "Bearer test-anon-key" &&
        auth !== `Bearer ${TOKEN}`)
    ) {
      throw new Error(`Unexpected activity request ${call.url}`);
    }

    const args = requestArgs.parse(await call.json());

    const { data, error } =
      auth === "Bearer token"
        ? await h.bearer(auth.slice(7), args.p_tenant_id, args.p_touch)
        : await h.rpc(call.url.split("/").at(-1) ?? "", args);

    return Response.json(error ?? data, { status: error === null ? 200 : 400 });
  });
  vi.stubGlobal("fetch", transport);
});

describe.each([
  ["GET", GET],
  ["POST", POST],
] as const)("%s /api/auth/activity", (_method, handler) => {
  it("answers the session's deadlines without renewing them itself", async () => {
    const response = await handler(request(_method));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    await expect(response.json()).resolves.toEqual({
      idleEndsAt,
      endsAt,
      checkedAt,
    });
    expect(h.rpc).toHaveBeenCalledWith("check_staff_session", {
      p_tenant_id: null,
      p_touch: false,
    });
  });

  it("answers no deadline for a session with no idle limit", async () => {
    h.rpc.mockResolvedValue({ data: { state: "unrestricted" }, error: null });
    const response = await handler(request(_method));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      idleEndsAt: null,
      endsAt: null,
    });
  });

  it.each([
    ["expired", 401],
    ["forbidden", 401],
  ] as const)("refuses a session that is %s", async (state, status) => {
    h.rpc.mockResolvedValue({ data: { state }, error: null });
    const response = await handler(request(_method));
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it.each([
    ["ends it at the provider", 204],
    ["still answers when the provider cannot end it", 500],
  ])(
    "names the session that expired after the proxy let the request through, clears its cookies and %s",
    async (_label, status) => {
      h.rpc.mockResolvedValue({ data: { state: "expired" }, error: null });
      h.logout.mockReturnValue(
        new Response(status === 204 ? null : "{}", { status }),
      );

      const response = await handler(
        request(_method, {
          cookie: `${SIGNED_IN.name}=${SIGNED_IN.value}; __Host-asym-session=signal`,
        }),
      );

      const written = response.headers.getSetCookie();

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({
        code: "SESSION_EXPIRED",
      });
      expect(written[0]).toContain(
        `__Host-asym-session-end=expired.${await signedInSignal()}; `,
      );
      expect(written).toContainEqual(
        expect.stringMatching(/^__Host-asym-session=;.*Max-Age=0/),
      );
      expect(written).toContainEqual(
        expect.stringMatching(/^__Host-sb-127-auth-token=;.*Max-Age=0/),
      );
      expect(h.logout).toHaveBeenCalledOnce();
    },
  );

  it("answers 503 when the session cannot be read", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    const response = await handler(request(_method));
    expect(response.status).toBe(503);
  });

  it.each([
    ["no cookie and no bearer", {}],
    ["an unrelated authorization scheme", { authorization: "Basic sample" }],
    ["a bare scheme without a token", { authorization: "Bearer" }],
    ["only cookies that are not a session's", { cookie: "theme=dark" }],
  ])(
    "answers a request with %s as signed out, without asking the provider",
    async (_label, headers) => {
      h.rpc.mockResolvedValue(notExecutable);
      const response = await handler(request(_method, headers));
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toContain("no-store");
      await expect(response.json()).resolves.toEqual({
        code: "SESSION_EXPIRED",
        error: "Sign in again.",
      });
      expect(h.rpc).not.toHaveBeenCalled();
      expect(h.bearer).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["the session cookie", SESSION_COOKIE],
    ["a chunk of the session cookie", "__Host-sb-127-auth-token.0=%E0%A4"],
    ["the session cookie under its earlier name", "sb-127-auth-token=x"],
    ["the session cookie beside others", `theme=dark; ${SESSION_COOKIE}`],
  ])("keeps 503 when the provider cannot check %s", async (_label, cookie) => {
    h.rpc.mockResolvedValue(notExecutable);
    const response = await handler(request(_method, { cookie }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      code: "SESSION_UNAVAILABLE",
    });
    expect(h.rpc).toHaveBeenCalledOnce();
  });

  it("checks the session cookie beside an unrelated authorization scheme", async () => {
    const response = await handler(
      request(_method, {
        cookie: SESSION_COOKIE,
        authorization: "Basic sample",
      }),
    );

    expect(response.status).toBe(200);
    expect(h.rpc).toHaveBeenCalledWith("check_staff_session", {
      p_tenant_id: null,
      p_touch: false,
    });
    expect(h.bearer).not.toHaveBeenCalled();
  });

  it("keeps 503 when the provider cannot check a bearer", async () => {
    h.bearer.mockResolvedValue({ data: null, error: { message: "down" } });

    const response = await handler(
      request(_method, { authorization: "Bearer token" }),
    );

    expect(response.status).toBe(503);
    expect(h.bearer).toHaveBeenCalledWith("token", null, false);
  });

  it("still refuses a bearer the provider rejects, as before", async () => {
    h.bearer.mockResolvedValue({ data: { state: "expired" }, error: null });

    const response = await handler(
      request(_method, { authorization: "Bearer token" }),
    );

    expect(response.status).toBe(401);
    expect(h.bearer).toHaveBeenCalledWith("token", null, false);
  });

  it("leaves the browser's own session alone when a bearer beside it is refused", async () => {
    h.bearer.mockResolvedValue({ data: { state: "expired" }, error: null });

    const response = await handler(
      request(_method, {
        authorization: "Bearer token",
        cookie: `${SIGNED_IN.name}=${SIGNED_IN.value}`,
      }),
    );

    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(h.logout).not.toHaveBeenCalled();
  });

  it("reads a bearer caller's own session, never renewing it", async () => {
    h.bearer.mockResolvedValue({
      data: {
        state: "active",
        user_id: "user",
        session_id: "session",
        proof: null,
        idle_ends_at: idleEndsAt,
        ends_at: endsAt,
        checked_at: checkedAt,
      },
      error: null,
    });

    const response = await handler(
      request(_method, { authorization: "Bearer token" }),
    );

    await expect(response.json()).resolves.toEqual({
      idleEndsAt,
      endsAt,
      checkedAt,
    });
    expect(h.bearer).toHaveBeenCalledWith("token", null, false);
    expect(h.rpc).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});
