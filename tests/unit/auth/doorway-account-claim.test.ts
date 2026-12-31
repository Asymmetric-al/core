import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { NextRequest } from "next/server";
import { z } from "zod";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import {
  assert,
  afterEach,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST } from "../../../packages/api/src/auth/doorway";
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import {
  landingDigest,
  newLandingId,
  newLinkSecrets,
  sealWithLanding,
  sealWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-links-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://links.example.test");
});

let sessionUser: { id: string; email: string } | null = null;
let sessionDown = false;
let othersDown = false;
let claims: { status: string }[] | null = [];
let pressed: string | null = null;

const h = {
  press: vi.fn<(args: unknown) => Record<string, string | number | null>>(),
  open: vi.fn<() => Promise<ReturnType<typeof opening> | { status: string }>>(),
  confirm:
    vi.fn<(key: unknown, kind: string, userId: string) => Promise<boolean>>(),
  consume:
    vi.fn<(key: unknown, kind: string, userId: string) => Promise<boolean>>(),
  advance: vi.fn(),
  answer:
    vi.fn<(name: string, args: unknown) => { data: unknown; error: unknown }>(),
  order: new Array<string>(),
  calls: new Array<{
    name: string;
    args: unknown;
    headers: Record<string, string>;
  }>(),
};

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";

const USER = {
  id: "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d",
  email: "giver@example.test",
};

const SOMEONE = {
  id: "7b0e4c1a-9d2f-4e6b-8a3c-5f1d2e0b9a47",
  email: "else@example.test",
};

const OTHER_ACCOUNT_MESSAGE =
  "This link is for another account. Sign out, sign in with the account it was sent to, then open the link in your email again.";

const TOKEN = "t".repeat(43);
const SELECTOR = "s".repeat(43);
const CSRF = "c".repeat(43);
const HOST = "give.asymmetric.al";
const LANDING = newLandingId();

function context(cookie = "") {
  return {
    request: new Request(`https://donor.example.test/auth/link/${SELECTOR}`, {
      method: "POST",
      headers: { "x-asym-front-visitor": "198.51.100.40", cookie },
    }),
    selector: SELECTOR,
    path: `/auth/link/${SELECTOR}`,
    recoveryPath: "/forgot-password",
    tenantId: TENANT,
    nameGeneration: 0,
    surface: "donor_account" as const,
    landingId: LANDING,
    csrf: CSRF,
  };
}

const opening = (awaitsConfirmation = false) => ({
  status: "sealed",
  recipientUserId: USER.id,
  sealed: sealWithLanding(TOKEN, LANDING, {
    tenantId: TENANT,
    nameGeneration: 0,
    surface: "donor_account",
    kind: "account_claim",
    selector: SELECTOR,
  }),
  awaitsConfirmation,
});

const form = (fields: Record<string, string>) => new URLSearchParams(fields);

function producer() {
  const result = doorwayProducer("account_claim");
  assert.isDefined(result);

  return result;
}

const clearsLanding = (response: Response) =>
  response.headers
    .getSetCookie()
    .some((cookie) => cookie.startsWith("asym_landing=;"));

const session = Buffer.from(
  JSON.stringify({
    access_token: "unit-session",
    refresh_token: "unit-refresh",
    expires_at: 4_102_444_800,
  }),
).toString("base64url");

aroundEach(async (runTest) => {
  const request = new NextRequest("https://donor.example.test/", {
    headers: {
      host: "donor.example.test",
      cookie: `__Host-sb-example-auth-token=base64-${session}`,
    },
  });

  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  const work = createWorkStore({
    page: "/page",
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: {
        default: { stale: 300, revalidate: 900, expire: 3600 },
      },
      staticPageGenerationTimeout: 60,
      cacheComponents: true,
      validationLevel: "warning",
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 50,
        durableUseCacheEntries: false,
      },
      waitUntil: undefined,
      onClose: () => {},
      onAfterTaskError: undefined,
    },
  });

  await workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, runTest),
  );
});

const unexpected: string[] = [];

const landing = z.strictObject({
  p_selector: z.literal(SELECTOR),
  p_surface: z.literal("donor_account"),
  p_landing_digest: z.literal(`\\x${landingDigest(LANDING).toString("hex")}`),
  p_name_generation: z.literal(0),
  p_kind: z.literal("account_claim"),
});

