import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  redeem: vi.fn(),
  seal: vi.fn(),
  read: vi.fn(),
  open: vi.fn(),
  consume: vi.fn(),
}));

const probe = vi.hoisted(() => {
  const tokens = new Map<string, boolean>();
  return {
    tokens,
    redemptions: 0,
    issue() {
      const token = `probe_${Math.random().toString(36).slice(2)}${Date.now()}`;
      tokens.set(token, false);
      return token;
    },
    redeemOnce(token: string): boolean {
      if (tokens.get(token) !== false) return false;
      tokens.set(token, true);
      probe.redemptions += 1;
      return true;
    },
  };
});

vi.mock(
  "../../../packages/api/src/auth/doorway-producers",
  async (importActual) => {
    const actual = await importActual<{
      doorwayProducer: (kind: string) => unknown;
    }>();
    const page = await import("../../../packages/api/src/auth/doorway-page");
    const seal = await import("../../../packages/api/src/auth/link-seal");
    const links =
      await import("../../../packages/api/src/identity/protected-links");
    const claimProbe = {
      kind: "claim_probe",
      landing: (context: { path: string; csrf: string }) => ({
        title: "Confirm",
        message: "Press to confirm.",
        form: {
          action: context.path,
          csrf: context.csrf,
          step: "claim",
          button: "Confirm",
        },
      }),
      async act(context: {
        landingId: string;
        nameGeneration: number;
        path: string;
        recoveryPath: string;
      }) {
        const opening = await links.openProtectedLanding(
          seal.landingDigest(context.landingId),
          context.nameGeneration,
          "claim_probe",
        );
        if (opening.status !== "opened") return page.doorwayRefused(context);
        const token = seal.openWithLanding(opening.sealed, context.landingId);
        if (!token || !probe.redeemOnce(token))
          return page.doorwayRefused(context);
        return page.doorwayResponse({ title: "Confirmed", message: "Done." });
      },
    };
    return {
      doorwayProducer: (kind: string) =>
        kind === "claim_probe" ? claimProbe : actual.doorwayProducer(kind),
    };
  },
);

vi.mock("../../../packages/api/src/identity/protected-links", () => ({
  redeemProtectedLink: store.redeem,
  sealProtectedLanding: store.seal,
  readProtectedLanding: store.read,
  openProtectedLanding: store.open,
  consumeProtectedLanding: store.consume,
}));

import { GET, HEAD, POST } from "../../../packages/api/src/auth/doorway";
import {
  landingDigest,
  newLinkSecrets,
  openWithLanding,
  sealWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const ORIGIN = "https://a.example.test";
const NAME = { "x-asym-name-tenant": TENANT, "x-asym-name-generation": "7" };
const POLICY =
  /^default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; script-src 'nonce-([A-Za-z0-9+/]{22}==)'; connect-src 'none'; img-src 'none'; font-src 'none'; media-src 'none'; worker-src 'none'; manifest-src 'none'; style-src 'nonce-\1'; form-action 'self'$/;
const TOKEN_HASH =
  "pkce_4c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f";

const route = (selector: string) => ({ params: Promise.resolve({ selector }) });

function request(
  selector: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
) {
  return new Request(`${ORIGIN}/admin/auth/link/${selector}`, {
    method: init.method ?? "GET",
    headers: { host: "a.example.test", ...NAME, ...init.headers },
    body: init.body,
  });
}

function setCookies(response: Response): string[] {
  return response.headers.getSetCookie();
}

function cookieValue(response: Response, name: string): string | null {
  const line = setCookies(response).find((c) => c.startsWith(`${name}=`));
  return line ? line.slice(name.length + 1).split(";")[0]! : null;
}

async function opened(selector: string) {
  const page = await GET(request(selector), route(selector));
  const csrf = cookieValue(page, "asym_doorway_csrf")!;
  return { page, csrf };
}

function press(
  selector: string,
  fields: Record<string, string>,
  cookies: Record<string, string>,
  headers: Record<string, string> = {},
) {
  return POST(
    request(selector, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded",
        cookie: Object.entries(cookies)
          .map(([k, v]) => `${k}=${v}`)
          .join("; "),
        ...headers,
      },
      body: new URLSearchParams(fields).toString(),
    }),
    route(selector),
  );
}

