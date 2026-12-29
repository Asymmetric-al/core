import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import {
  newLandingId,
  sealWithLanding,
} from "../../../packages/api/src/auth/link-seal";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-clear-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://clear.example.test");
});

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  timeline: new Array<string>(),
  open: vi.fn<
    () => Promise<{
      status: "sealed" | "session" | "open";
      recipientUserId: string;
      sealed: Buffer | null;
      awaitsConfirmation?: boolean;
    }>
  >(),
  confirm: vi.fn<() => Promise<boolean>>(),
  stash:
    vi.fn<
      typeof import("../../../packages/api/src/identity/protected-links").stashProtectedLandingSession
    >(),
  consume: vi.fn<() => Promise<boolean>>(),
  advance: vi.fn(),
  redeem:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-links").redeemProviderToken
    >(),
  clear: vi.fn(),
  waiting: true,
  gone: false,
  adminDown: new Array<string>(),
  othersDown: false,
  sender: vi.fn<() => object | null>(),
  claim: vi.fn<(step: string) => Response>(),
  tenant: "Harbor Trust",
  names: true,
  down: new Set<string>(),
  leases: new Map<string, { token: string; until: number }>(),
  leaseCalls: new Array<string>(),
  applying: vi.fn<() => Promise<void>>(),
  extended: vi.fn<() => Promise<void>>(),
  saving: vi.fn<() => Promise<void>>(),
  refreshing: vi.fn<() => Promise<void>>(),
  login: { password: "an earlier phrase", name: "Someone" },
}));

function inRequest<T>(request: NextRequest, read: () => Promise<T>) {
  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  const work = createWorkStore({
    page: request.nextUrl.pathname,
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: { default: { stale: 0, revalidate: 0, expire: 60 } },
      cacheComponents: true,
      validationLevel: "warning",
      staticPageGenerationTimeout: 60,
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 60_000,
        durableUseCacheEntries: false,
      },
      waitUntil: undefined,
      onClose: vi.fn<(callback: () => void) => void>(),
      onAfterTaskError: undefined,
    },
  });

  return workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, async () => {
      const response = await read();
      h.jar.clear();

      for (const entry of store.mutableCookies.getAll()) {
        if (entry.value) {
          h.jar.set(entry.name, entry.value);
        }
      }

      return response;
    }),
  );
}

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const SELECTOR = "s".repeat(43);

const USER = {
  id: "2d4c6b8a-0f1e-4d3c-9b2a-1e0f9d8c7b6a",
  aud: "authenticated",
  role: "authenticated",
  email: "owner@example.test",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-11-01T00:00:00Z",
};

const HASH = "pkce_7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d";

const FRESH = "pkce_fresh0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4";

const LINK = {
  tenantId: TENANT,
  nameGeneration: 7,
  surface: "donor_account",
  kind: "registration",
  selector: SELECTOR,
};

const WEAK = "a refused phrase";
const STRONG = "a far stronger phrase";
const now = () => Math.floor(Date.now() / 1000);

const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const jwt = (method: string, seconds = 3600) =>
  [
    part({ alg: "HS256", typ: "JWT" }),
    part({
      sub: USER.id,
      email: USER.email,
      aud: "authenticated",
      role: "authenticated",
      session_id: `s-${method}`,
      exp: now() + seconds,
      amr: [{ method, timestamp: now() }],
    }),
    "c2ln",
  ].join(".");

const unexpected: string[] = [];

type Call = { method: string; url: string; body: string; auth: string };

const passwordBody = z.object({ password: z.string() });

const bytes = z
  .string()
  .regex(/^\\x(?:[0-9a-f]{2})+$/)
  .transform((hex) => Buffer.from(hex.slice(2), "hex"));

const landingArgs = {
  p_selector: z.literal(SELECTOR),
  p_surface: z.literal("donor_account"),
  p_name_generation: z.literal(7),
  p_landing_digest: bytes,
  p_kind: z.literal("registration"),
};

const recipientArgs = {
  ...landingArgs,
  p_recipient_user_id: z.literal(USER.id),
};

const DOWN = () => Response.json({ message: "down" }, { status: 503 });

const LOGIN_LEASE = `login-password:${USER.id}`;

const leaseArgs = z.strictObject({
  p_account: z.literal(LOGIN_LEASE),
  p_token: z.string(),
  p_seconds: z.literal(30).optional(),
});

const LEASE_MS = 30_000;

function liveLease() {
  const lease = h.leases.get(LOGIN_LEASE);

  return lease && lease.until > Date.now() ? lease : null;
}

function reserveRpc() {
  h.leaseCalls.push("reserve");

  if (liveLease()) {
    return Response.json(null);
  }

  const token = crypto.randomUUID();
  h.leases.set(LOGIN_LEASE, { token, until: Date.now() + LEASE_MS });

  return Response.json({ account: LOGIN_LEASE, token });
}

async function resetRpc() {
  await h.applying();

  if (h.down.has("reset")) {
    return DOWN();
  }

  if (h.gone) {
    return Response.json({ state: "unknown" });
  }

  if (!h.waiting) {
    return Response.json({ state: "confirmed" });
  }

  h.timeline.push("reset");
  h.login = { password: "", name: "" };

  return Response.json({ state: "waiting", email: USER.email });
}

async function leaseRpc(step: string, input: unknown) {
  const args = leaseArgs.parse(input);
  const lease = liveLease();
  h.leaseCalls.push(step);

  const mine = lease?.token === args.p_token;

  if (step === "extend") {
    if (lease && mine) {
      lease.until = Date.now() + LEASE_MS;
    }

    await h.extended();

    return Response.json(mine);
  }

  if (mine) {
    h.leases.delete(args.p_account);
  }

  return new Response(null, { status: 204 });
}

