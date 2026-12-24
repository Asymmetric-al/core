import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { GET, HEAD, POST } from "../../../packages/api/src/auth/doorway";
import {
  newLandingId,
  newLinkSecrets,
} from "../../../packages/api/src/auth/link-seal";
import { POST as signOut } from "../../../packages/api/src/auth/signout";

const REF = "example";
const SESSION = `__Host-sb-${REF}-auth-token`;
const PRE_RELEASE = `sb-${REF}-auth-token`;
const HOST = "app.asymmetric.al";
const ORIGIN = `https://${HOST}`;
const CSRF = "c".repeat(43);

const SURFACES = [
  ["staff", "/admin"],
  ["missionary", "/missionary"],
  ["donor", ""],
] as const;

const base64url = (text: string) => Buffer.from(text).toString("base64url");

function session(tag: string) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = { id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d" };

  const token = [
    base64url(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    base64url(
      JSON.stringify({ sub: user.id, session_id: `session-${tag}`, exp }),
    ),
    base64url(`signature-${tag}`),
  ].join(".");

  const stored = JSON.stringify({
    access_token: token,
    refresh_token: `refresh-${tag}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: exp,
    user,
  });

  return { value: `base64-${base64url(stored)}`, token };
}

const provider = vi.fn<typeof fetch>();

const ended = () =>
  provider.mock.calls.map(([input, init]) => {
    const { method, url, headers } = new Request(input, init);

    return `${method} ${url} ${headers.get("authorization")}`;
  });

const logoutOf = (token: string) =>
  `POST https://${REF}.supabase.co/auth/v1/logout?scope=local Bearer ${token}`;

const clearedNames = (response: Response) =>
  response.headers
    .getSetCookie()
    .filter((line) => /max-age=0/i.test(line))
    .map((line) => line.slice(0, line.indexOf("=")));

const route = (selector: string) => ({ params: Promise.resolve({ selector }) });

function post(
  options: {
    selector?: string;
    fields?: Record<string, string>;
    headers?: Record<string, string>;
    cookies?: Record<string, string>;
    role?: string;
    base?: string;
  } = {},
) {
  const selector = options.selector ?? newLinkSecrets().selector;

  return POST(
    new Request(`${ORIGIN}${options.base ?? "/admin"}/auth/link/${selector}`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: ORIGIN,
        "x-asym-role-class": options.role ?? "staff",
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded",
        cookie: Object.entries({
          asym_doorway_csrf: CSRF,
          ...options.cookies,
        })
          .map(([name, value]) => `${name}=${value}`)
          .join("; "),
        ...options.headers,
      },
      body: new URLSearchParams({
        csrf: CSRF,
        step: "switch",
        ...options.fields,
      }).toString(),
    }),
    route(selector),
  );
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", `https://${REF}.supabase.co`);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("E2E_AUTH_BYPASS", "false");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  provider
    .mockReset()
    .mockImplementation(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", provider);
  vi.spyOn(console, "error").mockReturnValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("AL-2671 R49b (FR-110): Sign out and continue, on the doorway", () => {
  it.each(SURFACES)(
    "on the %s surface ends this browser's session, clears its cookies, tells the other tabs and goes to that surface's sign-in page, reading no link",
    async (role, base) => {
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      const mine = session("mine");

      const response = await post({
        role,
        base,
        cookies: { [SESSION]: mine.value },
      });

      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(
        `${base}/login?reason=signed_out`,
      );
      expect(response.headers.get("cache-control")).toBe(
        "private, no-store, no-transform, max-age=0",
      );
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(ended()).toEqual([logoutOf(mine.token)]);
      expect(clearedNames(response)).toContain(SESSION);
      expect(response.headers.getSetCookie()).toContainEqual(
        expect.stringMatching(/^asym_clipboard_reset=1;/),
      );
    },
  );

  it("sets exactly the cookies the ordinary sign-out sets, a session from before this release included", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const mine = session("mine");
    const old = session("old");
    const cookies = { [SESSION]: mine.value, [PRE_RELEASE]: old.value };
    const switched = await post({ cookies });
    const revoked = ended().sort();
    expect(revoked).toEqual([logoutOf(mine.token), logoutOf(old.token)].sort());
    provider.mockClear();

    const ordinary = await signOut(
      new Request(`${ORIGIN}/admin/api/auth/signout`, {
        method: "POST",
        headers: {
          host: HOST,
          origin: ORIGIN,
          cookie: Object.entries(cookies)
            .map(([name, value]) => `${name}=${value}`)
            .join("; "),
        },
      }),
    );

    expect(ordinary.status).toBe(200);
    expect(ended().sort()).toEqual(revoked);
    expect(switched.status).toBe(303);
    expect(switched.headers.getSetCookie()).toEqual(
      ordinary.headers.getSetCookie(),
    );
    expect(clearedNames(switched)).toEqual(
      expect.arrayContaining([SESSION, PRE_RELEASE]),
    );
  });

  it("keeps a link this browser already holds, so the invited person can go on with it", async () => {
    const response = await post({
      cookies: {
        [SESSION]: session("mine").value,
        asym_landing: newLandingId(),
      },
    });

    expect(response.status).toBe(303);
    expect(response.headers.getSetCookie().join("\n")).not.toContain(
      "asym_landing",
    );
  });

  it("goes to the sign-in page when nobody is signed in, so pressing twice is harmless", async () => {
    const response = await post();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "/admin/login?reason=signed_out",
    );
    expect(provider).not.toHaveBeenCalled();
  });

  it("puts the link's selector and verifier in no address, header, cookie or log", async () => {
    const { selector, verifier } = newLinkSecrets();
    const landing = newLandingId();

    for (const status of [204, 503]) {
      provider.mockImplementation(async () => new Response(null, { status }));

      const response = await post({
        selector,
        fields: { verifier },
        cookies: { [SESSION]: session("mine").value, asym_landing: landing },
      });

      const told = [
        ...response.headers,
        ...vi.mocked(console.error).mock.calls,
      ].flat();

      for (const secret of [selector, verifier, landing]) {
        expect(told.join("\n")).not.toContain(secret);
      }

      await expect(response.text()).resolves.not.toContain(verifier);
    }
  });

  it.each([
    ["without the CSRF value", { fields: { csrf: "" } }],
    ["with another CSRF value", { fields: { csrf: "d".repeat(43) } }],
    ["from another origin", { headers: { origin: "https://b.example.test" } }],
    ["from another site", { headers: { "sec-fetch-site": "cross-site" } }],
    ["from a sibling site", { headers: { "sec-fetch-site": "same-site" } }],
    [
      "with Origin: null and no Fetch Metadata",
      { headers: { origin: "null", "sec-fetch-site": "" } },
    ],
  ])("refuses it %s, and signs nobody out", async (_how, forged) => {
    const response = await post({
      ...forged,
      cookies: { [SESSION]: session("mine").value },
    });

    expect(response.status).toBe(403);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(provider).not.toHaveBeenCalled();
  });

  it("accepts the press a browser sends from the doorway's own page, with Origin: null", async () => {
    const response = await post({
      headers: { origin: "null" },
      cookies: { [SESSION]: session("mine").value },
    });

    expect(response.status).toBe(303);
    expect(provider).toHaveBeenCalledOnce();
  });

  it("signs nobody out when the address is only opened, by GET or HEAD, whatever its query says", async () => {
    const { selector } = newLinkSecrets();

    for (const [method, open] of [
      ["GET", GET],
      ["HEAD", HEAD],
    ] as const) {
      const response = await open(
        new Request(
          `${ORIGIN}/admin/auth/link/${selector}?step=switch&csrf=${CSRF}`,
          {
            method,
            headers: {
              host: HOST,
              "x-asym-role-class": "staff",
              "sec-fetch-site": "same-origin",
              cookie: `asym_doorway_csrf=${CSRF}; ${SESSION}=${session("mine").value}`,
            },
          },
        ),
        route(selector),
      );

      expect(response.status, method).toBe(200);
      expect(response.headers.get("location"), method).toBeNull();
      expect(response.headers.getSetCookie().join("\n"), method).not.toContain(
        SESSION,
      );
    }

    expect(provider).not.toHaveBeenCalled();
  });

  it.each([
    [
      "the provider fails",
      () =>
        provider.mockImplementation(async () =>
          Response.json({ msg: "unavailable" }, { status: 503 }),
        ),
    ],
    [
      "the provider cannot be reached",
      () => provider.mockRejectedValue(new TypeError("fetch failed")),
    ],
    [
      "sign-in is not configured",
      () => vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ""),
    ],
  ] as const)(
    "answers 503 with the button again, and never the sign-in page, when %s",
    async (_what, fail) => {
      const mine = session("mine");
      const { selector } = newLinkSecrets();
      fail();
      const cookies = { [SESSION]: mine.value };
      const response = await post({ selector, cookies });
      expect(response.status).toBe(503);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.getSetCookie()).toEqual([]);
      const html = await response.text();
      expect(html).toContain("<h1>We couldn’t sign you out</h1>");
      expect(html).toContain(
        `<form method="post" action="/admin/auth/link/${selector}">`,
      );
      expect(html).toContain(`name="csrf" value="${CSRF}"`);
      expect(html).toContain('name="step" value="switch"');
      expect(html).not.toContain("/login");
      expect(vi.mocked(console.error).mock.calls).toEqual([
        ["[auth] doorway_sign_out_failed"],
      ]);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", `https://${REF}.supabase.co`);
      provider
        .mockReset()
        .mockImplementation(async () => new Response(null, { status: 204 }));
      const again = await post({ selector, cookies });
      expect(again.status).toBe(303);
      expect(ended()).toEqual([logoutOf(mine.token)]);
    },
  );

  it("is not served on an organization's name", async () => {
    const response = await post({
      headers: { host: "www.hope-mission.org" },
      cookies: { [SESSION]: session("mine").value },
    });

    expect(response.status).toBe(404);
    expect(provider).not.toHaveBeenCalled();
    const line = response.headers.getSetCookie()[0];
    assert.isUndefined(line);
  });
});
