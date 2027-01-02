import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { CORE_SUFFIXES } from "../../../../packages/auth/core-names";
import { REFUSAL_PROBES } from "../../../../packages/api/src/domains/website-refusals";
import {
  accessTokenOfCookies,
  sessionCookiePolicy,
} from "../../../../packages/database/session-cookie";
import {
  CORE_NAME_SUFFIXES,
  SITE_REFUSALS,
} from "../../../../scripts/release/domain-release-check.mjs";
import {
  checkDomains,
  closeServers,
  coreStub,
  EMAIL,
  html,
  json,
  PASSWORD,
  refusal,
  serve,
  SESSION_VALUE,
  siteStub,
} from "./support/domain-check-servers";
import {
  BYPASS_ENV,
  PROJECT_REF,
  RELEASE_SHA,
  runCli,
  urlOf,
} from "./support/vercel-release-fixtures";

import type { Overrides } from "./support/domain-check-servers";

const CREDENTIALS = { email: EMAIL, password: PASSWORD };

const SESSION_SETTING_ROUTES = [
  "GET /forgot-password/callback",
  "GET /auth/link/release-check",
  "GET /auth/hand-off",
  "POST /api/auth/sign-in-code",
  "POST /api/auth/sign-in-link",
  "POST /api/auth/registration",
  "POST /api/auth/signout",
];

const COOKIE = { "set-cookie": "sb-refreshed-auth-token=leaked-value; Path=/" };

afterEach(closeServers);

interface Setup {
  site?: Overrides;
  admin?: Overrides;
  donor?: Overrides;
  missionary?: Overrides;
}

async function servers({ site, admin, donor, missionary }: Setup = {}) {
  const [adminApp, donorApp, missionaryApp, siteApp] = await Promise.all([
    serve(coreStub("admin", admin)),
    serve(coreStub("donor", donor)),
    serve(coreStub("missionary", missionary)),
    serve(siteStub(site)),
  ]);

  return {
    donor: donorApp,
    site: siteApp,
    options: {
      siteUrl: siteApp.url,
      coreUrls: {
        admin: adminApp.url,
        donor: donorApp.url,
        missionary: missionaryApp.url,
      },
      allowLoopback: true,
    },
  };
}

async function failuresOf(
  setup: Setup,
  extra: { sha?: string; timeoutMs?: number } = {},
) {
  const { options } = await servers(setup);

  const verdict = await checkDomains({
    ...options,
    credentials: CREDENTIALS,
    ...extra,
  });

  const printed = JSON.stringify(verdict);

  for (const secret of [PASSWORD, EMAIL, SESSION_VALUE, "leaked-value"]) {
    expect(printed).not.toContain(secret);
  }

  expect(verdict.passed).toBe(false);

  return verdict.failures;
}

