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
import { z } from "zod";

import { createAuthMiddleware } from "../../../packages/auth/middleware";
import { VERIFIED_NAME_TIMEOUT_MS } from "../../../packages/auth/verified-name";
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

const NEVER_STAFF = () => Response.json(true);

const database = {
  neverStaff: NEVER_STAFF as () => Response | Promise<Response>,
  staffSession: (): Response | Promise<Response> =>
    Response.json({ state: "unrestricted" }),
  asked: [] as (string | null)[],
  signals: [] as AbortSignal[],
};

const claimsSchema = z.object({ exp: z.number() });
const sessionSchema = z.object({ access_token: z.string() });

const textOf = (value: string | undefined) =>
  Buffer.from(value ?? "", "base64url").toString("utf-8");

const expiryOf = (bearer: string | null) =>
  claimsSchema.parse(JSON.parse(textOf(bearer?.split(".")[1]))).exp * 1000;

const tokenOf = (jar: Jar) =>
  sessionSchema.parse(JSON.parse(textOf(jar[SESSION]?.slice("base64-".length))))
    .access_token;

async function answerNeverStaff(request: Request) {
  const bearer = request.headers.get("authorization");
  database.asked.push(bearer);

  return expiryOf(bearer) < Date.now()
    ? Response.json(
        { code: "PGRST303", message: "JWT expired" },
        { status: 401 },
      )
    : await database.neverStaff();
}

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

const LIVES_ON = 3600;
const DUE_FOR_RENEWAL = 45;
const RUN_OUT = -60;