async function landingRpc(url: string, body: string) {
  const args: unknown = JSON.parse(body);

  const lease = /\/rpc\/(extend|release)_link_issuance_lease$/.exec(url)?.[1];

  if (lease) {
    return await leaseRpc(lease, args);
  }

  if (url.endsWith("/rpc/link_names_giving_history")) {
    z.strictObject({ p_selector: z.literal(SELECTOR) }).parse(args);

    return h.down.has("names") ? DOWN() : Response.json(h.names);
  }

  const login = /\/rpc\/(reserve_login_finish|reset_unconfirmed_login)$/.exec(
    url,
  )?.[1];

  if (login) {
    z.strictObject({ p_user_id: z.literal(USER.id) }).parse(args);

    return login === "reserve_login_finish" ? reserveRpc() : await resetRpc();
  }

  if (
    url === "https://clear.example.test/rest/v1/rpc/advance_login_link_epoch" &&
    z.strictObject({ p_user_id: z.literal(USER.id) }).safeParse(args).success
  ) {
    await h.advance();

    return new Response(null, { status: 204 });
  }

  if (
    url === "https://clear.example.test/rest/v1/rpc/open_protected_landing" &&
    z.strictObject(landingArgs).safeParse(args).success
  ) {
    const opening = await h.open();

    return Response.json({
      status: opening.status,
      recipient_user_id: opening.recipientUserId,
      sealed_credential: opening.sealed?.toString("base64"),
      awaits_confirmation: opening.awaitsConfirmation,
    });
  }

  if (
    url ===
    "https://clear.example.test/rest/v1/rpc/stash_protected_landing_session"
  ) {
    const result = z
      .strictObject({ ...recipientArgs, p_sealed_session: bytes })
      .safeParse(args);

    if (result.success) {
      const row = result.data;

      const written = await h.stash(
        {
          selector: row.p_selector,
          surface: row.p_surface,
          landingDigest: row.p_landing_digest,
          nameGeneration: row.p_name_generation,
        },
        row.p_kind,
        row.p_recipient_user_id,
        row.p_sealed_session,
      );

      return Response.json({ status: written ? "stashed" : "refused" });
    }
  }

  if (
    url === "https://clear.example.test/rest/v1/rpc/mail_read_tenant_sender"
  ) {
    z.strictObject({ p_tenant_id: z.literal(TENANT) }).parse(args);

    const row = h.sender();

    return row && "down" in row
      ? Response.json({ message: "down" }, { status: 503 })
      : Response.json(row);
  }

  if (
    url ===
    "https://clear.example.test/rest/v1/rpc/issue_account_claim_after_link"
  ) {
    const { p_kind: _kind, ...claimArgs } = recipientArgs;
    const { p_surface: _surface, ...key } = claimArgs;

    z.strictObject({ ...key, p_token_sha256: bytes }).parse(args);
    h.timeline.push("issue");

    return h.claim("issue");
  }

  if (z.strictObject(recipientArgs).safeParse(args).success) {
    if (
      url === "https://clear.example.test/rest/v1/rpc/confirm_protected_landing"
    ) {
      return Response.json({
        status: (await h.confirm()) ? "opened" : "refused",
      });
    }

    if (
      url === "https://clear.example.test/rest/v1/rpc/consume_protected_landing"
    ) {
      return Response.json({
        status: (await h.consume()) ? "landed" : "refused",
      });
    }
  }

  unexpected.push(url);
  throw new Error("Unexpected protected landing operation");
}

async function untilGivenUp(work: Promise<void>, signal?: AbortSignal | null) {
  const givenUp = new Promise<never>((_resolve, reject) => {
    signal?.addEventListener("abort", () => {
      reject(new DOMException("The operation was aborted.", "AbortError"));
    });
  });

  await Promise.race([work, givenUp]);
}