describe("AL-2676 domain release check: what passes", () => {
  it("passes on three healthy projects, a real sign-in and sign-out on Core's name, and a website that serves and refuses", async () => {
    const { donor, site, options } = await servers();

    const verdict = await checkDomains({
      ...options,
      credentials: CREDENTIALS,
      requireSignIn: true,
      sha: RELEASE_SHA,
    });

    expect(verdict).toMatchObject({
      passed: true,
      failures: [],
      signIn: { proof: "signed-in" },
      health: [{ app: "admin" }, { app: "donor" }, { app: "missionary" }],
    });
    expect(
      donor.asked
        .map(({ method, path }) => `${method} ${path}`)
        .filter((line) => !line.includes("health")),
    ).toEqual([
      "GET /login",
      "POST /api/auth/sign-in",
      "GET /api/auth/session",
      "POST /api/auth/signout",
    ]);

    const cookies = site.asked
      .filter(({ path }) => path === "/")
      .map(({ headers }) => headers.cookie);

    expect(cookies).toHaveLength(2);
    expect(cookies).toContain(undefined);
    expect(
      cookies.some((cookie) => cookie?.includes("sb-access-token=probe")),
    ).toBe(true);

    const withCookies = site.asked.filter(({ headers }) => headers.cookie);

    expect(withCookies).toHaveLength(SITE_REFUSALS.length + 1);
    expect(
      withCookies.every(({ headers }) =>
        headers.cookie?.split("; ").includes("__Host-asym-session=probe"),
      ),
    ).toBe(true);
    expect(JSON.stringify(site.asked)).not.toContain(SESSION_VALUE);
    expect(JSON.stringify(site.asked)).not.toContain(PASSWORD);
  });

  it("says login-screen, not signed-in, when no credentials are given", async () => {
    const { donor, options } = await servers();
    const verdict = await checkDomains(options);

    expect(verdict.passed).toBe(true);
    expect(verdict.signIn.proof).toBe("login-screen");
    expect(donor.asked.every(({ method }) => method === "GET")).toBe(true);
  });

  it("asks every refusal the activation proof asks, and the sign-in, refresh and dashboard addresses beside them", () => {
    const asked = SITE_REFUSALS.map(({ method, path }) => `${method} ${path}`);

    expect(asked).toEqual(
      expect.arrayContaining([
        ...REFUSAL_PROBES.map(({ method, path }) => `${method} ${path}`),
        "GET /register",
        "GET /forgot-password",
        "GET /api/auth/session",
        "GET /admin",
        "GET /missionary",
        "GET /web-studio",
        ...SESSION_SETTING_ROUTES,
      ]),
    );
    expect(new Set(asked).size).toBe(asked.length);
    expect(asked.some((line) => line.includes("/checkout"))).toBe(false);
    expect(CORE_NAME_SUFFIXES).toEqual(CORE_SUFFIXES);
  });
});

describe("AL-2676 domain release check: Core's own names", () => {
  it.each(["admin", "donor", "missionary"] as const)(
    "fails when %s's health or migration health is not ok",
    async (app) => {
      await expect(
        failuresOf({
          [app]: {
            "GET /api/health": json(503, { status: "degraded" }),
            "GET /api/health/migrations": json(503, { status: "behind" }),
          },
        }),
      ).resolves.toEqual([
        `${app}: /api/health answered HTTP 503`,
        `${app}: /api/health/migrations answered HTTP 503`,
      ]);
    },
  );

  it("fails when a name answers for another app, or serves another commit", async () => {
    await expect(
      failuresOf({
        admin: {
          "GET /api/health": json(200, {
            status: "ok",
            observability: { surface: "donor" },
          }),
        },
      }),
    ).resolves.toEqual([
      "admin: /api/health is not admin's own healthy answer",
    ]);

    await expect(failuresOf({}, { sha: "b".repeat(40) })).resolves.toEqual(
      ["admin", "donor", "missionary"].map(
        (app) => `${app}: /api/health reports another commit`,
      ),
    );
  });

  it.each([404, 401, 500])(
    "fails when Core's login screen answers %i, and sends no credentials",
    async (status) => {
      const { donor, options } = await servers({
        donor: { "GET /login": refusal({}, status) },
      });

      const verdict = await checkDomains({
        ...options,
        credentials: CREDENTIALS,
      });

      expect(verdict.failures).toEqual([
        `sign-in: /login answered HTTP ${status}`,
      ]);
      expect(verdict.signIn.proof).toBe("none");
      expect(JSON.stringify(donor.asked)).not.toContain(PASSWORD);
    },
  );

  it.each([404, 401, 500])("fails when sign-in answers %i", async (status) => {
    await expect(
      failuresOf({
        donor: {
          "POST /api/auth/sign-in": json(status, { echoed: PASSWORD }),
        },
      }),
    ).resolves.toEqual([`sign-in: /api/auth/sign-in answered HTTP ${status}`]);
  });

  it("fails when sign-in sets no session, and when the session names nobody, still signing out", async () => {
    await expect(
      failuresOf({
        donor: { "POST /api/auth/sign-in": json(200, { ok: true }) },
      }),
    ).resolves.toEqual(["sign-in: /api/auth/sign-in set no session cookie"]);

    const { donor, options } = await servers({
      donor: { "GET /api/auth/session": json(200, { user: null }) },
    });

    const verdict = await checkDomains({
      ...options,
      credentials: CREDENTIALS,
    });

    expect(verdict.failures).toEqual([
      "sign-in: /api/auth/session did not recognize the signed-in person",
    ]);
    expect(donor.asked.at(-1)?.path).toBe("/api/auth/signout");
  });

  it("says the test session may still be open when the sign-in answer was lost, and not when sign-in was never asked", async () => {
    await expect(
      failuresOf(
        { donor: { "POST /api/auth/sign-in": "hang" } },
        { timeoutMs: 300 },
      ),
    ).resolves.toEqual([
      "sign-in: /api/auth/sign-in gave no answer; the test session may still be open on the server, so check the test account and end its sessions",
    ]);

    const { donor, options } = await servers();
    const startedAt = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(startedAt);

    const verdict = await checkDomains({
      ...options,
      credentials: CREDENTIALS,
      request: async (input: URL | RequestInfo, init?: RequestInit) => {
        const response = await fetch(input, init);

        if (urlOf(input) === `${options.coreUrls.donor}/login`) {
          now.mockReturnValue(startedAt + 60 * 60_000);
        }

        return response;
      },
    }).finally(() => {
      now.mockRestore();
    });

    expect(verdict.signIn.failures).toEqual([
      "sign-in: /api/auth/sign-in was not asked: the time budget was spent",
    ]);
    expect(JSON.stringify(donor.asked)).not.toContain(PASSWORD);
  });

  it("fails when the session it opened could not be ended", async () => {
    await expect(
      failuresOf({
        donor: { "POST /api/auth/signout": json(500, { ok: false }) },
      }),
    ).resolves.toEqual([
      "sign-in: /api/auth/signout answered HTTP 500; the test session may still be open",
    ]);
  });
});

