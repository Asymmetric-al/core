import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { NextRequest } from "next/server";
import { readPasswordForm } from "./doorway-password-form";
import { afterEach, assert, beforeEach, vi } from "vitest";
import { z } from "zod";
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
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
  mailbox: ((): string | null => null)(),
  gone: false,
  adminDown: new Array<string>(),
  othersStatus: 204,
  sender: vi.fn<() => object | null>(),
  claim: vi.fn<(step: string) => Response>(),
  tenant: "Harbor Trust",
  names: true,
  down: new Set<string>(),
  leases: new Map<string, { token: string; until: number }>(),
  leaseCalls: new Array<string>(),
  prepared: vi.fn<() => Promise<void>>(),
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

  return Response.json({
    account: LOGIN_LEASE,
    token,
    passwordChosen: h.waiting ? null : h.login.password !== "",
  });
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

  if (url.endsWith("/rpc/begin_login_confirmation")) {
    const prepared = z
      .strictObject({
        ...recipientArgs,
        p_lease_token: z.string(),
      })
      .omit({ p_kind: true })
      .parse(args);

    const ready = liveLease()?.token === prepared.p_lease_token;
    await h.prepared();

    return h.down.has("prepare") ? DOWN() : Response.json(ready);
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

        if (result === "unavailable" || result === "busy") {
          return Response.json({}, { status: 503 });
        }

        h.waiting = false;

        return Response.json({
          access_token: result.accessToken,
          refresh_token: result.refreshToken,
          user: { id: result.userId },
        });
      }

      if (url.endsWith("/rest/v1/rpc/own_login_mailbox")) {
        return h.mailbox === null ? DOWN() : Response.json(h.mailbox);
      }

      if (url.endsWith("/auth/v1/user") && call.method === "GET") {
        return Response.json(USER);
      }

      if (url.endsWith("/auth/v1/user") && call.method === "PUT") {
        const { password: typed } = passwordBody.parse(JSON.parse(call.body));
        h.timeline.push(typed.length === 64 ? "save:unkept" : `save:${typed}`);

        if (options.same?.includes(typed)) {
          h.login.password = typed;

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

        return h.othersStatus === 204
          ? new Response(null, { status: 204 })
          : Response.json(
              { message: "Could not end the other sessions" },
              { status: h.othersStatus },
            );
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

        if (typed !== h.login.password) {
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

const passwordForm = (password: string) =>
  new URLSearchParams({ step: "password", password });

function producer() {
  const result = doorwayProducer("registration");
  assert.isDefined(result);

  return result;
}

async function offeredForm(
  response: Response,
  landing: string,
  password?: string,
) {
  const { path, csrf } = context(landing);

  return await readPasswordForm(response, path, csrf, password);
}

function act(landingId: string, input: string | URLSearchParams, entry = "") {
  const result = producer();

  const cookie = Array.from(h.jar, ([name, value]) => `${name}=${value}`).join(
    "; ",
  );

  const request = new NextRequest("http://localhost:3000/auth/link/x", {
    headers: { host: "localhost:3000", cookie },
  });

  return inRequest(request, () =>
    result.act(
      context(landingId, entry),
      input instanceof URLSearchParams ? input : passwordForm(input),
    ),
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

export function registrationFixture() {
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
    h.othersStatus = 204;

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
      h.prepared,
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
    h.prepared.mockResolvedValue(undefined);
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
}

export {
  h,
  TENANT,
  USER,
  HASH,
  FRESH,
  LINK,
  WEAK,
  STRONG,
  jwt,
  DOWN,
  provider,
  context,
  producer,
  offeredForm,
  act,
  authCookies,
  authSetCookies,
  landingCleared,
  saves,
};