function provider(
  refuse: string[] = [],
  options: {
    down?: string[];
    timedOut?: string[];
    same?: string[];
    stranger?: string[];
    signInDown?: boolean;
    mintFailure?: number;
  } = {},
) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.throwIfAborted();
      const url = input instanceof Request ? input.url : String(input);

      const call = {
        method: init?.method ?? "GET",
        url,
        body: z.string().parse(init?.body ?? ""),
        auth: new Headers(init?.headers).get("authorization") ?? "",
      };

      if (
        url ===
          "https://clear.example.test/rest/v1/rpc/clear_sign_in_account" &&
        call.method === "POST" &&
        new Headers(init?.headers).get("apikey") === "fixture-clear-key"
      ) {
        const args = z
          .strictObject({ p_account: z.string() })
          .parse(JSON.parse(call.body));

        await h.clear(args.p_account);

        return new Response(null, { status: 204 });
      }

      if (
        url.startsWith("https://clear.example.test/rest/v1/rpc/") &&
        call.method === "POST" &&
        new Headers(init?.headers).get("apikey") === "fixture-clear-key" &&
        call.auth === "Bearer fixture-clear-key"
      ) {
        return await landingRpc(url, call.body);
      }

      if (
        url.startsWith("https://clear.example.test/rest/v1/tenants?") &&
        call.method === "GET"
      ) {
        const { searchParams } = new URL(url);
        z.literal("name").parse(searchParams.get("select"));
        z.literal(`eq.${TENANT}`).parse(searchParams.get("id"));

        return h.down.has("tenant")
          ? DOWN()
          : Response.json([{ name: h.tenant }]);
      }

      calls.push(call);

      const step =
        /^https:\/\/doorway-fixture\.supabase\.co\/rest\/v1\/rpc\/(start|redeem)_account_claim$/.exec(
          url,
        )?.[1];

      if (step) {
        z.looseObject({ p_tenant_id: z.literal(TENANT) }).parse(
          JSON.parse(call.body),
        );
        z.literal(TENANT).parse(
          new Headers(init?.headers).get("x-asym-tenant"),
        );
        z.string().startsWith("Bearer ey").parse(call.auth);
        h.timeline.push(step);

        return h.claim(step);
      }

      if (url.endsWith(`/auth/v1/admin/users/${USER.id}`)) {
        z.literal("Bearer fixture-provider-key").parse(call.auth);

        if (h.adminDown.includes(call.method)) {
          return Response.json({}, { status: 503 });
        }

        z.literal("GET").parse(call.method);

        const login = {
          id: USER.id,
          email: USER.email,
          email_confirmed_at: h.waiting ? null : "2026-11-01T00:00:00Z",
        };

        return Response.json(login);
      }

      if (url.endsWith("/auth/v1/admin/generate_link")) {
        z.literal("Bearer fixture-provider-key").parse(call.auth);
        z.object({
          type: z.literal("signup"),
          email: z.literal(USER.email),
        }).parse(JSON.parse(call.body));

        if (options.mintFailure !== undefined) {
          return Response.json({}, { status: options.mintFailure });
        }

        if (!h.waiting) {
          return Response.json(
            { code: 422, error_code: "email_exists", msg: "exists" },
            { status: 422 },
          );
        }

        h.timeline.push("mint");

        return Response.json({
          id: USER.id,
          email: USER.email,
          hashed_token: FRESH,
        });
      }

      if (
        url === "https://doorway-fixture.supabase.co/auth/v1/verify" &&
        call.method === "POST"
      ) {
        h.timeline.push("verify");

        const body = z
          .object({
            type: z.enum(["recovery", "signup"]),
            token_hash: z.string(),
          })
          .parse(JSON.parse(call.body));

        const result = await h.redeem(
          body.type,
          body.token_hash,
          new Headers(init?.headers).get("sb-forwarded-for"),
        );

        if (result === "refused" || !h.waiting) {
          return Response.json({}, { status: 403 });
        }

        if (result === "unavailable") {
          return Response.json({}, { status: 503 });
        }

        h.waiting = false;

        return Response.json({
          access_token: result.accessToken,
          refresh_token: result.refreshToken,
          user: { id: result.userId },
        });
      }

      if (url.endsWith("/auth/v1/user") && call.method === "GET") {
        return Response.json(USER);
      }

      if (url.endsWith("/auth/v1/user") && call.method === "PUT") {
        const { password: typed } = passwordBody.parse(JSON.parse(call.body));
        h.timeline.push(typed.length === 64 ? "save:unkept" : `save:${typed}`);

        if (options.same?.includes(typed)) {
          return Response.json(
            { code: 422, error_code: "same_password", msg: "same" },
            { status: 422 },
          );
        }

        if (refuse.includes(typed)) {
          return Response.json(
            { code: 422, error_code: "weak_password", msg: "weak" },
            { status: 422 },
          );
        }

        if (options.timedOut?.includes(typed)) {
          return Response.json({ msg: "timed out" }, { status: 408 });
        }

        if (options.down?.includes(typed)) {
          return Response.json({}, { status: 503 });
        }

        await untilGivenUp(h.saving(), init?.signal);
        h.login.password = typed;

        return Response.json(
          options.stranger?.includes(typed)
            ? { ...USER, id: crypto.randomUUID() }
            : USER,
        );
      }

      if (url.includes("/auth/v1/logout?scope=others")) {
        h.timeline.push("others");

        return h.othersDown
          ? Response.json({}, { status: 503 })
          : new Response(null, { status: 204 });
      }

      if (url.includes("/auth/v1/logout")) {
        h.timeline.push("end");

        return new Response(null, { status: 204 });
      }

      if (url.includes("grant_type=refresh_token")) {
        await untilGivenUp(h.refreshing(), init?.signal);
        h.timeline.push("refreshed");

        return Response.json({
          access_token: jwt("otp"),
          token_type: "bearer",
          expires_in: 3600,
          expires_at: now() + 3600,
          refresh_token: "refreshed",
          user: USER,
        });
      }

      if (url.includes("grant_type=password")) {
        h.timeline.push("sign-in");

        const { password: typed } = passwordBody.parse(JSON.parse(call.body));

        if (typed === WEAK) {
          return Response.json(
            { code: 400, error_code: "invalid_credentials", msg: "invalid" },
            { status: 400 },
          );
        }

        if (options.signInDown) {
          return Response.json({}, { status: 503 });
        }

        return Response.json({
          access_token: jwt("password"),
          token_type: "bearer",
          expires_in: 3600,
          expires_at: now() + 3600,
          refresh_token: "fresh",
          user: USER,
        });
      }

      unexpected.push(url);
      throw new Error("Unexpected auth provider request");
    }),
  );

  return calls;
}

function context(landingId: string, cookie = "") {
  return {
    request: new Request("https://a.example.test/auth/link/x", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.40", cookie },
    }),
    selector: SELECTOR,
    path: `/auth/link/${SELECTOR}`,
    recoveryPath: "/forgot-password",
    tenantId: TENANT,
    nameGeneration: 7,
    surface: "donor_account" as const,
    landingId,
    csrf: "c".repeat(43),
  };
}

const form = (password: string) =>
  new URLSearchParams({ step: "password", password });

function producer() {
  const result = doorwayProducer("registration");
  assert.isDefined(result);

  return result;
}

function act(landingId: string, password: string, entry = "") {
  const result = producer();

  const cookie = Array.from(h.jar, ([name, value]) => `${name}=${value}`).join(
    "; ",
  );

  const request = new NextRequest("http://localhost:3000/auth/link/x", {
    headers: { host: "localhost:3000", cookie },
  });

  return inRequest(request, () =>
    result.act(context(landingId, entry), form(password)),
  );
}

const authCookies = () =>
  [...h.jar.keys()].filter((name) => name.includes("auth-token"));

const authSetCookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .filter((cookie) => /^sb-.*auth-token/.test(cookie));

const landingCleared = (response: Response) =>
  response.headers
    .getSetCookie()
    .some((cookie) => cookie.startsWith("asym_landing=;"));