describe("AL-2676 domain release check: the organization-owned website (item 61)", () => {
  it("fails on a public page that is missing, empty, not a page or redirected", async () => {
    const cases = [
      [refusal(), "answered HTTP 404"],
      [html({}, "  "), "answered an empty page"],
      [json(200, { ok: true }), "did not answer with an HTML page"],
      [
        refusal({ location: "https://evil.example.test/?t=leaked-value" }, 302),
        "redirected to another origin (HTTP 302)",
      ],
      [refusal({ location: "/home" }, 308), "redirected (HTTP 308)"],
    ] as const;

    for (const [answer, reason] of cases) {
      await expect(failuresOf({ site: { "GET /": answer } })).resolves.toEqual([
        `website: GET / ${reason}`,
        `website: GET / with session cookies ${reason}`,
      ]);
    }
  });

  it("fails when the public page sets a cookie only for a visitor who sends one (a session refresh)", async () => {
    const core = await servers();

    const site = await serve((asked) =>
      asked.path === "/" ? html(asked.headers.cookie ? COOKIE : {}) : refusal(),
    );

    const verdict = await checkDomains({
      ...core.options,
      siteUrl: site.url,
    });

    expect(verdict.failures).toEqual([
      "website: GET / with session cookies set a cookie",
    ]);
    expect(JSON.stringify(verdict)).not.toContain("leaked-value");
  });

  it.each(SITE_REFUSALS.map(({ method, path }) => `${method} ${path}`))(
    "fails when %s is served, redirects, may be stored or sets a cookie",
    async (route) => {
      const cases = [
        [html({ "cache-control": "no-store" }), "answered HTTP 200"],
        [refusal({ location: "/x" }, 302), "redirected (HTTP 302)"],
        [
          refusal({ location: "https://donor.asymmetric.al/login" }, 307),
          "redirected to another origin (HTTP 307)",
        ],
        [refusal({ location: "/login" }), "sent a Location header"],
        [{ status: 404 }, "omitted Cache-Control: no-store"],
        [
          refusal({ "cache-control": "x-no-store-ish" }),
          "omitted Cache-Control: no-store",
        ],
        [refusal(COOKIE), "set a cookie"],
      ] as const;

      for (const [answer, reason] of cases) {
        await expect(
          failuresOf({ site: { [route]: answer } }),
        ).resolves.toEqual([`website: ${route} ${reason}`]);
      }
    },
  );

  it.each([
    "GET /forgot-password/callback",
    "GET /auth/hand-off",
    "POST /api/auth/sign-in-code",
  ])(
    "fails when the website answers %s with a page and a session cookie",
    async (route) => {
      await expect(
        failuresOf({ site: { [route]: html(COOKIE) } }),
      ).resolves.toEqual([`website: ${route} answered HTTP 200`]);
    },
  );

  it("fails on a hung answer and on a refused connection", async () => {
    await expect(
      failuresOf({ site: { "GET /login": "hang" } }, { timeoutMs: 300 }),
    ).resolves.toEqual(["website: GET /login gave no answer"]);

    const { options } = await servers();

    const verdict = await checkDomains({
      ...options,
      request: async (input: URL | RequestInfo, init?: RequestInit) => {
        if (urlOf(input).startsWith(options.siteUrl)) {
          throw new Error(`private transport detail ${PASSWORD}`);
        }

        return await fetch(input, init);
      },
    });

    expect(verdict.failures).toHaveLength(SITE_REFUSALS.length + 2);
    expect(
      verdict.failures.every((line) => line.endsWith("gave no answer")),
    ).toBe(true);
  });

  it("asks nothing more once the whole budget is spent, and fails", async () => {
    const request = vi.fn<typeof fetch>();
    const { options } = await servers();

    const verdict = await checkDomains({
      ...options,
      request,
      budgetMs: 0,
    });

    expect(request).not.toHaveBeenCalled();
    expect(verdict.passed).toBe(false);
    expect(verdict.failures).toContain(
      "website: GET /login was not asked: the time budget was spent",
    );
  });
});

