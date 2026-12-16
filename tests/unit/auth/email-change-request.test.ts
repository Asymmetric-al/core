import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { NextRequest } from "next/server";
import { encryptResendApiKey } from "../../../packages/api/src/email/crypto";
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
import {
  ADDRESS_CHANGE_CREDENTIAL,
  POST,
} from "../../../packages/api/src/auth/email-change-request";
import {
  openWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";

import type { AuthMail } from "../../../packages/api/src/auth/auth-mail";
import type {
  AuthMailRequest,
  AuthMailAnchor,
} from "../../../packages/api/src/identity/auth-mail-store";
import type { issueAddressChange } from "../../../packages/api/src/identity/protected-links";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sender.example.test");
});

const unexpected: string[] = [];

const h = vi.hoisted(() => ({
  after: new Array<() => Promise<void>>(),
  person: null as { id: string; email: string } | null,
  check: vi.fn(),
  sender:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-mail").readAuthSender
    >(),
  send: vi.fn<(request: AuthMailRequest, mail: AuthMail) => Promise<boolean>>(),
  take: vi.fn(),
  suppressed: vi.fn<(tenantId: string, email: string) => Promise<boolean>>(),
  refuse: vi.fn(),
  deliver:
    vi.fn<
      (
        request: AuthMailRequest,
        mail: AuthMail,
        anchor: AuthMailAnchor,
      ) => Promise<{ status: string }>
    >(),
  lease: vi.fn(),
  extend: vi.fn(),
  release: vi.fn(),
  issue: vi.fn<typeof issueAddressChange>(),
  admit: vi.fn(),
  epoch: vi.fn(),
  context: vi.fn(),
  end: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Count and release the Next after callbacks for each address-change request, including refusals that must queue nothing.
vi.mock("next/server", async (importActual) => ({
  ...(await importActual<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => {
    h.after.push(task);
  },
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
    workUnitAsyncStorage.run(store, read),
  );
}

const token = "fixture-access";

function cookieFor(userId: string) {
  const session = {
    access_token: token,
    refresh_token: "fixture-refresh",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: userId },
  };

  return `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
}

vi.mock("@asym/auth/context", () => ({
  getAuthContext: h.context,
}));

vi.mock("../../../packages/api/src/auth/password", async (importActual) => ({
  ...(await importActual<
    typeof import("../../../packages/api/src/auth/password")
  >()),
  checkCurrentPassword: h.check,
}));

vi.mock("../../../packages/api/src/identity/protected-links", () => ({
  takeLinkIssuance: h.take,
  takeLinkIssuanceLease: h.lease,
  extendLinkIssuanceLease: h.extend,
  releaseLinkIssuanceLease: h.release,
  issueAddressChange: h.issue,
  admitLinkRecipient: h.admit,
  readLoginLinkEpoch: h.epoch,
  endUnsentProtectedLink: h.end,
}));

vi.mock("../../../packages/api/src/identity/auth-mail-store", () => ({
  refuseAuthMail: h.refuse,
  deliverAuthMail: h.deliver,
}));

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const LEASE = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const SENDER = {
  apiKey: "re_fixture",
  fromEmail: "care@a.example.test",
  fromName: "Give Hope",
  replyTo: null,
};

const CURRENT = "person@example.test";
const MEMBERSHIP = "b0b0b0b0-0000-4000-8000-0000000000b1";
const ROLE_OF = { staff: "staff", missionary: "missionary", donor: "donor" };

function holding(role: string, overrides: { userId?: string } = {}) {
  return {
    assignment: {
      userId: USER,
      assignmentId: MEMBERSHIP,
      tenantId: TENANT,
      membershipRole: role,
      ...overrides,
    },
  };
}

function ask(
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  const message = new Request(
    "https://app.asymmetric.al/admin/api/auth/email-change",
    {
      method: "POST",
      headers: {
        host: "app.asymmetric.al",
        "content-type": "application/json",
        "x-asym-role-class": "staff",
        "x-asym-front-visitor": "198.51.100.23",
        ...headers,
      },
      body: JSON.stringify(body),
    },
  );

  const incoming = new Headers(message.headers);

  if (h.person) {
    incoming.set(
      "cookie",
      `__Host-sb-mail-auth-token=${cookieFor(h.person.id)}`,
    );
  }

  return inRequest(new NextRequest(message.url, { headers: incoming }), () =>
    POST(message),
  );
}

const change = (newEmail = "next@example.test") =>
  ask({ currentPassword: "the current phrase", newEmail });

async function runAfter() {
  for (const task of h.after.splice(0)) {
    await task();
  }
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fixture");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mail.example.test");
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption-key");
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const senderRequest = new Request(input, init);

      if (
        senderRequest.method === "GET" &&
        senderRequest.url === "https://mail.example.test/auth/v1/user" &&
        senderRequest.headers.get("apikey") === "fixture" &&
        senderRequest.headers.get("authorization") === `Bearer ${token}` &&
        h.person
      ) {
        return Response.json(h.person);
      }

      if (
        senderRequest.method === "POST" &&
        senderRequest.url ===
          "https://sender.example.test/rest/v1/rpc/mail_read_tenant_sender" &&
        senderRequest.headers.get("apikey") === "fixture-sender-key"
      ) {
        const { p_tenant_id: tenantId } = z
          .strictObject({ p_tenant_id: z.string() })
          .parse(await senderRequest.json());

        const sender = await h.sender(tenantId);

        if (!sender) {
          return Response.json(null);
        }

        return Response.json({
          id: "sender",
          tenant_id: tenantId,
          is_connected: true,
          domain_authenticated: true,
          default_from_email: sender.fromEmail,
          default_from_name: sender.fromName,
          reply_to_email: sender.replyTo,
          resend_api_key_encrypted: encryptResendApiKey(sender.apiKey),
        });
      }

      unexpected.push(senderRequest.url);
      throw new Error("Unexpected sender request");
    },
  );

  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  h.after.length = 0;
  h.person = { id: USER, email: CURRENT };

  for (const fn of [
    h.check,
    h.sender,
    h.send,
    h.take,
    h.suppressed,
    h.lease,
    h.extend,
    h.release,
    h.issue,
    h.admit,
    h.epoch,
    h.context,
    h.end,
  ]) {
    fn.mockReset();
  }

  h.end.mockResolvedValue(true);
  h.context.mockResolvedValue(holding("staff"));
  h.check.mockResolvedValue(null);
  h.sender.mockResolvedValue(SENDER);
  h.send.mockResolvedValue(true);
  h.take.mockResolvedValue(true);
  h.suppressed.mockResolvedValue(false);
  h.refuse.mockReset();
  h.refuse.mockImplementation(
    async (request: { tenantId: string; recipient: { email: string } }) =>
      (await h.suppressed(request.tenantId, request.recipient.email))
        ? { status: "suppressed", recordId: "r" }
        : null,
  );
  h.deliver.mockReset();
  h.deliver.mockImplementation(async (request, mail) =>
    (await h.suppressed(request.tenantId, request.recipient.email))
      ? { status: "suppressed" }
      : { status: (await h.send(request, mail)) ? "sent" : "failed" },
  );
  h.lease.mockResolvedValue(LEASE);
  h.extend.mockResolvedValue(true);
  h.release.mockResolvedValue(undefined);
  h.issue.mockResolvedValue({
    host: "a.example.test",
    expiresAt: "x",
    deliverNew: true,
  });
  h.admit.mockResolvedValue(true);
  h.epoch.mockResolvedValue(0);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  assert.deepEqual(unexpected.splice(0), []);
});

describe("AL-2671 N4 2c (ruling D3), amended by N5 part 2: asking to change a login's sign-in e-mail on Core's name", () => {
  it("answers 404 and does nothing on an organization's name, in either routing mode (guard)", async () => {
    for (const paths of ["", "1"]) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);

      const response = await ask(
        {
          currentPassword: "the current phrase",
          newEmail: "next@example.test",
        },
        { host: "www.hope-mission.org" },
      );

      expect(response.status).toBe(404);
    }

    expect(h.context).not.toHaveBeenCalled();
    expect(h.check).not.toHaveBeenCalled();
    expect(h.after).toEqual([]);
  });

  it("is served with the switch off on Core's name, reading the visitor from the forwarded address", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");

    const response = await ask(
      { currentPassword: "the current phrase", newEmail: "next@example.test" },
      { "x-asym-front-visitor": "", "x-forwarded-for": "198.51.100.23" },
    );

    expect(response.status).toBe(200);
    await runAfter();

    const firstCall = h.send.mock.calls[0];
    assert.isDefined(firstCall);

    const href = /open this link: (\S+)/.exec(firstCall[1].text)?.[1];
    assert.isDefined(href);
    const url = new URL(href);

    expect(url.pathname.startsWith("/auth/link/")).toBe(true);
  });

  it("takes the organization from the signed-in assignment alone, and refuses one of another person or another surface's role", async () => {
    expect((await change()).status).toBe(200);
    expect(h.context).toHaveBeenCalledWith(expect.any(Request));
    expect(h.sender).toHaveBeenCalledWith(TENANT);

    for (const held of [
      holding("staff", { userId: "someone-else" }),
      holding("donor"),
      { assignment: null },
    ]) {
      h.context.mockResolvedValue(held);
      h.admit.mockClear();
      const response = await change();
      expect(response.status).toBe(403);
      expect(h.admit).not.toHaveBeenCalled();
    }

    h.context.mockRejectedValue(new Error("records down"));
    expect((await change()).status).toBe(503);
  });

  it("refuses a body of the wrong shape (400) and a signed-out request (401) before any password is checked", async () => {
    for (const body of [
      {},
      { newEmail: "next@example.test" },
      { currentPassword: "x", newEmail: "not an address" },
      ["next@example.test"],
    ]) {
      const response = await ask(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }

    h.person = null;
    expect((await change()).status).toBe(401);
    expect(h.check).not.toHaveBeenCalled();
    expect(h.after).toEqual([]);
  });

  it("answers the person's own address, in any case, like any accepted request once the password is checked, and issues and mails nothing (R3)", async () => {
    const accepted = await (await change()).text();
    h.after.length = 0;
    const own = await change(CURRENT.toUpperCase());
    expect(own.status).toBe(200);
    await expect(own.text()).resolves.toBe(accepted);
    expect(h.check).toHaveBeenCalledTimes(2);
    await runAfter();
    expect(h.take).not.toHaveBeenCalled();
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();

    h.check.mockResolvedValue({
      status: 403,
      code: "CURRENT_PASSWORD_REFUSED",
      error: "That isn’t your current password.",
    });
    const wrong = await change(CURRENT);
    expect(wrong.status).toBe(403);
    await expect(wrong.json()).resolves.toHaveProperty(
      "code",
      "CURRENT_PASSWORD_REFUSED",
    );
  });

  it("asks PR 1's current-password check and issues nothing when it refuses", async () => {
    h.check.mockResolvedValue({
      status: 403,
      code: "CURRENT_PASSWORD_REFUSED",
      error: "That isn’t your current password.",
    });
    const response = await change();
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toHaveProperty(
      "code",
      "CURRENT_PASSWORD_REFUSED",
    );
    expect(h.check).toHaveBeenCalledWith(
      expect.any(Request),
      USER,
      CURRENT,
      "the current phrase",
    );
    expect(h.after).toEqual([]);
  });

  it("carries the login's epoch as it was before the password check to the issuance, which then issues and mails nothing if a password change or a recovery moved it, and answers the one 200 (T5)", async () => {
    const order: string[] = [];
    h.epoch.mockImplementation(async () => {
      order.push("epoch");

      return 4;
    });
    h.check.mockImplementation(async () => {
      order.push("check");

      return null;
    });
    const response = await change();
    expect(response.status).toBe(200);
    const accepted = await response.text();
    expect(order).toEqual(["epoch", "check"]);
    expect(h.epoch).toHaveBeenCalledWith(USER);
    await runAfter();
    const firstCall1 = h.issue.mock.calls[0];
    assert.isDefined(firstCall1);
    expect(firstCall1[0]).toMatchObject({ expectedEpoch: 4 });
    expect(h.send).toHaveBeenCalledTimes(2);

    h.issue.mockResolvedValue(null);
    h.send.mockClear();
    const moved = await change();
    expect(moved.status).toBe(200);
    await expect(moved.text()).resolves.toBe(accepted);
    await runAfter();
    expect(h.issue).toHaveBeenCalledTimes(2);
    expect(h.send).not.toHaveBeenCalled();

    h.epoch.mockRejectedValue(new Error("records down"));
    h.check.mockClear();
    const unread = await change();
    expect(unread.status).toBe(503);
    await expect(unread.json()).resolves.toHaveProperty(
      "code",
      "EMAIL_CHANGE_UNAVAILABLE",
    );
    expect(h.check).not.toHaveBeenCalled();
    expect(h.after).toEqual([]);
  });

  it("answers in the change of e-mail's own words, with the same status, when the password check is unavailable or refused, and passes the limit and the current-password answers on as they are (T4)", async () => {
    for (const refusal of [
      {
        status: 503,
        code: "PASSWORD_UNAVAILABLE",
        error:
          "Your password can’t be changed right now. Try again in a few minutes.",
      },
      {
        status: 403,
        code: "PASSWORD_CHECK_REFUSED",
        error:
          "We couldn’t check your current password, so your password wasn’t changed.",
      },
    ]) {
      h.check.mockResolvedValue(refusal);
      const response = await change();
      expect(response.status, refusal.code).toBe(refusal.status);

      const body = z
        .object({ code: z.string(), error: z.string() })
        .parse(await response.json());

      expect(body.code, refusal.code).toMatch(/^EMAIL_CHANGE_/);
      expect(body.error, refusal.code).toMatch(/links/);
      expect(body.error, refusal.code).not.toMatch(
        /password (can’t be|wasn’t) changed/,
      );
    }

    for (const refusal of [
      {
        status: 429,
        code: "PASSWORD_CHECK_LIMITED",
        error:
          "Too many attempts. Try again in a few minutes, or reset your password.",
      },
      {
        status: 403,
        code: "CURRENT_PASSWORD_REFUSED",
        error: "That isn’t your current password.",
      },
    ]) {
      h.check.mockResolvedValue(refusal);
      const response = await change();
      expect(response.status, refusal.code).toBe(refusal.status);
      await expect(response.json()).resolves.toEqual({
        ok: false,
        code: refusal.code,
        error: refusal.error,
      });
    }

    expect(h.after).toEqual([]);
  });

  it("answers alike in body whether or not the new address already has a login, issuing nothing before the answer (rule 4)", async () => {
    const first = await change("free@example.test");
    const second = await change("someone-else@example.test");
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    await expect(first.text()).resolves.toBe(await second.text());
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.take).not.toHaveBeenCalled();
    expect(h.after).toHaveLength(2);
  });

  it("issues two links of one request on Core's host for the login's surface and mails each from the organization's sender: one to the current address, one to the new", async () => {
    expect((await change()).status).toBe(200);
    await runAfter();
    expect(h.take).toHaveBeenCalledWith(CURRENT, "198.51.100.23");
    expect(h.issue).toHaveBeenCalledOnce();
    const firstCall2 = h.issue.mock.calls[0];
    assert.isDefined(firstCall2);
    const issued = firstCall2[0];
    expect(issued).not.toHaveProperty("nameGeneration");
    expect(issued).toMatchObject({
      membershipId: MEMBERSHIP,
      surface: "staff",
      userId: USER,
      currentEmail: CURRENT,
      newEmail: "next@example.test",
    });
    expect(h.send).toHaveBeenCalledTimes(2);

    const sends = h.send.mock.calls.map(([request, mail]) => ({
      request,
      mail,
    }));

    expect(sends.map((send) => send.request.recipient.email)).toEqual([
      CURRENT,
      "next@example.test",
    ]);
    const send1 = sends[0];
    assert.isDefined(send1);
    expect(send1.request.requestId).toMatch(/^[0-9a-f-]{36}$/);

    for (const [index, side] of [
      [0, "current"],
      [1, "fresh"],
    ] as const) {
      const send = sends[index];
      assert.isDefined(send);
      const link = issued[side];
      const send2 = sends[0];
      assert.isDefined(send2);
      expect(send.request).toEqual({
        tenantId: TENANT,
        purpose:
          side === "current"
            ? "auth_address_change_current"
            : "auth_address_change_new",
        requestId: send2.request.requestId,
        recipient: {
          kind: side === "current" ? "login" : "typed",
          id: USER,
          email: side === "current" ? CURRENT : "next@example.test",
        },
      });
      expect(JSON.stringify(send.request)).not.toContain(link.selector);
      const href = /open this link: (\S+)/.exec(send.mail.text)?.[1];
      assert.isDefined(href);
      const url = new URL(href);
      expect(url.origin).toBe("https://a.example.test");
      expect(url.pathname).toBe(`/admin/auth/link/${link.selector}`);
      const verifier = /^#v1\.([A-Za-z0-9_-]{43})$/.exec(url.hash)?.[1];
      assert.isDefined(verifier);
      expect(
        link.verifierDigest.equals(verifierDigest(link.selector, verifier)),
      ).toBe(true);
      expect(
        openWithVerifier(link.sealed, verifier, {
          tenantId: TENANT,
          nameGeneration: 0,
          surface: "staff",
          kind:
            side === "current"
              ? "address_change_current"
              : "address_change_new",
          selector: link.selector,
        }),
      ).toBe(ADDRESS_CHANGE_CREDENTIAL);
    }

    expect(issued.current.selector).not.toBe(issued.fresh.selector);
    expect(h.release).toHaveBeenCalledWith(CURRENT, LEASE);
  });

  it("issues and mails nothing past the limits per login and per visitor address, to a suppressed current address, or while another issuance holds the lease", async () => {
    for (const [setup, why] of [
      [() => h.take.mockResolvedValue(false), "limited"],
      [
        () =>
          h.suppressed.mockImplementation(
            async (_tenant: string, email: string) => email === CURRENT,
          ),
        "current address suppressed",
      ],
      [() => h.lease.mockResolvedValue(null), "leased"],
    ] as const) {
      h.take.mockResolvedValue(true);
      h.suppressed.mockResolvedValue(false);
      h.lease.mockResolvedValue(LEASE);
      setup();
      h.issue.mockClear();
      h.send.mockClear();
      expect((await change()).status, why).toBe(200);
      await runAfter();
      expect(h.issue, why).not.toHaveBeenCalled();
      expect(h.send, why).not.toHaveBeenCalled();
    }

    const requestIdMatcher: unknown = expect.stringMatching(/^[0-9a-f-]{36}$/);
    expect(h.refuse).toHaveBeenCalledWith(
      {
        tenantId: TENANT,
        purpose: "auth_address_change_current",
        requestId: requestIdMatcher,
        recipient: { kind: "login", id: USER, email: CURRENT },
      },
      { membershipId: MEMBERSHIP },
    );
  });

  it("mails the current address alike, and the new address nothing, when the new address is suppressed in the organization or another member's live request holds it; the request is issued so it can never complete (R3)", async () => {
    const currentMails: string[] = [];

    for (const [setup, why, deliverNew] of [
      [() => undefined, "an address that can be changed to", true],
      [
        () =>
          h.suppressed.mockImplementation(
            async (_tenant: string, email: string) =>
              email === "next@example.test",
          ),
        "suppressed",
        false,
      ],
      [
        () =>
          h.issue.mockImplementation(async () => ({
            host: "a.example.test",
            expiresAt: "x",
            deliverNew: false,
          })),
        "held by another member's live request",
        true,
      ],
    ] as const) {
      h.suppressed.mockResolvedValue(false);
      h.issue.mockReset();
      h.issue.mockResolvedValue({
        host: "a.example.test",
        expiresAt: "x",
        deliverNew: true,
      });
      h.send.mockClear();
      setup();
      const response = await change();
      expect(response.status, why).toBe(200);
      await runAfter();
      expect(h.issue, why).toHaveBeenCalledOnce();
      const firstCall3 = h.issue.mock.calls[0];
      assert.isDefined(firstCall3);
      expect(firstCall3[0], why).toMatchObject({ deliverNew });
      const firstCall4 = h.issue.mock.calls[0];
      assert.isDefined(firstCall4);
      const issued = firstCall4[0];
      const sends = h.send.mock.calls;

      const toCurrent = sends.filter(
        ([request]) => request.recipient.email === CURRENT,
      );

      expect(toCurrent, why).toHaveLength(1);
      const toCurrent1 = toCurrent[0];
      assert.isDefined(toCurrent1);
      const mail = toCurrent1[1];
      currentMails.push(
        `${mail.subject}|${mail.text
          .replace(issued.current.selector, "S")
          .replace(/#v1\.[A-Za-z0-9_-]{43}/, "#V")}`,
      );
      expect(
        sends.filter(
          ([request]) => request.recipient.email === "next@example.test",
        ),
        why,
      ).toHaveLength(why === "an address that can be changed to" ? 1 : 0);
    }

    expect(new Set(currentMails).size).toBe(1);
    const requestIdMatcher: unknown = expect.stringMatching(/^[0-9a-f-]{36}$/);
    expect(h.refuse).toHaveBeenCalledWith(
      {
        tenantId: TENANT,
        purpose: "auth_address_change_new",
        requestId: requestIdMatcher,
        recipient: { kind: "typed", id: USER, email: "next@example.test" },
      },
      { membershipId: MEMBERSHIP },
    );
  });

  it("answers a signed-in person the surface does not admit as the surface answers any such person, before any password is checked, and issues and mails nothing (R9)", async () => {
    for (const [base, surface, role] of [
      ["/admin", "staff", "staff"],
      ["/missionary", "missionary", "missionary"],
      ["", "donor_account", "donor"],
    ] as const) {
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      h.context.mockResolvedValue(holding(ROLE_OF[role]));
      h.admit.mockReset();
      h.admit.mockResolvedValue(false);

      const response = await ask(
        {
          currentPassword: "the current phrase",
          newEmail: "next@example.test",
        },
        { "x-asym-role-class": role },
      );

      expect(response.status, surface).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: `Forbidden: requires a ${role} membership`,
      });
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(h.admit).toHaveBeenCalledWith(
        { membership: MEMBERSHIP },
        surface,
        "address_change_current",
        CURRENT,
      );
    }

    expect(h.check).not.toHaveBeenCalled();
    expect(h.after).toEqual([]);
    h.context.mockResolvedValue(holding("staff"));
    h.admit.mockRejectedValue(new Error("records down"));
    expect((await change()).status).toBe(503);
    expect(h.after).toEqual([]);
  });

  it("never falls back to a platform sender: an organization without its own sender is told so and nothing is checked or issued", async () => {
    h.sender.mockResolvedValue(null);
    const response = await change();
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toHaveProperty(
      "code",
      "EMAIL_CHANGE_MAIL_UNAVAILABLE",
    );
    expect(h.check).not.toHaveBeenCalled();
    expect(h.after).toEqual([]);
  });

  it("answers unavailable without a visitor address, and not at all without a serving surface", async () => {
    expect(
      (
        await ask(
          { currentPassword: "x", newEmail: "next@example.test" },
          { "x-asym-front-visitor": "" },
        )
      ).status,
    ).toBe(503);
    expect(
      (
        await ask(
          { currentPassword: "x", newEmail: "next@example.test" },
          { "x-asym-role-class": "" },
        )
      ).status,
    ).toBe(404);
    expect(h.check).not.toHaveBeenCalled();
  });
});