const PROTECTED_HEADERS = {
  "cache-control": "private, no-store, no-transform, max-age=0",
  "cdn-cache-control": "no-store",
  "vercel-cdn-cache-control": "no-store",
  "referrer-policy": "no-referrer",
};

function expectProtectedHeaders(response: Response) {
  for (const [name, value] of Object.entries(PROTECTED_HEADERS))
    expect(response.headers.get(name), name).toBe(value);
}

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  for (const fn of Object.values(store)) fn.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AL-2671 N4 2a: the protected-action doorway (outbound-communications contract, the protected-action clause)", () => {
  it("answers a selector-only GET with the same inert page for any selector: the exact policy with a fresh nonce, the exact cache and referrer headers, one nonce'd style and script, no external resource and no style attribute; it reads nothing", async () => {
    const { selector } = newLinkSecrets();
    const first = await GET(request(selector), route(selector));
    const second = await GET(request(newLinkSecrets().selector), route("x"));
    expect(first.status).toBe(200);
    expectProtectedHeaders(first);
    const policy = first.headers.get("content-security-policy")!;
    const nonce = POLICY.exec(policy)?.[1];
    expect(nonce).toBeTruthy();
    expect(policy).not.toContain("${nonce}");
    const html = await first.text();
    expect(html.match(/<script nonce="([^"]+)">/g)).toEqual([
      `<script nonce="${nonce}">`,
    ]);
    expect(html.match(/<style nonce="([^"]+)">/g)).toEqual([
      `<style nonce="${nonce}">`,
    ]);
    expect(html).not.toMatch(/\sstyle=|<link|\ssrc=|https?:\/\//);
    expect(html).toContain(`action="/admin/auth/link/${selector}"`);
    const otherNonce = POLICY.exec(
      second.headers.get("content-security-policy")!,
    )?.[1];
    expect(otherNonce).not.toBe(nonce);
    expect(store.redeem).not.toHaveBeenCalled();
    expect(store.read).not.toHaveBeenCalled();
  });

  it("keeps its bootstrap to four things: it reads the verifier from the fragment, rejects anything else, removes the fragment from history and puts the verifier in the form; it never submits, fetches or stores", async () => {
    const { selector } = newLinkSecrets();
    const html = await (await GET(request(selector), route(selector))).text();
    const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(script).toContain("location.hash");
    expect(script).toContain("history.replaceState");
    expect(script).toContain('getElementById("verifier")');
    expect(script).not.toMatch(
      /submit|fetch|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|cookie|location\.(assign|replace|href\s*=)|console|import\(/,
    );
  });

  it("sets only a CSRF cookie on GET, host-only, Secure, HttpOnly and scoped to the exact doorway path; HEAD answers no body and no cookie", async () => {
    const { selector } = newLinkSecrets();
    const page = await GET(request(selector), route(selector));
    const [csrf] = setCookies(page);
    expect(csrf).toMatch(
      new RegExp(
        `^asym_doorway_csrf=[A-Za-z0-9_-]{43}; Path=/admin/auth/link/${selector}; Max-Age=\\d+; Secure; HttpOnly; SameSite=Strict$`,
      ),
    );
    expect(csrf).not.toMatch(/Domain=/i);
    const head = await HEAD(request(selector, { method: "HEAD" }));
    expectProtectedHeaders(head);
    expect(await head.text()).toBe("");
    expect(setCookies(head)).toEqual([]);
    expect(store.redeem).not.toHaveBeenCalled();
  });

  it("is not served with the switch off, or without a verified name", async () => {
    const { selector } = newLinkSecrets();
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    expect((await GET(request(selector), route(selector))).status).toBe(404);
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    const bare = new Request(`${ORIGIN}/admin/auth/link/${selector}`, {
      headers: { host: "a.example.test" },
    });
    expect((await GET(bare, route(selector))).status).toBe(404);
  });

  it.each([
    ["without the CSRF token", { csrf: "" }, {}],
    ["from another origin", {}, { origin: "https://b.example.test" }],
    ["with Sec-Fetch-Site: cross-site", {}, { "sec-fetch-site": "cross-site" }],
    ["with Sec-Fetch-Site: same-site", {}, { "sec-fetch-site": "same-site" }],
    ["as JSON", {}, { "content-type": "application/json" }],
    ["with no Origin", {}, { origin: "" }],
    [
      "with Origin: null from another site",
      {},
      { origin: "null", "sec-fetch-site": "cross-site" },
    ],
    [
      "with Origin: null and no Fetch Metadata",
      {},
      { origin: "null", "sec-fetch-site": "" },
    ],
  ] as const)(
    "refuses a press %s and reads nothing",
    async (_label, fields, headers) => {
      const { selector, verifier } = newLinkSecrets();
      const { csrf } = await opened(selector);
      const response = await press(
        selector,
        { csrf, step: "redeem", verifier, ...fields },
        { asym_doorway_csrf: csrf },
        headers,
      );
      expect(response.status).toBe(403);
      expectProtectedHeaders(response);
      expect(store.redeem).not.toHaveBeenCalled();
    },
  );

  it("accepts the press a browser sends from the doorway's own page, which under no-referrer carries Origin: null with Sec-Fetch-Site: same-origin", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);
    store.redeem.mockResolvedValue({ status: "refused" });
    const response = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
      { origin: "null", "sec-fetch-site": "same-origin" },
    );
    expect(response.status).toBe(410);
    expect(store.redeem).toHaveBeenCalledOnce();
  });

  it("sends a missing, malformed or modified verifier only to the same generic recovery page, and reads nothing", async () => {
    const { selector } = newLinkSecrets();
    const { csrf } = await opened(selector);
    for (const verifier of ["", "short", `${"a".repeat(42)}+`]) {
      const response = await press(
        selector,
        { csrf, step: "redeem", verifier },
        { asym_doorway_csrf: csrf },
      );
      expect(response.status).toBe(400);
      expect(await response.text()).toContain('href="/admin/forgot-password"');
    }
    expect(store.redeem).not.toHaveBeenCalled();
  });

  it("redeems a deliberate press by the verifier's digest alone, reseals the credential under a random landing id held only in a host-only, exact-path cookie, and asks for the producer's step", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);
    store.redeem.mockResolvedValue({
      status: "redeemed",
      kind: "recovery",
      surface: "staff",
      sealed: sealWithVerifier(TOKEN_HASH, selector, verifier),
      landingSeconds: 300,
    });
    store.seal.mockResolvedValue(true);
    const response = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
    );
    expect(response.status).toBe(200);
    expectProtectedHeaders(response);
    const call = store.redeem.mock.calls[0]![0];
    expect(call).toMatchObject({ selector, nameGeneration: 7 });
    expect(call.verifierDigest.equals(verifierDigest(selector, verifier))).toBe(
      true,
    );
    expect(JSON.stringify(call)).not.toContain(verifier);
    const landing = cookieValue(response, "asym_landing")!;
    expect(call.landingDigest.equals(landingDigest(landing))).toBe(true);
    expect(
      setCookies(response).find((c) => c.startsWith("asym_landing=")),
    ).toMatch(
      new RegExp(
        `; Path=/admin/auth/link/${selector}; Max-Age=300; Secure; HttpOnly; SameSite=Lax$`,
      ),
    );
    const [digest, generation, resealed] = store.seal.mock.calls[0]!;
    expect(digest.equals(landingDigest(landing))).toBe(true);
    expect(generation).toBe(7);
    expect(openWithLanding(resealed, landing)).toBe(TOKEN_HASH);
    const html = await response.text();
    expect(html).toContain('name="password"');
    expect(html).not.toContain(verifier);
  });

  it("answers the same landing session's replay with the same step, and any other press of a used link with the replay's page", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);
    const landing = newLinkSecrets().selector;
    store.redeem.mockResolvedValueOnce({
      status: "resumed",
      kind: "recovery",
      surface: "staff",
      landingSeconds: 120,
    });
    const mine = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf, asym_landing: landing },
    );
    expect(mine.status).toBe(200);
    expect(
      store.redeem.mock.calls[0]![0].landingDigest.equals(
        landingDigest(landing),
      ),
    ).toBe(true);
    expect(store.seal).not.toHaveBeenCalled();
    store.redeem.mockResolvedValueOnce({ status: "replayed" });
    const theirs = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
    );
    expect(theirs.status).toBe(409);
    expect(cookieValue(theirs, "asym_landing")).toBeNull();
  });

  it("refuses a link the records refuse (another name, a later generation, expired, used, replaced) with one generic page that tells nothing and clears the landing", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);
    store.redeem.mockResolvedValue({ status: "refused" });
    const response = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
    );
    expect(response.status).toBe(410);
    expectProtectedHeaders(response);
    expect(
      setCookies(response).find((c) => c.startsWith("asym_landing=;")),
    ).toContain("Max-Age=0");
  });

  it("answers an unavailable store with a page that says so and never as refused", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);
    store.redeem.mockRejectedValue(new Error("down"));
    const response = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
    );
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("right now");
  });

  it("carries a later producer shaped like the claim (a database-issued single-use credential and its own redemption command) through the same doorway, with no route, page or token system of its own, and redeems its credential once", async () => {
    const { selector, verifier } = newLinkSecrets();
    const token = probe.issue();
    const { csrf } = await opened(selector);
    store.redeem.mockResolvedValue({
      status: "redeemed",
      kind: "claim_probe",
      surface: "donor_account",
      sealed: sealWithVerifier(token, selector, verifier),
      landingSeconds: 600,
    });
    store.seal.mockResolvedValue(true);
    const landed = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
    );
    expect(landed.status).toBe(200);
    expect(await landed.text()).toContain('value="claim"');
    const landing = cookieValue(landed, "asym_landing")!;
    const resealed = store.seal.mock.calls[0]![2] as Buffer;
    store.read.mockResolvedValue({
      status: "live",
      state: "redeemed",
      kind: "claim_probe",
      surface: "donor_account",
    });
    store.open
      .mockResolvedValueOnce({
        status: "opened",
        recipientUserId: "u",
        sealed: resealed,
      })
      .mockResolvedValue({ status: "open", recipientUserId: "u" });
    const confirmed = await press(
      selector,
      { csrf, step: "claim" },
      { asym_doorway_csrf: csrf, asym_landing: landing },
    );
    expect(confirmed.status).toBe(200);
    expect(await confirmed.text()).toContain("Confirmed");
    const again = await press(
      selector,
      { csrf, step: "claim" },
      { asym_doorway_csrf: csrf, asym_landing: landing },
    );
    expect(again.status).toBe(410);
    expect(probe.redemptions).toBe(1);
    expect(probe.tokens.get(token)).toBe(true);
  });

  it("refuses a producer step without a live landing session", async () => {
    const { selector } = newLinkSecrets();
    const { csrf } = await opened(selector);
    const without = await press(
      selector,
      { csrf, step: "password", password: "a new long phrase" },
      { asym_doorway_csrf: csrf },
    );
    expect(without.status).toBe(410);
    store.read.mockResolvedValue({ status: "refused" });
    const dead = await press(
      selector,
      { csrf, step: "password", password: "a new long phrase" },
      { asym_doorway_csrf: csrf, asym_landing: newLinkSecrets().selector },
    );
    expect(dead.status).toBe(410);
    expect(store.open).not.toHaveBeenCalled();
  });
});

describe("AL-2671 N4 2a: a cleared doorway cookie stays cleared through Next's own cookie merge", () => {
  it("still ends the landing cookie after Next re-reads a route's cookies to add the ones the route set through next/headers", async () => {
    const { ResponseCookies } =
      await import("next/dist/server/web/spec-extension/cookies");
    const { clearLanding } =
      await import("../../../packages/api/src/auth/doorway-page");
    const headers = new Headers();
    headers.append("set-cookie", clearLanding("/admin/auth/link/sss"));
    const merged = new ResponseCookies(headers);
    for (const cookie of merged.getAll()) merged.set(cookie);
    const line = headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("asym_landing="));
    expect(line).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
    expect(line).toContain("Path=/admin/auth/link/sss");
  });
});
