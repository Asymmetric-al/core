import { createAuthRequests } from "../../auth/next-auth-request";
import { NextRequest } from "next/server";
import { z } from "zod";
import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { AssignmentRow } from "@asym/auth/principal";

vi.hoisted(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
  vi.stubEnv("E2E_AUTH_BYPASS", "false");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "fixture-anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-limits");
  vi.stubEnv("DEMO_ADMIN_EMAIL", "admin@example.test");
  vi.stubEnv("DEMO_PASSWORD", "fixture");
});

const requests = createAuthRequests();
const unexpected: string[] = [];
const tenant = "00000000-0000-0000-0000-000000000001";

const spentLink = z.object({ auth_code: z.literal("spent") });

let assignments: AssignmentRow[] = [];

const session = {
  access_token: "fixture-access",
  refresh_token: "fixture-refresh",
  expires_in: 3600,
  token_type: "bearer",
  user: { id: "fixture-user" },
};

async function provider(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const key = request.headers.get("apikey");
  const endpoint = `${request.method} ${url.pathname}${url.search}`;

  if (url.origin === "https://example.supabase.co") {
    if (key === "fixture-limits") {
      if (endpoint === "POST /rest/v1/rpc/reserve_sign_in_attempt") {
        return Response.json("fixture-window");
      }

      if (endpoint === "POST /rest/v1/rpc/settle_sign_in_attempt") {
        return Response.json(null);
      }
    }

    if (key === "fixture-anon") {
      if (
        endpoint === "POST /auth/v1/token?grant_type=pkce" &&
        spentLink.safeParse(await request.clone().json()).success
      ) {
        return Response.json(
          {
            code: 403,
            error_code: "flow_state_expired",
            msg: "Link is used or expired",
          },
          { status: 403 },
        );
      }

      if (
        endpoint === "POST /auth/v1/token?grant_type=pkce" ||
        endpoint === "POST /auth/v1/token?grant_type=password"
      ) {
        return Response.json(session);
      }

      if (request.headers.get("authorization") === "Bearer fixture-access") {
        if (endpoint === "GET /auth/v1/user") {
          return Response.json(session.user);
        }

        if (endpoint === "POST /rest/v1/rpc/current_user_assignments") {
          return Response.json(assignments);
        }

        if (endpoint === "POST /rest/v1/rpc/accept_membership_invitation") {
          return Response.json({
            invitation_id: "invitation",
            tenant_id: tenant,
            membership_id: "assignment",
            user_id: session.user.id,
            role: "staff",
            staff_role: "development",
            is_tenant_admin: false,
            revived: false,
            accepted_at: "2026-12-01T00:00:00Z",
          });
        }
      }
    }
  }

  unexpected.push(endpoint);
  throw new Error("Unexpected clipboard provider request");
}

