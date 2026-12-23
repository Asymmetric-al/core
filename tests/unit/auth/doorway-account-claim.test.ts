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
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import {
  landingDigest,
  newLandingId,
  sealWithLanding,
} from "../../../packages/api/src/auth/link-seal";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-links-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://links.example.test");
});

let sessionUser: { id: string; email: string } | null = null;

const h = {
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

const TOKEN = "t".repeat(43);
const SELECTOR = "s".repeat(43);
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
    csrf: "c".repeat(43),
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

async function linkResponse(endpoint: string, args: unknown) {
  if (
    endpoint === `${RPC}open_protected_landing` &&
    landing.safeParse(args).success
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
      return sessionUser
        ? Response.json(sessionUser)
        : Response.json({ message: "Signed out" }, { status: 403 });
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

  for (const fn of [h.open, h.confirm, h.consume, h.advance, h.answer]) {
    fn.mockReset();
  }

  sessionUser = USER;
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

  it("asks the login signed in here only to add the history, with no password, and anyone else to sign in with that login first", async () => {
    const view = await producer().landing(context());
    expect(view.title).toBe("Add your giving history");
    expect(view.form).toMatchObject({
      step: "claim",
      button: "Add your giving history",
    });
    expect(view.form?.password).toBeUndefined();

    for (const someone of [null, SOMEONE]) {
      sessionUser = someone;
      const signIn = await producer().landing(context());
      expect(signIn.form).toBeUndefined();
      expect(signIn.link).toEqual({ href: "/login", label: "Sign in" });
    }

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
    expect(h.order).toEqual(["redeem_account_claim", "confirm", "use"]);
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
    expect(h.order).toEqual(["redeem_account_claim", "redeem_account_claim"]);
    expect(h.advance).not.toHaveBeenCalled();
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
    for (const someone of [null, SOMEONE]) {
      sessionUser = someone;
      const response = await producer().act(context(), form({ step: "claim" }));
      expect(response.status).toBe(401);
      expect(clearsLanding(response)).toBe(false);
    }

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