describe("the same class as the review of pull request 2993: a change-of-address link whose own mail certainly did not go is ended", () => {
  const sideOf = (side: "current" | "fresh") => {
    const lastIssue = h.issue.mock.calls.at(-1);
    assert.isDefined(lastIssue);
    const link = lastIssue[0][side];

    return [link.selector, link.verifierDigest];
  };

  const answerFor = (statuses: Record<string, string>) =>
    h.deliver.mockImplementation(
      async (request: { recipient: { email: string } }) => ({
        status: statuses[request.recipient.email] ?? "sent",
      }),
    );

  it.each(["suppressed", "not_sent", "failed"])(
    "ends the new address's link after a %s answer to its mail, and nothing else",
    async (status) => {
      answerFor({ "next@example.test": status });
      expect((await change()).status).toBe(200);
      await runAfter();
      expect(h.end.mock.calls).toEqual([sideOf("fresh")]);
    },
  );

  it.each(["suppressed", "not_sent", "failed"])(
    "after a %s answer to the current address's mail, asks for no mail to the new address and ends both links, since the request can never complete",
    async (status) => {
      answerFor({ [CURRENT]: status });
      expect((await change()).status).toBe(200);
      await runAfter();
      expect(
        h.deliver.mock.calls.map(([request]) => request.recipient.email),
      ).toEqual([CURRENT]);
      expect(h.end.mock.calls).toEqual([sideOf("current"), sideOf("fresh")]);
    },
  );

  it.each(["submitting", "unknown", "pending"])(
    "still asks for the new address's mail when the current address's mail may have gone (%s)",
    async (status) => {
      answerFor({ [CURRENT]: status });
      await change();
      await runAfter();
      expect(
        h.deliver.mock.calls.map(([request]) => request.recipient.email),
      ).toEqual([CURRENT, "next@example.test"]);
      expect(h.end).not.toHaveBeenCalled();
    },
  );

  it.each(["submitting", "unknown", "pending", "sent"])(
    "keeps both links when each mail may have gone (%s)",
    async (status) => {
      answerFor({ [CURRENT]: status, "next@example.test": status });
      await change();
      await runAfter();
      expect(h.end).not.toHaveBeenCalled();
    },
  );

  it("ends the links whose mail was never asked for: both when the lease is lost, the new one when the current mail's send threw", async () => {
    h.extend.mockResolvedValueOnce(false);
    await change();
    await runAfter();
    expect(h.end.mock.calls).toEqual([sideOf("current"), sideOf("fresh")]);

    h.end.mockClear();
    h.deliver.mockRejectedValueOnce(new Error("timeout"));
    await change();
    await runAfter();
    expect(h.end.mock.calls).toEqual([sideOf("fresh")]);
  });

  it("ends nothing for a new address the issuance already ended because it is not to be mailed", async () => {
    h.issue.mockResolvedValue({
      host: "a.example.test",
      expiresAt: "x",
      deliverNew: false,
    });
    h.extend.mockResolvedValueOnce(false);
    await change();
    await runAfter();
    expect(h.end.mock.calls).toEqual([sideOf("current")]);
  });

  it("reports an ending that fails with a countable code", async () => {
    const errors = vi.mocked(console.error);
    h.end.mockRejectedValueOnce(new Error("down"));
    answerFor({ "next@example.test": "suppressed" });
    await change();
    await runAfter();
    expect(errors.mock.calls.flat().join("\n")).toContain(
      "address_change_link_not_ended",
    );
  });
});

