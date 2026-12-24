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

import { POST as signOut } from "../../../packages/api/src/auth/signout";
import { createAuthMiddleware } from "../../../packages/auth/middleware";
import {
  sessionCookiePolicy,
  sessionSignalOfCookies,
} from "../../../packages/database/session-cookie";
import {
  readSessionEnd,
  sessionEndReasonOf,
} from "../../../packages/database/session-end";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const HOST = "localhost:3000";
const SESSION = "sb-local-db-auth-token";
const MARKER = "asym-session-end";
const SIGN_OUT_MARKER = "asym-session-out";
const DAY = 24 * 60 * 60;
const START = Date.parse("2026-12-20T10:00:00Z");

const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

function sessionCookie(sessionId?: string) {
  const exp = Math.floor(Date.now() / 1000) + 3600;

  const token = [
    part({ alg: "HS256", typ: "JWT" }),
    part({ sub: "user", session_id: sessionId, exp }),
    "c2ln",
  ].join(".");

  const session = part({
    access_token: token,
    refresh_token: "refresh",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: exp,
    user: { id: "user" },
  });

  return { name: SESSION, value: `base64-${session}` };
}

function policy() {
  const made = sessionCookiePolicy(
    { protocol: "http:", host: HOST },
    { url: "http://local-db.example", env: {} },
  );

  assert.isNotNull(made);

  return made;
}

async function signalOf(sessionId: string) {
  const signal = await sessionSignalOfCookies(policy(), [
    sessionCookie(sessionId),
  ]);

  assert.isNotNull(signal);

  return signal;
}

const gate = createAuthMiddleware({
  roleClass: "staff",
  tenantAddress: true,
  protectedRoutePrefixes: ["/"],
  authRoutes: ["/login"],
  webStudio: { readCookie: async () => ({ kind: "absent" }) },
});

let staffSession = "expired";
let signOutStatus = 204;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  staffSession = "expired";
  signOutStatus = 204;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const { url } = new Request(input, init);

      if (url.includes("/auth/v1/user")) {
        return Response.json({ id: "user", aud: "authenticated" });
      }

      if (url.includes("/auth/v1/logout")) {
        return new Response(signOutStatus === 204 ? null : "{}", {
          status: signOutStatus,
        });
      }

      if (url.includes("/rest/v1/rpc/check_staff_session")) {
        return Response.json({ state: staffSession });
      }

      throw new Error(`Unexpected request: ${url}`);
    },
  );

  return stubSupabasePublicEnv("http://local-db.example", "fixture");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function open(
  path: string,
  cookies: Record<string, string> = {},
  headers: Record<string, string> = {},
) {
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");

  return gate(
    new NextRequest(`http://${HOST}${path}`, {
      headers: { host: HOST, cookie, ...headers },
    }),
  );
}

async function openWithSession(
  path: string,
  sessionId = "session-a",
  headers: Record<string, string> = {},
) {
  return await open(
    path,
    {
      [SESSION]: sessionCookie(sessionId).value,
      "asym-session": await signalOf(sessionId),
    },
    headers,
  );
}

const passes = (ms: number) => vi.setSystemTime(Date.now() + ms);

const location = (response: Response) => {
  const value = response.headers.get("location");
  assert.isNotNull(value);
  const url = new URL(value);

  return `${url.pathname}${url.search}`;
};

