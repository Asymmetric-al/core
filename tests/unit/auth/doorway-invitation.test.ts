import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  open: vi.fn(),
  confirm: vi.fn(),
  consume: vi.fn(),
  stash: vi.fn(),
  advance: vi.fn(),
  token: vi.fn(),
  redeem: vi.fn(),
  accept: vi.fn(),
  clear: vi.fn(),
  user: { current: null as { id: string; email: string } | null },
  auth: {
    setSession: vi.fn(),
    getUser: vi.fn(),
    getSession: vi.fn(),
    updateUser: vi.fn(),
    signOut: vi.fn(),
    signInWithPassword: vi.fn(),
  },
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => Array.from(h.jar, ([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      h.jar.set(name, value);
    },
  }),
}));
vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({ auth: h.auth, rpc: vi.fn() }),
}));
vi.mock("../../../packages/api/src/identity/protected-links", () => ({
  openProtectedLanding: h.open,
  confirmProtectedLanding: h.confirm,
  consumeProtectedLanding: h.consume,
  stashProtectedLandingSession: h.stash,
  advanceLoginLinkEpoch: h.advance,
}));
vi.mock("../../../packages/api/src/auth/auth-links", () => ({
  generateProviderToken: h.token,
  redeemProviderToken: h.redeem,
  visitorForwardingFetch: () => undefined,
}));
vi.mock("../../../packages/api/src/invitations/accept", () => ({
  acceptMembershipInvitation: h.accept,
}));
vi.mock("../../../packages/api/src/identity/sign-in-limits", () => ({
  clearSignInAccount: h.clear,
}));

import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import {
  newLandingId,
  sealWithLanding,
} from "../../../packages/api/src/auth/link-seal";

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
const producer = () => doorwayProducer("invitation")!;

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  h.jar.clear();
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
  ])
    fn.mockReset();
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
  h.confirm.mockResolvedValue(true);
  h.consume.mockResolvedValue(true);
  h.stash.mockResolvedValue(undefined);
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
  h.accept.mockResolvedValue({ ok: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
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

  it("for a new person, mints the provider token only at the landing step, accepts the invitation as that login before the landing is confirmed, then saves the typed password and signs them in", async () => {
    h.open.mockResolvedValue(opening(true));
    const response = await producer().act(
      context(),
      form({ step: "password", password: "a long new phrase" }),
    );
    expect(h.token).toHaveBeenCalledWith("signup", USER.email, "198.51.100.40");
    expect(h.redeem).toHaveBeenCalledWith("signup", HASH, "198.51.100.40");
    expect(h.accept).toHaveBeenCalledWith(
      expect.anything(),
      INVITATION.selector,
      INVITATION.verifier,
      TENANT,
    );
    expect(h.accept.mock.invocationCallOrder[0]!).toBeLessThan(
      h.confirm.mock.invocationCallOrder[0]!,
    );
    expect(h.confirm.mock.invocationCallOrder[0]!).toBeLessThan(
      h.auth.updateUser.mock.invocationCallOrder[0]!,
    );
    expect(h.auth.updateUser).toHaveBeenCalledWith({
      password: "a long new phrase",
    });
    expect(h.consume).toHaveBeenCalledWith(
      expect.anything(),
      "invitation",
      USER.id,
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/admin");
  });

  it("for a new person, a refused invitation stops before the landing is confirmed or any password is saved", async () => {
    h.open.mockResolvedValue(opening(true));
    h.accept.mockResolvedValue({
      ok: false,
      status: 403,
      code: "INVITATION_INVALID",
      error: "Invitation is invalid or no longer available",
    });
    const response = await producer().act(
      context(),
      form({ step: "password", password: "a long new phrase" }),
    );
    expect(response.status).toBe(410);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.auth.updateUser).not.toHaveBeenCalled();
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

  it("reads an invitation already accepted by this login as accepted", async () => {
    h.open.mockResolvedValue(opening(false));
    h.user.current = USER;
    h.accept.mockResolvedValue({
      ok: false,
      status: 409,
      code: "ALREADY_MEMBER",
      error: "already",
    });
    const response = await producer().act(context(), form({ step: "accept" }));
    expect(response.status).toBe(303);
    expect(h.consume).toHaveBeenCalled();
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
