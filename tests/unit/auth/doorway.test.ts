import {
  stubIdentityRequests,
  ExpectedOutageError,
} from "./identity-transport";
import * as doorwayPage from "../../../packages/api/src/auth/doorway-page";
import * as links from "../../../packages/api/src/identity/protected-links";
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  GET,
  HEAD,
  POST,
  postToDoorway,
} from "../../../packages/api/src/auth/doorway";
import {
  landingDigest,
  newLandingId,
  newLinkSecrets,
  openWithLanding,
  sealWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";
import type { LinkContext } from "../../../packages/api/src/auth/link-seal";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sender.example.test");
});

const store = vi.hoisted(() => ({
  press: vi.fn<typeof links.pressProtectedLink>(),
  signIn: vi.fn<typeof links.redeemSignIn>(),
  read: vi.fn<typeof links.readProtectedLanding>(),
  open: vi.fn<typeof links.openProtectedLanding>(),
  confirm: vi.fn(),
  consume: vi.fn(),
  origin: vi.fn(),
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
      if (tokens.get(token) !== false) {
        return false;
      }

      tokens.set(token, true);
      probe.redemptions += 1;

      return true;
    },
  };
});

const claimProbe: doorwayPage.DoorwayProducer = {
  kind: "claim_probe",
  landing: (context) => ({
    title: "Confirm",
    message: "Press to confirm.",
    form: {
      action: context.path,
      csrf: context.csrf,
      step: "claim",
      button: "Confirm",
    },
  }),
  async act(context) {
    const key = {
      selector: context.selector,
      surface: context.surface,
      landingDigest: landingDigest(context.landingId),
      nameGeneration: context.nameGeneration,
    };

    const opening = await links.openProtectedLanding(key, "claim_probe");

    if (opening.status !== "sealed") {
      return doorwayPage.doorwayRefused(context);
    }

    const token = openWithLanding(opening.sealed, context.landingId, {
      tenantId: context.tenantId,
      nameGeneration: context.nameGeneration,
      surface: context.surface,
      kind: "claim_probe",
      selector: context.selector,
    });

    if (!token || !probe.redeemOnce(token)) {
      return doorwayPage.doorwayRefused(context);
    }

    if (
      !(await links.confirmProtectedLanding(
        key,
        "claim_probe",
        opening.recipientUserId,
      ))
    ) {
      return doorwayPage.doorwayRefused(context);
    }

    return doorwayPage.doorwayResponse({
      title: "Confirmed",
      message: "Done.",
    });
  },
};

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const HOST = "app.asymmetric.al";
const ORIGIN = `https://${HOST}`;
const serving = { role: "staff", surface: "staff" };

const POLICY =
  /^default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; script-src 'nonce-([A-Za-z0-9+/]{22}==)'; connect-src 'none'; img-src 'none'; font-src 'none'; media-src 'none'; worker-src 'none'; manifest-src 'none'; style-src 'nonce-\1'; form-action 'self'$/;

const TOKEN_HASH =
  "pkce_4c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f";

const route = (selector: string) => ({ params: Promise.resolve({ selector }) });

function pressing(
  peek: { kind: string; surface: string; sealed: Buffer },
  landingSeconds = 300,
) {
  store.press.mockImplementation(
    async (args: { landingSealed: Buffer | null }) =>
      args.landingSealed === null
        ? { status: "sealable", recipientUserId: null, ...peek }
        : {
            status: "redeemed",
            kind: peek.kind,
            surface: peek.surface,
            landingSeconds,
          },
  );
}

const linkContext = (
  selector: string,
  kind = "recovery",
  surface = "staff",
): LinkContext => ({
  tenantId: TENANT,
  nameGeneration: 0,
  surface,
  kind,
  selector,
});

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
    headers: {
      host: HOST,
      "x-asym-role-class": serving.role,
      ...init.headers,
    },
    body: init.body,
  });
}

function setCookies(response: Response): string[] {
  return response.headers.getSetCookie();
}

function cookieValue(response: Response, name: string): string | null {
  const line = setCookies(response).find((c) => c.startsWith(`${name}=`));

  if (!line) {
    return null;
  }

  const [value] = line.slice(name.length + 1).split(";");
  assert.isDefined(value);

  return value;
}

async function opened(selector: string) {
  const page = await GET(request(selector), route(selector));
  const csrf = cookieValue(page, "asym_doorway_csrf");
  assert.isNotNull(csrf);

  return { page, csrf };
}

