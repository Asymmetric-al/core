import { assert, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

type HandOffArgs = { p_site_id: string; p_host: string | null };

type HandOffState = {
  clients: { url: string; key: string }[];
  calls: { fn: string; args: HandOffArgs }[];
  answer: (args: HandOffArgs) => { data: unknown; error: unknown };
};

const state = vi.hoisted((): HandOffState => ({
  clients: [],
  calls: [],
  answer: () => ({ data: [], error: null }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The hand-off checks the public client URL and key at construction as well as the site and host RPC arguments. A transport alone cannot count clients that never send a request.
vi.mock("@supabase/supabase-js", () => ({
  createClient: (url: string, key: string) => {
    state.clients.push({ url, key });

    return {
      rpc: async (fn: string, args: HandOffArgs) => {
        state.calls.push({ fn, args });

        if (fn !== "check_website_hand_off") {
          throw new Error(fn);
        }

        return state.answer(args);
      },
    };
  },
}));

const handOff = await import("../../../packages/api/src/auth/website-hand-off");

const SITE_A = "a1a1a1a1-0000-4000-8000-000000000001";
const SITE_B = "b2b2b2b2-0000-4000-8000-000000000002";
const TENANT_A = "00000000-0000-0000-0000-000000000001";
const CORE = "give.asymmetric.al";
const A_NAME = "www.hope-mission.org";
const B_NAME = "www.other-mission.org";
const RETURN = `https://${A_NAME}/about-us`;

function bound(siteId: string, host: string | null) {
  if (siteId !== SITE_A) {
    return [];
  }

  return [{ tenant_id: TENANT_A, host_admitted: host === A_NAME }];
}

beforeEach(() => {
  state.clients = [];
  state.calls = [];
  state.answer = ({ p_site_id, p_host }) => ({
    data: bound(p_site_id, p_host),
    error: null,
  });

  return stubSupabasePublicEnv();
});

function get(host: string, path: string, cookie?: string) {
  return new Request(`https://${host}${path}`, {
    headers: { host, ...(cookie ? { cookie } : undefined) },
  });
}

function handOffPath(site: string, ret: string, to?: string) {
  const params = new URLSearchParams({ site, return: ret });

  if (to) {
    params.set("to", to);
  }

  return `/auth/hand-off?${params.toString()}`;
}

function entryCookie(response: Response): string | null {
  const header = response.headers.get("set-cookie");

  if (!header) {
    return null;
  }

  return header.startsWith(`${handOff.ENTRY_SITE_COOKIE}=`) ? header : null;
}

function cookiePair(response: Response): string {
  const header = entryCookie(response);
  assert.isNotNull(header);
  const [pair] = header.split(";", 1);
  assert.isDefined(pair);

  return pair;
}

function expectCoreRedirect(response: Response, location: string) {
  expect([303, 307]).toContain(response.status);
  expect(response.headers.get("location")).toBe(location);
  expect(response.headers.get("cache-control")).toBe("no-store");
}

describe("the website's claim link (plan 5.2: the claim page offers the claim and a link to giving; FR-111)", () => {
  const claimed = async (path: string) => {
    const response = await handOff.handOffGET(get(CORE, path));
    expectCoreRedirect(response, "/auth/claim");

    return get(CORE, "/auth/claim", cookiePair(response));
  };

  it("hands claim over to a fixed Core path with the entry Site and the way back to its website", async () => {
    const href = handOff.websiteAccountHref({
      host: A_NAME,
      siteId: SITE_A,
      to: "claim",
      returnUrl: RETURN,
      env: { NEXT_PUBLIC_DONOR_URL: `https://${CORE}` },
    });

    assert.isNotNull(href);
    expect(href).toBe(
      `https://${CORE}/auth/hand-off?site=${SITE_A}&to=claim&return=${encodeURIComponent(RETURN)}`,
    );

    const { pathname, search } = new URL(href);
    const arrived = await claimed(`${pathname}${search}`);
    await expect(handOff.readEntrySite(arrived)).resolves.toEqual({
      siteId: SITE_A,
      tenantId: TENANT_A,
    });
    await expect(handOff.readEntryGiving(arrived)).resolves.toEqual({
      host: A_NAME,
      href: RETURN,
    });
  });

  it.each([
    ["another organization's website", `https://${B_NAME}/about`],
    ["a site that is no organization's", "https://evil.test/"],
    ["a protocol-relative site", "//evil.test/"],
    ["a script", ["javascript", "alert(1)"].join(":")],
    ["a name with a port", `https://${A_NAME}:3000/`],
    ["plain http", `http://${A_NAME}/`],
  ])(
    "still binds the entry Site and offers no way to giving for %s",
    async (_label, ret) => {
      const arrived = await claimed(handOffPath(SITE_A, ret, "claim"));
      await expect(handOff.readEntrySite(arrived)).resolves.toEqual({
        siteId: SITE_A,
        tenantId: TENANT_A,
      });
      await expect(handOff.readEntryGiving(arrived)).resolves.toBeNull();
    },
  );

  it("binds nothing for a Site it cannot check, or on an organization's name", async () => {
    const missing = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_B, RETURN, "claim")),
    );

    expect(missing.status).toBe(404);
    expect(entryCookie(missing)).toBeNull();
    expect(
      (await handOff.handOffGET(get(A_NAME, "/auth/hand-off?to=claim"))).status,
    ).toBe(404);
  });
});

describe("the return URL is checked raw, before parsing", () => {
  it.each([
    RETURN,
    `${RETURN}?campaign=spring`,
    `https://${A_NAME}/`,
    `https://${A_NAME}/privacy`,
    `https://${A_NAME}/terms`,
    `https://${A_NAME}/cookies`,
    `https://${A_NAME}/help/about`,
    `https://${A_NAME}/checkout?fund_id=40000000-0000-0000-0000-000000000001`,
  ])("accepts the public document %s", (raw) => {
    expect(handOff.publicReturnUrl(raw)).toBe(raw);
  });

  it.each([
    ["plain http", `http://${A_NAME}/about-us`],
    ["userinfo", `https://someone@${A_NAME}/about-us`],
    ["an explicit port", `https://${A_NAME}:443/about-us`],
    ["a fragment", `${RETURN}#top`],
    ["no path", `https://${A_NAME}`],
    ["a double slash", `https://${A_NAME}//about-us`],
    ["a backslash", `https://${A_NAME}/about\\us`],
    ["an encoded slash after dots", `https://${A_NAME}/a/..%2fabout-us`],
    ["a raw dot segment", `https://${A_NAME}/a/../about-us`],
    ["a raw single-dot segment", `https://${A_NAME}/./about-us`],
    ["an encoded path", `https://${A_NAME}/%6cogin`],
    ["upper-case host", `https://WWW.HOPE-MISSION.ORG/about-us`],
    ["a relative path", "/about-us"],
    ["a protocol-relative path", `//${A_NAME}/about-us`],
    ["white space", `https://${A_NAME}/about us`],
    ["/login", `https://${A_NAME}/login`],
    ["/register", `https://${A_NAME}/register`],
    ["an invitation landing", `https://${A_NAME}/invite/abc`],
    ["/auth/callback", `https://${A_NAME}/auth/callback`],
    ["a mailed link", `https://${A_NAME}/auth/link/abc`],
    ["/donor-dashboard", `https://${A_NAME}/donor-dashboard`],
    ["/api/*", `https://${A_NAME}/api/profile`],
    ["/api", `https://${A_NAME}/api`],
    ["/admin", `https://${A_NAME}/admin/donors`],
    ["/missionary", `https://${A_NAME}/missionary`],
    ["a framework path", `https://${A_NAME}/_next/static/x.js`],
    ["an RSC transport", `https://${A_NAME}/about-us.rsc`],
    [
      "a segment transport",
      `https://${A_NAME}/about-us.segments/_tree.segment`,
    ],
    ["nothing", ""],
    ["the reserved /lang", `https://${A_NAME}/lang`],
    ["a page under /lang", `https://${A_NAME}/lang/fr`],
    ["the reserved /maplibre", `https://${A_NAME}/maplibre/style.json`],
    ["a worker profile", `https://${A_NAME}/workers/miss-001`],
    ["the reserved /funds", `https://${A_NAME}/funds/1`],
    ["the reserved /care", `https://${A_NAME}/care`],
    ["the /home redirect", `https://${A_NAME}/home`],
    ["a page under /give", `https://${A_NAME}/give/abc`],
  ])("refuses %s", (_label, raw) => {
    expect(handOff.publicReturnUrl(raw)).toBeNull();
  });
});

describe("GET /auth/hand-off binds the entry Site on Core's donor name", () => {
  it("refuses on an organization's name with 404 no-store and asks nothing", async () => {
    const response = await handOff.handOffGET(
      get(A_NAME, handOffPath(SITE_A, RETURN)),
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(entryCookie(response)).toBeNull();
    expect(state.calls).toEqual([]);
  });

  it("binds A's active Site in a host-only cookie and sends the visitor to sign in", async () => {
    const response = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_A, RETURN)),
    );

    expectCoreRedirect(response, "/login");
    const cookie = entryCookie(response);
    expect(cookie).not.toBeNull();
    expect(cookie).toMatch(/; Path=\//);
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; Secure/);
    expect(cookie).toMatch(/; SameSite=Lax/);
    expect(cookie).not.toMatch(/Domain=/i);
    expect(state.calls).toEqual([
      {
        fn: "check_website_hand_off",
        args: { p_site_id: SITE_A, p_host: null },
      },
    ]);
  });

  it("sends the Donor Portal link to the dashboard", async () => {
    const response = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_A, RETURN, "portal")),
    );

    expect(state.calls).toEqual([
      {
        fn: "check_website_hand_off",
        args: { p_site_id: SITE_A, p_host: null },
      },
    ]);
    expect(state.clients).toEqual([
      { url: "https://example.supabase.co", key: "anon-key" },
    ]);
    expectCoreRedirect(response, "/donor-dashboard");
  });

  it.each([
    ["an unknown Site", "c3c3c3c3-0000-4000-8000-000000000003"],
    ["a malformed Site", "not-a-site"],
  ])("binds nothing for %s and still falls back on Core", async (_l, site) => {
    const response = await handOff.handOffGET(
      get(CORE, handOffPath(site, RETURN)),
    );

    expectCoreRedirect(response, "/login");
    expect(entryCookie(response)).toBeNull();
  });

  it("binds nothing while the check is unavailable", async () => {
    state.answer = () => ({ data: null, error: { message: "down" } });

    const response = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_A, RETURN)),
    );

    expectCoreRedirect(response, "/login");
    expect(entryCookie(response)).toBeNull();
  });

  it("binds the Site whatever the return URL says, and drops a return URL it refuses", async () => {
    const response = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_A, `https://${A_NAME}/login`)),
    );

    const pair = cookiePair(response);
    await expect(
      handOff.readEntrySite(get(CORE, "/forgot-password", pair)),
    ).resolves.toEqual({ siteId: SITE_A, tenantId: TENANT_A });
    const entry = pair.split(".")[2];
    assert.isDefined(entry);
    expect(Buffer.from(entry, "base64url").toString("utf-8")).toBe("");
  });
});

