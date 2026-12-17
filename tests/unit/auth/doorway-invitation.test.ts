import type { Database } from "@asym/database/types";
import { stubIdentityRequests } from "./identity-transport";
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
  expectTypeOf,
  it,
  vi,
} from "vitest";

import type * as Accept from "../../../packages/api/src/invitations/accept";
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import {
  newLandingId,
  sealWithLanding,
} from "../../../packages/api/src/auth/link-seal";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-clear-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://clear.example.test");
});

const h = vi.hoisted(() => ({
  open: vi.fn(),
  confirm: vi.fn(),
  consume: vi.fn(),
  stash: vi.fn(),
  advance: vi.fn(),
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
  user: { current: null as { id: string; email: string } | null },
  order: [] as string[],
  verified: {
    setSession: vi.fn(),
    getUser: vi.fn(),
    updateUser: vi.fn(),
    signOut: vi.fn(),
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
        : { auth: h.verified, rpc: invitationRpc },
  };
});

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";

const USER = {
  id: "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d",
  email: "invitee@example.test",
};

const HASH = "pkce_5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b";
const SELECTOR = "s".repeat(43);
const LANDING = newLandingId();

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
    csrf: "c".repeat(43),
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
      openProtectedLanding: h.open,
      confirmProtectedLanding: h.confirm,
      consumeProtectedLanding: h.consume,
      stashProtectedLandingSession: h.stash,
      advanceLoginLinkEpoch: h.advance,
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
    h.open,
    h.confirm,
    h.consume,
    h.stash,
    h.advance,
    h.token,
    h.redeem,
    h.accept,
    h.clear,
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
  h.user.current = null;
  h.auth.getUser.mockImplementation(async () => ({
    data: { user: h.user.current },
    error: null,
  }));
  h.auth.getSession.mockResolvedValue({ data: { session: null } });
  h.auth.setSession.mockImplementation(async () => {
    h.user.current = USER;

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

  it("asks an existing login signed in in this browser only to accept, and anyone else to sign in with it first, never for a password", async () => {
    h.open.mockResolvedValue(opening(false));
    h.user.current = USER;
    const accepting = await producer().landing(context());
    expect(accepting.form).toMatchObject({
      step: "accept",
      button: "Accept invitation",
    });
    expect(accepting.form?.password).toBeUndefined();

    for (const someone of [
      null,
      {
        id: "7b0e4c1a-9d2f-4e6b-8a3c-5f1d2e0b9a47",
        email: "else@example.test",
      },
    ]) {
      h.user.current = someone;
      const signIn = await producer().landing(context());
      expect(signIn.title).toBe("Sign in to accept your invitation");
      expect(signIn.form).toBeUndefined();
      expect(signIn.link).toEqual({ href: "/admin/login", label: "Sign in" });
    }
  });

  it("for a new person, mints the provider token only at the landing step and keeps the verified session out of the browser; the unkept password and then the typed one are saved before the invitation is accepted, and only then is the landing confirmed and used and the person signed in (fix round F1)", async () => {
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
    expect(h.order).toEqual([
      "save:unkept",
      "save:a long new phrase",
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

  it("for a new person, a password the provider refuses accepts nothing and confirms nothing, signs no one in, and has already replaced any earlier password (fix round F1)", async () => {
    h.open.mockResolvedValue(opening(true));
    h.verified.updateUser.mockImplementation(
      async ({ password }: { password: string }) =>
        password.length === 64
          ? { data: { user: { id: USER.id } }, error: null }
          : {
              data: { user: null },
              error: Object.assign(new Error("weak"), {
                status: 422,
                code: "weak_password",
              }),
            },
    );

    const response = await producer().act(
      context(),
      form({ step: "password", password: "a long new phrase" }),
    );

    expect(response.status).toBe(422);
    expect(h.verified.updateUser).toHaveBeenCalledTimes(2);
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

  it("for an existing login signed in here, accepts with no provider token and no password, confirms and uses the landing, and goes home", async () => {
    h.open.mockResolvedValue(opening(false));
    h.user.current = USER;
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
    h.user.current = USER;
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

    for (const someone of [
      null,
      {
        id: "7b0e4c1a-9d2f-4e6b-8a3c-5f1d2e0b9a47",
        email: "else@example.test",
      },
    ]) {
      h.user.current = someone;

      const response = await producer().act(
        context(),
        form({ step: "accept" }),
      );

      expect(response.status).toBe(401);
      expect(response.headers.getSetCookie().join("\n")).not.toContain(
        "asym_landing=;",
      );
    }

    expect(h.accept).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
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

describe("AL-2671 N4 2c item 41: the shared acceptance helper", () => {
  it("is typed at its boundary: its client must offer the calls it makes", () => {
    type Client = Parameters<typeof Accept.acceptMembershipInvitation>[0];

    expectTypeOf<Client>().not.toEqualTypeOf<unknown>();
    expectTypeOf<Record<string, never>>().not.toExtend<Client>();
  });
});