describe("AL-2681 P3b-2a fix 1: a new address is one bare mailbox", () => {
  it("refuses a new address that is not one bare mailbox with EMAIL_CHANGE_INVALID before any password is checked, and issues, records and mails nothing", async () => {
    for (const newEmail of [
      "reader@bücher.de",
      "x<blocked@example.com>",
      "blocked@example.com>",
      "a,b@example.com",
      "a;b@example.com",
      '"a"@example.com',
      "a(b)@example.com",
      "a\u0007b@example.com",
    ]) {
      const response = await change(newEmail);
      expect(response.status, newEmail).toBe(400);
      await expect(response.json()).resolves.toHaveProperty(
        "code",
        "EMAIL_CHANGE_INVALID",
      );
    }

    await runAfter();
    expect(h.check).not.toHaveBeenCalled();
    expect(h.take).not.toHaveBeenCalled();
    expect(h.refuse).not.toHaveBeenCalled();
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });
});

describe("AL-2681 P3b-2a fix 2: the new address mailed is the address the change sets", () => {
  it("refuses a new address that compatibility normalization would change, a full-width letter or a ligature, with EMAIL_CHANGE_INVALID, and issues and mails nothing", async () => {
    for (const newEmail of [
      "ｕser@example.test",
      "ﬁle@example.test",
      "user@ｅxample.test",
      "user⁵@example.test",
    ]) {
      const response = await change(newEmail);
      expect(response.status, newEmail).toBe(400);
      await expect(response.json()).resolves.toHaveProperty(
        "code",
        "EMAIL_CHANGE_INVALID",
      );
    }

    await runAfter();
    expect(h.check).not.toHaveBeenCalled();
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("issues the change and mails the new address under one string, trimmed and lower-cased, when it is typed in mixed case with spaces around it", async () => {
    expect((await change("  MiXed@Example.TEST  ")).status).toBe(200);
    await runAfter();
    const firstCall5 = h.issue.mock.calls[0];
    assert.isDefined(firstCall5);
    expect(firstCall5[0]).toMatchObject({
      newEmail: "mixed@example.test",
    });
    expect(
      h.send.mock.calls.map(([request]) => request.recipient.email),
    ).toEqual([CURRENT, "mixed@example.test"]);
  });
});