function press(
  selector: string,
  fields: Record<string, string>,
  cookies: Record<string, string>,
  headers: Record<string, string> = {},
  handle = POST,
) {
  return handle(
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
  for (const [name, value] of Object.entries(PROTECTED_HEADERS)) {
    expect(response.headers.get(name), name).toBe(value);
  }
}

beforeEach(() => {
  stubIdentityRequests(
    {
      pressProtectedLink: store.press,
      redeemSignIn: store.signIn,
      readProtectedLanding: store.read,
      openProtectedLanding: store.open,
      confirmProtectedLanding: store.confirm,
      consumeProtectedLanding: store.consume,
      readProtectedLinkOrigin: store.origin,
    },
    async (input, init) => {
      const { pathname } = new URL(new Request(input, init).url);

      if (pathname === "/rest/v1/rpc/mail_read_tenant_sender") {
        return Response.json(null);
      }

      return pathname === "/rest/v1/tenants"
        ? Response.json([{ name: "Hope Mission" }])
        : new Response("{}", { status: 503 });
    },
  );
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

  for (const fn of Object.values(store)) {
    fn.mockReset();
  }

  serving.role = "staff";
  serving.surface = "staff";
  store.origin.mockImplementation(async () => ({
    tenantId: TENANT,
    host: HOST,
    surface: serving.surface,
  }));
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
    const policy = first.headers.get("content-security-policy");
    assert.isNotNull(policy);
    const nonce = POLICY.exec(policy)?.[1];
    expect(nonce).toBeTruthy();
    expect(policy).not.toContain(`\${nonce}`);
    const html = await first.text();
    expect(html.match(/<script nonce="([^"]+)">/g)).toEqual([
      `<script nonce="${nonce}">`,
    ]);
    expect(html.match(/<style nonce="([^"]+)">/g)).toEqual([
      `<style nonce="${nonce}">`,
    ]);
    expect(html).not.toMatch(/\sstyle=|<link|\ssrc=|https?:\/\//);
    expect(html).toContain(`action="/admin/auth/link/${selector}"`);

    const otherPolicy = second.headers.get("content-security-policy");
    assert.isNotNull(otherPolicy);
    const otherNonce = POLICY.exec(otherPolicy)?.[1];

    expect(otherNonce).not.toBe(nonce);
    expect(store.press).not.toHaveBeenCalled();
    expect(store.read).not.toHaveBeenCalled();
  });

  it("keeps its bootstrap to four things: it reads the verifier from the fragment, rejects anything else, removes the fragment from history and puts the verifier in the form, whose button works once for each showing of the page; it never submits, fetches or stores", async () => {
    const { selector } = newLinkSecrets();
    const html = await (await GET(request(selector), route(selector))).text();
    const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)?.[1];
    assert.isDefined(script);
    expect(script).toContain("location.hash");
    expect(script).toContain("history.replaceState");
    expect(script).toContain('getElementById("verifier")');
    expect(script).toMatch(/"submit",function\(\)\{s\.disabled=true;\}/);
    expect(script).toMatch(/"pageshow",function\(\)\{s\.disabled=false;\}/);
    expect(script).not.toMatch(
      /\.(?:request)?submit\(|fetch|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|cookie|location\.(assign|replace|href\s*=)|console|import\(/,
    );
  });

  it("sets only a CSRF cookie on GET, host-only, Secure, HttpOnly and scoped to the exact doorway path; HEAD answers no body and no cookie", async () => {
    const { selector } = newLinkSecrets();
    const page = await GET(request(selector), route(selector));
    expect(setCookies(page)).toHaveLength(1);
    const [csrf] = setCookies(page);
    expect(csrf).toMatch(
      new RegExp(
        `^asym_doorway_csrf=[A-Za-z0-9_-]{43}; Path=/admin/auth/link/${selector}; Max-Age=\\d+; Secure; HttpOnly; SameSite=Strict$`,
      ),
    );
    expect(csrf).not.toMatch(/Domain=/i);
    const head = await HEAD(request(selector, { method: "HEAD" }));
    expectProtectedHeaders(head);
    await expect(head.text()).resolves.toBe("");
    expect(setCookies(head)).toEqual([]);
    expect(store.press).not.toHaveBeenCalled();
  });

  it("is not served on an organization's name in either routing mode, nor without a serving surface (N5 part 2)", async () => {
    const { selector } = newLinkSecrets();

    for (const paths of ["", "1"]) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);
      expect(
        (
          await GET(
            request(selector, { headers: { host: "www.hope-mission.org" } }),
            route(selector),
          )
        ).status,
      ).toBe(404);
    }

    const bare = new Request(`${ORIGIN}/admin/auth/link/${selector}`, {
      headers: { host: HOST },
    });

    expect((await GET(bare, route(selector))).status).toBe(404);
    expect(store.origin).not.toHaveBeenCalled();
  });

  it("its direct refusal on an organization's name carries no-store, for GET, HEAD and POST (N5 part 2)", async () => {
    const { selector } = newLinkSecrets();
    const organization = { headers: { host: "www.hope-mission.org" } };

    for (const response of [
      await GET(request(selector, organization), route(selector)),
      await HEAD(request(selector, organization)),
      await POST(
        request(selector, { ...organization, method: "POST", body: "csrf=x" }),
        route(selector),
      ),
    ]) {
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      await expect(response.text()).resolves.toBe("");
    }

    expect(store.press).not.toHaveBeenCalled();
  });

  it("refuses a press on a Core host or surface other than the stored link's, or of no stored link, before it presses (N5 part 2)", async () => {
    for (const stored of [
      null,
      { tenantId: TENANT, host: "field.asymmetric.al", surface: "staff" },
      { tenantId: TENANT, host: HOST, surface: "missionary" },
    ]) {
      store.origin.mockResolvedValueOnce(stored);
      const { selector, verifier } = newLinkSecrets();
      const { csrf } = await opened(selector);

      const response = await press(
        selector,
        { csrf, step: "redeem", verifier },
        { asym_doorway_csrf: csrf },
      );

      expect(response.status, JSON.stringify(stored)).toBe(410);
      expect(store.origin).toHaveBeenLastCalledWith(selector);
    }

    expect(store.press).not.toHaveBeenCalled();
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
      expect(store.press).not.toHaveBeenCalled();
    },
  );

  it("accepts the press a browser sends from the doorway's own page, which under no-referrer carries Origin: null with Sec-Fetch-Site: same-origin", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);
    store.press.mockResolvedValue({ status: "refused" });

    const response = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
      { origin: "null", "sec-fetch-site": "same-origin" },
    );

    expect(response.status).toBe(410);
    expect(store.press).toHaveBeenCalledOnce();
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
      await expect(response.text()).resolves.toContain(
        'href="/admin/forgot-password"',
      );
    }

    expect(store.press).not.toHaveBeenCalled();
  });

  it("redeems a deliberate press by the verifier's digest alone, reseals the credential under a random landing id held only in a host-only, exact-path cookie, and asks for the producer's step", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);
    pressing(
      {
        kind: "recovery",
        surface: "staff",
        sealed: sealWithVerifier(TOKEN_HASH, verifier, linkContext(selector)),
      },
      300,
    );

    const response = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
    );

    expect(response.status).toBe(200);
    expectProtectedHeaders(response);
    const firstCall = store.press.mock.calls[0];
    assert.isDefined(firstCall);
    const call = firstCall[0];
    expect(call).toMatchObject({
      selector,
      surface: "staff",
      nameGeneration: 0,
      existingLandingDigest: null,
    });
    expect(call.verifierDigest.equals(verifierDigest(selector, verifier))).toBe(
      true,
    );
    expect(JSON.stringify(call)).not.toContain(verifier);
    const landing = cookieValue(response, "asym_landing");
    assert.isNotNull(landing);
    expect(call.newLandingDigest.equals(landingDigest(landing))).toBe(true);
    expect(
      setCookies(response).find((c) => c.startsWith("asym_landing=")),
    ).toMatch(
      new RegExp(
        `; Path=/admin/auth/link/${selector}; Max-Age=300; Secure; HttpOnly; SameSite=Lax$`,
      ),
    );
    expect(call.landingSealed).toBeNull();
    const secondCall = store.press.mock.calls[1];
    assert.isDefined(secondCall);
    const sealing = secondCall[0];
    expect(sealing).toMatchObject({
      selector,
      surface: "staff",
      nameGeneration: 0,
      existingLandingDigest: null,
    });
    expect(sealing.newLandingDigest.equals(landingDigest(landing))).toBe(true);
    const resealed = sealing.landingSealed;
    assert.isNotNull(resealed);
    expect(store.press).toHaveBeenCalledTimes(2);
    expect(openWithLanding(resealed, landing, linkContext(selector))).toBe(
      TOKEN_HASH,
    );
    const html = await response.text();
    expect(html).toContain('name="password"');
    expect(html).not.toContain(verifier);
  });

  it("answers the same landing session's replay with the same step, and any other press of a used link with the replay's page", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);
    const landing = newLinkSecrets().selector;
    store.press.mockResolvedValueOnce({
      status: "resumed",
      recipientUserId: null,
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
    const firstCall1 = store.press.mock.calls[0];
    assert.isDefined(firstCall1);
    const { existingLandingDigest } = firstCall1[0];
    assert.isNotNull(existingLandingDigest);
    expect(existingLandingDigest.equals(landingDigest(landing))).toBe(true);
    expect(cookieValue(mine, "asym_landing")).toBe(landing);
    expect(store.press).toHaveBeenCalledOnce();
    store.press.mockResolvedValueOnce({ status: "replayed" });

    const theirs = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
    );

    expect(theirs.status).toBe(409);
    expect(
      setCookies(theirs).find((c) => c.startsWith("asym_landing=;")),
      "a terminal 409 leaves no stale landing (fix round F5)",
    ).toContain("Max-Age=0");
  });

  it("never adopts a landing cookie the browser already holds on a fresh redemption: the server mints the landing, seals under it and sets it (fix round F2)", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);
    const planted = newLandingId();
    pressing(
      {
        kind: "recovery",
        surface: "staff",
        sealed: sealWithVerifier(TOKEN_HASH, verifier, linkContext(selector)),
      },
      300,
    );

    const response = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf, asym_landing: planted },
    );

    expect(response.status).toBe(200);
    const firstCall2 = store.press.mock.calls[0];
    assert.isDefined(firstCall2);
    const call = firstCall2[0];
    assert.isNotNull(call.existingLandingDigest);
    expect(call.existingLandingDigest.equals(landingDigest(planted))).toBe(
      true,
    );
    expect(call.newLandingDigest.equals(landingDigest(planted))).toBe(false);
    const landing = cookieValue(response, "asym_landing");
    assert.isNotNull(landing);
    expect(landing).not.toBe(planted);
    expect(call.newLandingDigest.equals(landingDigest(landing))).toBe(true);
    const secondCall1 = store.press.mock.calls[1];
    assert.isDefined(secondCall1);
    const sealing = secondCall1[0];
    expect(sealing.newLandingDigest.equals(landingDigest(landing))).toBe(true);
    const resealed = sealing.landingSealed;
    assert.isNotNull(resealed);
    expect(
      openWithLanding(resealed, planted, linkContext(selector)),
    ).toBeNull();
    expect(openWithLanding(resealed, landing, linkContext(selector))).toBe(
      TOKEN_HASH,
    );
  });

  it.each([
    ["/admin", "staff"],
    ["/missionary", "missionary"],
    ["", "donor_account"],
  ] as const)(
    "on %j names its own surface (%s) and the route's selector on every call, so a landing cookie answers only on its own link (fix round F2, F3)",
    async (base, surface) => {
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      serving.role = surface === "donor_account" ? "donor" : surface;
      serving.surface = surface;
      const { selector, verifier } = newLinkSecrets();
      const { csrf } = await opened(selector);
      store.press.mockResolvedValue({ status: "refused" });
      await press(
        selector,
        { csrf, step: "redeem", verifier },
        { asym_doorway_csrf: csrf },
      );
      const firstCall3 = store.press.mock.calls[0];
      assert.isDefined(firstCall3);
      expect(firstCall3[0]).toMatchObject({
        selector,
        surface,
      });
      const landing = newLandingId();
      store.read.mockResolvedValue({ status: "refused" });
      const other = newLinkSecrets().selector;

      const elsewhere = await press(
        other,
        { csrf, step: "password", password: "a new long phrase" },
        { asym_doorway_csrf: csrf, asym_landing: landing },
      );

      expect(elsewhere.status).toBe(410);
      expect(
        setCookies(elsewhere).find((c) => c.startsWith("asym_landing=;")),
      ).toContain("Max-Age=0");
      const firstCall4 = store.read.mock.calls[0];
      assert.isDefined(firstCall4);
      const key = firstCall4[0];
      expect(key).toMatchObject({
        selector: other,
        surface,
        nameGeneration: 0,
      });
      expect(key.landingDigest.equals(landingDigest(landing))).toBe(true);
      expect(store.open).not.toHaveBeenCalled();
    },
  );

  it("refuses a redemption whose record names another surface than the route's, and seals nothing (fix round F3)", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);
    pressing(
      {
        kind: "recovery",
        surface: "missionary",
        sealed: sealWithVerifier(
          TOKEN_HASH,
          verifier,
          linkContext(selector, "recovery", "missionary"),
        ),
      },
      300,
    );

    const response = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
    );

    expect(response.status).toBe(410);
    expect(store.press).toHaveBeenCalledOnce();
  });

  it("spends nothing when the sealing press fails: the link stays pressable and the next press lands (issue 2877 item 21)", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);

    const sealed = sealWithVerifier(
      TOKEN_HASH,
      verifier,
      linkContext(selector),
    );

    store.press
      .mockResolvedValueOnce({
        status: "sealable",
        recipientUserId: null,
        kind: "recovery",
        surface: "staff",
        sealed,
      })
      .mockRejectedValueOnce(new ExpectedOutageError("store down"));

    const down = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
    );

    expect(down.status).toBe(503);
    expect(cookieValue(down, "asym_landing")).toBeNull();
    pressing({ kind: "recovery", surface: "staff", sealed });

    const again = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
    );

    expect(again.status).toBe(200);
    expect(cookieValue(again, "asym_landing")).not.toBeNull();
  });

  it("answers a press that lost the race between its read and its sealing as a replay, and clears the landing", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);
    store.press
      .mockResolvedValueOnce({
        status: "sealable",
        recipientUserId: null,
        kind: "recovery",
        surface: "staff",
        sealed: sealWithVerifier(TOKEN_HASH, verifier, linkContext(selector)),
      })
      .mockResolvedValueOnce({ status: "replayed" });

    const lost = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
    );

    expect(lost.status).toBe(409);
    expect(
      setCookies(lost).find((c) => c.startsWith("asym_landing=;")),
    ).toContain("Max-Age=0");
  });

  it("refuses a link the records refuse (another name, a later generation, expired, used, replaced) with one generic page that tells nothing and clears the landing", async () => {
    const { selector, verifier } = newLinkSecrets();
    const { csrf } = await opened(selector);
    store.press.mockResolvedValue({ status: "refused" });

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
    store.press.mockRejectedValue(new ExpectedOutageError("down"));

    const response = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
    );

    expect(response.status).toBe(503);
    await expect(response.text()).resolves.toContain("right now");
  });

  it("carries a later producer shaped like the claim (a database-issued single-use credential and its own redemption command) through the same doorway, with no route, page or token system of its own, and redeems its credential once", async () => {
    const { selector, verifier } = newLinkSecrets();

    const withProbe: typeof POST = (input, params) =>
      postToDoorway(input, params, (kind) =>
        kind === claimProbe.kind ? claimProbe : doorwayProducer(kind),
      );

    const token = probe.issue();
    const { csrf } = await opened(selector);
    pressing(
      {
        kind: "claim_probe",
        surface: "staff",
        sealed: sealWithVerifier(
          token,
          verifier,
          linkContext(selector, "claim_probe"),
        ),
      },
      600,
    );

    const landed = await press(
      selector,
      { csrf, step: "redeem", verifier },
      { asym_doorway_csrf: csrf },
      {},
      withProbe,
    );

    expect(landed.status).toBe(200);
    await expect(landed.text()).resolves.toContain('value="claim"');
    const landing = cookieValue(landed, "asym_landing");
    assert.isNotNull(landing);
    const secondCall2 = store.press.mock.calls[1];
    assert.isDefined(secondCall2);
    const resealed = secondCall2[0].landingSealed;
    assert.isNotNull(resealed);
    store.read.mockResolvedValue({
      status: "live",
      state: "redeemed",
      kind: "claim_probe",
      surface: "staff",
    });
    store.open
      .mockResolvedValueOnce({
        status: "sealed",
        awaitsConfirmation: false,
        recipientUserId: "u",
        sealed: resealed,
      })
      .mockResolvedValue({ status: "open", recipientUserId: "u" });
    store.confirm.mockResolvedValue(true);

    const confirmed = await press(
      selector,
      { csrf, step: "claim" },
      { asym_doorway_csrf: csrf, asym_landing: landing },
      {},
      withProbe,
    );

    expect(confirmed.status).toBe(200);
    await expect(confirmed.text()).resolves.toContain("Confirmed");

    const again = await press(
      selector,
      { csrf, step: "claim" },
      { asym_doorway_csrf: csrf, asym_landing: landing },
      {},
      withProbe,
    );

    expect(again.status).toBe(410);
    expect(probe.redemptions).toBe(1);
    expect(probe.tokens.get(token)).toBe(true);
  });

  it("opens a donor link on every address of its own organization and on no other", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    serving.role = "donor";
    serving.surface = "donor_account";
    store.press.mockResolvedValue({ status: "refused" });
    store.signIn.mockResolvedValue({ status: "refused" });

    const shared = "donor.asymmetric.al";
    const now = "hope.donor.asymmetric.al";
    const before = "give-hope.donor.asymmetric.al";
    const other = "harbor.donor.asymmetric.al";
    const OTHER_TENANT = "2f1e2d3c-4b5a-4968-8776-655443322110";

    const pressedAt = async (
      linkHost: string,
      host: string,
      tenant: string | null,
    ) => {
      store.press.mockClear();
      store.origin.mockResolvedValue({
        tenantId: TENANT,
        host: linkHost,
        surface: "donor_account",
      });

      const { selector, verifier } = newLinkSecrets();
      const { csrf } = await opened(selector);

      const place = { host, origin: `https://${host}` };

      const csrfName =
        tenant !== null && process.env.DONOR_ACCOUNT_ZONE
          ? "doorway-csrf"
          : "asym_doorway_csrf";

      const response = await press(
        selector,
        { csrf, step: "redeem", verifier },
        { [csrfName]: csrf },
        tenant === null ? place : { ...place, "x-asym-account-tenant": tenant },
      );

      expect(response.status).toBe(410);

      return store.press.mock.calls.length > 0;
    };

    await expect(pressedAt(shared, shared, null)).resolves.toBe(true);
    await expect(pressedAt(now, now, TENANT)).resolves.toBe(true);
    await expect(pressedAt(before, now, TENANT)).resolves.toBe(true);
    await expect(pressedAt(shared, now, TENANT)).resolves.toBe(true);
    await expect(pressedAt(now, shared, null)).resolves.toBe(false);
    await expect(pressedAt(now, other, OTHER_TENANT)).resolves.toBe(false);
    await expect(pressedAt(shared, other, OTHER_TENANT)).resolves.toBe(false);
    await expect(pressedAt(now, other, "no-id")).resolves.toBe(false);

    vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);
    await expect(pressedAt(shared, HOST, TENANT)).resolves.toBe(false);
  });

  it("offers the claim page on a repeated donor claim submission even after the landing has been spent", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    serving.role = "donor";
    serving.surface = "donor_account";
    const { selector } = newLinkSecrets();
    const { csrf } = await opened(selector);
    store.read.mockResolvedValue({ status: "refused" });

    for (const landing of [newLandingId(), null]) {
      const response = await press(
        selector,
        { csrf, step: "claim" },
        { asym_doorway_csrf: csrf, ...(landing && { asym_landing: landing }) },
      );

      expect(response.status).toBe(410);
      expectProtectedHeaders(response);
      expect(cookieValue(response, "asym_landing")).toBe("");
      expect(response.headers.get("location")).toBeNull();
      const html = await response.text();
      expect(html).toContain('href="/auth/claim">Check your request</a>');
      expect(html).not.toMatch(/forgot-password|donor-dashboard|<form/);
    }

    expect(store.open).not.toHaveBeenCalled();
  });

  it.each([
    ["staff", "/admin", "claim"],
    ["staff", "/admin", "prove"],
    ["missionary", "/missionary", "prove"],
    ["donor", "", "password"],
  ] as const)(
    "keeps password recovery on the %s surface under %j for a refused %s step",
    async (role, base, step) => {
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      serving.role = role;
      serving.surface = role === "donor" ? "donor_account" : role;
      const { selector } = newLinkSecrets();
      const { csrf } = await opened(selector);

      const response = await press(
        selector,
        { csrf, step },
        { asym_doorway_csrf: csrf },
      );

      expect(response.status).toBe(410);
      await expect(response.text()).resolves.toContain(
        `href="${base}/forgot-password"`,
      );
    },
  );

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

    for (const cookie of merged.getAll()) {
      merged.set(cookie);
    }

    const line = headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("asym_landing="));

    expect(line).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
    expect(line).toContain("Path=/admin/auth/link/sss");
  });
});