const saves = (calls: Call[]) =>
  calls.flatMap((call) =>
    call.method === "PUT" && call.url.endsWith("/auth/v1/user")
      ? [passwordBody.parse(JSON.parse(call.body)).password]
      : [],
  );

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://doorway-fixture.supabase.co",
    "fixture-anon-key",
  );

  vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-provider-key");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
  h.jar.clear();
  h.timeline.length = 0;
  h.waiting = true;
  h.gone = false;
  h.adminDown = [];
  h.othersDown = false;

  for (const fn of [
    h.open,
    h.confirm,
    h.stash,
    h.consume,
    h.advance,
    h.redeem,
    h.clear,
    h.sender,
    h.claim,
    h.applying,
    h.extended,
    h.saving,
    h.refreshing,
  ]) {
    fn.mockReset();
  }

  h.confirm.mockImplementation(async () => {
    h.timeline.push("confirm");

    return true;
  });
  h.consume.mockImplementation(async () => {
    h.timeline.push("use");

    return true;
  });
  h.stash.mockResolvedValue(true);
  h.advance.mockResolvedValue(undefined);
  h.clear.mockResolvedValue(undefined);
  h.sender.mockReturnValue(null);
  h.names = true;
  h.down.clear();
  h.applying.mockResolvedValue(undefined);
  h.extended.mockResolvedValue(undefined);
  h.saving.mockResolvedValue(undefined);
  h.refreshing.mockResolvedValue(undefined);
  h.login = { password: "an earlier phrase", name: "Someone" };
  h.leases.clear();
  h.leaseCalls.length = 0;
  h.claim.mockImplementation((step) =>
    Response.json(
      step === "issue" ? { issued: false } : { status: "received" },
    ),
  );
  h.redeem.mockResolvedValue({
    accessToken: jwt("otp"),
    refreshToken: "otp-refresh",
    userId: USER.id,
  });

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  assert.deepEqual(unexpected.splice(0), []);
});

describe("AL-2671 N4 2b fix round F1 (ruling D4): a registration's landing step writes no session to the browser before the password stands", () => {
  it("answers a password the provider refuses with no session in the browser, having already replaced any earlier password with one nobody keeps; nothing is confirmed and the landing stays", async () => {
    const calls = provider([WEAK]);
    const landing = newLandingId();
    h.open.mockResolvedValue({
      status: "sealed",
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing, LINK),
      awaitsConfirmation: true,
    });
    const response = await act(landing, WEAK);
    expect(response.status).toBe(422);
    expect(saves(calls)).toEqual([WEAK]);
    expect(h.timeline.slice(0, 3)).toEqual(["reset", "mint", "verify"]);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.consume).not.toHaveBeenCalled();
    expect(authCookies()).toEqual([]);
    expect(authSetCookies(response)).toEqual([]);
    expect(landingCleared(response)).toBe(false);
  });

  it("lands on the retry from the stashed session with a stronger password: the save comes before the landing is confirmed and used, and only then is the person signed in", async () => {
    provider([WEAK]);
    const landing = newLandingId();
    h.open.mockResolvedValue({
      status: "sealed",
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing, LINK),
      awaitsConfirmation: true,
    });
    await act(landing, WEAK);
    const firstCall = h.stash.mock.calls[0];
    assert.isDefined(firstCall);
    const stashed = firstCall[3];
    assert.isTrue(Buffer.isBuffer(stashed));
    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: stashed,
    });
    h.timeline.length = 0;
    const calls = provider();
    const response = await act(landing, STRONG);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/donor-dashboard");
    expect(h.redeem).toHaveBeenCalledOnce();
    expect(saves(calls)).toEqual([STRONG]);
    expect(h.timeline).toEqual([
      `save:${STRONG}`,
      "others",
      "start",
      "issue",
      "confirm",
      "use",
      "end",
      "sign-in",
    ]);
    expect(authCookies()).not.toEqual([]);
  });

  it("stops at once when the records refuse to keep the verified session: no session, no save, nothing confirmed", async () => {
    const calls = provider();
    const landing = newLandingId();
    h.open.mockResolvedValue({
      status: "sealed",
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing, LINK),
      awaitsConfirmation: true,
    });
    h.stash.mockResolvedValue(false);
    const response = await act(landing, STRONG);
    expect(response.status).toBe(410);
    expect(calls.filter((call) => call.url.endsWith("/auth/v1/user"))).toEqual(
      [],
    );
    expect(h.confirm).not.toHaveBeenCalled();
    expect(authCookies()).toEqual([]);
  });
});

