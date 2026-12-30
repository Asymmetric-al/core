import type { Database } from "@asym/database/types";
import type { AuthError } from "@supabase/supabase-js";
import {
  ExpectedOutageError,
  stubIdentityRequests,
} from "./identity-transport";
import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { NextRequest } from "next/server";
import { z } from "zod";
import { readPasswordForm } from "./doorway-password-form";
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

import type * as Links from "../../../packages/api/src/identity/protected-links";
import { POST } from "../../../packages/api/src/auth/doorway";
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import {
  newLandingId,
  newLinkSecrets,
  sealWithLanding,
  sealWithVerifier,
} from "../../../packages/api/src/auth/link-seal";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-clear-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://clear.example.test");
});

let sessionUser: { id: string; email: string } | null = null;

const h = vi.hoisted(() => ({
  press: vi.fn<typeof Links.pressProtectedLink>(),
  origin: vi.fn<typeof Links.readProtectedLinkOrigin>(),
  login: vi.fn<() => Response>(),
  open: vi.fn(),
  confirm: vi.fn(),
  consume: vi.fn(),
  stash: vi.fn<typeof Links.stashProtectedLandingSession>(),
  advance: vi.fn(),
  take: vi.fn<() => Promise<string | null>>(),
  reset: vi.fn<typeof Links.resetUnconfirmedLogin>(),
  keep: vi.fn<typeof Links.extendLinkIssuanceLease>(),
  release: vi.fn<typeof Links.releaseLinkIssuanceLease>(),
  token:
    vi.fn<
      (
        ...args: [string, string, string | null]
      ) => Promise<{ userId: string; email: string; tokenHash: string }>
    >(),
  redeem: vi.fn<
    (...args: [string, string, string | null]) => Promise<{
      userId: string;
      accessToken: string;
      refreshToken: string;
    }>
  >(),
  accept: vi.fn<
    (
      call: InvitationClient,
      selector: string,
      verifier: string,
      tenant: string,
    ) => Promise<
      | { ok: true }
      | {
          ok: false;
          status: number;
          code: keyof typeof refusals;
          error: string;
        }
    >
  >(),
  clear: vi.fn(),
  order: new Array<string>(),
  endOthers: vi.fn(),
  verified: {
    getSession: vi.fn(),
    setSession: vi.fn(),
    getUser: vi.fn(),
    updateUser: vi.fn(),
    signOut: vi.fn(),
    signInWithPassword: vi.fn(),
  },
  auth: {
    setSession: vi.fn(),
    getUser: vi.fn(),
    getSession: vi.fn(),
    updateUser: vi.fn(),
    signOut: vi.fn(),
    signInWithPassword: vi.fn(),
  },
}));

type InvitationClient = { auth: typeof h.verified | typeof h.auth };

function invitationRpc(this: InvitationClient, name: string, input: unknown) {
  if (name !== "accept_membership_invitation") {
    unexpected.push("invitation RPC");
    throw new Error("Unexpected invitation RPC");
  }

  const args = z
    .strictObject({ p_selector: z.string(), p_verifier: z.string() })
    .safeParse(input);

  if (!args.success) {
    unexpected.push("invitation args");
    throw new Error("Unexpected invitation data");
  }

  pendingAccepts += 1;

  return {
    setHeader: async (header: string, tenant: string) => {
      if (header !== "x-asym-tenant") {
        unexpected.push("invitation scope");
        throw new Error("Unexpected invitation scope");
      }

      const result = await h.accept(
        this,
        args.data.p_selector,
        args.data.p_verifier,
        tenant,
      );

      pendingAccepts -= 1;

      if (result.ok) {
        return {
          data: {
            invitation_id: INVITATION.selector,
            tenant_id: tenant,
            membership_id: "membership",
            user_id: USER.id,
            role: "staff",
            staff_role: null,
            is_tenant_admin: false,
            revived: false,
            accepted_at: "2026-11-01T00:00:00Z",
          },
          error: null,
        };
      }

      return {
        data: null,
        error: { code: refusals[result.code], message: result.error },
      };
    },
  };
}

const refusals = {
  INVITATION_INVALID: "42501",
  LOGIN_TIED_ELSEWHERE: "21000",
  WORKER_HAS_LOGIN: "55006",
  RETRY: "55P03",
  ALREADY_MEMBER: "23505",
};

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The invitation test counts browser session installs separately from password sign-ins, including calls that finish without a provider request.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: h.auth, rpc: invitationRpc }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The verified invitation client must expose password saves and local sign-out in order using the fixture's opaque access token, which the SDK cannot decode.
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/supabase-js")>();

  return {
    ...sdk,
    createClient: (url: string, key: string) =>
      key === "fixture-clear-key"
        ? sdk.createClient<Database>(url, key, {
            auth: { autoRefreshToken: false, persistSession: false },
          })
        : {
            auth: { ...h.verified, admin: { signOut: h.endOthers } },
            rpc: invitationRpc,
          },
  };
});

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";

const USER = {
  id: "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d",
  email: "invitee@example.test",
};

const SOMEONE = {
  id: "7b0e4c1a-9d2f-4e6b-8a3c-5f1d2e0b9a47",
  email: "else@example.test",
};