const browserOf = async (
  sessionId: string,
  { lifetime = LIVES_ON } = {},
): Promise<Jar> => ({
  [SESSION]: sessionCookie(sessionId, lifetime),
  [SIGNAL]: await signalOf(sessionId),
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  provider.user = LIVE;
  provider.refresh = () => {
    throw new Error("Unexpected refresh");
  };

  database.neverStaff = NEVER_STAFF;
  database.staffSession = () => Response.json({ state: "unrestricted" });
  database.asked.length = 0;
  database.signals.length = 0;

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);

      if (pathname.startsWith("/rest/v1/")) {
        database.signals.push(request.signal);
      }

      if (pathname === "/auth/v1/user") {
        return provider.user();
      }

      if (pathname === "/auth/v1/token") {
        return await provider.refresh();
      }

      if (pathname === "/rest/v1/rpc/check_staff_session") {
        return await database.staffSession();
      }

      if (pathname === "/rest/v1/rpc/current_user_never_staff") {
        return await answerNeverStaff(request);
      }

      if (pathname === "/auth/v1/logout") {
        return new Response(null, { status: 204 });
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
  ["the session was revoked", LIVES_ON, () => (provider.user = REVOKED)],
  ...REFUSED_REFRESHES.map(
    (code) =>
      [
        `the session was revoked and its renewal refused with ${code}`,
        DUE_FOR_RENEWAL,
        () => {
          provider.user = REVOKED;
          provider.refresh = () => providerError(400, code);
        },
      ] as const,
  ),
] as const;

const WITHOUT_PROOF = [
  [
    "of somebody who holds or once held a staff membership",
    () => Response.json(false),
  ],
  ["the database says nothing about", () => Response.json(null)],
  [
    "of a database that does not have the question yet",
    () =>
      Response.json(
        { code: "PGRST202", message: "Could not find the function" },
        { status: 404 },
      ),
  ],
  [
    "of a database that fails",
    () => Response.json({ code: "XX000", message: "failed" }, { status: 500 }),
  ],
  [
    "of a database that cannot be reached",
    () => {
      throw new TypeError("fetch failed");
    },
  ],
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

    describe.each(CONFIRMED_ENDS)("once %s", (_label, lifetime, end) => {
      beforeEach(() => {
        end();
      });

      it("tells the page through an API answer that this session expired, before anything else, and leaves its cookies", async () => {
        const jar = await browserOf("session-a", { lifetime });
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
        const jar = await browserOf("session-a", { lifetime });
        const answer = await open("/api/assignment", jar);
        const forwarded = answer.headers.get("x-middleware-request-cookie");

        expect(answer.status).toBe(200);
        expect(forwarded ?? "").not.toContain(jar[SESSION]);
      });

      it("cannot sign out the next sign-in with an answer that comes late", async () => {
        const late = await open(
          "/api/assignment",
          await browserOf("session-a", { lifetime }),
        );

        const next = await browserOf("session-b");
        const jar = browserAfter(next, late);

        expect(jar).toMatchObject(next);
        expect(endToldBy(jar)?.signal).not.toBe(await signalOf("session-b"));
      });

      it("sends a page request to sign-in with the reason and the way back, and clears the cookies after the marker", async () => {
        const answer = await open(
          page,
          await browserOf("session-a", { lifetime }),
        );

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
          await browserOf("session-a", { lifetime }),
        );

        expect(answer.headers.get("location")).toBeNull();
        expect(namesWritten(answer)[0]).toBe(EXPIRED);
        expect(answer.cookies.get(SESSION)?.maxAge).toBe(0);
      });

      it("keeps a sign-out a sign-out, whichever is told last", async () => {
        const jar = await browserOf("session-a", { lifetime });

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
        const jar = await browserOf("session-a", { lifetime });
        const after = browserAfter(jar, await open("/api/assignment", jar));
        vi.setSystemTime(START + 60_000);

        expect(namesWritten(await open("/api/assignment", after))).toEqual([]);
      });

      it("adds no expiry to a session that a sign-out already ended", async () => {
        const answer = await open("/api/assignment", {
          ...(await browserOf("session-a", { lifetime })),
          [SIGNED_OUT]: `signed_out.${await signalOf("session-a")}.${START}`,
        });

        expect(answer.cookies.get(EXPIRED)).toBeUndefined();
        expect(answer.cookies.get(SESSION)?.maxAge).toBe(0);
      });
    });

    it.each(["GET", "OPTIONS", "PUT", "PATCH", "DELETE"])(
      "takes a %s to the sign-out address, which signs nobody out, for any other request",
      async (method) => {
        provider.user = REVOKED;
        const jar = await browserOf("session-a");

        const answer = await open("/api/auth/signout", jar, {
          method,
          headers: { origin: `http://${HOST}` },
        });

        expect(namesWritten(answer)).toEqual([EXPIRED]);
      },
    );

    it.each([
      ["from another origin", { origin: "http://elsewhere.example" }],
      ["that names no origin", {}],
    ])("writes nothing for a sign-out %s", async (_origin, headers) => {
      provider.user = REVOKED;
      const jar = await browserOf("session-a");

      const answer = await open("/api/auth/signout", jar, {
        method: "POST",
        headers,
      });

      expect(answer.status).toBe(403);
      expect(answer.headers.getSetCookie()).toEqual([]);
    });

    it("asks with the token of the session that ended, and only once it has ended", async () => {
      const jar = await browserOf("session-a");
      await open("/api/assignment", jar);
      expect(database.asked).toEqual([]);

      provider.user = REVOKED;
      await open("/api/assignment", jar);

      expect(database.asked).toEqual([`Bearer ${tokenOf(jar)}`]);
    });

    describe.each(WITHOUT_PROOF)("for a login %s", (_who, answer) => {
      beforeEach(() => {
        database.neverStaff = answer;
      });

      it.each(CONFIRMED_ENDS)(
        "says nothing about the end once %s, and clears the cookies, so that the page is wiped",
        async (_label, lifetime, end) => {
          end();

          const jar = await browserOf("session-a", { lifetime });
          const api = await open("/api/assignment", jar);
          const shown = await open(page, jar);
          const location = new URL(shown.headers.get("location") ?? "");

          for (const told of [api, shown]) {
            expect(namesWritten(told)).not.toContain(EXPIRED);
            expect(told.cookies.get(SESSION)?.maxAge).toBe(0);
            expect(told.cookies.get(SIGNAL)?.maxAge).toBe(0);
            expect(endToldBy(browserAfter(jar, told))).toBeNull();
          }

          expect(Object.fromEntries(location.searchParams)).toEqual({
            next: page,
          });
        },
      );
    });

    it.each(REFUSED_REFRESHES)(
      "takes the wipe when the refresh was refused with %s and the token has run out, because nothing proves whose session it was",
      async (code) => {
        provider.refresh = () => providerError(400, code);

        const jar = await browserOf("session-a", { lifetime: RUN_OUT });
        const answer = await open("/api/assignment", jar);

        expect(namesWritten(answer)).not.toContain(EXPIRED);
        expect(answer.cookies.get(SESSION)?.maxAge).toBe(0);
        expect(answer.cookies.get(SIGNAL)?.maxAge).toBe(0);
      },
    );

    it.each(REFUSED_REFRESHES)(
      "keeps a sign-out a sign-out when the refresh was refused with %s and the token has run out",
      async (code) => {
        provider.refresh = () => providerError(400, code);
        database.neverStaff = () => Response.json(false);

        const jar = await browserOf("session-a", { lifetime: RUN_OUT });

        const signOut = await open("/api/auth/signout", jar, {
          method: "POST",
          headers: { origin: `http://${HOST}` },
        });

        const poll = await open("/api/assignment", jar);

        for (const [first, second] of [
          [signOut, poll],
          [poll, signOut],
        ] as const) {
          expect(
            endToldBy(browserAfter(browserAfter(jar, first), second)),
          ).toMatchObject({ reason: "signed_out" });
        }
      },
    );

    it("still tells a staff page that Core's own time limit ended its session", async () => {
      database.staffSession = () =>
        Response.json({ state: "expired", reason: "time_limit" });
      database.neverStaff = () => Response.json(false);

      const answer = await open(
        "/api/assignment",
        await browserOf("session-a"),
      );

      expect(answer.status).toBe(401);
      expect(namesWritten(answer)).toEqual([EXPIRED]);
      expect(database.asked).toEqual([]);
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
          const asked = open(
            path,
            await browserOf("session-a", { lifetime: RUN_OUT }),
          );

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

    const openWithoutAnAnswer = async (
      path: string,
      question: "neverStaff" | "staffSession",
    ) => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout"], now: START });
      const sent = Promise.withResolvers<null>();
      database[question] = () => {
        sent.resolve(null);

        return new Promise(() => {});
      };

      const asked = open(path, await browserOf("session-a"));
      await sent.promise;
      const [signal] = database.signals;
      assert.isDefined(signal);

      await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS - 1);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);

      return await asked;
    };

    it("takes no answer in time for no proof that the login never was staff, so that the page is wiped", async () => {
      provider.user = REVOKED;

      const answer = await openWithoutAnAnswer("/api/assignment", "neverStaff");

      expect(namesWritten(answer)).not.toContain(EXPIRED);
      expect(answer.cookies.get(SESSION)?.maxAge).toBe(0);
    });

    it.each(["/api/assignment", page])(
      "refuses %s, and signs nobody out, when the staff check has no answer in time",
      async (path) => {
        const answer = await openWithoutAnAnswer(path, "staffSession");

        expect(answer.status).toBe(503);
        expect(answer.headers.getSetCookie()).toEqual([]);
        expect(answer.headers.get("x-middleware-next")).toBeNull();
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
