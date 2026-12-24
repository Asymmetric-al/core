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

import { createAuthMiddleware } from "../../../packages/auth/middleware";
import {
  sessionCookiePolicy,
  sessionSignalOfCookies,
} from "../../../packages/database/session-cookie";
import { readSessionEnd } from "../../../packages/database/session-end";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const HOST = "localhost:3000";
const PROVIDER = "http://local-db.example";
const SESSION = "sb-local-db-auth-token";
const SIGNAL = "asym-session";
const EXPIRED = "asym-session-end";
const SIGNED_OUT = "asym-session-out";
const START = Date.parse("2026-12-20T10:00:00Z");
const DAY = 24 * 60 * 60;

type Jar = Record<string, string>;

const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

function sessionCookie(sessionId: string | undefined, lifetime = 3600) {
  const exp = Math.floor(Date.now() / 1000) + lifetime;

  const access = [
    part({ alg: "HS256", typ: "JWT" }),
    part({ sub: "user", session_id: sessionId, exp }),
    "c2ln",
  ].join(".");

  return `base64-${part({
    access_token: access,
    refresh_token: "refresh",
    token_type: "bearer",
    expires_in: lifetime,
    expires_at: exp,
    user: { id: "user" },
  })}`;
}

const providerError = (status: number, code: string) =>
  Response.json(
    { code, message: code },
    { status, headers: { "x-supabase-api-version": "2024-01-01" } },
  );

const LIVE = () => Response.json({ id: "user", aud: "authenticated" });
const REVOKED = () => providerError(403, "session_not_found");

const provider = {
  user: LIVE,
  refresh: (): Response | Promise<Response> => {
    throw new Error("Unexpected refresh");
  },
};

const policy = () => {
  const made = sessionCookiePolicy(
    { protocol: "http:", host: HOST },
    { url: PROVIDER, env: {} },
  );

  assert.isNotNull(made);

  return made;
};

const signalOf = async (sessionId: string) => {
  const signal = await sessionSignalOfCookies(policy(), [
    { name: SESSION, value: sessionCookie(sessionId) },
  ]);

  assert.isNotNull(signal);

  return signal;
};

const browserOf = async (
  sessionId: string,
  { due = false } = {},
): Promise<Jar> => ({
  [SESSION]: sessionCookie(sessionId, due ? -60 : 3600),
  [SIGNAL]: await signalOf(sessionId),
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  provider.user = LIVE;
  provider.refresh = () => {
    throw new Error("Unexpected refresh");
  };

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(new Request(input, init).url);

      if (pathname === "/auth/v1/user") {
        return provider.user();
      }

      if (pathname === "/auth/v1/token") {
        return await provider.refresh();
      }

      if (pathname === "/rest/v1/rpc/check_staff_session") {
        return Response.json({ state: "unrestricted" });
      }

      throw new Error(`Unexpected request: ${pathname}`);
    },
  );

  return stubSupabasePublicEnv(PROVIDER, "fixture");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function browserAfter(before: Jar, response: Response) {
  const jar = new Map(Object.entries(before));

  for (const line of response.headers.getSetCookie()) {
    const [, name = "", value = ""] = /^([^=]+)=([^;]*)/.exec(line) ?? [];

    if (/max-age=0(?:;|$)/i.test(line)) {
      jar.delete(name);
    } else {
      jar.set(name, value);
    }
  }

  return Object.fromEntries(jar);
}

const endToldBy = (jar: Jar) =>
  readSessionEnd(
    policy(),
    Object.entries(jar).map(([name, value]) => ({ name, value })),
  );

const namesWritten = (response: Response) =>
  response.headers.getSetCookie().map((line) => line.split("=")[0]);

const REFUSED_REFRESHES = [
  "refresh_token_not_found",
  "refresh_token_already_used",
  "session_expired",
] as const;

const CONFIRMED_ENDS = [
  ["the session was revoked", false, () => (provider.user = REVOKED)],
  ...REFUSED_REFRESHES.map(
    (code) =>
      [
        `the refresh was refused with ${code}`,
        true,
        () => (provider.refresh = () => providerError(400, code)),
      ] as const,
  ),
] as const;