const recipient = landing.extend({ p_recipient_user_id: z.literal(USER.id) });
const epoch = z.strictObject({ p_user_id: z.literal(USER.id) });
const RPC = "POST https://links.example.test/rest/v1/rpc/";

const pressedLanding = z.strictObject({
  p_selector: z.string().refine((selector) => selector === pressed),
  p_surface: z.literal("donor_account"),
  p_landing_digest: z.string().startsWith("\\x"),
  p_name_generation: z.literal(0),
  p_kind: z.literal("account_claim"),
});

async function linkResponse(endpoint: string, args: unknown) {
  if (endpoint === `${RPC}protected_link_origin`) {
    return Response.json([
      { tenant_id: TENANT, host: HOST, surface: "donor_account" },
    ]);
  }

  if (endpoint === `${RPC}press_protected_link`) {
    return Response.json(h.press(args));
  }

  if (
    endpoint === `${RPC}open_protected_landing` &&
    (landing.safeParse(args).success || pressedLanding.safeParse(args).success)
  ) {
    const opened = await h.open();

    return "sealed" in opened
      ? Response.json({
          status: opened.status,
          recipient_user_id: opened.recipientUserId,
          sealed_credential: opened.sealed.toString("base64"),
          awaits_confirmation: opened.awaitsConfirmation,
        })
      : Response.json(opened);
  }

  const advanced = epoch.safeParse(args);

  if (endpoint === `${RPC}advance_login_link_epoch` && advanced.success) {
    await h.advance(advanced.data.p_user_id);

    return Response.json(true);
  }

  const parsed = recipient.safeParse(args);

  if (parsed.success) {
    const { p_kind: kind, p_recipient_user_id: userId, ...key } = parsed.data;

    if (endpoint === `${RPC}confirm_protected_landing`) {
      try {
        const confirmed = await h.confirm(key, kind, userId);

        return Response.json({ status: confirmed ? "opened" : "refused" });
      } catch {
        return Response.json({ message: "Unavailable" }, { status: 500 });
      }
    }

    if (endpoint === `${RPC}consume_protected_landing`) {
      const used = await h.consume(key, kind, userId);

      return Response.json({ status: used ? "landed" : "refused" });
    }
  }

  unexpected.push(endpoint);
  throw new Error("Unexpected landing request");
}

async function send(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const endpoint = `${request.method} ${request.url}`;

  if (
    request.headers.get("apikey") === "fixture-links-key" &&
    request.headers.get("authorization") === "Bearer fixture-links-key" &&
    endpoint.startsWith(RPC)
  ) {
    return await linkResponse(endpoint, await request.json());
  }

  if (
    request.headers.get("apikey") === "anon-key" &&
    request.headers.get("authorization") === "Bearer unit-session"
  ) {
    if (endpoint === "GET https://example.supabase.co/auth/v1/user") {
      if (sessionDown) {
        return Response.json({ message: "Unavailable" }, { status: 503 });
      }

      return sessionUser
        ? Response.json(sessionUser)
        : Response.json({ message: "Signed out" }, { status: 403 });
    }

    if (
      endpoint ===
      "POST https://example.supabase.co/auth/v1/logout?scope=others"
    ) {
      h.order.push("others");

      return othersDown
        ? Response.json({ message: "Unavailable" }, { status: 503 })
        : new Response(null, { status: 204 });
    }

    if (
      endpoint ===
      "POST https://example.supabase.co/rest/v1/rpc/account_claim_status"
    ) {
      await expect(request.json()).resolves.toEqual({ p_tenant_id: TENANT });
      expect(request.headers.get("x-asym-tenant")).toBe(TENANT);

      return claims === null
        ? Response.json({ message: "Unavailable" }, { status: 500 })
        : Response.json(claims);
    }

    if (
      endpoint ===
      "POST https://example.supabase.co/rest/v1/rpc/redeem_account_claim"
    ) {
      const name = "redeem_account_claim";
      const args: unknown = await request.json();

      const headers = Object.fromEntries(
        [...request.headers].filter(([key]) => key.startsWith("x-asym-")),
      );

      h.calls.push({ name, args, headers });
      h.order.push(name);
      const { data, error } = h.answer(name, args);

      return error === null
        ? Response.json(data)
        : Response.json(error, { status: 500 });
    }
  }

  unexpected.push(endpoint);
  throw new Error(`Unexpected provider request: ${endpoint}`);
}