describe("the answer that ends an expired staff session", () => {
  it("names the session it ended in a readable cookie, written before the session cookies are cleared", async () => {
    const response = await openWithSession("/api/admin/domains");

    expect(response.status).toBe(401);
    expect(response.cookies.get(MARKER)).toMatchObject({
      value: `expired.${await signalOf("session-a")}.${START}`,
      path: "/",
      sameSite: "lax",
      maxAge: DAY,
    });
    expect(response.cookies.get(MARKER)?.httpOnly).not.toBe(true);
    expect(response.cookies.get("asym-session")?.maxAge).toBe(0);

    const written = response.headers
      .getSetCookie()
      .map((line) => line.split("=")[0]);

    expect(written.indexOf(MARKER)).toBe(0);
    expect(written).toContain("asym-session");
  });

  it("is the same when the provider cannot end the session", async () => {
    const usual = await openWithSession("/crm");
    signOutStatus = 500;
    const answer = await openWithSession("/crm");

    expect(answer.status).toBe(307);
    expect(location(answer)).toBe(location(usual));
    expect(answer.headers.getSetCookie()).toEqual(usual.headers.getSetCookie());
  });

  it("sends a page to sign-in with the reason and the way back", async () => {
    const response = await openWithSession("/account?tab=security");

    expect(response.status).toBe(307);
    expect(location(response)).toBe(
      "/login?reason=expired&next=%2Faccount%3Ftab%3Dsecurity",
    );
    expect(response.cookies.get(MARKER)?.value).toBe(
      `expired.${await signalOf("session-a")}.${START}`,
    );
  });

  it("keeps the way back that a sign-in address already carries", async () => {
    const response = await openWithSession("/login?next=%2Faccount");

    expect(location(response)).toBe("/login?reason=expired&next=%2Faccount");
  });

  it("writes no marker for a cookie that names no session", async () => {
    const response = await open("/api/admin/domains", {
      [SESSION]: sessionCookie().value,
    });

    expect(response.status).toBe(401);
    expect(response.cookies.get(MARKER)).toBeUndefined();
  });
});

describe("a page opened in Web Studio after the session expired", () => {
  it("is sent to sign-in, with the way back to the page", async () => {
    const response = await openWithSession("/web-studio/pages", "session-a", {
      "sec-fetch-dest": "document",
    });

    expect(response.status).toBe(307);
    expect(location(response)).toBe(
      "/login?reason=expired&next=%2Fweb-studio%2Fpages",
    );
  });

  it.each([
    ["a request that is not a page load", "/web-studio/pages", {}],
    [
      "a fetch from the page",
      "/web-studio/pages",
      { "sec-fetch-dest": "empty" },
    ],
    [
      "the REST API, however it is asked",
      "/web-studio/api/pages",
      { "sec-fetch-dest": "document" },
    ],
  ])("still answers 401 to %s", async (_label, path, headers) => {
    const response = await openWithSession(path, "session-a", headers);

    expect(response.status).toBe(401);
  });
});

describe("a page opened with no session", () => {
  it.each([
    ["expired", MARKER],
    ["signed_out", SIGN_OUT_MARKER],
  ])(
    "is sent to sign-in with the reason %s that the marker holds",
    async (reason, marker) => {
      const response = await open("/account", {
        [marker]: `${reason}.${await signalOf("session-a")}.${START}`,
      });

      expect(location(response)).toBe(
        `/login?next=%2Faccount&reason=${reason}`,
      );
    },
  );

  it.each([
    ["no marker", undefined],
    ["a reason nobody writes", "hacked.signal.1"],
    ["a marker without a session", "expired"],
    ["a marker with an empty session", "expired..1"],
    ["a marker without a time", "expired.signal"],
    ["a marker with a time that is not a number", "expired.signal.now"],
    ["text beside the marker", "expired.signal.1.more<b>"],
  ])("is sent there with no reason for %s", async (_label, marker) => {
    const response = await open(
      "/account",
      marker === undefined ? {} : { [MARKER]: marker },
    );

    expect(location(response)).toBe("/login?next=%2Faccount");
  });

  it("gives no reason when the browser still names another session than the marker does", async () => {
    const response = await open("/account", {
      [MARKER]: `expired.${await signalOf("session-a")}.${START}`,
      "asym-session": await signalOf("session-b"),
    });

    expect(location(response)).toBe("/login?next=%2Faccount");
  });

  it.each([
    [MARKER, "expired"],
    [SIGN_OUT_MARKER, "signed_out"],
  ])(
    "gives the reason %s holds when the session cookies were emptied but not removed",
    async (marker, reason) => {
      const response = await open("/account", {
        [marker]: `${reason}.${await signalOf("session-a")}.${START}`,
        [SESSION]: "",
        "asym-session": "",
      });

      expect(location(response)).toBe(
        `/login?next=%2Faccount&reason=${reason}`,
      );
    },
  );
});

const press = async (cookie: string) =>
  await signOut(
    new Request("http://localhost/api/auth/signout", {
      method: "POST",
      headers: { host: "localhost", cookie, origin: "http://localhost" },
    }),
  );

const signedIn = async (sessionId = "session-a") =>
  `${SESSION}=${sessionCookie(sessionId).value}; asym-session=${await signalOf(sessionId)}`;