const HASH = "pkce_5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b";
const LEASE = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SELECTOR = "s".repeat(43);
const CSRF = "c".repeat(43);
const LANDING = newLandingId();

const OTHER_ACCOUNT_TITLE = "You’re signed in with a different account";

const OTHER_ACCOUNT_MESSAGE =
  "This invitation is for another account. Sign out, sign in with the invited account, then open the link in your email again.";

const SESSION_DOWN = {
  data: { user: null },
  error: { name: "AuthRetryableFetchError", status: 503 },
};

const INVITATION = {
  selector: "i".repeat(43),
  verifier: "v".repeat(43),
  email: USER.email,
};

function context(base = "/admin") {
  return {
    request: new Request(
      `https://a.example.test${base}/auth/link/${SELECTOR}`,
      {
        method: "POST",
        headers: { "x-asym-front-visitor": "198.51.100.40" },
      },
    ),
    selector: SELECTOR,
    path: `${base}/auth/link/${SELECTOR}`,
    recoveryPath: `${base}/forgot-password`,
    tenantId: TENANT,
    nameGeneration: 7,
    surface: base === "/admin" ? ("staff" as const) : ("missionary" as const),
    landingId: LANDING,
    csrf: CSRF,
  };
}

const sealed = (surface: "staff" | "missionary" = "staff") =>
  sealWithLanding(JSON.stringify(INVITATION), LANDING, {
    tenantId: TENANT,
    nameGeneration: 7,
    surface,
    kind: "invitation",
    selector: SELECTOR,
  });

const opening = (awaitsConfirmation: boolean) => ({
  status: "sealed",
  recipientUserId: USER.id,
  sealed: sealed(),
  awaitsConfirmation,
});

const form = (fields: Record<string, string>) => new URLSearchParams(fields);

function producer() {
  const result = doorwayProducer("invitation");
  assert.isDefined(result);

  return result;
}

const unexpected: string[] = [];
let pendingAccepts = 0;

