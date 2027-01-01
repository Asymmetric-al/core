import { stubIdentityRequests } from "./identity-transport";
import { providerAddress } from "./provider-address";
import type { MailRecordStatus } from "../../../packages/api/src/email/gateway";
import { createAuthRequests } from "./next-auth-request";
import { encryptResendApiKey } from "../../../packages/api/src/email/crypto";
import { z } from "zod";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { CSRF_COOKIE } from "../../../packages/api/src/auth/doorway-page";
import * as doorway from "../../../packages/api/src/auth/doorway";
import { requestEmailChange } from "../../../packages/api/src/auth/email-change-request";
import {
  dispatchInvitationLink,
  readyToInvite,
} from "../../../packages/api/src/auth/invitation-link";

import type { AuthMail } from "../../../packages/api/src/auth/auth-mail";
import type {
  AuthMailRequest,
  AuthMailAnchor,
} from "../../../packages/api/src/identity/auth-mail-store";
import {
  issueInvitationLink,
  issueAddressChange,
} from "../../../packages/api/src/identity/protected-links";

const unexpected: string[] = [];

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sender.example.test");
});

const { inRequest, settle } = createAuthRequests();

const h = vi.hoisted(() => ({
  sender:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-mail").readAuthSender
    >(),
  deliver:
    vi.fn<
      (
        request: AuthMailRequest,
        mail: AuthMail,
        anchor: AuthMailAnchor,
      ) => Promise<{ status: MailRecordStatus; consent: { reason: null } }>
    >(),
  refuse:
    vi.fn<
      typeof import("../../../packages/api/src/identity/auth-mail-store").refuseAuthMail
    >(),
  token:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-links").generateProviderToken
    >(),
  admit:
    vi.fn<Parameters<typeof dispatchInvitationLink>[1]["admitLinkRecipient"]>(),
  invite: vi.fn<typeof issueInvitationLink>(),
  change: vi.fn<typeof issueAddressChange>(),
  epoch: vi.fn(),
  take: vi.fn(),
  consent: vi.fn(),
  lease: vi.fn(),
  extend: vi.fn(),
  release: vi.fn(),
  press: vi.fn(),
  landing: vi.fn(),
  origin: vi.fn(),
  profile: vi.fn(),
}));

const submitInvitation = vi.fn(issueInvitationLink);
const submitChange = vi.fn(issueAddressChange);

const dispatch = { deliverAuthMail: h.deliver, refuseAuthMail: h.refuse };

const changeEmail = (input: Request) =>
  requestEmailChange(input, { ...dispatch, issueAddressChange: submitChange });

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

const TENANT = "00000000-0000-4000-8000-00000000000a";
const ASSIGNMENT = "a5a5a5a5-0000-4000-8000-0000000000a5";
const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const HASH = "pkce_5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b";
const LEASE = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const SENDER = {
  apiKey: "re_fixture",
  fromEmail: "care@a.example.test",
  fromName: "Organization A",
  replyTo: null,
  id: "sender",
  organization: "Organization A",
};

const ORG_NAME = "www.hope-mission.org";
const SELECTOR = Buffer.alloc(32, 1).toString("base64url");
const VERIFIER = Buffer.alloc(32, 2).toString("base64url");
const CSRF = Buffer.alloc(32, 3).toString("base64url");

function request(
  host: string,
  path: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
) {
  return new Request(`https://${host}${path}`, {
    method: init.method ?? "GET",
    headers: { host, ...init.headers },
    body: init.body,
  });
}