describe("AL-2676 domain release check: what it refuses to send", () => {
  const attempt = async (options: Parameters<typeof checkDomains>[0]) => {
    const request = vi.fn<typeof fetch>();

    const outcome: unknown = await checkDomains({ ...options, request }).catch(
      (error: unknown) => error,
    );

    expect(request).not.toHaveBeenCalled();

    return z.instanceof(Error).parse(outcome).message;
  };

  const coreUrls = {
    admin: "https://admin.asymmetric.al",
    donor: "https://donor.asymmetric.al",
    missionary: "https://missionary.asymmetric.al",
  };

  it.each([
    "http://www.hope-missions.org",
    "https://127.0.0.1",
    "https://0x7f.1",
    "https://[::1]",
    "https://169.254.169.254",
    "https://localhost",
    "https://site.localhost",
    "https://intranet",
    "https://db.internal",
    "https://donor.asymmetric.al",
    "https://donor.asymmetric.al.",
    "https://core.vercel.app",
    "https://www.hope-missions.org:8443",
    "https://www.hope-missions.org/login",
    "https://user:stub-password-7f3a@www.hope-missions.org",
    "not an address",
  ])(
    "refuses %s as the test website without asking anything",
    async (siteUrl) => {
      await expect(attempt({ siteUrl, coreUrls })).resolves.toMatch(
        /^The test website must be/,
      );
    },
  );

  it("refuses a loopback website unless a test allows it, and a public path that leaves the website", async () => {
    await expect(
      attempt({ siteUrl: "http://127.0.0.1:4000", coreUrls }),
    ).resolves.toMatch(/^The test website must be/);

    for (const sitePath of ["//evil.example.test/", "about", "/\\evil.test"]) {
      await expect(
        attempt({
          siteUrl: "https://www.hope-missions.org",
          coreUrls,
          sitePath,
        }),
      ).resolves.toMatch(/^The public path must/);
    }
  });

  it.each([
    `/privacy?token=${PASSWORD}`,
    `/privacy#${PASSWORD}`,
    "/privacy?",
    "/privacy#",
  ])(
    "refuses the public path %s, which carries a query or a fragment, without repeating it",
    async (sitePath) => {
      const message = await attempt({
        siteUrl: "https://www.hope-missions.org",
        coreUrls,
        sitePath,
      });

      expect(message).toMatch(/^The public path must/);
      expect(message).not.toContain("/privacy");
      expect(message).not.toContain(PASSWORD);
    },
  );

  it("stops when a project ref is given and any app's bypass value is missing, because that app's database would go unread", async () => {
    const options = {
      siteUrl: "https://www.hope-missions.org",
      coreUrls,
      projectRef: PROJECT_REF,
    };

    await expect(attempt(options)).resolves.toMatch(
      /^RELEASE_SUPABASE_PROJECT_REF needs .* missing for admin, donor, missionary\. Nothing was asked\.$/,
    );

    const message = await attempt({
      ...options,
      bypassSecrets: { admin: "bypass-admin", missionary: "bypass-missionary" },
    });

    expect(message).toMatch(/missing for donor\. Nothing was asked\.$/);
    expect(message).not.toContain("bypass-");
  });

  it("refuses a malformed project ref, which would reach a cookie header, without repeating it", async () => {
    const message = await attempt({
      siteUrl: "https://www.hope-missions.org",
      coreUrls,
      bypassSecrets: {
        admin: "bypass-admin",
        donor: "bypass-donor",
        missionary: "bypass-missionary",
      },
      projectRef: `x=1; ${PASSWORD}`,
    });

    expect(message).toMatch(
      /^RELEASE_SUPABASE_PROJECT_REF is not a valid Supabase project ref/,
    );
    expect(message).not.toContain(PASSWORD);
  });

  it("refuses to send a protection value over plain http, even on loopback", async () => {
    const { options } = await servers();

    await expect(
      attempt({ ...options, bypassSecrets: { admin: "bypass-admin" } }),
    ).resolves.toMatch(/^The protection value is sent only over https/);
  });

  it("stops when sign-in is required without credentials, or when half of them are given", async () => {
    await expect(
      attempt({
        siteUrl: "https://www.hope-missions.org",
        coreUrls,
        requireSignIn: true,
      }),
    ).resolves.toMatch(/^A sign-in proof was required/);
    await expect(
      attempt({
        siteUrl: "https://www.hope-missions.org",
        coreUrls,
        credentials: { email: EMAIL },
      }),
    ).resolves.toMatch(/^Give both the test sign-in email and its password/);
  });
});