describe("AL-2671 N4 2c item zero: the landing step around the password save", () => {
  const sealedOpening = (landing: string) => ({
    status: "sealed" as const,
    recipientUserId: USER.id,
    sealed: sealWithLanding(HASH, landing, LINK),
    awaitsConfirmation: true,
  });

  it.each([
    [422, [WEAK], []],
    [503, [], [WEAK]],
  ] as const)(
    "keeps the retry in the same landing when the session stash fails on a database error and the password then answers %s (item 31)",
    async (outcome, refuse, down) => {
      let failures = 2;
      let written: Buffer | null = null;
      h.stash.mockImplementation(
        async (
          _key: unknown,
          _kind: unknown,
          _user: unknown,
          sealed: Buffer,
        ) => {
          if (failures > 0) {
            failures -= 1;
            throw new Error("database");
          }

          written = sealed;

          return true;
        },
      );
      provider([...refuse], { down: [...down] });
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const response = await act(landing, WEAK);
      expect(response.status).toBe(outcome);
      expect(landingCleared(response)).toBe(false);
      expect(
        written,
        "the verified session is kept for the retry",
      ).not.toBeNull();

      h.open.mockResolvedValue({
        status: "session",
        recipientUserId: USER.id,
        sealed: written,
      });
      provider();
      expect(h.leases.size).toBe(outcome === 503 ? 1 : 0);
      h.leases.clear();
      const retry = await act(landing, STRONG);
      expect(retry.status).toBe(303);
      expect(h.redeem).toHaveBeenCalledOnce();
    },
  );

  it("answers 503 and keeps the landing while, after the save, the landing can be neither confirmed nor used and the login's earlier links cannot be ended; it finishes once the advance is acknowledged (item 38)", async () => {
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    h.confirm.mockRejectedValue(new Error("down"));
    h.advance.mockRejectedValue(new Error("down"));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(503);
    expect(h.advance.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(landingCleared(response)).toBe(false);
    expect(authSetCookies(response)).toEqual([]);

    const firstCall1 = h.stash.mock.calls[0];
    assert.isDefined(firstCall1);
    const stashed = firstCall1[3];
    assert.isTrue(Buffer.isBuffer(stashed));
    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: stashed,
    });
    h.advance.mockReset();
    h.advance
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(undefined);
    provider();
    const retry = await act(landing, STRONG);
    expect(retry.status).toBe(303);
    expect(h.advance).toHaveBeenCalledTimes(2);
  });

  it("stashes again before it answers 503 after a saved password when every first stash failed, so the retry lands in the same landing (R7, the review's case)", async () => {
    let failures = 3;
    let written: Buffer | null = null;
    h.stash.mockImplementation(
      async (_key: unknown, _kind: unknown, _user: unknown, sealed: Buffer) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error("database");
        }

        written = sealed;

        return true;
      },
    );
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    h.confirm.mockRejectedValue(new Error("down"));
    h.advance.mockRejectedValue(new Error("down"));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(503);
    expect(landingCleared(response)).toBe(false);
    expect(h.stash).toHaveBeenCalledTimes(4);
    expect(
      written,
      "the verified session is kept for the retry",
    ).not.toBeNull();

    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: written,
    });
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.advance.mockReset();
    h.advance.mockResolvedValue(undefined);
    provider();
    const retry = await act(landing, STRONG);
    expect(retry.status).toBe(303);
    expect(h.redeem).toHaveBeenCalledOnce();
  });

  it("counts a stash that did not happen as not done: while the records stay down it tries again with its own attempts before the 503, and keeps the landing (R7)", async () => {
    h.stash.mockRejectedValue(new Error("database"));
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    h.confirm.mockRejectedValue(new Error("down"));
    h.advance.mockRejectedValue(new Error("down"));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(503);
    expect(landingCleared(response)).toBe(false);
    expect(h.stash).toHaveBeenCalledTimes(6);
  });

  it("sends a person whose fresh sign-in fails after the save to sign in, with a sentence that the password was saved (item 39)", async () => {
    provider([], { signInDown: true });
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    const html = await response.text();
    expect(html).toContain("Your password is saved");
    expect(html).toContain('href="/login"');
    expect(landingCleared(response)).toBe(true);
    expect(h.consume).toHaveBeenCalledOnce();
    expect(authCookies()).toEqual([]);
  });
});

describe("AL-2671: an unfinished earlier sign-up leaves nothing behind", () => {
  const sealedOpening = (landing: string) => ({
    status: "sealed" as const,
    recipientUserId: USER.id,
    sealed: sealWithLanding(HASH, landing, LINK),
    awaitsConfirmation: true,
  });

  it("replaces an earlier password before the address is confirmed, and ends every other session after the new password is saved and before the landing is used", async () => {
    const calls = provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(303);
    expect(h.redeem).toHaveBeenCalledWith("signup", FRESH, "198.51.100.40");
    expect(h.timeline).toEqual([
      "reset",
      "mint",
      "verify",
      `save:${STRONG}`,
      "others",
      "start",
      "issue",
      "confirm",
      "use",
      "end",
      "sign-in",
    ]);

    expect(calls.filter((call) => call.url.includes("/admin/users/"))).toEqual(
      [],
    );
    expect(saves(calls)).toEqual([STRONG]);
  });

  it.each([408, 503])(
    "keeps the landing when the provider answers %i while replacing the signup token, then finishes on retry",
    async (mintFailure) => {
      provider([], { mintFailure });
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const response = await act(landing, STRONG);
      expect(response.status).toBe(503);
      expect(landingCleared(response)).toBe(false);
      expect(h.redeem).not.toHaveBeenCalled();
      expect(h.timeline).toEqual(["reset"]);

      provider();
      expect((await act(landing, STRONG)).status).toBe(303);
    },
  );

  it("leaves the password of a login that is already confirmed to the provider's own answer", async () => {
    const calls = provider();
    h.waiting = false;
    h.redeem.mockResolvedValue("refused");
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(410);
    expect(h.redeem).toHaveBeenCalledWith("signup", HASH, "198.51.100.40");
    expect(h.timeline).toEqual(["verify"]);
    expect(calls.filter((call) => call.method === "PUT")).toEqual([]);
  });

  it("uses no landing while the other sessions can't be ended, and finishes from the kept session on the next try", async () => {
    provider();
    h.othersDown = true;
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(503);
    expect(landingCleared(response)).toBe(false);
    expect(authCookies()).toEqual([]);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.consume).not.toHaveBeenCalled();

    const firstCall = h.stash.mock.calls[0];
    assert.isDefined(firstCall);
    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: firstCall[3],
    });
    h.othersDown = false;
    const retry = await act(landing, STRONG);
    expect(retry.status).toBe(303);
    expect(h.redeem).toHaveBeenCalledOnce();
    expect(h.consume).toHaveBeenCalledOnce();
  });
});