function browserAfter(...answers: Response[]) {
  const jar: Record<string, string> = {};

  for (const line of answers.flatMap(({ headers }) => headers.getSetCookie())) {
    const [, name = "", value = ""] = /^([^=]+)=([^;]*)/.exec(line) ?? [];

    if (/max-age=0(?:;|$)/i.test(line)) {
      Reflect.deleteProperty(jar, name);
    } else {
      jar[name] = value;
    }
  }

  return jar;
}

const endToldBy = (jar: Record<string, string>) =>
  readSessionEnd(
    policy(),
    Object.entries(jar).map(([name, value]) => ({ name, value })),
  );

describe("signing out", () => {
  it("says so for that session, before its cookies are cleared", async () => {
    const response = await press(await signedIn());

    expect(response.status).toBe(200);
    const [first] = response.headers.getSetCookie();
    expect(first).toContain(
      `${SIGN_OUT_MARKER}=signed_out.${await signalOf("session-a")}.${START}; `,
    );
    expect(first).toContain(`Max-Age=${DAY}`);
    expect(first).not.toMatch(/httponly/i);
  });

  it.each([
    ["after", false],
    ["before", true],
  ])(
    "stays a sign-out when a request under way is told %s it that the session expired",
    async (_label, expiryFirst) => {
      const signedOut = await press(await signedIn());
      passes(1);
      const late = await openWithSession("/api/admin/domains");

      const jar = browserAfter(
        ...(expiryFirst ? [late, signedOut] : [signedOut, late]),
      );

      expect(endToldBy(jar)).toMatchObject({
        reason: "signed_out",
        signal: await signalOf("session-a"),
      });
      expect(location(await open("/account", jar))).toBe(
        "/login?next=%2Faccount&reason=signed_out",
      );
    },
  );

  it("does not hide that a later session expired", async () => {
    const signedOut = await press(await signedIn("session-a"));
    passes(DAY);

    const jar = browserAfter(
      signedOut,
      await openWithSession("/api/admin/domains", "session-b"),
    );

    expect(endToldBy(jar)).toMatchObject({
      reason: "expired",
      signal: await signalOf("session-b"),
    });
  });

  it.each([
    ["when it is told in order", false],
    ["when the expiry is told last", true],
  ])(
    "takes the place of an earlier session's expiry %s",
    async (_label, expiryLast) => {
      const expired = await openWithSession("/api/admin/domains", "session-a");
      passes(1);
      const signedOut = await press(await signedIn("session-b"));

      const jar = browserAfter(
        ...(expiryLast ? [signedOut, expired] : [expired, signedOut]),
      );

      expect(endToldBy(jar)).toMatchObject({
        reason: "signed_out",
        signal: await signalOf("session-b"),
      });
      expect(location(await open("/account", jar))).toBe(
        "/login?next=%2Faccount&reason=signed_out",
      );
    },
  );

  it("writes nothing when nobody is signed in", async () => {
    const response = await press("theme=dark");

    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().join("\n")).not.toMatch(
      /asym-session-(?:end|out)/,
    );
  });

  it("writes nothing when the sign-out failed", async () => {
    signOutStatus = 500;
    const response = await press(await signedIn());

    expect(response.status).toBe(500);
    expect(response.headers.getSetCookie().join("\n")).not.toMatch(
      /asym-session-(?:end|out)/,
    );
  });
});

describe("reading the marker", () => {
  it("takes the host's own cookie name, which a secure host prefixes", () => {
    const secure = { ...policy(), signalName: "__Host-asym-session" };

    const cookies = [
      { name: MARKER, value: "expired.other.2" },
      { name: `__Host-${SIGN_OUT_MARKER}`, value: "signed_out.signal.1" },
    ];

    expect(readSessionEnd(secure, cookies)).toEqual({
      reason: "signed_out",
      signal: "signal",
      at: 1,
    });
    expect(readSessionEnd(policy(), cookies)).toEqual({
      reason: "expired",
      signal: "other",
      at: 2,
    });
  });

  it("accepts the two reasons and nothing else", () => {
    expect(sessionEndReasonOf("expired")).toBe("expired");
    expect(sessionEndReasonOf("signed_out")).toBe("signed_out");
    expect(sessionEndReasonOf(["signed_out", "expired"])).toBe("signed_out");

    for (const other of [undefined, "", "Expired", "revoked", ["x"]]) {
      expect(sessionEndReasonOf(other)).toBeNull();
    }
  });
});