describe("AL-2671 N5 part 2 PR 2, invariant 1: GET /auth/hand-off?to=checkout carries the gift to Core's checkout", () => {
  const FUND = "40000000-0000-4000-8000-000000000001";
  const WORKER = "50000000-0000-4000-8000-000000000001";
  const BACK = `https://${A_NAME}/checkout?fund_id=${FUND}`;

  function giftPath(terms: Record<string, string>, site = SITE_A) {
    const params = new URLSearchParams({ site, to: "checkout", ...terms });

    return `/auth/hand-off?${params.toString()}`;
  }

  function destination(response: Response) {
    const location = response.headers.get("location");
    assert.isNotNull(location);
    const url = new URL(location, `https://${CORE}`);

    return {
      origin: url.origin,
      path: url.pathname,
      terms: [...url.searchParams],
    };
  }

  it("sends a fund gift to /checkout with every term, the bound Site as source and the public return, and binds the Site", async () => {
    const response = await handOff.handOffGET(
      get(
        CORE,
        giftPath({
          fund_id: FUND,
          amount: "25.00",
          frequency: "monthly",
          coverFees: "1",
          return: BACK,
        }),
      ),
    );

    expect([303, 307]).toContain(response.status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(destination(response)).toEqual({
      origin: `https://${CORE}`,
      path: "/checkout",
      terms: [
        ["fund_id", FUND],
        ["amount", "25.00"],
        ["frequency", "monthly"],
        ["coverFees", "1"],
        ["sourceSiteId", SITE_A],
        ["return", BACK],
      ],
    });
    expect(entryCookie(response)).not.toBeNull();
  });

  it("an unknown destination falls back on sign-in, also one that names a property every object has", async () => {
    for (const to of ["elsewhere", "constructor", "toString", "__proto__"]) {
      const response = await handOff.handOffGET(
        get(CORE, handOffPath(SITE_A, RETURN, to)),
      );

      expect(response.headers.get("location"), to).toBe("/login");
    }
  });

  it("sends a worker gift the same way, and leaves out the terms it was not given", async () => {
    const response = await handOff.handOffGET(
      get(CORE, giftPath({ missionary_id: WORKER })),
    );

    expect(destination(response)).toEqual({
      origin: `https://${CORE}`,
      path: "/checkout",
      terms: [
        ["missionary_id", WORKER],
        ["coverFees", "0"],
        ["sourceSiteId", SITE_A],
      ],
    });
  });

  it("keeps the gift but no Site and no return when the Site is unknown or the check is unavailable, and binds nothing", async () => {
    for (const [site, setUp] of [
      ["c3c3c3c3-0000-4000-8000-000000000003", () => undefined],
      [
        SITE_A,
        () => {
          state.answer = () => ({ data: null, error: { message: "down" } });
        },
      ],
    ] as const) {
      setUp();

      const response = await handOff.handOffGET(
        get(
          CORE,
          giftPath(
            { fund_id: FUND, amount: "25.00", coverFees: "1", return: BACK },
            site,
          ),
        ),
      );

      expect(destination(response)).toEqual({
        origin: `https://${CORE}`,
        path: "/checkout",
        terms: [
          ["fund_id", FUND],
          ["amount", "25.00"],
          ["coverFees", "1"],
        ],
      });
      expect(entryCookie(response)).toBeNull();
    }
  });

  it("drops what it cannot read: a target that is not a UUID, an amount that is not dollars and cents, another frequency, a fee choice that is not 1, a refused return", async () => {
    const response = await handOff.handOffGET(
      get(
        CORE,
        giftPath({
          fund_id: "general",
          amount: "25.001",
          frequency: "weekly",
          coverFees: "yes",
          return: `https://${A_NAME}/login`,
        }),
      ),
    );

    expect(destination(response)).toEqual({
      origin: `https://${CORE}`,
      path: "/checkout",
      terms: [
        ["coverFees", "0"],
        ["sourceSiteId", SITE_A],
      ],
    });
  });
});

describe("a new hand-off ends the gift an earlier registration kept (FR-102)", () => {
  it.each(["login", "portal", "claim", "checkout"])("to=%s", async (to) => {
    const response = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_A, RETURN, to)),
    );

    expect(response.headers.getSetCookie()).toHaveLength(2);
    expect(response.headers.getSetCookie()[1]).toBe(
      "asym-entry-gift=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax",
    );
  });

  it("a refused hand-off ends nothing", async () => {
    const response = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_B, RETURN)),
    );

    expect(response.headers.getSetCookie()).toEqual([]);
  });
});

describe("GET /auth/hand-off keeps an earlier binding", () => {
  async function bind(ret: string, site = SITE_A) {
    const response = await handOff.handOffGET(
      get(CORE, handOffPath(site, ret)),
    );

    return cookiePair(response);
  }

  it("a later refused hand-off leaves the earlier binding in place", async () => {
    const pair = await bind(RETURN);

    const refused = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_B, RETURN), pair),
    );

    expect(entryCookie(refused)).toBeNull();
    await expect(
      handOff.readEntrySite(get(CORE, "/forgot-password", pair)),
    ).resolves.toEqual({ siteId: SITE_A, tenantId: TENANT_A });
  });
});