describe("AL-2676 domain release check: the release command", () => {
  const SITE = "https://www.hope-missions.org";

  const SIGN_IN_ENV = {
    RELEASE_CHECK_SIGN_IN_EMAIL: EMAIL,
    RELEASE_CHECK_SIGN_IN_PASSWORD: PASSWORD,
  };

  interface Hosted {
    serveUnderPaths?: boolean;
    detail?: boolean;
    cmsPool?: string | null;
  }

  function hosted({
    serveUnderPaths = false,
    detail = true,
    cmsPool = "runtime",
  }: Hosted = {}) {
    return vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(urlOf(input));
      const headers = new Headers(init?.headers);

      if (url.origin === SITE) {
        return url.pathname === "/"
          ? new Response("<h1>Hope</h1>", {
              headers: { "content-type": "text/html" },
            })
          : new Response(null, {
              status: 404,
              headers: { "cache-control": "no-store" },
            });
      }

      if (url.pathname.endsWith("/api/health")) {
        if (
          serveUnderPaths &&
          (url.hostname.startsWith("admin.") ||
            url.hostname.startsWith("missionary."))
        ) {
          return new Response(null, { status: 403 });
        }

        let surface = url.hostname.split(".")[0];

        if (url.pathname.startsWith("/admin/")) {
          surface = "admin";
        } else if (url.pathname.startsWith("/missionary/")) {
          surface = "missionary";
        }

        return Response.json({
          status: "ok",
          observability: {
            surface,
            release: { commit: RELEASE_SHA },
          },
        });
      }

      if (url.pathname.endsWith("/api/health/migrations")) {
        return Response.json(
          detail && headers.has("x-vercel-protection-bypass")
            ? {
                status: "ok",
                release: { commit: RELEASE_SHA, serveUnderPaths },
                database: { supabaseProjectRef: PROJECT_REF },
                ...(url.hostname.startsWith("admin.") &&
                  cmsPool !== null && { cmsPool }),
              }
            : { status: "ok" },
        );
      }

      if (url.pathname === "/login") {
        return new Response("<h1>Sign in</h1>", {
          headers: { "content-type": "text/html" },
        });
      }

      if (url.pathname === "/api/auth/sign-in") {
        return Response.json(
          { ok: true },
          { headers: { "set-cookie": `s=${SESSION_VALUE}` } },
        );
      }

      return url.pathname === "/api/auth/session"
        ? Response.json({ user: { id: "stub-person" } })
        : Response.json({ ok: true });
    });
  }

  it("asks Core's three production names and the website, sends each bypass value to its own project alone, and prints one verdict without a secret", async () => {
    const request = hosted();
    const lines: string[] = [];

    await runCli(
      ["check-domains", "--site-url", SITE, "--require-sign-in"],
      {
        ...BYPASS_ENV,
        ...SIGN_IN_ENV,
        RELEASE_SHA,
        RELEASE_SUPABASE_PROJECT_REF: PROJECT_REF,
      },
      (line) => {
        lines.push(line);
      },
      { request },
    );

    const verdict: unknown = JSON.parse(lines.at(-1) ?? "");
    expect(verdict).toMatchObject({
      passed: true,
      signIn: { proof: "signed-in" },
    });

    for (const [input, init] of request.mock.calls) {
      const url = new URL(urlOf(input));

      const bypass = new Headers(init?.headers).get(
        "x-vercel-protection-bypass",
      );

      expect(bypass).toBe(
        url.pathname.endsWith("/api/health/migrations")
          ? `bypass-${url.hostname.split(".")[0]}`
          : null,
      );
      expect(init?.redirect).toBe("manual");
    }

    const credentialed = request.mock.calls.filter(([, init]) =>
      JSON.stringify(init).includes(PASSWORD),
    );

    expect(credentialed.map(([input]) => urlOf(input))).toEqual([
      "https://donor.asymmetric.al/api/auth/sign-in",
    ]);

    const printed = lines.join("\n");

    for (const secret of [EMAIL, PASSWORD, SESSION_VALUE, "bypass-"]) {
      expect(printed).not.toContain(secret);
    }
  });

  it.each([
    [
      "refused",
      "reports that Payload's database pool was refused: it does not run as cms_runtime",
    ],
    ["unchecked", "reports Payload's database pool as unchecked"],
    ["unavailable", "reports Payload's database pool as unavailable"],
    ["leaked-value", "carries an unknown verdict on Payload's database pool"],
    [null, "carries no verdict on Payload's database pool"],
  ])(
    "fails on admin alone when its Payload pool verdict is %s",
    async (cmsPool, reason) => {
      const error: unknown = await runCli(
        ["check-domains", "--site-url", SITE],
        BYPASS_ENV,
        () => {},
        { request: hosted({ cmsPool }) },
      ).catch((error_: unknown) => error_);

      assert(error instanceof Error);
      expect(error.message).toBe(
        `The domain release check failed: admin: /api/health/migrations ${reason}.`,
      );
    },
  );

  it("sends the website the project's own session cookie, holding a made-up expired session the app can read", async () => {
    const request = hosted();

    await runCli(
      ["check-domains", "--site-url", SITE],
      { ...BYPASS_ENV, RELEASE_SUPABASE_PROJECT_REF: PROJECT_REF },
      () => {},
      { request },
    );

    const policy = sessionCookiePolicy(
      { protocol: "https:", host: new URL(SITE).host },
      { url: `https://${PROJECT_REF}.supabase.co`, env: {} },
    );

    assert(policy);
    expect(policy.name).toBe(`__Host-sb-${PROJECT_REF}-auth-token`);

    const sent = request.mock.calls.flatMap(([input, init]) => {
      const cookie = new Headers(init?.headers).get("cookie");

      return urlOf(input).startsWith(SITE) && cookie !== null ? [cookie] : [];
    });

    expect(sent).toHaveLength(SITE_REFUSALS.length + 1);

    for (const header of sent) {
      const cookies = header.split("; ").map((pair) => {
        const index = pair.indexOf("=");

        return { name: pair.slice(0, index), value: pair.slice(index + 1) };
      });

      expect(cookies).toContainEqual({
        name: "__Host-asym-session",
        value: "probe",
      });

      const token = accessTokenOfCookies(policy, cookies);

      const claims: unknown = JSON.parse(
        Buffer.from(token?.split(".")[1] ?? "", "base64url").toString(),
      );

      expect(z.object({ exp: z.number() }).parse(claims).exp).toBeLessThan(
        Date.now() / 1000,
      );
    }
  });

  it("stops before asking anything when the project ref is set without the bypass values", async () => {
    const request = hosted();

    await expect(
      runCli(
        ["check-domains", "--site-url", SITE],
        { RELEASE_SUPABASE_PROJECT_REF: PROJECT_REF },
        () => {},
        { request },
      ),
    ).rejects.toThrow(/^RELEASE_SUPABASE_PROJECT_REF needs/);
    expect(request).not.toHaveBeenCalled();
  });

  it("fails when a health answer does not accept its bypass value or reads another database", async () => {
    await expect(
      runCli(["check-domains", "--site-url", SITE], BYPASS_ENV, () => {}, {
        request: hosted({ detail: false }),
      }),
    ).rejects.toThrow(
      /admin: \/api\/health\/migrations did not accept the bypass value/,
    );
    await expect(
      runCli(
        ["check-domains", "--site-url", SITE],
        { ...BYPASS_ENV, RELEASE_SUPABASE_PROJECT_REF: "z".repeat(20) },
        () => {},
        { request: hosted() },
      ),
    ).rejects.toThrow(
      /admin: \/api\/health\/migrations reads another database/,
    );
  });

  it("routes prefixed dashboard health through the donor front and keeps migration health on each project when serving under paths", async () => {
    const request = hosted({ serveUnderPaths: true });

    await runCli(
      ["check-domains", "--site-url", SITE],
      { ...BYPASS_ENV, CORE_SERVE_UNDER_PATHS: "1" },
      () => {},
      { request },
    );

    const asked = request.mock.calls.map(([input]) => urlOf(input));
    expect(asked).toContain("https://donor.asymmetric.al/admin/api/health");
    expect(asked).toContain(
      "https://donor.asymmetric.al/missionary/api/health",
    );
    expect(asked).toContain("https://donor.asymmetric.al/api/health");
    expect(asked).toContain(
      "https://admin.asymmetric.al/admin/api/health/migrations",
    );
    expect(asked).toContain(
      "https://missionary.asymmetric.al/missionary/api/health/migrations",
    );
    expect(asked).toContain(
      "https://donor.asymmetric.al/api/health/migrations",
    );
    expect(asked).not.toContain("https://admin.asymmetric.al/admin/api/health");
    expect(asked).not.toContain(
      "https://missionary.asymmetric.al/missionary/api/health",
    );
  });

  it("says in words when sign-in itself was not proved", async () => {
    const lines: string[] = [];
    await runCli(
      ["check-domains", "--site-url", SITE],
      {},
      (line) => {
        lines.push(line);
      },
      { request: hosted() },
    );
    expect(lines.join("\n")).toContain(
      "sign-in: the login screen answers; no sign-in was tried",
    );
  });

  it.each([
    [["check-domains"]],
    [["check-domains", "--site-url"]],
    [["check-domains", "--site-url", SITE, "--require-signin"]],
    [["check-domains", "--site-url", SITE, `--password=${PASSWORD}`]],
  ])("stops on %j before asking anything", async (argv) => {
    const request = hosted();

    const error: unknown = await runCli(argv, {}, () => {}, { request }).catch(
      (error_: unknown) => error_,
    );

    assert(error instanceof Error);
    expect(error.message).toMatch(/^Usage: vercel-release\.mjs check-domains/);
    expect(error.message).not.toContain(PASSWORD);
    expect(request).not.toHaveBeenCalled();
  });
});