beforeEach(() => {
  vi.stubGlobal("fetch", send);
  stubSupabasePublicEnv();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
  h.calls.length = 0;
  h.order.length = 0;

  for (const fn of [
    h.press,
    h.open,
    h.confirm,
    h.consume,
    h.advance,
    h.answer,
  ]) {
    fn.mockReset();
  }

  sessionUser = USER;
  sessionDown = false;
  othersDown = false;
  claims = [];
  pressed = null;
  h.open.mockResolvedValue(opening());
  h.confirm.mockImplementation(async () => {
    h.order.push("confirm");

    return true;
  });
  h.consume.mockImplementation(async () => {
    h.order.push("use");

    return true;
  });
  h.advance.mockResolvedValue(true);
  h.answer.mockReturnValue({
    data: { status: "linked" },
    error: null,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
  vi.unstubAllEnvs();
});

describe("AL-2678 WP5 claim B: the claim link's landing step", () => {
  it("is a doorway kind of its own", () => {
    expect(producer()).toBeDefined();
    expect(producer().kind).toBe("account_claim");
  });

  it("asks the login signed in here only to add the history, with no password, a signed-out browser to sign in with that login first, and anyone else to sign out and continue", async () => {
    const view = await producer().landing(context());
    expect(view.title).toBe("Add your giving history");
    expect(view.form).toMatchObject({
      step: "claim",
      button: "Add your giving history",
    });
    expect(view.form?.password).toBeUndefined();

    sessionUser = null;
    const signIn = await producer().landing(context());
    expect(signIn.form).toBeUndefined();
    expect(signIn.link).toEqual({ href: "/login", label: "Sign in" });

    sessionUser = SOMEONE;
    await expect(producer().landing(context())).resolves.toEqual({
      title: "You’re signed in with a different account",
      message: OTHER_ACCOUNT_MESSAGE,
      form: {
        action: `/auth/link/${SELECTOR}`,
        csrf: CSRF,
        step: "switch",
        button: "Sign out and continue",
      },
    });

    sessionDown = true;
    const down = await producer().landing(context());
    expect(down.title).toBe("We can’t open this link right now");
    expect(h.calls).toEqual([]);
  });

  it("refuses a landing the store refuses, or one that still awaits its login's confirmation, and offers a new claim link rather than a password reset", async () => {
    for (const refused of [{ status: "refused" }, opening(true)]) {
      h.open.mockResolvedValue(refused);
      const view = await producer().landing(context());
      expect(view.title).toBe("This link can’t be used");
      expect(view.link?.href).toBe("/auth/claim");
      expect(
        (await producer().act(context(), form({ step: "claim" }))).status,
      ).toBe(410);
    }

    expect(h.calls).toEqual([]);
  });

  it("redeems the sealed token as the signed-in login, in the link's own organization, then confirms and uses the landing and goes to the donor home", async () => {
    const response = await producer().act(context(), form({ step: "claim" }));
    expect(h.calls).toEqual([
      {
        name: "redeem_account_claim",
        args: { p_tenant_id: TENANT, p_token: TOKEN },
        headers: { "x-asym-tenant": TENANT },
      },
    ]);
    expect(h.order).toEqual([
      "others",
      "redeem_account_claim",
      "confirm",
      "use",
    ]);
    expect(h.confirm).toHaveBeenCalledWith(
      expect.anything(),
      "account_claim",
      USER.id,
    );
    expect(h.consume).toHaveBeenCalledWith(
      expect.anything(),
      "account_claim",
      USER.id,
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/donor-dashboard");
    expect(clearsLanding(response)).toBe(true);
  });

  describe("with a gift kept from registration (FR-102)", () => {
    const FUND = "40000000-0000-4000-8000-000000000001";
    const SITE = "a1a1a1a1-0000-4000-8000-000000000001";
    const encoded = (text: string) => Buffer.from(text).toString("base64url");

    it("goes back to that gift, for the entry Site, and ends the kept gift", async () => {
      const response = await producer().act(
        context(
          `asym-entry-site=v1.${SITE}.; asym-entry-gift=${encoded(`/checkout?fund_id=${FUND}&amount=25.00&coverFees=1`)}`,
        ),
        form({ step: "claim" }),
      );

      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(
        `/checkout?fund_id=${FUND}&amount=25.00&coverFees=1&sourceSiteId=${SITE}`,
      );
      expect(clearsLanding(response)).toBe(true);
      expect(response.headers.getSetCookie()).toContain(
        "asym-entry-gift=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax",
      );
    });

    it.each([
      `https://evil.test/checkout?fund_id=${FUND}`,
      `//evil.test/checkout?fund_id=${FUND}`,
      ["javascript", "alert(1)"].join(":"),
      "/no-access",
    ])("ignores a kept value it would not have written: %s", async (value) => {
      const response = await producer().act(
        context(`asym-entry-gift=${encoded(value)}`),
        form({ step: "claim" }),
      );

      expect(response.headers.get("location")).toBe("/donor-dashboard");
    });

    it("a refused redemption goes nowhere and keeps the gift", async () => {
      h.answer.mockReturnValue({ data: { status: "refused" }, error: null });

      const response = await producer().act(
        context(
          `asym-entry-gift=${encoded(`/checkout?fund_id=${FUND}&coverFees=0`)}`,
        ),
        form({ step: "claim" }),
      );

      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.getSetCookie().join("\n")).not.toContain(
        "asym-entry-gift",
      );
    });
  });

  it.each(["expired", "unavailable"])(
    "keeps a committed redemption successful when landing confirmation is %s",
    async (failure) => {
      if (failure === "expired") {
        h.confirm.mockResolvedValue(false);
      } else {
        h.confirm.mockRejectedValue(new Error("unavailable"));
      }

      h.consume.mockResolvedValue(false);
      const response = await producer().act(context(), form({ step: "claim" }));
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("/donor-dashboard");
      expect(clearsLanding(response)).toBe(true);
      expect(h.consume).toHaveBeenCalledOnce();
      expect(h.advance.mock.calls).toEqual(
        failure === "unavailable" ? [[USER.id]] : [],
      );
    },
  );

  it("answers a refused redemption with the neutral refusal, linking nothing and keeping no way home", async () => {
    h.answer.mockReturnValue({
      data: { status: "refused" },
      error: null,
    });
    const response = await producer().act(context(), form({ step: "claim" }));
    expect(response.status).toBe(410);
    expect(response.headers.get("location")).toBeNull();
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.consume).not.toHaveBeenCalled();
  });

  it("lets the recipient check the claim after a lost reply without accepting a refused retry", async () => {
    h.answer
      .mockReturnValueOnce({ data: null, error: { message: "Lost reply" } })
      .mockReturnValueOnce({ data: { status: "refused" }, error: null });
    const submit = () => producer().act(context(), form({ step: "claim" }));
    const lost = await submit();
    expect(lost.status).toBe(503);
    expect(clearsLanding(lost)).toBe(false);

    const retry = await submit();
    expect(retry.status).toBe(410);
    expect(clearsLanding(retry)).toBe(true);
    expect(retry.headers.get("location")).toBeNull();
    const html = await retry.text();
    expect(html).toContain('href="/auth/claim">Check your request</a>');
    expect(html).not.toMatch(/donor-dashboard|already_redeemed|verified/);
    expect(h.order).toEqual([
      "others",
      "redeem_account_claim",
      "others",
      "redeem_account_claim",
    ]);
    expect(h.advance).not.toHaveBeenCalled();
  });

  describe("when the giving history is on the account already, as after signing in by mail (FR-59)", () => {
    const CONNECTED = {
      title: "A record of your giving is already on your account",
      message:
        "You don’t need this link any more. If a gift is missing, contact the organization.",
      link: { href: "/donor-dashboard", label: "Go to your giving" },
    };

    it("says so when the link is opened, asks for nothing and ends no other session", async () => {
      claims = [{ status: "expired" }, { status: "verified" }];
      await expect(producer().landing(context())).resolves.toEqual(CONNECTED);
      expect(h.order).toEqual([]);
    });

    it("says so when the button is pressed after it was added elsewhere, and keeps no way back to the button", async () => {
      claims = [{ status: "verified" }];
      h.answer.mockReturnValue({ data: { status: "refused" }, error: null });
      const response = await producer().act(context(), form({ step: "claim" }));
      expect(response.status).toBe(200);
      expect(clearsLanding(response)).toBe(true);
      const html = await response.text();
      expect(html).toContain(`<h1>${CONNECTED.title}</h1>`);
      expect(html).toContain(
        '<a href="/donor-dashboard">Go to your giving</a>',
      );
      expect(html).not.toContain("<form");
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.consume).not.toHaveBeenCalled();
    });

    it.each([
      ["another claim is still open or was refused", [{ status: "expired" }]],
      ["it cannot be read", null],
    ])("claims nothing of the kind when %s", async (_when, known) => {
      claims = known;
      const view = await producer().landing(context());
      expect(view.form?.step).toBe("claim");
      h.answer.mockReturnValue({ data: { status: "refused" }, error: null });
      const response = await producer().act(context(), form({ step: "claim" }));
      expect(response.status).toBe(410);
    });

    it("tells nobody but the account the link was sent to", async () => {
      claims = [{ status: "verified" }];

      for (const someone of [null, SOMEONE]) {
        sessionUser = someone;
        const view = await producer().landing(context());
        expect(view.title).not.toBe(CONNECTED.title);
      }
    });
  });

  it("adds nothing while the login's other sessions can't be ended, and finishes on the next try (AL-2671)", async () => {
    othersDown = true;
    const response = await producer().act(context(), form({ step: "claim" }));
    expect(response.status).toBe(503);
    expect(clearsLanding(response)).toBe(false);
    expect(h.calls).toEqual([]);
    expect(h.confirm).not.toHaveBeenCalled();

    othersDown = false;
    const retry = await producer().act(context(), form({ step: "claim" }));
    expect(retry.status).toBe(303);
    expect(h.calls).toHaveLength(1);
  });

  it("answers an outage as unavailable and keeps the landing for a retry", async () => {
    h.answer.mockReturnValue({
      data: null,
      error: { code: "57014", message: "canceling statement" },
    });
    const response = await producer().act(context(), form({ step: "claim" }));
    expect(response.status).toBe(503);
    expect(clearsLanding(response)).toBe(false);
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it("redeems nothing for a browser signed in as anyone else or not at all, or for another step, and keeps the landing for after sign-in", async () => {
    for (const [someone, control] of [
      [null, '<a href="/login">Sign in</a>'],
      [SOMEONE, 'name="step" value="switch"'],
    ] as const) {
      sessionUser = someone;
      const response = await producer().act(context(), form({ step: "claim" }));
      expect(response.status).toBe(401);
      expect(clearsLanding(response)).toBe(false);
      await expect(response.text()).resolves.toContain(control);
    }

    sessionDown = true;
    const down = await producer().act(context(), form({ step: "claim" }));
    expect(down.status).toBe(503);
    expect(clearsLanding(down)).toBe(false);
    sessionDown = false;

    sessionUser = USER;
    expect(
      (await producer().act(context(), form({ step: "password" }))).status,
    ).toBe(410);
    expect(h.calls).toEqual([]);
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it("advances the login's epoch when the landing cannot be used after a redemption", async () => {
    h.consume.mockResolvedValue(false);
    const response = await producer().act(context(), form({ step: "claim" }));
    expect(response.status).toBe(303);
    expect(h.advance).toHaveBeenCalledWith(USER.id);
  });
});

describe("AL-2671 R49b (FR-110): a press binds the claim link only when the account it was sent to is signed in", () => {
  const pressArgs = z.looseObject({
    p_selector: z.string(),
    p_verifier_digest: z.string(),
    p_landing_sealed: z.string().nullable(),
  });

  function mailed(answer: Record<string, string | number | null> = {}) {
    const { selector, verifier } = newLinkSecrets();
    pressed = selector;

    const sealed = sealWithVerifier(TOKEN, verifier, {
      tenantId: TENANT,
      nameGeneration: 0,
      surface: "donor_account",
      kind: "account_claim",
      selector,
    });

    const link = { kind: "account_claim", surface: "donor_account" };

    h.press.mockImplementation((args) => {
      const key = pressArgs.parse(args);
      expect(key.p_selector).toBe(selector);
      expect(key.p_verifier_digest).toBe(
        `\\x${verifierDigest(selector, verifier).toString("hex")}`,
      );

      return key.p_landing_sealed === null
        ? {
            ...link,
            status: "sealable",
            sealed_credential: sealed.toString("base64"),
            recipient_user_id: USER.id,
            ...answer,
          }
        : { ...link, status: "redeemed", landing_seconds: 900 };
    });

    const press = (landingId?: string) =>
      POST(
        new Request(`https://${HOST}/auth/link/${selector}`, {
          method: "POST",
          headers: {
            host: HOST,
            origin: `https://${HOST}`,
            "x-asym-role-class": "donor",
            "sec-fetch-site": "same-origin",
            "content-type": "application/x-www-form-urlencoded",
            cookie: [
              `asym_doorway_csrf=${CSRF}`,
              ...(landingId === undefined ? [] : [`asym_landing=${landingId}`]),
            ].join("; "),
          },
          body: new URLSearchParams({
            csrf: CSRF,
            step: "redeem",
            verifier,
          }).toString(),
        }),
        { params: Promise.resolve({ selector }) },
      );

    return { selector, verifier, press };
  }

  function expectUnbound(response: Response) {
    expect(h.press).toHaveBeenCalledOnce();
    expect(h.press).toHaveBeenCalledWith(
      expect.objectContaining({ p_landing_sealed: null }),
    );
    expect(h.open).not.toHaveBeenCalled();
    expect(
      response.headers
        .getSetCookie()
        .filter((cookie) => /^asym_landing=[^;]/.test(cookie)),
    ).toEqual([]);
  }

  it("leaves the link unbound for someone else's session and offers to sign out and continue, naming neither account", async () => {
    sessionUser = SOMEONE;
    const { selector, verifier, press } = mailed();
    const response = await press();
    expect(response.status).toBe(401);
    expectUnbound(response);
    const html = await response.text();
    expect(html).toContain(
      "<h1>You’re signed in with a different account</h1>",
    );
    expect(html).toContain(`<p>${OTHER_ACCOUNT_MESSAGE}</p>`);
    expect(html).toContain(
      `<form method="post" action="/auth/link/${selector}">`,
    );
    expect(html).toContain('name="step" value="switch"');
    expect(html).not.toContain("/login");
    expect(html).not.toContain(verifier);

    for (const { id, email } of [USER, SOMEONE]) {
      expect(html).not.toContain(id);
      expect(html).not.toContain(email);
    }
  });

  it("leaves the link unbound for a signed-out browser and asks it to sign in", async () => {
    sessionUser = null;
    const { press } = mailed();
    const response = await press();
    expect(response.status).toBe(401);
    expectUnbound(response);
    const html = await response.text();
    expect(html).toContain("<h1>Sign in to add your giving history</h1>");
    expect(html).toContain('<a href="/login">Sign in</a>');
    expect(html).not.toContain("<form");
  });

  it("binds the link for the account it was sent to", async () => {
    const { press } = mailed();
    const response = await press();
    expect(response.status).toBe(200);
    expect(h.press).toHaveBeenCalledTimes(2);
    await expect(response.text()).resolves.toContain(
      'name="step" value="claim"',
    );
  });

  it("answers 503 and binds nothing while the session cannot be read, and points at the claim page", async () => {
    sessionDown = true;
    const { press } = mailed();
    const response = await press();
    expect(response.status).toBe(503);
    expectUnbound(response);
    await expect(response.text()).resolves.toContain('href="/auth/claim"');
  });

  it("refuses a link that names no account, and binds nothing", async () => {
    const { press } = mailed({ recipient_user_id: null });
    const response = await press();
    expect(response.status).toBe(410);
    expectUnbound(response);
    await expect(response.text()).resolves.toContain('href="/auth/claim"');
  });

  it("resumes a link this browser already holds, so its account can sign in and go on", async () => {
    sessionUser = SOMEONE;
    const { press } = mailed({ status: "resumed", landing_seconds: 600 });
    const response = await press(LANDING);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([
      expect.stringMatching(new RegExp(`^asym_landing=${LANDING};`)),
    ]);
    await expect(response.text()).resolves.toContain(
      'name="step" value="switch"',
    );
  });
});