const NO_ANSWERS = [
  [
    "the connection dropped",
    () => {
      throw new TypeError("fetch failed");
    },
  ],
  ["the provider failed", () => providerError(500, "unexpected_failure")],
  ["the provider was too busy", () => providerError(503, "hook_timeout")],
  [
    "the provider limits requests",
    () => providerError(429, "over_request_rate_limit"),
  ],
] as const;

const SURFACES = [
  {
    surface: "the donor portal",
    page: "/donor-dashboard/settings",
    gate: createAuthMiddleware({
      roleClass: "donor",
      protectedRoutePrefixes: ["/donor-dashboard"],
      authRoutes: ["/login"],
      publicRoutes: ["/no-access"],
    }),
  },
  {
    surface: "the missionary workspace",
    page: "/tasks",
    gate: createAuthMiddleware({
      roleClass: "missionary",
      tenantAddress: true,
      protectedRoutePrefixes: ["/"],
      authRoutes: ["/login"],
      publicRoutes: ["/no-access"],
    }),
  },
];

describe.each(SURFACES)(
  "a session without a staff time limit on $surface (AL-2671, FR-155)",
  ({ gate, page }) => {
    const open = async (
      path: string,
      jar: Jar,
      {
        host = HOST,
        ...init
      }: {
        method?: string;
        headers?: Record<string, string>;
        host?: string;
      } = {},
    ) =>
      await gate(
        new NextRequest(`http://${host}${path}`, {
          method: init.method,
          headers: {
            host,
            cookie: Object.entries(jar)
              .map(([name, value]) => `${name}=${value}`)
              .join("; "),
            ...init.headers,
          },
        }),
      );

    describe.each(CONFIRMED_ENDS)("once %s", (_label, due, end) => {
      beforeEach(() => {
        end();
      });

      it("tells the page through an API answer that this session expired, before anything else, and leaves its cookies", async () => {
        const jar = await browserOf("session-a", { due });
        const answer = await open("/api/assignment", jar);

        expect(namesWritten(answer)).toEqual([EXPIRED]);
        expect(answer.cookies.get(EXPIRED)).toMatchObject({
          value: `expired.${await signalOf("session-a")}.${START}`,
          path: "/",
          sameSite: "lax",
          maxAge: DAY,
        });
        expect(answer.cookies.get(EXPIRED)?.httpOnly).not.toBe(true);
      });

      it("still serves that API request as a request without a session", async () => {
        const jar = await browserOf("session-a", { due });
        const answer = await open("/api/assignment", jar);
        const forwarded = answer.headers.get("x-middleware-request-cookie");

        expect(answer.status).toBe(200);
        expect(forwarded ?? "").not.toContain(jar[SESSION]);
      });

      it("cannot sign out the next sign-in with an answer that comes late", async () => {
        const late = await open(
          "/api/assignment",
          await browserOf("session-a", { due }),
        );

        const next = await browserOf("session-b");
        const jar = browserAfter(next, late);

        expect(jar).toMatchObject(next);
        expect(endToldBy(jar)?.signal).not.toBe(await signalOf("session-b"));
      });

      it("sends a page request to sign-in with the reason and the way back, and clears the cookies after the marker", async () => {
        const answer = await open(page, await browserOf("session-a", { due }));
        const location = new URL(answer.headers.get("location") ?? "");

        expect(answer.status).toBe(307);
        expect(location.pathname).toBe("/login");
        expect(Object.fromEntries(location.searchParams)).toEqual({
          next: page,
          reason: "expired",
        });
        expect(namesWritten(answer)[0]).toBe(EXPIRED);
        expect(answer.cookies.get(SESSION)?.maxAge).toBe(0);
        expect(answer.cookies.get(SIGNAL)?.maxAge).toBe(0);
      });

      it("says the same on a public page, which stays open", async () => {
        const answer = await open(
          "/no-access",
          await browserOf("session-a", { due }),
        );

        expect(answer.headers.get("location")).toBeNull();
        expect(namesWritten(answer)[0]).toBe(EXPIRED);
        expect(answer.cookies.get(SESSION)?.maxAge).toBe(0);
      });

      it("keeps a sign-out a sign-out, whichever is told last", async () => {
        const jar = await browserOf("session-a", { due });

        const signOut = await open("/api/auth/signout", jar, {
          method: "POST",
          headers: { origin: `http://${HOST}` },
        });

        expect(signOut.cookies.get(SIGNED_OUT)?.value).toBe(
          `signed_out.${await signalOf("session-a")}.${START}`,
        );
        expect(signOut.cookies.get(EXPIRED)).toBeUndefined();
        expect(signOut.cookies.get(SESSION)?.maxAge).toBe(0);

        vi.setSystemTime(START + 5);
        const poll = await open("/api/assignment", jar);

        for (const [first, second] of [
          [signOut, poll],
          [poll, signOut],
        ] as const) {
          expect(
            endToldBy(browserAfter(browserAfter(jar, first), second)),
          ).toMatchObject({ reason: "signed_out" });
        }
      });

      it("writes no second marker, so that the time stays the time of the end", async () => {
        const jar = await browserOf("session-a", { due });
        const after = browserAfter(jar, await open("/api/assignment", jar));
        vi.setSystemTime(START + 60_000);

        expect(namesWritten(await open("/api/assignment", after))).toEqual([]);
      });

      it("adds no expiry to a session that a sign-out already ended", async () => {
        const answer = await open("/api/assignment", {
          ...(await browserOf("session-a", { due })),
          [SIGNED_OUT]: `signed_out.${await signalOf("session-a")}.${START}`,
        });

        expect(answer.cookies.get(EXPIRED)).toBeUndefined();
        expect(answer.cookies.get(SESSION)?.maxAge).toBe(0);
      });
    });

    it.each(NO_ANSWERS)(
      "says nothing about the end when %s while the session was read",
      async (_label, fail) => {
        provider.user = fail;

        for (const path of ["/api/assignment", page]) {
          const answer = await open(path, await browserOf("session-a"));

          expect(answer.status).toBe(503);
          expect(answer.headers.getSetCookie()).toEqual([]);
        }
      },
    );

    it.each(NO_ANSWERS)(
      "says nothing about the end when %s while the session was refreshed",
      async (_label, fail) => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout"], now: START });
        provider.refresh = fail;

        for (const path of ["/api/assignment", page]) {
          const asked = open(path, await browserOf("session-a", { due: true }));
          await vi.advanceTimersByTimeAsync(120_000);
          const answer = await asked;

          expect(answer.status).toBe(503);
          expect(answer.headers.getSetCookie()).toEqual([]);
        }
      },
    );

    it.each([
      ["a key the provider does not take", 401, "no_authorization"],
      ["a token the provider cannot read", 403, "bad_jwt"],
      ["a login that is gone", 403, "user_not_found"],
      ["a login that is blocked", 403, "user_banned"],
    ])(
      "says nothing about the end for %s, which does not say that the session ended",
      async (_label, status, code) => {
        provider.user = () => providerError(status, code);

        const answer = await open(
          "/api/assignment",
          await browserOf("session-a"),
        );

        expect(namesWritten(answer)).not.toContain(EXPIRED);
      },
    );

    it("says nothing while the session is live", async () => {
      const answer = await open(
        "/api/assignment",
        await browserOf("session-a"),
      );

      expect(answer.headers.getSetCookie()).toEqual([]);
    });

    it("writes a session's end on another name than Core's only with a page, never with an API answer", async () => {
      provider.user = REVOKED;
      const host = "give.example.org";

      const jar = Object.fromEntries(
        Object.entries(await browserOf("session-a")).map(([name, value]) => [
          `__Host-${name}`,
          value,
        ]),
      );

      const api = await open("/api/assignment", jar, { host });
      expect(api.headers.getSetCookie()).toEqual([]);

      const shown = await open("/no-access", jar, { host });
      expect(namesWritten(shown)[0]).toBe(`__Host-${EXPIRED}`);
    });

    it("writes no marker for a cookie that names no session, and clears it", async () => {
      provider.user = REVOKED;

      const answer = await open("/api/assignment", {
        [SESSION]: sessionCookie(undefined),
      });

      expect(namesWritten(answer)).not.toContain(EXPIRED);
      expect(answer.cookies.get(SESSION)?.maxAge).toBe(0);
    });
  },
);
