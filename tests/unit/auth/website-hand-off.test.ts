import { assert, beforeEach, describe, expect, it, vi } from "vitest";

import { stubOpenGuestGiving } from "../helpers/guest-giving-env";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

type HandOffArgs = { p_site_id: string; p_host: string | null };

type LabelAnswer = { data: unknown; error: unknown };

type HandOffState = {
  label: LabelAnswer | Promise<LabelAnswer>;
  labelsAsked: string[];
  liveTenant: string | null;
  pageReadFails: boolean;
  pageReads: { p_path: string; p_host: string }[];
  clients: { url: string; key: string }[];
  calls: { fn: string; args: HandOffArgs }[];
  answer: (args: HandOffArgs) => { data: unknown; error: unknown };
};

const state = vi.hoisted((): HandOffState => ({
  label: { data: null, error: null },
  labelsAsked: [],
  liveTenant: null,
  pageReadFails: false,
  pageReads: [],
  clients: [],
  calls: [],
  answer: () => ({ data: [], error: null }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The hand-off checks the public client URL and key at construction as well as the site and host RPC arguments. A transport alone cannot count clients that never send a request.
vi.mock("@supabase/supabase-js", () => ({
  createClient: (url: string, key: string) => {
    state.clients.push({ url, key });

    return {
      rpc: (
        fn: string,
        args:
          | HandOffArgs
          | { p_path: string; p_host: string }
          | { p_tenant_id: string },
      ) => {
        if (fn === "donor_account_label" && "p_tenant_id" in args) {
          state.labelsAsked.push(args.p_tenant_id);

          return Promise.resolve(state.label);
        }

        if (fn === "admit_public_request_v2" && "p_path" in args) {
          state.pageReads.push(args);

          return {
            abortSignal: async () => ({
              data:
                state.liveTenant === null
                  ? []
                  : [
                      {
                        tenant_id: state.liveTenant,
                        site_id: SITE_A,
                        release_id: "40000000-0000-4000-8000-000000000009",
                        generation: 1,
                        listed: false,
                      },
                    ],
              error: state.pageReadFails ? { message: "down" } : null,
            }),
          };
        }

        if (!("p_site_id" in args)) {
          throw new Error(fn);
        }

        state.calls.push({ fn, args });

        if (fn !== "check_website_hand_off") {
          throw new Error(fn);
        }

        return Promise.resolve(state.answer(args));
      },
    };
  },
}));

stubSupabasePublicEnv();

vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");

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
  stubOpenGuestGiving();
  vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
  state.liveTenant = TENANT_A;
  state.pageReadFails = false;
  state.pageReads = [];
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

  return /^(?:asym-)?entry-site=/.test(header) ? header : null;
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

const REFUSED = { status: 400, title: "The return link isn’t available" };

const UNCHECKED = {
  status: 503,
  title: "We couldn’t check the return link",
};

async function continueWithoutReturn(response: Response, shown = REFUSED) {
  expect(response.status).toBe(shown.status);
  expect(response.headers.get("content-type")).toContain("text/html");
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.getSetCookie()).toEqual([]);
  const page = await response.text();
  expect(page).toContain(shown.title);

  const href = /<a href="([^"]+)">Continue/
    .exec(page)?.[1]
    ?.replaceAll("&amp;", "&");

  assert.isDefined(href);
  const link = new URL(href, `https://${CORE}`);
  expect(link.origin).toBe(`https://${CORE}`);
  expect(link.pathname).toBe("/auth/hand-off");
  expect(link.searchParams.has("return")).toBe(false);

  return await handOff.handOffGET(get(CORE, href));
}

describe("a return page that Core cannot check", () => {
  it.each([
    ["claim", "", "/auth/claim"],
    [
      "checkout",
      "&fund_id=10000000-0000-4000-8000-000000000001&amount=25.00&frequency=monthly&coverFees=1",
      `/checkout?fund_id=10000000-0000-4000-8000-000000000001&amount=25.00&frequency=monthly&coverFees=1&sourceSiteId=${SITE_A}`,
    ],
    [
      "checkout",
      "&fund_id=10000000-0000-4000-8000-000000000001&coverFees=0&anonymous=1",
      `/checkout?fund_id=10000000-0000-4000-8000-000000000001&coverFees=0&anonymous=1&sourceSiteId=${SITE_A}`,
    ],
  ])(
    "says so, never that the link is unavailable, and Continue goes on to %s",
    async (to, terms, location) => {
      state.pageReadFails = true;

      const response = await handOff.handOffGET(
        get(CORE, `${handOffPath(SITE_A, RETURN, to)}${terms}`),
      );

      expectCoreRedirect(
        await continueWithoutReturn(response, UNCHECKED),
        location,
      );
      expect(state.pageReads).toHaveLength(1);
    },
  );

  it("still refuses another organization's website while pages cannot be checked", async () => {
    state.pageReadFails = true;

    const response = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_A, `https://${B_NAME}/about`)),
    );

    expectCoreRedirect(await continueWithoutReturn(response), "/login");
    expect(state.pageReads).toEqual([]);
  });
});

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
    "shows Core's error page without changing the entry Site or gift for %s",
    async (_label, ret) => {
      const response = await handOff.handOffGET(
        get(CORE, handOffPath(SITE_A, ret, "claim")),
      );

      const resumed = await continueWithoutReturn(response);
      expectCoreRedirect(resumed, "/auth/claim");
      const arrived = get(CORE, "/auth/claim", cookiePair(resumed));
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

describe("the website's own links name the website, and Core decides about the way back when the visitor follows them (FR-218)", () => {
  const link = (host: string, to: "portal" | "claim") => {
    const href = handOff.websiteAccountHref({
      host,
      siteId: SITE_A,
      to,
      home: handOff.websiteHomeName(host),
      env: { NEXT_PUBLIC_DONOR_URL: `https://${CORE}` },
    });

    assert.isNotNull(href);
    const { pathname, search } = new URL(href);

    return `${pathname}${search}`;
  };

  const follow = async (path: string) =>
    await handOff.handOffGET(get(CORE, path));

  const wayBack = async (response: Response) =>
    await handOff.readEntryGiving(
      get(CORE, "/auth/claim", cookiePair(response)),
    );

  it.each([
    ["portal", "/donor-dashboard"],
    ["claim", "/auth/claim"],
  ] as const)(
    "carries the live home page to %s after one check at the click, and none for the link",
    async (to, location) => {
      const path = link(A_NAME, to);
      expect(state.clients).toEqual([]);

      const response = await follow(path);
      expectCoreRedirect(response, location);
      expect(state.pageReads).toEqual([{ p_host: A_NAME, p_path: "/" }]);
      await expect(wayBack(response)).resolves.toEqual({
        host: A_NAME,
        href: `https://${A_NAME}/`,
      });
    },
  );

  it.each([
    [
      "the home page is withdrawn",
      () => {
        state.liveTenant = null;
      },
    ],
    [
      "the home page belongs to another organization",
      () => {
        state.liveTenant = "00000000-0000-0000-0000-000000000002";
      },
    ],
    [
      "public releases are switched off",
      () => {
        vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");
      },
    ],
    [
      "the name moved to another Site",
      () => {
        state.answer = () => ({
          data: [{ tenant_id: TENANT_A, host_admitted: false }],
          error: null,
        });
      },
    ],
    [
      "the page check is unavailable",
      () => {
        state.pageReadFails = true;
      },
    ],
  ])(
    "goes on with the entry Site and no way back when %s after the link was shown",
    async (_label, change) => {
      const path = link(A_NAME, "claim");
      change();

      const response = await follow(path);
      expectCoreRedirect(response, "/auth/claim");
      expect(cookiePair(response)).toBe(
        `${handOff.ENTRY_SITE_COOKIE}=v1.${SITE_A}.`,
      );
    },
  );

  it("follows a home page published after the link was shown", async () => {
    state.liveTenant = null;
    const path = link(A_NAME, "claim");
    state.liveTenant = TENANT_A;

    await expect(wayBack(await follow(path))).resolves.toEqual({
      host: A_NAME,
      href: `https://${A_NAME}/`,
    });
  });

  it("binds nothing when the database cannot check the Site", async () => {
    const path = link(A_NAME, "portal");
    state.answer = () => ({ data: null, error: { message: "down" } });

    const response = await follow(path);
    expectCoreRedirect(response, "/donor-dashboard");
    expect(entryCookie(response)).toBeNull();
    expect(state.pageReads).toEqual([]);
  });

  it.each([
    ["public releases are off", A_NAME, "false"],
    ["the name has a port", `${A_NAME}:3000`, "true"],
    ["the name ends in a dot", `${A_NAME}.`, "true"],
  ])("names no website when %s", (_label, host, releases) => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", releases);
    expect(link(host, "portal")).toBe(
      `/auth/hand-off?site=${SITE_A}&to=portal`,
    );
  });

  it.each([
    ["another organization's website", [B_NAME]],
    ["an address instead of a name", [`https://${A_NAME}/`]],
    ["a name with a path", [`${A_NAME}/about-us`]],
    ["a name with a port", [`${A_NAME}:3000`]],
    ["a name with user details", [`someone@${A_NAME}`]],
    ["two names", [A_NAME, A_NAME]],
    ["nothing", [""]],
  ])("takes no way back from %s", async (_label, names) => {
    const params = new URLSearchParams({ site: SITE_A, to: "claim" });

    for (const name of names) {
      params.append("home", name);
    }

    const response = await follow(`/auth/hand-off?${params.toString()}`);
    expectCoreRedirect(response, "/auth/claim");
    expect(state.pageReads).toEqual([]);
    expect(cookiePair(response)).toBe(
      `${handOff.ENTRY_SITE_COOKIE}=v1.${SITE_A}.`,
    );
  });

  it("still shows Core's error page for a refused return address beside the name", async () => {
    const response = await follow(
      `${handOffPath(SITE_A, `https://${B_NAME}/about`, "claim")}&home=${A_NAME}`,
    );

    expectCoreRedirect(await continueWithoutReturn(response), "/auth/claim");
    expect(state.pageReads).toEqual([]);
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
    `https://${A_NAME}/help/about/`,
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
    ["the website icon", `https://${A_NAME}/icon.svg`],
    ["the website sharing image", `https://${A_NAME}/og-image.png`],
    ["the Core error page", `https://${A_NAME}/help/not-found`],
    ["the website error page", `https://${A_NAME}/help/site-not-found`],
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
        args: { p_site_id: SITE_A, p_host: A_NAME },
      },
    ]);
  });

  it.each([
    ["an unpublished page", null],
    [
      "a page no longer in the entry organization",
      "00000000-0000-0000-0000-000000000002",
    ],
  ] as const)("refuses %s even on an admitted name", async (_label, tenant) => {
    state.liveTenant = tenant;

    const response = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_A, `${RETURN}/?campaign=spring`, "claim")),
    );

    expect(response.status).toBe(400);
    expect(state.pageReads).toEqual([{ p_host: A_NAME, p_path: "/about-us" }]);
    expectCoreRedirect(await continueWithoutReturn(response), "/auth/claim");
  });

  it("withholds the way back if the page was withdrawn after hand-off", async () => {
    const response = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_A, RETURN, "claim")),
    );

    expectCoreRedirect(response, "/auth/claim");
    state.liveTenant = null;
    const arrived = get(CORE, "/auth/claim", cookiePair(response));
    await expect(handOff.readEntryGiving(arrived)).resolves.toBeNull();
  });

  it("refuses a checkout return when the website is closed for giving", async () => {
    vi.stubEnv("GUEST_GIVING_ENABLED", "false");

    const response = await handOff.handOffGET(
      get(
        CORE,
        handOffPath(SITE_A, `https://${A_NAME}/checkout?amount=25`, "login"),
      ),
    );

    expect(response.status).toBe(400);
    expectCoreRedirect(await continueWithoutReturn(response), "/login");
    expect(state.pageReads).toEqual([]);
  });

  it("keeps checkout available without offering a CMS page when public releases are off", async () => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");

    const response = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_A, RETURN, "claim")),
    );

    expect(response.status).toBe(400);

    const checkout = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_A, `https://${A_NAME}/checkout`, "claim")),
    );

    expectCoreRedirect(checkout, "/auth/claim");
    expect(state.pageReads).toEqual([]);
  });

  it("sends the Donor Portal link to the dashboard", async () => {
    const response = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_A, RETURN, "portal")),
    );

    expect(state.calls).toEqual([
      {
        fn: "check_website_hand_off",
        args: { p_site_id: SITE_A, p_host: A_NAME },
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

  it("still binds the Site and starts sign-in when no return is given", async () => {
    const response = await handOff.handOffGET(
      get(CORE, `/auth/hand-off?site=${SITE_A}`),
    );

    expectCoreRedirect(response, "/login");
    const pair = cookiePair(response);
    await expect(
      handOff.readEntrySite(get(CORE, "/forgot-password", pair)),
    ).resolves.toEqual({ siteId: SITE_A, tenantId: TENANT_A });
    expect(state.calls[0]?.args.p_host).toBeNull();
  });

  it.each([
    ["login", "/login"],
    ["portal", "/donor-dashboard"],
    ["claim", "/auth/claim"],
  ] as const)(
    "lets the visitor continue to %s after a refused return",
    async (to, path) => {
      const response = await handOff.handOffGET(
        get(CORE, handOffPath(SITE_A, `https://${A_NAME}/login`, to)),
      );

      const resumed = await continueWithoutReturn(response);
      expect(entryCookie(resumed)).not.toBeNull();
      expectCoreRedirect(resumed, path);
    },
  );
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

  it.each([
    ["1", ["anonymous", "1"]],
    ["0", null],
    ["true", null],
  ])(
    "with a choice to give without a name of %s, the checkout is told %s",
    async (anonymous, term) => {
      const response = await handOff.handOffGET(
        get(CORE, giftPath({ fund_id: FUND, coverFees: "0", anonymous })),
      );

      expect(destination(response).terms).toEqual([
        ["fund_id", FUND],
        ["coverFees", "0"],
        ...(term ? [term] : []),
        ["sourceSiteId", SITE_A],
      ]);
    },
  );

  it("the choice to give without a name stays with the gift a registration keeps, for the checkout and for the website", async () => {
    const gift = `/checkout?fund_id=${FUND}&coverFees=0&anonymous=1`;

    const handedOff = await handOff.handOffGET(
      get(CORE, giftPath({ return: BACK })),
    );

    const kept = handOff.keepEntryGift(gift)?.split(";")[0];

    const arrived = get(
      CORE,
      "/auth/claim",
      `${cookiePair(handedOff)}; ${kept}`,
    );

    const checkout = handOff.entryGiftCheckout(arrived);
    assert.isNotNull(checkout);
    expect(checkout.startsWith(`${gift}&`)).toBe(true);
    await expect(handOff.readEntryGiving(arrived)).resolves.toEqual({
      host: A_NAME,
      href: `https://${A_NAME}${gift}`,
    });
  });

  it("an unknown destination falls back on sign-in, also one that names a property every object has", async () => {
    for (const to of ["elsewhere", "constructor", "toString", "__proto__"]) {
      const response = await handOff.handOffGET(
        get(CORE, handOffPath(SITE_A, RETURN, to)),
      );

      expect(response.headers.get("location"), to).toBe("/login");
    }
  });

  it("keeps the monthly gift when the visitor continues without a refused return", async () => {
    const response = await handOff.handOffGET(
      get(
        CORE,
        giftPath({
          fund_id: FUND,
          amount: "25.00",
          frequency: "monthly",
          coverFees: "1",
          return: `https://${B_NAME}/checkout`,
        }),
      ),
    );

    await expect(response.clone().text()).resolves.not.toContain(B_NAME);
    const resumed = await continueWithoutReturn(response);
    expectCoreRedirect(
      resumed,
      `/checkout?fund_id=${FUND}&amount=25.00&frequency=monthly&coverFees=1&sourceSiteId=${SITE_A}`,
    );
    expect(entryCookie(resumed)).not.toBeNull();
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

  it("drops what it cannot read: a target that is not a UUID, an amount that is not dollars and cents, another frequency, a fee choice that is neither 1 nor 0", async () => {
    const response = await handOff.handOffGET(
      get(
        CORE,
        giftPath({
          fund_id: "general",
          amount: "25.001",
          frequency: "weekly",
          coverFees: "yes",
        }),
      ),
    );

    expect(destination(response)).toEqual({
      origin: `https://${CORE}`,
      path: "/checkout",
      terms: [["sourceSiteId", SITE_A]],
    });
  });

  it("carries a fee choice of no, so the organization's own choice doesn't take its place (AL-705)", async () => {
    const response = await handOff.handOffGET(
      get(CORE, giftPath({ fund_id: FUND, coverFees: "0" })),
    );

    expect(destination(response).terms).toEqual([
      ["fund_id", FUND],
      ["coverFees", "0"],
      ["sourceSiteId", SITE_A],
    ]);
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

describe("the hand-off to the organization's own donor address", () => {
  const OWN = "https://hope-mission.donor.asymmetric.al";
  const TENANT_B = "00000000-0000-0000-0000-000000000002";

  const at = (tenant: string, path: string, cookie?: string) =>
    new Request(`${OWN}${path}`, {
      headers: {
        host: new URL(OWN).host,
        "x-asym-account-tenant": tenant,
        ...(cookie ? { cookie } : undefined),
      },
    });

  beforeEach(() => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    state.label = { data: "hope-mission", error: null };
    state.labelsAsked = [];
  });

  it.each(["login", "portal", "claim", "checkout"])(
    "goes on there with the same path and query for %s, and leaves no cookie behind",
    async (to) => {
      const path = `${handOffPath(SITE_A, RETURN, to)}&fund_id=10000000-0000-4000-8000-000000000001&amount=25.00`;
      const response = await handOff.handOffGET(get(CORE, path));

      expect(response.status).toBe(303);
      expectCoreRedirect(response, `${OWN}${path}`);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(state.labelsAsked).toEqual([TENANT_A]);
    },
  );

  it("arrives there with the entry Site and does not go round again", async () => {
    const response = await handOff.handOffGET(
      at(TENANT_A, handOffPath(SITE_A, RETURN, "claim")),
    );

    expectCoreRedirect(response, "/auth/claim");
    expect(state.labelsAsked).toEqual([]);

    const arrived = at(TENANT_A, "/auth/claim", cookiePair(response));
    expect(cookiePair(response)).toMatch(/^entry-site=/);
    await expect(handOff.readEntrySite(arrived)).resolves.toEqual({
      siteId: SITE_A,
      tenantId: TENANT_A,
    });
    await expect(handOff.readEntryGiving(arrived)).resolves.toEqual({
      host: A_NAME,
      href: RETURN,
    });
  });

  it.each(["login", "claim", "checkout"])(
    "answers another organization's website as it answers an unknown one for %s",
    async (to) => {
      const answer = async (site: string) => {
        const response = await handOff.handOffGET(
          at(TENANT_B, handOffPath(site, RETURN, to)),
        );

        return {
          status: response.status,
          location: response.headers.get("location"),
          cookies: response.headers.getSetCookie(),
          body: await response.text(),
        };
      };

      const refused = await answer(SITE_A);
      expect(refused).toEqual(await answer(SITE_B));
      expect(refused.cookies).toEqual([]);
    },
  );

  it("reads no entry Site or way to give of another organization", async () => {
    const response = await handOff.handOffGET(
      at(TENANT_A, handOffPath(SITE_A, RETURN, "claim")),
    );

    const elsewhere = at(TENANT_B, "/auth/claim", cookiePair(response));
    await expect(handOff.readEntrySite(elsewhere)).resolves.toBeNull();
    await expect(handOff.readEntryGiving(elsewhere)).resolves.toBeNull();
  });

  async function shown(response: Response) {
    const page = await response.text();
    const href = /<a href="([^"]+)">Try again/.exec(page)?.[1];

    return {
      status: response.status,
      location: response.headers.get("location"),
      cookies: response.headers.getSetCookie(),
      kept: !response.headers.get("cache-control")?.includes("no-store"),
      again: href?.replaceAll("&amp;", "&"),
      tells: /hope|donor/i.test(page.replaceAll(/<a [^>]+>/g, "")),
    };
  }

  const tryAgain = (path: string) => ({
    status: 503,
    location: null,
    cookies: [],
    kept: false,
    again: path,
    tells: false,
  });

  const DESTINATIONS = ["login", "portal", "claim", "checkout"];

  it.each([
    ["the address cannot be read", { data: null, error: { message: "down" } }],
    ["the organization has none", { data: null, error: null }],
    ["the address is no label", { data: "a.b", error: null }],
  ])(
    "asks to try again, and leads to no shared page, when %s",
    async (_label, label) => {
      state.label = label;

      for (const to of DESTINATIONS) {
        const path = handOffPath(SITE_A, RETURN, to);
        const response = await handOff.handOffGET(get(CORE, path));
        await expect(shown(response)).resolves.toEqual(tryAgain(path));
      }
    },
  );

  it("asks to try again when the address takes too long", async () => {
    vi.useFakeTimers();

    try {
      state.label = new Promise(() => {});
      const path = handOffPath(SITE_A, RETURN, "portal");
      const response = handOff.handOffGET(get(CORE, path));
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(shown(await response)).resolves.toEqual(tryAgain(path));
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks to try again when the website cannot be checked, on the shared address only", async () => {
    state.answer = () => ({ data: null, error: { message: "down" } });

    for (const to of DESTINATIONS) {
      const path = handOffPath(SITE_A, RETURN, to);
      const response = await handOff.handOffGET(get(CORE, path));
      await expect(shown(response)).resolves.toEqual(tryAgain(path));
    }

    const portal = handOffPath(SITE_A, RETURN, "portal");
    const own = await handOff.handOffGET(at(TENANT_A, portal));
    expectCoreRedirect(own, "/donor-dashboard");
    expect(own.headers.getSetCookie()).toEqual([]);

    vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);
    const unset = await handOff.handOffGET(get(CORE, portal));
    expectCoreRedirect(unset, "/donor-dashboard");
    expect(unset.headers.getSetCookie()).toEqual([]);
    expect(state.labelsAsked).toEqual([]);
  });

  it("asks for no address for an unknown Site, nor while no zone is set", async () => {
    await handOff.handOffGET(get(CORE, handOffPath(SITE_B, RETURN)));
    vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);

    const response = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_A, RETURN, "portal")),
    );

    expectCoreRedirect(response, "/donor-dashboard");
    expect(entryCookie(response)).not.toBeNull();
    expect(state.labelsAsked).toEqual([]);
  });
});