function cookieValue(value: unknown) {
  return `base64-${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
}

const verifierCookie = `__Host-sb-example-auth-token-code-verifier=${cookieValue("fixture-verifier")}`;
const sessionCookie = `__Host-sb-example-auth-token=${cookieValue({ ...session, expires_at: 4_102_444_800 })}`;

function callbackRequest(url: string, extra: Record<string, string> = {}) {
  return new NextRequest(url, {
    headers: {
      host: "app.asymmetric.al",
      cookie: verifierCookie,
      ...extra,
    },
  });
}

const liveSession = { cookie: `${sessionCookie}; ${verifierCookie}` };

const callbacks = {
  signIn: async () =>
    (await import("../../../../apps/admin/app/auth/callback/route")).GET,
  recovery: async () =>
    (
      await import("../../../../apps/admin/app/(auth)/forgot-password/callback/route")
    ).GET,
};

function submit(url: string, body?: Record<string, string>) {
  const headers = new Headers({
    host: "app.asymmetric.al",
    origin: "https://app.asymmetric.al",
    "x-forwarded-for": "198.51.100.7",
    "content-type": "application/json",
  });

  if (url.endsWith("/accept")) {
    headers.set("authorization", "Bearer fixture-access");
  }

  return new NextRequest(url, {
    method: "POST",
    headers,
    body: body && JSON.stringify(body),
  });
}

const MARK = "asym_clipboard_reset";

function markOf(response: Response) {
  return response.headers
    .getSetCookie()
    .filter((cookie) => cookie.startsWith(`${MARK}=`));
}

beforeEach(() => {
  assignments = [];
  vi.stubGlobal("fetch", provider);
});

afterEach(async () => {
  try {
    await requests.settle();
    assert.deepEqual(unexpected.splice(0), []);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("each way into or out of a session marks the browser, with no identifier, so the next page empties Payload's copy-and-paste store (WP6 rest, pull request 2, fix round F1)", () => {
  it.each([
    [
      "the sign-in callback",
      async () =>
        (await import("../../../../apps/admin/app/auth/callback/route")).GET,
      () =>
        callbackRequest(
          "https://app.asymmetric.al/auth/callback?code=c&next=/00000000-0000-0000-0000-000000000001",
        ),
      `/${tenant}`,
    ],
    [
      "the password-reset callback",
      async () =>
        (
          await import("../../../../apps/admin/app/(auth)/forgot-password/callback/route")
        ).GET,
      () =>
        callbackRequest(
          "https://app.asymmetric.al/forgot-password/callback?code=c",
        ),
      "/forgot-password/reset",
    ],
    [
      "the demo account's sign-in",
      async () =>
        (await import("../../../../apps/admin/app/api/auth/demo-account/route"))
          .POST,
      () =>
        submit("https://app.asymmetric.al/api/auth/demo-account", {
          role: "admin",
        }),
      null,
    ],
    [
      "the sign-out, from whichever screen it is made",
      async () =>
        (await import("../../../../apps/admin/app/api/auth/signout/route"))
          .POST,
      () => submit("https://app.asymmetric.al/api/auth/signout"),
      null,
    ],
    [
      "an invitation's acceptance, which can bring a person into another organization (round 2, G3)",
      async () =>
        (
          await import("../../../../apps/admin/app/api/invitations/accept/route")
        ).POST,
      () =>
        submit("https://app.asymmetric.al/api/invitations/accept", {
          selector: "invite",
          verifier: "proof",
        }),
      null,
    ],
  ])(
    "%s answers as the shared handler does and sets the mark",
    async (_label, load, makeRequest, location) => {
      const handle = await load();
      const request = makeRequest();
      const signOut = request.nextUrl.pathname === "/api/auth/signout";

      const shareable = await requests.inRequest(request, async () => {
        const headers = vi.spyOn(request.headers, "get");

        const read =
          request.method === "GET" || signOut
            ? vi.spyOn(request, "url", "get")
            : vi.spyOn(request, "text");

        const response = await handle(request);
        expect(read.mock.contexts).toEqual(
          signOut ? [request, request] : [request],
        );
        expect(read.mock.contexts[0]).toBe(request);
        expect(headers).toHaveBeenCalledWith(
          request.method === "GET" || signOut ? "host" : "content-type",
        );

        return response;
      });

      expect(shareable.status).toBe(location ? 307 : 200);
      expect(shareable.headers.get("location")).toBe(location);
      const marks = markOf(shareable);
      expect(marks).toHaveLength(1);
      expect(marks[0]).toMatch(
        /^asym_clipboard_reset=1; Path=\/; SameSite=lax$/i,
      );
      expect(marks[0]).not.toMatch(/HttpOnly/i);
    },
  );

  it("marks a sign-in through Core only when it signs someone in, so a refusal answers exactly as the other apps' do (N4 fix round, Y9)", async () => {
    const { POST } =
      await import("../../../../apps/admin/app/api/auth/sign-in/route");

    const url = "https://app.asymmetric.al/api/auth/sign-in";

    const signedIn = await requests.inRequest(
      submit(url, { email: "admin@example.test", password: "fixture" }),
      POST,
    );

    expect(signedIn.status).toBe(200);
    expect(markOf(signedIn)).toHaveLength(1);

    const refused = await requests.inRequest(
      submit(url, { email: "invalid", password: "fixture" }),
      POST,
    );

    expect(refused.status).toBe(401);
    expect(refused.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    await expect(refused.json()).resolves.toMatchObject({
      ok: false,
      code: "SIGN_IN_REFUSED",
    });
    expect(markOf(refused)).toEqual([]);
  });

  it.each([
    [
      "an invitation's acceptance with a malformed invitation",
      async () =>
        (
          await import("../../../../apps/admin/app/api/invitations/accept/route")
        ).POST,
      () =>
        submit("https://app.asymmetric.al/api/invitations/accept", {
          selector: "invite",
        }),
    ],
    [
      "the demo account's sign-in for a role it does not know",
      async () =>
        (await import("../../../../apps/admin/app/api/auth/demo-account/route"))
          .POST,
      () =>
        submit("https://app.asymmetric.al/api/auth/demo-account", {
          role: "nobody",
        }),
    ],
  ])(
    "leaves the mark off a refusal of %s: it changes no session, so a copied block survives it (ISM-09)",
    async (_label, load, makeRequest) => {
      const handle = await load();
      const request = makeRequest();
      const refused = await requests.inRequest(request, () => handle(request));

      expect(refused.status).toBe(400);
      expect(markOf(refused)).toEqual([]);
    },
  );

  const refusedLinks = [
    [
      "sign-in",
      callbacks.signIn,
      "https://app.asymmetric.al/auth/callback?code=spent",
      "/login?error=Could%20not%20authenticate",
    ],
    [
      "password-reset",
      callbacks.recovery,
      "https://app.asymmetric.al/forgot-password/callback?code=spent",
      "/forgot-password/reset",
    ],
  ] as const;

  it.each(refusedLinks)(
    "leaves the mark off a refused %s link while someone is signed in: they stay signed in, so a copied block survives it (ISM-09)",
    async (_label, load, url, location) => {
      const handle = await load();
      const request = callbackRequest(url, liveSession);
      const refused = await requests.inRequest(request, () => handle(request));

      expect(refused.status).toBe(307);
      expect(refused.headers.get("location")).toBe(location);
      expect(markOf(refused)).toEqual([]);
    },
  );

  it.each(refusedLinks)(
    "marks a refused %s link when nobody is signed in: the link's one-time verifier is not a session (ISM-09)",
    async (_label, load, url, location) => {
      const handle = await load();
      const request = callbackRequest(url);
      const refused = await requests.inRequest(request, () => handle(request));

      expect(refused.status).toBe(307);
      expect(refused.headers.get("location")).toBe(location);
      expect(markOf(refused)).toHaveLength(1);
    },
  );

  it.each([
    [
      "a sign-in link that names where to go",
      callbacks.signIn,
      "https://app.asymmetric.al/auth/callback?code=c&next=/people",
      [],
      "/people",
    ],
    [
      "a sign-in link that names where to go, for staff",
      callbacks.signIn,
      "https://app.asymmetric.al/auth/callback?code=c&next=/people",
      ["staff"],
      "/people",
    ],
    [
      "a sign-in link that goes to the staff home",
      callbacks.signIn,
      "https://app.asymmetric.al/auth/callback?code=c",
      ["staff"],
      "/",
    ],
    [
      "a sign-in link of a person who belongs to another app",
      callbacks.signIn,
      "https://app.asymmetric.al/auth/callback?code=c",
      ["donor"],
      "/no-access",
    ],
    [
      "a sign-in link of a person with no membership",
      callbacks.signIn,
      "https://app.asymmetric.al/auth/callback?code=c",
      [],
      "/no-access",
    ],
    [
      "a password-reset link",
      callbacks.recovery,
      "https://app.asymmetric.al/forgot-password/callback?code=c",
      [],
      "/forgot-password/reset",
    ],
  ])(
    "marks %s when it replaces the session of someone signed in (ISM-09)",
    async (_label, load, url, roles, location) => {
      assignments = roles.map((role) => ({
        id: `${role}-assignment`,
        user_id: session.user.id,
        tenant_id: tenant,
        role,
        staff_role: null,
        is_tenant_admin: false,
        updated_at: "2026-12-01T00:00:00Z",
      }));

      const handle = await load();

      const request = callbackRequest(url, {
        ...liveSession,
        "x-asym-role-class": "staff",
      });

      const answer = await requests.inRequest(request, () => handle(request));

      expect(answer.status).toBe(307);
      expect(answer.headers.get("location")).toBe(location);
      expect(markOf(answer)).toHaveLength(1);
    },
  );

  it("keeps the shared callbacks' redirects", async () => {
    const callback =
      await import("../../../../apps/admin/app/auth/callback/route");

    const answer = await requests.inRequest(
      callbackRequest(
        "https://app.asymmetric.al/auth/callback?code=c&next=/00000000-0000-0000-0000-000000000001",
      ),
      callback.GET,
    );

    expect(answer.status).toBe(307);
    expect(answer.headers.get("location")).toBe(
      "/00000000-0000-0000-0000-000000000001",
    );
  });

  it("leaves the demo account's availability check unmarked: it signs nobody in", async () => {
    const demo =
      await import("../../../../apps/admin/app/api/auth/demo-account/route");

    const { GET } = await import("@asym/api/auth/demo-account");
    expect(demo.GET).toBe(GET);

    const availability = await demo.GET(
      new NextRequest("https://app.asymmetric.al/api/auth/demo-account"),
    );

    expect(availability.status).toBe(200);
    expect(markOf(availability)).toEqual([]);
  });
});