describe("AL-2671 FR-114: the registration link also adds the giving history", () => {
  const sealedOpening = (landing: string) => ({
    status: "sealed" as const,
    recipientUserId: USER.id,
    sealed: sealWithLanding(HASH, landing, LINK),
    awaitsConfirmation: true,
  });

  const opened = () => ({
    status: "open" as const,
    recipientUserId: USER.id,
    sealed: null,
  });

  const answers =
    (redeemed = "linked") =>
    (step: string) => {
      if (step === "issue") {
        return Response.json({ issued: true });
      }

      return Response.json({
        status: step === "start" ? "received" : redeemed,
      });
    };

  const FUND = "2c6b1c52-8f8e-4d5b-9a35-0d9f3c1b7e42";

  const GIFT = `asym-entry-gift=${Buffer.from(
    `/checkout?fund_id=${FUND}&amount=29.00`,
  ).toString("base64url")}`;

  it("claims as the new login after its password stands and its other sessions have ended, and before the link is used", async () => {
    const calls = provider();
    h.claim.mockImplementation(answers());
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/donor-dashboard");
    expect(h.timeline.slice(h.timeline.indexOf("others"))).toEqual([
      "others",
      "start",
      "issue",
      "redeem",
      "confirm",
      "use",
      "end",
      "sign-in",
    ]);

    const redeemed = calls.find((call) =>
      call.url.endsWith("/redeem_account_claim"),
    );

    assert.isDefined(redeemed);
    const token: unknown = expect.stringMatching(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.parse(redeemed.body)).toEqual({
      p_tenant_id: TENANT,
      p_token: token,
    });
  });

  it.each(["names", "start", "issue", "redeem"])(
    "keeps the same landing and gift for a retry when the claim's %s step is unavailable after saving the password",
    async (failing) => {
      provider();

      const errors = vi.spyOn(console, "error").mockReturnValue(undefined);

      if (failing === "names") {
        h.down.add("names");
      }

      h.claim.mockImplementation((step) =>
        step === failing ? DOWN() : answers()(step),
      );
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const response = await act(landing, STRONG, GIFT);
      expect(response.status).toBe(503);
      expect(landingCleared(response)).toBe(false);
      expect(authSetCookies(response)).toEqual([]);
      expect(
        response.headers
          .getSetCookie()
          .some((cookie) => cookie.startsWith("asym-entry-gift=")),
      ).toBe(false);
      expect(h.consume).not.toHaveBeenCalled();
      expect(h.confirm).toHaveBeenCalledOnce();
      expect(h.advance).not.toHaveBeenCalled();
      expect(h.timeline.at(-1)).toBe("end");
      await expect(response.text()).resolves.toContain(
        "Try again with the same password",
      );
      expect(errors.mock.calls).toEqual([
        ["[auth] registration_claim_not_finished"],
        ...(failing === "names" ? [["[auth] registration_text_not_read"]] : []),
      ]);

      h.open.mockResolvedValue(opened());
      h.down.delete("names");
      h.claim.mockImplementation(answers());
      h.timeline.length = 0;
      const retry = await act(landing, STRONG, GIFT);
      expect(retry.status).toBe(303);
      expect(retry.headers.get("location")).toBe(
        `/checkout?fund_id=${FUND}&amount=29.00&coverFees=0`,
      );
      expect(h.timeline).toContain("redeem");
      expect(h.consume).toHaveBeenCalledOnce();
      expect(h.redeem).toHaveBeenCalledOnce();
      expect(authCookies()).not.toEqual([]);
    },
  );

  it("keeps the saved session if neither the claim nor confirmation can reach the database", async () => {
    provider();
    vi.spyOn(console, "error").mockReturnValue(undefined);
    h.claim.mockImplementation(DOWN);
    h.confirm.mockRejectedValueOnce(new Error("down"));
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const stopped = await act(landing, STRONG);
    expect(stopped.status).toBe(503);
    expect(landingCleared(stopped)).toBe(false);
    expect(h.consume).not.toHaveBeenCalled();
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.timeline).not.toContain("end");

    const stash = h.stash.mock.calls[0];
    assert.isDefined(stash);
    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: stash[3],
    });
    h.claim.mockImplementation(answers());
    expect((await act(landing, STRONG)).status).toBe(303);
    expect(h.consume).toHaveBeenCalledOnce();
    expect(h.redeem).toHaveBeenCalledOnce();
  });

  it("answers the same whether there is no record or the record can't be claimed", async () => {
    const seen: string[] = [];

    for (const claim of [
      () => Response.json({ issued: false, status: "received" }),
      answers("refused"),
    ]) {
      provider();
      h.waiting = true;
      h.claim.mockImplementation(claim);
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const response = await act(landing, STRONG);
      seen.push(
        `${response.status} ${response.headers.get("location")} ${await response.text()}`,
      );
    }

    expect(new Set(seen).size).toBe(1);
  });

  it("returns a donor whose record was added to the gift they came from", async () => {
    provider();
    h.claim.mockImplementation(answers());
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG, GIFT);
    expect(response.headers.get("location")).toBe(
      `/checkout?fund_id=${FUND}&amount=29.00&coverFees=0`,
    );
    expect(
      response.headers
        .getSetCookie()
        .some((cookie) => cookie.startsWith("asym-entry-gift=;")),
    ).toBe(true);
  });

  it("also returns to the waiting gift when no record can be added", async () => {
    provider();
    h.claim.mockImplementation((step) =>
      step === "issue" ? Response.json({ issued: false }) : answers()(step),
    );
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG, GIFT);
    expect(response.headers.get("location")).toBe(
      `/checkout?fund_id=${FUND}&amount=29.00&coverFees=0`,
    );
    expect(
      response.headers
        .getSetCookie()
        .some((cookie) => cookie.startsWith("asym-entry-gift=;")),
    ).toBe(true);
  });

  it("finishes a retry on a page an earlier try has opened: it signs in with the password already chosen, claims and uses the link", async () => {
    const calls = provider();
    h.waiting = false;
    h.claim.mockImplementation(answers());
    h.open.mockResolvedValue(opened());
    const response = await act(newLandingId(), STRONG);
    expect(response.status).toBe(303);
    expect(h.timeline).toEqual([
      "sign-in",
      "others",
      "start",
      "issue",
      "redeem",
      "use",
      "end",
      "sign-in",
    ]);
    expect(saves(calls)).toEqual([]);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(authCookies()).not.toEqual([]);
  });

  it("returns to the waiting gift from the retry that finishes the account", async () => {
    provider();
    h.waiting = false;
    h.open.mockResolvedValue(opened());
    const response = await act(newLandingId(), STRONG, GIFT);
    expect(response.headers.get("location")).toBe(
      `/checkout?fund_id=${FUND}&amount=29.00&coverFees=0`,
    );
  });

  it("asks for the password already chosen on an opened page although this browser is signed in as the recipient", async () => {
    const calls = provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    expect((await act(landing, STRONG)).status).toBe(303);
    expect(authCookies()).not.toEqual([]);

    h.open.mockResolvedValue(opened());
    h.timeline.length = 0;
    const response = await act(newLandingId(), WEAK);
    expect(response.status).toBe(422);
    expect(h.timeline).toEqual(["sign-in"]);
    expect(saves(calls)).toEqual([STRONG]);
  });

  it("asks again on an opened page when the password is not the one already chosen, and changes nothing", async () => {
    const calls = provider();
    h.waiting = false;
    h.open.mockResolvedValue(opened());
    const response = await act(newLandingId(), WEAK);
    expect(response.status).toBe(422);
    await expect(response.text()).resolves.toContain(
      "Enter the password you chose a moment ago.",
    );
    expect(h.timeline).toEqual(["sign-in"]);
    expect(saves(calls)).toEqual([]);
    expect(landingCleared(response)).toBe(false);
  });

  it("keeps an opened page for a retry while the sign-in service is down", async () => {
    provider([], { signInDown: true });
    h.waiting = false;
    h.open.mockResolvedValue(opened());
    const response = await act(newLandingId(), STRONG);
    expect(response.status).toBe(503);
    expect(landingCleared(response)).toBe(false);

    provider();
    h.adminDown = ["GET"];
    const unread = await act(newLandingId(), STRONG);
    expect(unread.status).toBe(503);
    expect(h.consume).not.toHaveBeenCalled();
  });

  it("names the organization and both purposes, and says neither that a record exists nor that none does", async () => {
    provider();
    h.sender.mockReturnValue({
      tenant_id: TENANT,
      default_from_name: "Harbor Mission",
      id: "sender",
      is_connected: false,
      domain_authenticated: false,
      default_from_email: null,
      reply_to_email: null,
      resend_api_key_encrypted: null,
    });
    const { message } = await producer().landing(context(newLandingId()));
    expect(message).toBe(
      "Choose the password you’ll use to sign in. This creates your account with Harbor Mission and adds any giving history Harbor Mission can match to you by this address.",
    );
  });

  it("names the organization as Core knows it when its sender has no name", async () => {
    provider();
    const { message } = await producer().landing(context(newLandingId()));
    expect(message).toContain("your account with Harbor Trust and adds any");
  });

  it("names the account alone, and adds nothing to it, when that is all the mail said", async () => {
    provider();
    h.claim.mockImplementation(answers());
    h.names = false;
    const { message } = await producer().landing(context(newLandingId()));
    expect(message).toBe(
      "Choose the password you’ll use to sign in. This creates your account with Harbor Trust.",
    );

    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG, GIFT);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/checkout?");
    expect(h.claim).not.toHaveBeenCalled();
  });

  it.each([
    ["the organization's name", () => h.sender.mockReturnValue({ down: true })],
    ["Core's own name for it", () => h.down.add("tenant")],
    ["what the mail said", () => h.down.add("names")],
  ])(
    "offers to try again when %s can't be read, uses nothing, and then shows the page",
    async (_what, outage) => {
      provider();
      vi.spyOn(console, "error").mockReturnValue(undefined);
      outage();
      const place = context(newLandingId());
      const view = await producer().landing(place);
      expect(view.message).not.toContain("your organization");
      expect(view.form).toMatchObject({ step: "show", button: "Try again" });
      expect(view.form?.password).toBeUndefined();

      const show = async () =>
        await producer().act(place, new URLSearchParams({ step: "show" }));

      expect((await show()).status).toBe(503);
      h.sender.mockReturnValue(null);
      h.down.clear();
      const shown = await show();
      expect(shown.status).toBe(200);
      await expect(shown.text()).resolves.toContain('name="password"');
      expect(h.open).not.toHaveBeenCalled();
    },
  );
});

