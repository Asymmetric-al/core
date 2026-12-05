import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  answer: (() => ({ data: [], error: null })) as (args: {
    p_site_id: string;
    p_host: string | null;
  }) => { data: unknown; error: unknown },
}));

vi.mock("@asym/database/supabase/server", () => ({
  createAnonymousClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.calls.push({ fn, args });
      if (fn !== "check_website_hand_off") throw new Error(fn);
      return state.answer(args as { p_site_id: string; p_host: null });
    },
  }),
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
  if (siteId !== SITE_A) return [];
  return [{ tenant_id: TENANT_A, host_admitted: host === A_NAME }];
}

beforeEach(() => {
  state.calls = [];
  state.answer = ({ p_site_id, p_host }) => ({
    data: bound(p_site_id, p_host),
    error: null,
  });
});

function get(host: string, path: string, cookie?: string) {
  return new Request(`https://${host}${path}`, {
    headers: { host, ...(cookie ? { cookie } : {}) },
  });
}

function handOffPath(site: string, ret: string, to?: string) {
  const params = new URLSearchParams({ site, return: ret });
  if (to) params.set("to", to);
  return `/auth/hand-off?${params.toString()}`;
}

function entryCookie(response: Response): string | null {
  const header = response.headers.get("set-cookie");
  if (!header) return null;
  return header.startsWith(`${handOff.ENTRY_SITE_COOKIE}=`) ? header : null;
}

function cookiePair(response: Response): string {
  return entryCookie(response)!.split(";", 1)[0]!;
}

function expectCoreRedirect(response: Response, location: string) {
  expect([303, 307]).toContain(response.status);
  expect(response.headers.get("location")).toBe(location);
  expect(response.headers.get("cache-control")).toBe("no-store");
}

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
    const cookie = entryCookie(response)!;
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
    expect(
      await handOff.readEntrySite(get(CORE, "/forgot-password", pair)),
    ).toEqual({ siteId: SITE_A, tenantId: TENANT_A });
    const back = await handOff.handOffReturnGET(
      get(CORE, "/auth/hand-off/return", pair),
    );
    expectCoreRedirect(back, "/");
  });
});

describe("GET /auth/hand-off/return revalidates at redirect time", () => {
  async function bind(ret: string, site = SITE_A) {
    const response = await handOff.handOffGET(
      get(CORE, handOffPath(site, ret)),
    );
    return cookiePair(response);
  }

  it("returns to an actual public document on A's active name for entry Site A", async () => {
    const pair = await bind(RETURN);
    state.calls = [];
    const response = await handOff.handOffReturnGET(
      get(CORE, "/auth/hand-off/return", pair),
    );
    expectCoreRedirect(response, RETURN);
    expect(state.calls).toEqual([
      {
        fn: "check_website_hand_off",
        args: { p_site_id: SITE_A, p_host: A_NAME },
      },
    ]);
    expect(entryCookie(response)).toBeNull();
  });

  it.each([
    ["B's valid site", `https://${B_NAME}/about-us`],
    ["an unrelated name", "https://evil.example/"],
  ])("falls back on Core for %s", async (_label, ret) => {
    const pair = await bind(ret);
    const response = await handOff.handOffReturnGET(
      get(CORE, "/auth/hand-off/return", pair),
    );
    expectCoreRedirect(response, "/");
    expect(entryCookie(response)).toBeNull();
  });

  it("falls back on Core when the name, Site or organization stopped being active, or was reassigned, after the hand-off", async () => {
    const pair = await bind(RETURN);
    state.answer = ({ p_site_id }) => ({
      data:
        p_site_id === SITE_A
          ? [{ tenant_id: TENANT_A, host_admitted: false }]
          : [],
      error: null,
    });
    expectCoreRedirect(
      await handOff.handOffReturnGET(get(CORE, "/auth/hand-off/return", pair)),
      "/",
    );
    state.answer = () => ({ data: [], error: null });
    expectCoreRedirect(
      await handOff.handOffReturnGET(get(CORE, "/auth/hand-off/return", pair)),
      "/",
    );
  });

  it("falls back on Core while the check is unavailable, keeping the binding", async () => {
    const pair = await bind(RETURN);
    state.answer = () => ({ data: null, error: { message: "down" } });
    const response = await handOff.handOffReturnGET(
      get(CORE, "/auth/hand-off/return", pair),
    );
    expectCoreRedirect(response, "/");
    expect(entryCookie(response)).toBeNull();
  });

  it("checks a cookie's return URL raw again, so a hand-written cookie gains nothing", async () => {
    const forged = `${handOff.ENTRY_SITE_COOKIE}=v1.${SITE_A}.${Buffer.from(
      `https://${A_NAME}/a/../login`,
    ).toString("base64url")}`;
    const response = await handOff.handOffReturnGET(
      get(CORE, "/auth/hand-off/return", forged),
    );
    expectCoreRedirect(response, "/");
    expect(state.calls).toEqual([]);
  });

  it("falls back on Core with no binding, and refuses on an organization's name", async () => {
    expectCoreRedirect(
      await handOff.handOffReturnGET(get(CORE, "/auth/hand-off/return")),
      "/",
    );
    const refused = await handOff.handOffReturnGET(
      get(A_NAME, "/auth/hand-off/return", await bind(RETURN)),
    );
    expect(refused.status).toBe(404);
  });

  it("a later refused hand-off leaves the earlier binding in place", async () => {
    const pair = await bind(RETURN);
    const refused = await handOff.handOffGET(
      get(CORE, handOffPath(SITE_B, RETURN), pair),
    );
    expect(entryCookie(refused)).toBeNull();
    expect(
      await handOff.readEntrySite(get(CORE, "/forgot-password", pair)),
    ).toEqual({ siteId: SITE_A, tenantId: TENANT_A });
  });
});