aroundEach(async (runTest) => {
  const request = new NextRequest("http://localhost:3000/", {
    headers: { host: "localhost:3000" },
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

beforeEach(() => {
  stubSupabasePublicEnv("https://invitation.example.test");
  vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-provider-key");
  stubIdentityRequests(
    {
      pressProtectedLink: h.press,
      readProtectedLinkOrigin: h.origin,
      openProtectedLanding: h.open,
      confirmProtectedLanding: h.confirm,
      consumeProtectedLanding: h.consume,
      stashProtectedLandingSession: h.stash,
      advanceLoginLinkEpoch: h.advance,
      reserveLoginFinish: async (userId) => {
        assert.equal(userId, USER.id);
        const token = await h.take();

        return token
          ? {
              account: `login-password:${userId}`,
              token,
              passwordChosen: h.verified.updateUser.mock.calls.length > 0,
            }
          : null;
      },
      extendLinkIssuanceLease: h.keep,
      releaseLinkIssuanceLease: h.release,
      beginLoginConfirmation: async (key, userId, token) =>
        key.selector === SELECTOR && userId === USER.id && token === LEASE,
      resetUnconfirmedLogin: h.reset,
    },
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const visitor = request.headers.get("sb-forwarded-for");

      if (
        request.url ===
          "https://clear.example.test/rest/v1/rpc/clear_sign_in_account" &&
        request.method === "POST" &&
        request.headers.get("apikey") === "fixture-clear-key"
      ) {
        const args = z
          .strictObject({ p_account: z.string() })
          .parse(await request.json());

        await h.clear(args.p_account);

        return new Response(null, { status: 204 });
      }

      if (
        request.method === "GET" &&
        request.url ===
          `https://invitation.example.test/auth/v1/admin/users/${USER.id}` &&
        request.headers.get("authorization") === "Bearer fixture-provider-key"
      ) {
        return h.login().clone();
      }

      if (
        request.method === "POST" &&
        request.url ===
          "https://invitation.example.test/auth/v1/admin/generate_link"
      ) {
        const body = z
          .object({ type: z.literal("signup"), email: z.string() })
          .parse(await request.json());

        const link = await h.token(body.type, body.email, visitor);

        return Response.json({
          id: link.userId,
          email: link.email,
          hashed_token: link.tokenHash,
        });
      }

      if (
        request.method === "POST" &&
        request.url === "https://invitation.example.test/auth/v1/verify"
      ) {
        const body = z
          .object({ type: z.literal("signup"), token_hash: z.string() })
          .parse(await request.json());

        const session = await h.redeem(body.type, body.token_hash, visitor);

        return Response.json({
          access_token: session.accessToken,
          refresh_token: session.refreshToken,
          user: { id: session.userId },
        });
      }

      unexpected.push(request.url);
      throw new Error("Unexpected invitation request");
    },
    "clear",
  );
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

  for (const fn of [
    h.press,
    h.origin,
    h.login,
    h.open,
    h.confirm,
    h.consume,
    h.stash,
    h.advance,
    h.take,
    h.reset,
    h.keep,
    h.release,
    h.token,
    h.redeem,
    h.accept,
    h.clear,
    h.endOthers,
    ...Object.values(h.auth),
    ...Object.values(h.verified),
  ]) {
    fn.mockReset();
  }

  h.order.length = 0;
  h.verified.setSession.mockResolvedValue({ error: null });
  h.verified.getUser.mockResolvedValue({ data: { user: USER }, error: null });
  h.verified.updateUser.mockImplementation(
    async ({ password }: { password: string }) => {
      h.order.push(password.length === 64 ? "save:unkept" : `save:${password}`);

      return { data: { user: { id: USER.id } }, error: null };
    },
  );
  h.verified.signOut.mockResolvedValue({ error: null });
  h.verified.getSession.mockResolvedValue({
    data: { session: { access_token: "access" } },
    error: null,
  });
  h.endOthers.mockImplementation(async () => {
    h.order.push("others");

    return { error: null };
  });
  h.verified.signInWithPassword.mockImplementation(
    async ({ password }: { password: string }) => {
      h.order.push("sign-in");

      return password === "a long new phrase"
        ? { data: { user: USER }, error: null }
        : {
            data: { user: null },
            error: { status: 400, code: "invalid_credentials" },
          };
    },
  );
  h.login.mockReturnValue(Response.json({ id: USER.id }));
  sessionUser = null;
  h.auth.getUser.mockImplementation(async () => ({
    data: { user: sessionUser },
    error: null,
  }));
  h.auth.getSession.mockResolvedValue({ data: { session: null } });
  h.auth.setSession.mockImplementation(async () => {
    sessionUser = USER;

    return { error: null };
  });
  h.auth.updateUser.mockResolvedValue({
    data: { user: { id: USER.id } },
    error: null,
  });
  h.auth.signOut.mockResolvedValue({ error: null });
  h.auth.signInWithPassword.mockResolvedValue({ error: null });
  h.confirm.mockImplementation(async () => {
    h.order.push("confirm");

    return true;
  });
  h.consume.mockImplementation(async () => {
    h.order.push("use");

    return true;
  });
  h.take.mockResolvedValue(LEASE);
  h.keep.mockResolvedValue(true);
  h.reset.mockImplementation(async (userId) => {
    assert.equal(userId, USER.id);
    h.order.push("reset");

    return { state: "waiting", email: USER.email };
  });
  h.stash.mockResolvedValue(true);
  h.clear.mockResolvedValue(undefined);
  h.token.mockResolvedValue({
    userId: USER.id,
    email: USER.email,
    tokenHash: HASH,
  });
  h.redeem.mockResolvedValue({
    accessToken: "access",
    refreshToken: "refresh",
    userId: USER.id,
  });
  h.accept.mockImplementation(async () => {
    h.order.push("accept");

    return { ok: true };
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  assert.deepEqual(unexpected.splice(0), []);
  assert.equal(pendingAccepts, 0);
});

describe("AL-2671 N4 2b (invariant 12): the invitation's landing step", () => {
  it("asks a new person, whose login awaits confirmation, for the password they will sign in with", async () => {
    h.open.mockResolvedValue(opening(true));
    const view = await producer().landing(context());
    expect(view.title).toBe("Accept your invitation");
    expect(view.form).toMatchObject({
      step: "password",
      button: "Accept invitation",
      password: { label: "Password" },
    });
  });

  it("asks a new person who sends no password to enter a new one", async () => {
    h.open.mockResolvedValue(opening(true));

    const response = await producer().act(
      context(),
      form({ step: "password", password: "" }),
    );

    expect(response.status).toBe(400);
    await expect(response.text()).resolves.toContain("Enter a new password.");
    expect(h.take).not.toHaveBeenCalled();
  });

  it("asks an existing login signed in in this browser only to accept, a signed-out browser to sign in with it first, and anyone else to sign out and continue, never for a password", async () => {
    h.open.mockResolvedValue(opening(false));
    sessionUser = USER;
    const accepting = await producer().landing(context());
    expect(accepting.form).toMatchObject({
      step: "accept",
      button: "Accept invitation",
    });
    expect(accepting.form?.password).toBeUndefined();

    sessionUser = null;
    const signIn = await producer().landing(context());
    expect(signIn.title).toBe("Sign in to accept your invitation");
    expect(signIn.form).toBeUndefined();
    expect(signIn.link).toEqual({ href: "/admin/login", label: "Sign in" });

    sessionUser = SOMEONE;
    const other = await producer().landing(context());
    expect(other).toEqual({
      title: OTHER_ACCOUNT_TITLE,
      message: OTHER_ACCOUNT_MESSAGE,
      form: {
        action: `/admin/auth/link/${SELECTOR}`,
        csrf: CSRF,
        step: "switch",
        button: "Sign out and continue",
      },
    });
  });

  it("says a kept landing cannot be opened right now while the session cannot be read, rather than that nobody is signed in", async () => {
    h.open.mockResolvedValue(opening(false));
    sessionUser = USER;
    h.auth.getUser.mockResolvedValue(SESSION_DOWN);
    const view = await producer().landing(context());
    expect(view.title).toBe("We can’t open this link right now");
    expect(view.form).toBeUndefined();
  });

  it("for a new person, mints the provider token only at the landing step and keeps the verified session out of the browser; an earlier password and earlier names are replaced before the address is confirmed, the typed password is saved before the invitation is accepted, and only then is the landing confirmed and used and the person signed in (fix round F1)", async () => {
    h.open.mockResolvedValue(opening(true));

    const response = await producer().act(
      context(),
      form({ step: "password", password: "a long new phrase" }),
    );

    expect(h.token).toHaveBeenCalledWith("signup", USER.email, "198.51.100.40");
    expect(h.redeem).toHaveBeenCalledWith("signup", HASH, "198.51.100.40");
    expect(h.auth.setSession).not.toHaveBeenCalled();
    expect(h.accept).toHaveBeenCalledWith(
      expect.anything(),
      INVITATION.selector,
      INVITATION.verifier,
      TENANT,
    );
    expect(h.endOthers).toHaveBeenCalledWith("access", "others");
    expect(h.order).toEqual([
      "reset",
      "save:a long new phrase",
      "others",
      "accept",
      "confirm",
      "use",
    ]);
    expect(h.auth.signInWithPassword).toHaveBeenCalledWith({
      email: USER.email,
      password: "a long new phrase",
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/admin");
  });

  it("offers a new invitee the saved-password form after the other sessions could not be ended", async () => {
    h.open.mockResolvedValue(opening(true));
    h.endOthers.mockResolvedValue({ error: { status: 403 } });
    const ctx = context();
    const password = "a long new phrase";

    const stopped = await producer().act(
      ctx,
      form({ step: "password", password }),
    );

    expect(stopped.status).toBe(503);
    expect(h.accept).not.toHaveBeenCalled();
    expect(h.auth.signInWithPassword).not.toHaveBeenCalled();
    const saved = h.stash.mock.calls[0];
    assert.isDefined(saved);
    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: saved[3],
    });
    h.endOthers.mockResolvedValue({ error: null });

    const wrong = await producer().act(
      ctx,
      await readPasswordForm(stopped, ctx.path, CSRF, "a different phrase"),
    );

    expect(wrong.status).toBe(422);
    expect(h.accept).not.toHaveBeenCalled();
    expect(h.consume).not.toHaveBeenCalled();
    expect(h.auth.signInWithPassword).not.toHaveBeenCalled();

    const finished = await producer().act(
      ctx,
      await readPasswordForm(wrong, ctx.path, CSRF, password),
    );

    expect(finished.status).toBe(303);
    expect(h.verified.updateUser).toHaveBeenCalledOnce();
    expect(h.accept).toHaveBeenCalledOnce();
    expect(h.consume).toHaveBeenCalledOnce();
    expect(h.redeem).toHaveBeenCalledOnce();
  });

  it("leaves an invitation open when the verified session has no access token", async () => {
    h.open.mockResolvedValue(opening(true));
    h.verified.getSession.mockResolvedValue({
      data: { session: null },
      error: null,
    });

    const response = await producer().act(
      context(),
      form({ step: "password", password: "a long new phrase" }),
    );

    expect(response.status).toBe(503);
    expect(h.endOthers).not.toHaveBeenCalled();
    expect(h.accept).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.consume).not.toHaveBeenCalled();
    expect(h.auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("for a new person, a password the provider refuses accepts nothing and confirms nothing, signs no one in, and has already replaced any earlier password (fix round F1)", async () => {
    h.open.mockResolvedValue(opening(true));
    h.verified.updateUser.mockResolvedValue({
      data: { user: null },
      error: Object.assign(new Error("weak"), {
        status: 422,
        code: "weak_password",
      }),
    });

    const response = await producer().act(
      context(),
      form({ step: "password", password: "a long new phrase" }),
    );

    expect(response.status).toBe(422);
    expect(h.order).toEqual(["reset"]);
    expect(h.verified.updateUser).toHaveBeenCalledOnce();
    expect(h.accept).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.auth.setSession).not.toHaveBeenCalled();
    expect(h.auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("for a new person, a refusal of the invitation after the save is answered with no one signed in, the landing cleared and the verified session ended (fix round F2)", async () => {
    h.open.mockResolvedValue(opening(true));

    for (const [refusal, status] of [
      [
        {
          ok: false,
          status: 403,
          code: "INVITATION_INVALID",
          error: "Invitation is invalid or no longer available",
        },
        410,
      ],
      [
        {
          ok: false,
          status: 409,
          code: "LOGIN_TIED_ELSEWHERE",
          error: "This account already belongs to another person.",
        },
        409,
      ],
    ] as const) {
      h.accept.mockResolvedValueOnce(refusal);

      const response = await producer().act(
        context(),
        form({ step: "password", password: "a long new phrase" }),
      );

      expect(response.status).toBe(status);
      expect(
        response.headers
          .getSetCookie()
          .some((cookie) => cookie.startsWith("asym_landing=;")),
      ).toBe(true);
    }

    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.auth.signInWithPassword).not.toHaveBeenCalled();
    expect(h.verified.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("for a new person, once the provider has taken the password, a refusal of the invitation (409 or 410) or of the landing's confirmation still advances the login's epoch, while an outage keeps the landing for a retry (confirmation N1)", async () => {
    h.open.mockResolvedValue(opening(true));

    const act = () =>
      producer().act(
        context(),
        form({ step: "password", password: "a long new phrase" }),
      );

    for (const [refusal, status] of [
      [
        {
          ok: false,
          status: 403,
          code: "INVITATION_INVALID",
          error: "Invitation is invalid or no longer available",
        },
        410,
      ],
      [
        {
          ok: false,
          status: 409,
          code: "WORKER_HAS_LOGIN",
          error: "This worker already has a login.",
        },
        409,
      ],
    ] as const) {
      h.advance.mockClear();
      h.accept.mockResolvedValueOnce(refusal);
      expect((await act()).status).toBe(status);
      expect(h.advance).toHaveBeenCalledWith(USER.id);
    }

    h.advance.mockClear();
    h.confirm.mockResolvedValueOnce(false);
    expect((await act()).status).toBe(410);
    expect(h.advance).toHaveBeenCalledWith(USER.id);

    h.advance.mockClear();
    h.accept.mockResolvedValueOnce({
      ok: false,
      status: 503,
      code: "RETRY",
      error: "This organization is busy right now. Try again.",
    });
    expect((await act()).status).toBe(503);
    expect(h.advance).not.toHaveBeenCalled();
  });

  it("for a new person, a stash the records refuse stops before any session, save or acceptance (fix round F1)", async () => {
    h.open.mockResolvedValue(opening(true));
    h.stash.mockResolvedValue(false);

    const response = await producer().act(
      context(),
      form({ step: "password", password: "a long new phrase" }),
    );

    expect(response.status).toBe(410);
    expect(h.verified.setSession).not.toHaveBeenCalled();
    expect(h.verified.updateUser).not.toHaveBeenCalled();
    expect(h.accept).not.toHaveBeenCalled();
  });

  it("asks a new person to try again, and uses nothing, while another page is finishing the same login", async () => {
    h.open.mockResolvedValue(opening(true));

    const submit = () =>
      producer().act(
        context(),
        form({ step: "password", password: "a long new phrase" }),
      );

    const unchanged = async (response: Response) => {
      expect(response.status).toBe(409);
      expect(response.headers.getSetCookie()).toEqual([]);
      await expect(response.text()).resolves.toContain(
        "We’re still finishing your account. Try again in a moment.",
      );
      expect(h.redeem).not.toHaveBeenCalled();
      expect(h.token).not.toHaveBeenCalled();
    };

    h.take.mockResolvedValueOnce(null);
    await unchanged(await submit());
    expect(h.release).not.toHaveBeenCalled();

    h.keep.mockResolvedValueOnce(false);
    await unchanged(await submit());

    h.open
      .mockResolvedValueOnce(opening(true))
      .mockResolvedValueOnce(opening(true))
      .mockResolvedValueOnce(opening(false));
    await unchanged(await submit());

    h.release.mockClear();
    expect((await submit()).status).toBe(303);
    expect(h.release).toHaveBeenCalledWith(`login-password:${USER.id}`, LEASE);
  });

  it("gives the login back when the provider refuses the password, and keeps it reserved when the result isn't known", async () => {
    h.open.mockResolvedValue(opening(true));

    const answer = (error: Partial<AuthError>) =>
      h.verified.updateUser.mockResolvedValueOnce({
        data: { user: null },
        error,
      });

    const submit = async () => {
      h.release.mockClear();

      const { status: code } = await producer().act(
        context(),
        form({ step: "password", password: "a long new phrase" }),
      );

      return { code, releases: h.release.mock.calls.length };
    };

    answer({ status: 422, code: "weak_password" });
    await expect(submit()).resolves.toEqual({ code: 422, releases: 1 });
    answer({ status: 0, name: "AuthRetryableFetchError" });
    await expect(submit()).resolves.toEqual({ code: 503, releases: 0 });
  });

  it("asks a login that another page has finished meanwhile to accept, or to sign in first, and keeps the invitation", async () => {
    h.open.mockResolvedValue(opening(false));

    const submit = () =>
      producer().act(
        context(),
        form({ step: "password", password: "a long new phrase" }),
      );

    const signedOut = await submit();
    expect(signedOut.status).toBe(401);
    await expect(signedOut.text()).resolves.toContain(
      "Sign in to accept your invitation",
    );
    sessionUser = USER;
    const signedIn = await submit();
    expect(signedIn.status).toBe(200);
    await expect(signedIn.text()).resolves.toContain(
      'name="step" value="accept"',
    );

    for (const response of [signedOut, signedIn]) {
      expect(response.headers.getSetCookie()).toEqual([]);
    }

    expect(h.order).toEqual([]);
  });

  it("for an existing login signed in here, accepts with no provider token and no password, confirms and uses the landing, and goes home", async () => {
    h.open.mockResolvedValue(opening(false));
    sessionUser = USER;
    const response = await producer().act(context(), form({ step: "accept" }));
    expect(h.token).not.toHaveBeenCalled();
    expect(h.redeem).not.toHaveBeenCalled();
    expect(h.auth.updateUser).not.toHaveBeenCalled();
    expect(h.accept).toHaveBeenCalledWith(
      expect.anything(),
      INVITATION.selector,
      INVITATION.verifier,
      TENANT,
    );
    expect(h.confirm).toHaveBeenCalledWith(
      expect.anything(),
      "invitation",
      USER.id,
    );
    expect(h.consume).toHaveBeenCalledWith(
      expect.anything(),
      "invitation",
      USER.id,
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/admin");
    expect(response.headers.getSetCookie().join("\n")).toContain(
      "asym_landing=;",
    );
  });

  it("answers a membership this login already holds as a refusal: nothing confirmed or used, no epoch advanced, no way home (fix round F6)", async () => {
    h.open.mockResolvedValue(opening(false));
    sessionUser = USER;
    h.accept.mockResolvedValue({
      ok: false,
      status: 409,
      code: "ALREADY_MEMBER",
      error: "You already hold this active membership in this organization",
    });
    const response = await producer().act(context(), form({ step: "accept" }));
    expect(response.status).toBe(409);
    await expect(response.text()).resolves.toContain(
      "You already hold this active membership in this organization",
    );
    expect(response.headers.get("location")).toBeNull();
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.consume).not.toHaveBeenCalled();
    expect(h.advance).not.toHaveBeenCalled();
  });

  it("for an existing login, accepts nothing for a browser signed in as anyone else or not at all, and keeps the landing for after sign-in", async () => {
    h.open.mockResolvedValue(opening(false));

    for (const [someone, control] of [
      [null, 'href="/admin/login">Sign in</a>'],
      [SOMEONE, 'name="step" value="switch"'],
    ] as const) {
      sessionUser = someone;

      const response = await producer().act(
        context(),
        form({ step: "accept" }),
      );

      expect(response.status).toBe(401);
      await expect(response.text()).resolves.toContain(control);
      expect(response.headers.getSetCookie().join("\n")).not.toContain(
        "asym_landing=;",
      );
    }

    sessionUser = USER;
    h.auth.getUser.mockResolvedValue(SESSION_DOWN);

    const down = await producer().act(context(), form({ step: "accept" }));

    expect(down.status).toBe(503);
    expect(down.headers.getSetCookie()).toEqual([]);
    expect(h.accept).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
  });

  describe("when the answer was lost and the same form is sent again", () => {
    const opened = { status: "open", recipientUserId: USER.id };

    const again = (fields: Record<string, string>) =>
      producer().act(context(), form(fields));

    beforeEach(() => {
      h.open.mockResolvedValue(opened);
      h.login.mockReturnValue(
        Response.json({
          id: USER.id,
          email: USER.email,
          email_confirmed_at: "2026-11-01T00:00:00Z",
        }),
      );
    });

    afterEach(() => {
      for (const change of [
        h.accept,
        h.confirm,
        h.auth.updateUser,
        h.verified.updateUser,
      ]) {
        assert.equal(change.mock.calls.length, 0);
      }
    });

    it.each([
      ["no session", null],
      ["the session of the invited person", USER],
      ["someone else's session", SOMEONE],
    ])(
      "signs a new person in with the password they chose and goes on, in a browser with %s",
      async (_what, someone) => {
        sessionUser = someone;

        const response = await again({
          step: "password",
          password: "a long new phrase",
        });

        expect(response.status).toBe(303);
        expect(response.headers.get("location")).toBe("/admin");
        expect(h.order).toEqual(["sign-in", "others", "use"]);
        expect(h.auth.signInWithPassword).toHaveBeenCalledWith({
          email: USER.email,
          password: "a long new phrase",
        });
      },
    );

    it("asks for the chosen password when another one is sent, and keeps the landing", async () => {
      sessionUser = USER;

      const response = await again({
        step: "password",
        password: "another long phrase",
      });

      expect(response.status).toBe(422);
      await expect(response.text()).resolves.toContain(
        "That password didn’t work. Enter the one you chose for this account.",
      );
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(h.order).toEqual(["sign-in"]);
      expect(h.auth.signInWithPassword).not.toHaveBeenCalled();
    });

    it("says that the invitation is already accepted, also beside a password that is missing, too short or wrong", async () => {
      for (const [password, status, error] of [
        ["", 400, "Enter the password you chose for this account."],
        ["short", 400, "Use at least 8 characters."],
        [
          "another long phrase",
          422,
          "That password didn’t work. Enter the one you chose for this account.",
        ],
      ] as const) {
        const response = await again({ step: "password", password });
        expect(response.status).toBe(status);
        const page = await response.text();
        expect(page).toContain(error);
        expect(page).toContain(
          "You’ve already accepted this invitation. Enter your password to continue.",
        );
        expect(page).not.toMatch(
          /accept your invitation|choose the password|join the organization/i,
        );
      }
    });

    it.each([
      ["was used by the first try", { status: "refused" }, 0],
      ["is still open", opened, 1],
    ])(
      "ends the login's earlier links only when needed: the landing %s",
      async (_what, reread, advances) => {
        sessionUser = USER;
        h.consume.mockResolvedValue(false);
        h.open.mockResolvedValueOnce(opened).mockResolvedValueOnce(reread);

        const response = await again({ step: "accept" });

        expect(response.status).toBe(303);
        expect(h.advance).toHaveBeenCalledTimes(advances);
      },
    );

    it("ends the login's earlier links when the use of the landing or the second look at it gets no answer", async () => {
      sessionUser = USER;
      h.consume.mockRejectedValueOnce(new ExpectedOutageError("down"));
      expect((await again({ step: "accept" })).status).toBe(303);
      expect(h.advance).toHaveBeenCalledOnce();

      h.advance.mockClear();
      h.consume.mockResolvedValue(false);
      h.open
        .mockResolvedValueOnce(opened)
        .mockRejectedValueOnce(new ExpectedOutageError("down"));
      expect((await again({ step: "accept" })).status).toBe(303);
      expect(h.advance).toHaveBeenCalledOnce();
    });

    it("takes an existing login signed in here on to the workspace", async () => {
      sessionUser = USER;

      const response = await again({ step: "accept" });

      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("/admin");
      expect(h.order).toEqual(["use"]);
    });

    it.each([
      ["nobody", null, "Sign in to accept your invitation"],
      ["someone else", SOMEONE, OTHER_ACCOUNT_TITLE],
    ])(
      "asks an existing login to sign in first when %s is signed in here, and shows it the button when it is back",
      async (_what, someone, title) => {
        sessionUser = someone;
        const response = await again({ step: "accept" });

        expect(response.status).toBe(401);
        await expect(response.text()).resolves.toContain(title);
        expect(response.headers.getSetCookie()).toEqual([]);
        expect(h.order).toEqual([]);

        sessionUser = USER;
        const back = await producer().landing(context());
        expect(back).toMatchObject({
          title: "You’ve joined the organization",
          message: "You’ve already accepted this invitation.",
          form: { step: "accept", button: "Continue" },
        });
      },
    );

    it("asks for the password on the opened page while nobody is signed in, and says so when the session cannot be read", async () => {
      const page = await producer().landing(context());
      expect(page).toMatchObject({
        title: "You’ve joined the organization",
        message:
          "You’ve already accepted this invitation. Enter your password to continue.",
        form: { step: "password", button: "Continue" },
      });

      h.auth.getUser.mockResolvedValue(SESSION_DOWN);
      const down = await producer().landing(context());
      expect(down.title).toBe("We can’t open this link right now");
      expect((await again({ step: "accept" })).status).toBe(503);
    });
  });

  it("refuses a landing the store refuses", async () => {
    h.open.mockResolvedValue({ status: "refused" });
    expect(
      (await producer().act(context(), form({ step: "accept" }))).status,
    ).toBe(410);
    expect((await producer().landing(context())).title).toBe(
      "This link can’t be used",
    );
  });
});

describe("AL-2671 R49b (FR-110): a press binds an existing login's invitation only when that login is signed in", () => {
  const HOST = "app.asymmetric.al";
  const CONFIRMED = { email_confirmed_at: "2026-11-01T00:00:00Z" };

  const landingCookies = (response: Response) =>
    response.headers
      .getSetCookie()
      .filter((cookie) => cookie.startsWith("asym_landing="));

  function mailed() {
    const { selector, verifier } = newLinkSecrets();

    const sealedCredential = sealWithVerifier(
      JSON.stringify(INVITATION),
      verifier,
      {
        tenantId: TENANT,
        nameGeneration: 0,
        surface: "staff",
        kind: "invitation",
        selector,
      },
    );

    let bound = false;
    h.press.mockImplementation(async ({ landingSealed }) => {
      if (bound) {
        return { status: "replayed" };
      }

      if (landingSealed === null) {
        return {
          status: "sealable",
          kind: "invitation",
          surface: "staff",
          sealed: sealedCredential,
          recipientUserId: USER.id,
        };
      }

      bound = true;

      return {
        status: "redeemed",
        kind: "invitation",
        surface: "staff",
        landingSeconds: 900,
      };
    });

    const press = (landing?: string) =>
      POST(
        new Request(`https://${HOST}/admin/auth/link/${selector}`, {
          method: "POST",
          headers: {
            host: HOST,
            origin: `https://${HOST}`,
            "x-asym-role-class": "staff",
            "sec-fetch-site": "same-origin",
            "content-type": "application/x-www-form-urlencoded",
            cookie: [
              `asym_doorway_csrf=${CSRF}`,
              ...(landing === undefined ? [] : [`asym_landing=${landing}`]),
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

    return { selector, verifier, press, isBound: () => bound };
  }

  function expectUnbound(response: Response, isBound: () => boolean) {
    expect(h.press).toHaveBeenCalledOnce();
    expect(h.press.mock.calls[0]?.[0].landingSealed).toBeNull();
    expect(isBound()).toBe(false);
    expect(landingCookies(response)).toEqual([]);
    expect(h.open).not.toHaveBeenCalled();
  }

  beforeEach(() => {
    vi.spyOn(console, "error").mockReturnValue(undefined);
    h.origin.mockResolvedValue({
      tenantId: TENANT,
      host: HOST,
      surface: "staff",
    });
    h.login.mockReturnValue(Response.json({ id: USER.id, ...CONFIRMED }));
    h.open.mockResolvedValue(opening(false));
  });

  afterEach(() => {
    vi.mocked(console.error).mockRestore();
  });

  it("leaves the link unbound for someone else's session and offers to sign out and continue, naming neither account", async () => {
    sessionUser = SOMEONE;
    const { selector, verifier, press, isBound } = mailed();
    const response = await press();
    expect(response.status).toBe(401);
    expectUnbound(response, isBound);
    const html = await response.text();
    expect(html).toContain(`<h1>${OTHER_ACCOUNT_TITLE}</h1>`);
    expect(html).toContain(`<p>${OTHER_ACCOUNT_MESSAGE}</p>`);
    expect(html).toContain(
      `<form method="post" action="/admin/auth/link/${selector}">`,
    );
    expect(html).toContain('name="step" value="switch"');
    expect(html).toContain(">Sign out and continue</button>");
    expect(html).not.toContain("/login");
    expect(html).not.toContain(verifier);

    for (const { id, email } of [USER, SOMEONE]) {
      expect(html).not.toContain(id);
      expect(html).not.toContain(email);
    }
  });

  it("leaves the link unbound for a signed-out browser and asks it to sign in (ruling D2)", async () => {
    const { press, isBound } = mailed();
    const response = await press();
    expect(response.status).toBe(401);
    expectUnbound(response, isBound);
    const html = await response.text();
    expect(html).toContain("<h1>Sign in to accept your invitation</h1>");
    expect(html).toContain('<a href="/admin/login">Sign in</a>');
    expect(html).not.toContain("<form");
    expect(html).not.toContain(USER.email);
  });

  it("still binds for the invitee after a wrong account and a signed-out browser pressed first", async () => {
    const { press, isBound } = mailed();

    for (const someone of [SOMEONE, null]) {
      sessionUser = someone;
      expect((await press()).status).toBe(401);
    }

    expect(isBound()).toBe(false);
    sessionUser = USER;
    h.login.mockClear();
    const response = await press();
    expect(response.status).toBe(200);
    expect(isBound()).toBe(true);
    expect(landingCookies(response)).toHaveLength(1);
    expect(h.login).not.toHaveBeenCalled();
    const html = await response.text();
    expect(html).toContain("<h1>Accept your invitation</h1>");
    expect(html).toContain('name="step" value="accept"');
  });

  it.each([
    ["nobody", null],
    ["someone else", SOMEONE],
  ] as const)(
    "binds a new person's link while %s is signed in, and asks for the password",
    async (_who, someone) => {
      sessionUser = someone;
      h.login.mockReturnValue(Response.json({ id: USER.id }));
      h.open.mockResolvedValue(opening(true));
      const { press, isBound } = mailed();
      const response = await press();
      expect(response.status).toBe(200);
      expect(isBound()).toBe(true);
      expect(landingCookies(response)).toHaveLength(1);
      await expect(response.text()).resolves.toContain('name="password"');
    },
  );

  it.each([
    ["nobody", null],
    ["someone else", SOMEONE],
  ] as const)(
    "resumes a link this browser already holds while %s is signed in, although the saved password has since confirmed the login",
    async (_who, someone) => {
      sessionUser = someone;
      h.open.mockResolvedValue({
        status: "session",
        recipientUserId: USER.id,
        sealed: sealed(),
      });
      const { press } = mailed();
      h.press.mockResolvedValue({
        status: "resumed",
        kind: "invitation",
        surface: "staff",
        landingSeconds: 600,
        recipientUserId: USER.id,
      });
      const response = await press(LANDING);
      expect(response.status).toBe(200);
      expect(landingCookies(response)).toEqual([
        expect.stringMatching(new RegExp(`^asym_landing=${LANDING};`)),
      ]);
      await expect(response.text()).resolves.toContain('name="password"');
      expect(h.login).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "the session cannot be read",
      () => h.auth.getUser.mockResolvedValue(SESSION_DOWN),
    ],
    [
      "the session read throws",
      () => h.auth.getUser.mockRejectedValue(new Error("network")),
    ],
    [
      "the login cannot be read",
      () => h.login.mockReturnValue(new Response("", { status: 500 })),
    ],
    [
      "the login read cannot be reached",
      () =>
        h.login.mockImplementation(() => {
          throw new ExpectedOutageError("provider down");
        }),
    ],
    [
      "the login read names another login",
      () => h.login.mockReturnValue(Response.json({ id: SOMEONE.id })),
    ],
  ] as const)(
    "answers 503 and binds nothing while %s",
    async (_what, outage) => {
      sessionUser = SOMEONE;
      outage();
      const { press, isBound } = mailed();
      const response = await press();
      expect(response.status).toBe(503);
      expectUnbound(response, isBound);
      await expect(response.text()).resolves.toContain(
        "Your link may still work.",
      );
    },
  );

  it("refuses a link that names no recipient, and binds nothing", async () => {
    sessionUser = USER;
    const { press, isBound } = mailed();
    const sealable = h.press.getMockImplementation();
    assert.isDefined(sealable);
    h.press.mockImplementation(async (link) => {
      const answer = await sealable(link);

      return answer.status === "sealable"
        ? { ...answer, recipientUserId: null }
        : answer;
    });
    const response = await press();
    expect(response.status).toBe(410);
    expect(h.press).toHaveBeenCalledOnce();
    expect(isBound()).toBe(false);
    expect(h.open).not.toHaveBeenCalled();
  });
});