describe("AL-2671: two submissions for one login", () => {
  const BUSY = "We’re still finishing your account. Try again in a moment.";

  const OTHER = "another strong phrase";

  const sealedOpening = (landing: string) => ({
    status: "sealed" as const,
    recipientUserId: USER.id,
    sealed: sealWithLanding(HASH, landing, LINK),
    awaitsConfirmation: true,
  });

  function paused(hook: typeof h.applying) {
    let resume = () => {};

    const waiting = new Promise<void>((resolve) => {
      resume = resolve;
    });

    let reached = () => {};

    const asked = new Promise<void>((resolve) => {
      reached = resolve;
    });

    hook.mockImplementationOnce(async () => {
      reached();
      await waiting;
    });

    return { asked, resume };
  }

  const writes = () =>
    h.timeline.filter((step) => /^(?:reset|save)/.test(step));

  it("asks the second one to try again and uses nothing for it; the password the first one chose is the last one written", async () => {
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const read = paused(h.applying);
    const first = act(landing, STRONG);
    await read.asked;
    const second = await act(landing, OTHER);
    expect(second.status).toBe(409);
    expect(landingCleared(second)).toBe(false);
    await expect(second.text()).resolves.toContain(BUSY);
    expect(h.timeline).toEqual([]);
    read.resume();
    expect((await first).status).toBe(303);
    expect(writes()).toEqual(["reset", `save:${STRONG}`]);
    expect(h.leases.size).toBe(0);
  });

  it.each([
    ["before the reset is applied", () => paused(h.applying)],
    ["once the reset was applied", () => paused(h.extended)],
    [
      "just before it confirms the address",
      () => {
        h.extended.mockResolvedValueOnce(undefined);

        return paused(h.extended);
      },
    ],
  ])(
    "leaves a login alone that another page finished while the first one stood still %s: the chosen password and a name set since stay",
    async (_when, pause) => {
      provider();
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const held = pause();
      const first = act(landing, OTHER);
      await held.asked;
      h.leases.clear();
      expect((await act(landing, STRONG)).status).toBe(303);
      h.login.name = "Ada";
      held.resume();
      expect((await first).status).toBeGreaterThanOrEqual(400);
      expect(h.login).toEqual({ password: STRONG, name: "Ada" });
    },
  );

  it("holds the login until the password is saved, and gives it back whatever the answer", async () => {
    provider([WEAK]);
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    expect((await act(landing, WEAK)).status).toBe(422);
    expect(h.leaseCalls).toEqual([
      "reserve",
      "extend",
      "extend",
      "extend",
      "release",
    ]);
    expect(h.leases.size).toBe(0);
  });

  describe("when the last write or an answer hangs", () => {
    beforeEach(() => {
      vi.useFakeTimers({
        toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    function reopen() {
      const sealed = h.stash.mock.calls[0]?.[3];
      assert.isDefined(sealed);
      h.open.mockResolvedValue({
        status: "session",
        recipientUserId: USER.id,
        sealed,
      });
    }

    async function firstTry(password: string) {
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const save = paused(h.saving);
      const answered = vi.fn<() => void>();

      const submit = async () => {
        const response = await act(landing, password);
        answered();

        return response;
      };

      const first = submit();
      await save.asked;
      reopen();

      return { answered, first, landing, save };
    }

    it("gives the save up after 15 seconds and asks a second try to wait; once the reservation has run out, the second try's password is the one that stays", async () => {
      provider();
      const { answered, first, landing, save } = await firstTry(STRONG);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(answered).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(answered).toHaveBeenCalledOnce();
      h.login.password = STRONG;
      const waited = await act(landing, OTHER);
      expect(waited.status).toBe(409);
      expect(landingCleared(waited)).toBe(false);
      await expect(waited.text()).resolves.toContain(BUSY);
      const gaveUp = await first;
      expect(gaveUp.status).toBe(503);
      expect(landingCleared(gaveUp)).toBe(false);
      await vi.advanceTimersByTimeAsync(15_000);
      expect((await act(landing, OTHER)).status).toBe(303);
      save.resume();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.login.password).toBe(OTHER);
    });

    it("writes nothing over a second try's password when the first save stood still longer than the reservation", async () => {
      provider();
      const { first, landing, save } = await firstTry(STRONG);
      await vi.advanceTimersByTimeAsync(31_000);
      expect((await act(landing, OTHER)).status).toBe(303);
      save.resume();
      expect((await first).status).toBeGreaterThanOrEqual(400);
      expect(h.login.password).toBe(OTHER);
    });

    async function lastRenewal(password: string) {
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      h.extended
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined);
      const renewal = paused(h.extended);
      const first = act(landing, password);
      await renewal.asked;
      reopen();

      return { first, landing, renewal };
    }

    it("saves nothing when the last renewal is answered after another page has finished", async () => {
      provider();
      const { first, landing, renewal } = await lastRenewal(STRONG);
      await vi.advanceTimersByTimeAsync(31_000);
      expect((await act(landing, OTHER)).status).toBe(303);
      renewal.resume();
      expect((await first).status).toBe(409);
      expect(h.login.password).toBe(OTHER);
    });

    it("saves nothing when the last renewal is answered after more than 10 seconds", async () => {
      provider();
      const { first, renewal } = await lastRenewal(STRONG);
      await vi.advanceTimersByTimeAsync(10_001);
      renewal.resume();
      expect((await first).status).toBe(409);
      expect(h.timeline).not.toContain(`save:${STRONG}`);
      expect(h.leases.size).toBe(0);
    });

    it("lets a refresh before the save run its course, sends no save once the 15 seconds are over, and keeps the login reserved", async () => {
      provider();
      h.redeem.mockResolvedValue({
        accessToken: jwt("otp", 95),
        refreshToken: "otp-refresh",
        userId: USER.id,
      });

      const refresh = paused(h.refreshing);
      const { first, landing, renewal } = await lastRenewal(STRONG);
      await vi.advanceTimersByTimeAsync(9000);
      renewal.resume();
      await refresh.asked;
      await vi.advanceTimersByTimeAsync(16_000);
      refresh.resume();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.timeline).toContain("refreshed");
      expect((await first).status).toBe(503);
      expect(h.timeline).not.toContain(`save:${STRONG}`);
      expect(h.leaseCalls).not.toContain("release");
      expect((await act(landing, OTHER)).status).toBe(409);
    });

    it("goes on when the answer to the last renewal takes less than 10 seconds", async () => {
      provider();
      const { first, renewal } = await lastRenewal(STRONG);
      await vi.advanceTimersByTimeAsync(9000);
      renewal.resume();
      expect((await first).status).toBe(303);
      expect(h.leases.size).toBe(0);
    });

    it.each([
      ["an outage", { down: [STRONG] }],
      ["a request time-out", { timedOut: [STRONG] }],
      ["another login", { stranger: [STRONG] }],
    ])(
      "holds the login after a save answered with %s until the reservation has run out",
      async (_what, options) => {
        provider([], options);
        const landing = newLandingId();
        h.open.mockResolvedValue(sealedOpening(landing));
        expect((await act(landing, STRONG)).status).toBe(503);
        reopen();
        await vi.advanceTimersByTimeAsync(29_000);
        expect((await act(landing, OTHER)).status).toBe(409);
        expect(h.timeline).not.toContain(`save:${OTHER}`);
        await vi.advanceTimersByTimeAsync(1000);
        expect((await act(landing, OTHER)).status).toBe(303);
        expect(h.login.password).toBe(OTHER);
        expect(h.leases.size).toBe(0);
      },
    );

    it("lets the next try in at once after a clear refusal", async () => {
      provider([WEAK]);
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      expect((await act(landing, WEAK)).status).toBe(422);
      reopen();
      expect((await act(landing, STRONG)).status).toBe(303);
      expect(h.leases.size).toBe(0);
    });
  });

  it("finishes a retry with the password an earlier try has already saved", async () => {
    provider([], { same: [STRONG] });
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(303);
    expect(h.consume).toHaveBeenCalledOnce();
  });

  it("confirms nothing while what an earlier sign-up left can't be taken away", async () => {
    provider();
    h.down.add("reset");
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    await expect(act(landing, STRONG)).rejects.toThrow("unavailable");
    expect(h.timeline).toEqual([]);
    expect(h.redeem).not.toHaveBeenCalled();
    expect(h.leases.size).toBe(0);
  });

  it("refuses the link of a login that no longer exists", async () => {
    provider();
    h.gone = true;
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    expect((await act(landing, STRONG)).status).toBe(410);
    expect(h.timeline).toEqual([]);
    expect(h.leases.size).toBe(0);
  });
});