describe.each([
  ["unset", ""],
  ["set", "1"],
])("with CORE_SERVE_UNDER_PATHS %s", (_mode, paths) => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fixture");
    vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption-key");
    vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-provider-key");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://issuer.example.test");
    stubIdentityRequests(
      {
        admitLinkRecipient: h.admit,
        issueInvitationLink: h.invite,
        issueAddressChange: h.change,
        readLoginLinkEpoch: h.epoch,
        takeLinkIssuance: h.take,
        takeLinkIssuanceLease: h.lease,
        extendLinkIssuanceLease: h.extend,
        releaseLinkIssuanceLease: h.release,
        pressProtectedLink: h.press,
        readProtectedLanding: h.landing,
        readProtectedLinkOrigin: h.origin,
      },
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const providerRequest = new Request(input, init);
        const { url, method, headers } = providerRequest;

        if (
          headers.get("authorization") === `Bearer ${token}` &&
          headers.get("apikey") === "fixture"
        ) {
          if (
            method === "GET" &&
            url ===
              `https://issuer.example.test/rest/v1/profiles?select=id&user_id=eq.${USER}`
          ) {
            h.profile(providerRequest);

            return Response.json({ id: "profile" });
          }

          if (
            method === "POST" &&
            url ===
              "https://issuer.example.test/rest/v1/rpc/current_user_assignments"
          ) {
            return Response.json([
              {
                id: ASSIGNMENT,
                user_id: USER,
                tenant_id: TENANT,
                role: "staff",
                staff_role: "development",
                is_tenant_admin: false,
                updated_at: "r",
              },
            ]);
          }
        }

        if (
          method === "POST" &&
          headers.get("apikey") === "fixture-sender-key"
        ) {
          if (
            url ===
            "https://sender.example.test/rest/v1/rpc/reserve_sign_in_attempt"
          ) {
            return Response.json("fixture-window");
          }

          if (
            url ===
            "https://sender.example.test/rest/v1/rpc/settle_sign_in_attempt"
          ) {
            return new Response(null, { status: 204 });
          }
        }

        if (
          method === "POST" &&
          url ===
            "https://issuer.example.test/auth/v1/token?grant_type=password" &&
          headers.get("apikey") === "fixture-provider-key" &&
          headers.get("authorization") === "Bearer fixture-provider-key" &&
          headers.get("sb-forwarded-for") === "198.51.100.23"
        ) {
          const checked = z
            .object({
              email: z.literal("person@example.test"),
              password: z.literal("a long enough password"),
            })
            .safeParse(await providerRequest.json());

          if (checked.success) {
            return Response.json({
              access_token: "verification-session",
              refresh_token: "verify-refresh",
              expires_in: 3600,
              token_type: "bearer",
              user: { id: USER, email: checked.data.email },
            });
          }
        }

        if (
          method === "POST" &&
          headers.get("apikey") === "fixture" &&
          url === "https://issuer.example.test/auth/v1/logout?scope=local" &&
          headers.get("authorization") === "Bearer verification-session"
        ) {
          return new Response(null, { status: 204 });
        }

        if (
          providerRequest.method === "GET" &&
          providerRequest.url === "https://issuer.example.test/auth/v1/user" &&
          providerRequest.headers.get("apikey") === "fixture" &&
          providerRequest.headers.get("authorization") === `Bearer ${token}`
        ) {
          return Response.json({ id: USER, email: "person@example.test" });
        }

        if (
          providerRequest.method === "POST" &&
          providerRequest.url ===
            "https://sender.example.test/rest/v1/rpc/mail_read_tenant_sender" &&
          providerRequest.headers.get("apikey") === "fixture-sender-key"
        ) {
          const { p_tenant_id: tenantId } = z
            .strictObject({ p_tenant_id: z.string() })
            .parse(await providerRequest.json());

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

        if (
          providerRequest.method !== "POST" ||
          providerRequest.url !==
            "https://issuer.example.test/auth/v1/admin/generate_link"
        ) {
          unexpected.push(providerRequest.url);
          throw new Error("Unexpected provider request");
        }

        const body = z
          .object({ type: z.enum(["signup", "recovery"]), email: z.string() })
          .parse(await providerRequest.json());

        const result = await h.token(
          body.type,
          body.email,
          providerRequest.headers.get("sb-forwarded-for"),
        );

        if (result === null) {
          return Response.json({}, { status: 422 });
        }

        if (result === "unavailable") {
          return Response.json({}, { status: 503 });
        }

        return Response.json({
          id: result.userId,
          email: result.email,
          hashed_token: result.tokenHash,
        });
      },
    );
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);

    for (const fn of Object.values(h)) {
      if (vi.isMockFunction(fn)) {
        fn.mockReset();
      }
    }

    h.sender.mockResolvedValue(SENDER);
    h.deliver.mockResolvedValue({ status: "sent", consent: { reason: null } });
    h.refuse.mockResolvedValue(null);
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("person@example.test"),
      tokenHash: HASH,
      verificationType: "recovery",
    });
    h.admit.mockResolvedValue(true);
    h.invite.mockResolvedValue({ host: "app.asymmetric.al", expiresAt: "x" });
    h.change.mockResolvedValue({
      host: "app.asymmetric.al",
      expiresAt: "x",
      deliverNew: true,
    });
    h.epoch.mockResolvedValue(1);
    h.take.mockResolvedValue(true);
    h.consent.mockResolvedValue({ allowed: true });
    h.lease.mockResolvedValue(LEASE);
    h.extend.mockResolvedValue(true);
    h.release.mockResolvedValue(undefined);
    h.press.mockResolvedValue({ status: "refused" });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(async () => {
    try {
      await settle();
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      assert.deepEqual(unexpected.splice(0), []);
    }
  });

  describe("invitations", () => {
    it("are refused on an organization's name before the sender is read", async () => {
      const ready = await readyToInvite(
        request(ORG_NAME, "/admin/api/members/invitations", { method: "POST" }),
        TENANT,
        "staff",
      );

      expect(ready).toMatchObject({ refusal: { status: 404 } });
      expect(h.sender).not.toHaveBeenCalled();
    });

    it("are ready on Core's name with the organization's sender and no name generation", async () => {
      const ready = await readyToInvite(
        request("app.asymmetric.al", "/api/members/invitations", {
          method: "POST",
        }),
        TENANT,
        "staff",
      );

      expect(ready).toEqual({ sender: SENDER });
      expect(h.sender).toHaveBeenCalledWith(TENANT);
    });

    it("anchor the link to the stored invitation and prefix the address only when paths are on", async () => {
      const outcome = await dispatchInvitationLink(
        {
          tenantId: TENANT,
          email: "person@example.test",
          role: "staff",
          invitation: {
            selector: "invite-selector",
            verifier: "invite-verifier",
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          },
          visitor: null,
          sender: SENDER,
          inviterId: USER,
        },
        {
          ...dispatch,
          admitLinkRecipient: h.admit,
          issueInvitationLink: submitInvitation,
        },
      );

      expect(outcome).toBe("sent");
      expect(h.admit).toHaveBeenCalledWith(
        { invitation: "invite-selector" },
        "staff",
        "invitation",
        "person@example.test",
      );
      const firstCall = h.invite.mock.calls[0];
      assert.isDefined(firstCall);
      const issued = firstCall[0];
      expect(issued).toMatchObject({
        invitationSelector: "invite-selector",
        surface: "staff",
      });
      expect(issued).not.toHaveProperty("nameGeneration");
      const [submission] = submitInvitation.mock.calls;
      assert.isDefined(submission);
      expect(submission[0]).not.toHaveProperty("nameGeneration");
      const firstCall1 = h.deliver.mock.calls[0];
      assert.isDefined(firstCall1);
      expect(firstCall1[0]).toMatchObject({
        tenantId: TENANT,
        purpose: "auth_invitation",
        recipient: { kind: "typed", id: USER, email: "person@example.test" },
      });
      expect(firstCall1[2]).toEqual({ selector: "invite-selector" });
      const mail = firstCall1[1];
      expect(mail.text).toContain(
        `https://app.asymmetric.al${paths ? "/admin" : ""}/auth/link/`,
      );
    });
  });

  describe("change of sign-in e-mail", () => {
    function ask(host: string, role = "staff") {
      const mailRequest = request(host, "/api/auth/email-change", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-asym-role-class": role,
          "x-asym-front-visitor": "198.51.100.23",
          "x-forwarded-for": "198.51.100.23",
        },
        body: JSON.stringify({
          currentPassword: "a long enough password",
          newEmail: "new@example.test",
        }),
      });

      if (paths && host === "app.asymmetric.al") {
        mailRequest.headers.set("x-asym-name-tenant", "core");
      }

      return inRequest(mailRequest, changeEmail, {
        host,
        cookie: `__Host-sb-issuer-auth-token=${cookieFor(USER)}`,
      });
    }

    it("mails nothing on an organization's name", async () => {
      const response = await ask(ORG_NAME);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      await settle();
      expect(h.profile).not.toHaveBeenCalled();
      expect(h.deliver).not.toHaveBeenCalled();
    });

    it("anchors both links to the signed-in assignment on Core's name", async () => {
      vi.stubEnv("CORE_APP_BASE_PATH", paths ? "/admin" : "");
      const response = await ask("app.asymmetric.al");
      expect(response.status).toBe(200);
      await settle();
      expect(h.admit).toHaveBeenCalledWith(
        { membership: ASSIGNMENT },
        "staff",
        "address_change_current",
        "person@example.test",
      );
      expect(h.sender).toHaveBeenCalledWith(TENANT);
      const firstCall2 = h.change.mock.calls[0];
      assert.isDefined(firstCall2);
      const issued = firstCall2[0];
      expect(issued).toMatchObject({
        membershipId: ASSIGNMENT,
        surface: "staff",
      });
      expect(issued).not.toHaveProperty("nameGeneration");
      const [submission] = submitChange.mock.calls;
      assert.isDefined(submission);
      expect(submission[0]).not.toHaveProperty("nameGeneration");
      expect(h.deliver).toHaveBeenCalledTimes(2);
    });
  });

  describe("the doorway", () => {
    const path = (base: string) => `${base}/auth/link/${SELECTOR}`;

    it("serves its inert page on Core's name and nothing on an organization's name", async () => {
      const route = { params: Promise.resolve({ selector: SELECTOR }) };

      const core = await doorway.GET(
        request("app.asymmetric.al", path(""), {
          headers: { "x-asym-role-class": "staff" },
        }),
        route,
      );

      expect(core.status).toBe(200);

      const head = await doorway.HEAD(
        request("app.asymmetric.al", path(""), {
          headers: { "x-asym-role-class": "staff" },
        }),
      );

      expect(head.status).toBe(200);
      const org = await doorway.GET(request(ORG_NAME, path("")), route);
      expect(org.status).toBe(404);
      expect(h.press).not.toHaveBeenCalled();
      expect(h.origin).not.toHaveBeenCalled();
    });

    function press(host: string, role: string, base: string) {
      vi.stubEnv("CORE_APP_BASE_PATH", base);

      return doorway.POST(
        request(host, path(base), {
          method: "POST",
          headers: {
            "x-asym-role-class": role,
            "content-type": "application/x-www-form-urlencoded",
            origin: `https://${host}`,
            "sec-fetch-site": "same-origin",
            cookie: `${CSRF_COOKIE}=${CSRF}`,
          },
          body: new URLSearchParams({
            csrf: CSRF,
            step: "redeem",
            verifier: VERIFIER,
          }).toString(),
        }),
        { params: Promise.resolve({ selector: SELECTOR }) },
      );
    }

    it("presses on the stored link's Core host with Core's generation and the serving app's surface", async () => {
      h.origin.mockResolvedValue({
        tenantId: TENANT,
        host: "app.asymmetric.al",
        surface: "staff",
      });
      await press("app.asymmetric.al", "staff", paths ? "/admin" : "");
      expect(h.origin).toHaveBeenCalledWith(SELECTOR);
      expect(h.press).toHaveBeenCalledWith(
        expect.objectContaining({
          selector: SELECTOR,
          surface: "staff",
          nameGeneration: 0,
        }),
      );
    });

    it.each([
      ["another Core host", "give.asymmetric.al", "staff"],
      ["an unknown selector", null, "staff"],
    ])("refuses %s before any press", async (_label, stored, surface) => {
      h.origin.mockResolvedValue(
        stored === null ? null : { tenantId: TENANT, host: stored, surface },
      );

      const response = await press(
        "app.asymmetric.al",
        "staff",
        paths ? "/admin" : "",
      );

      expect(response.status).toBe(410);
      expect(h.press).not.toHaveBeenCalled();
    });

    it("refuses a press on an organization's name before reading the link", async () => {
      const response = await press(ORG_NAME, "staff", "");
      expect(response.status).toBe(404);
      expect(h.origin).not.toHaveBeenCalled();
      expect(h.press).not.toHaveBeenCalled();
    });
  });
});
