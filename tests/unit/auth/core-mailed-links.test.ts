import {
  stubIdentityRequests,
  ExpectedOutageError,
} from "./identity-transport";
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
import { CORE_LINK_GENERATION } from "../../../packages/api/src/auth/link-seal";
import {
  recoveryRoute,
  RECOVERY_SENT,
} from "../../../packages/api/src/auth/recovery-request";
import {
  registrationRoute,
  REGISTRATION_SENT,
} from "../../../packages/api/src/auth/registration-request";

import type { AuthMail } from "../../../packages/api/src/auth/auth-mail";
import type {
  AuthMailRequest,
  authMailConsent,
  AuthMailAnchor,
} from "../../../packages/api/src/identity/auth-mail-store";
import { issueProtectedLink } from "../../../packages/api/src/identity/protected-links";

const unexpected: string[] = [];

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sender.example.test");
});

const { inRequest, settle } = createAuthRequests();

const h = vi.hoisted(() => ({
  entry: vi.fn<() => Promise<{ tenantId: string; siteId: string } | null>>(),
  sole: vi.fn(),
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
      ) => Promise<{ status: MailRecordStatus }>
    >(),
  token:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-links").generateProviderToken
    >(),
  issue: vi.fn<typeof issueProtectedLink>(),
  address:
    vi.fn<
      typeof import("../../../packages/api/src/identity/protected-links").readLoginAddress
    >(),
  reserve:
    vi.fn<
      typeof import("../../../packages/api/src/identity/protected-links").reserveDonorLogin
    >(),
  membership:
    vi.fn<
      typeof import("../../../packages/api/src/identity/protected-links").readOrganizationAccount
    >(),
  site: vi.fn<
    typeof import("../../../packages/api/src/identity/protected-links").readOrganizationAccountSite
  >(),
  admit: vi.fn(),
  take: vi.fn(),
  consent:
    vi.fn<
      (
        input: Parameters<typeof authMailConsent>[0],
      ) => Promise<{ allowed: boolean }>
    >(),
  lease: vi.fn(),
  extend: vi.fn(),
  release: vi.fn(),
}));

const submitLink = vi.fn(issueProtectedLink);

const dispatch = {
  authMailConsent: h.consent,
  deliverAuthMail: h.deliver,
  issueProtectedLink: submitLink,
};

const recovery = recoveryRoute(dispatch);
const registration = registrationRoute(dispatch);

const SITE_A = "a1a1a1a1-0000-4000-8000-000000000001";
const TENANT_A = "00000000-0000-4000-8000-00000000000a";
const TENANT_B = "00000000-0000-4000-8000-00000000000b";
const MEMBERSHIP_B = "b0b0b0b0-0000-4000-8000-0000000000b1";
const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const HASH = "pkce_5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b";
const LEASE = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const SENDER = (tenant: string) => ({
  apiKey: "re_fixture",
  fromEmail: `care@${tenant.slice(-1)}.example.test`,
  fromName: `Organization ${tenant.slice(-1)}`,
  replyTo: null,
  id: "sender",
  organization: `Organization ${tenant.slice(-1)}`,
});

const SURFACES = [
  ["donor", "give.asymmetric.al", "", "donor_account"],
  ["staff", "app.asymmetric.al", "/admin", "staff"],
  ["missionary", "field.asymmetric.al", "/missionary", "missionary"],
] as const;

function ask(
  route: (request: Request) => Promise<Response>,
  options: {
    host?: string;
    base?: string;
    role?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: { tenant: string; tenantId: string; site: string };
  } = {},
) {
  const host = options.host ?? "give.asymmetric.al";
  const base = options.base ?? "";

  return inRequest(
    new Request(
      `https://${host}${base}${options.path ?? "/api/auth/recovery"}`,
      {
        method: "POST",
        headers: {
          host,
          "content-type": "application/json",
          "x-asym-role-class": options.role ?? "donor",
          "x-asym-front-visitor": "198.51.100.23",
          cookie: `asym-entry-site=v1.${SITE_A}.`,
          "x-forwarded-for": "198.51.100.23",
          ...options.headers,
        },
        body: JSON.stringify({ email: "person@example.test", ...options.body }),
      },
    ),
    route,
  );
}

async function answerOf(response: Response) {
  return {
    status: response.status,
    cache: response.headers.get("cache-control"),
    body: await response.text(),
  };
}

function mailedUnder(): string[] {
  return h.deliver.mock.calls.map(([request]) => request.tenantId);
}

describe.each([
  ["unset", undefined],
  ["set", "1"],
])("with CORE_SERVE_UNDER_PATHS %s", (_mode, paths) => {
  beforeEach(() => {
    vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption-key");
    vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-provider-key");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://issuer.example.test");
    stubIdentityRequests(
      {
        readSoleRecoveryAssignment: h.sole,
        issueProtectedLink: h.issue,
        admitLinkRecipient: h.admit,
        takeLinkIssuance: h.take,
        takeLinkIssuanceLease: h.lease,
        releaseLinkIssuanceLease: h.release,
        extendLinkIssuanceLease: h.extend,
        readLoginAddress: h.address,
        reserveDonorLogin: h.reserve,
        readOrganizationAccount: h.membership,
        readOrganizationAccountSite: h.site,
      },
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);

        if (
          request.method === "POST" &&
          request.url ===
            "https://sender.example.test/rest/v1/rpc/mail_read_tenant_sender" &&
          request.headers.get("apikey") === "fixture-sender-key"
        ) {
          const { p_tenant_id: tenantId } = z
            .strictObject({ p_tenant_id: z.string() })
            .parse(await request.json());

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
          request.method === "POST" &&
          request.url ===
            "https://issuer.example.test/rest/v1/rpc/check_website_hand_off"
        ) {
          const binding = await h.entry();

          const body = z
            .object({ p_host: z.null(), p_site_id: z.string() })
            .parse(await request.json());

          if (body.p_site_id !== SITE_A) {
            unexpected.push(request.url);
          }

          return Response.json(
            binding
              ? [{ tenant_id: binding.tenantId, host_admitted: true }]
              : [],
          );
        }

        if (
          request.method !== "POST" ||
          request.url !==
            "https://issuer.example.test/auth/v1/admin/generate_link"
        ) {
          unexpected.push(request.url);
          throw new Error("Unexpected provider request");
        }

        const body = z
          .object({ type: z.enum(["signup", "recovery"]), email: z.string() })
          .parse(await request.json());

        const result = await h.token(
          body.type,
          body.email,
          request.headers.get("sb-forwarded-for"),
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

    if (paths) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);
    } else {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    }

    for (const fn of Object.values(h)) {
      if (vi.isMockFunction(fn)) {
        fn.mockReset();
      }
    }

    h.entry.mockResolvedValue(null);
    h.sole.mockResolvedValue(null);
    h.sender.mockImplementation(async (tenant: string) => SENDER(tenant));
    h.token.mockResolvedValue({
      userId: USER,
      email: providerAddress("person@example.test"),
      tokenHash: HASH,
      verificationType: "recovery",
    });
    h.issue.mockImplementation(async (link: { surface: string }) => ({
      host:
        SURFACES.find((entry) => entry[3] === link.surface)?.[1] ??
        "give.asymmetric.al",
      expiresAt: "x",
    }));
    h.admit.mockResolvedValue(true);
    h.take.mockResolvedValue(true);
    h.consent.mockResolvedValue({ allowed: true });
    h.lease.mockResolvedValue(LEASE);
    h.extend.mockResolvedValue(true);
    h.release.mockResolvedValue(undefined);
    h.deliver.mockResolvedValue({ status: "sent" });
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

  it("recovery with a validated entry Site uses its organization and sender, even when the person holds an assignment elsewhere", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    h.entry.mockResolvedValue({ siteId: SITE_A, tenantId: TENANT_A });
    h.sole.mockResolvedValue({
      membershipId: MEMBERSHIP_B,
      tenantId: TENANT_B,
    });
    const response = await ask(recovery);
    expect(response.status).toBe(200);
    await settle();
    expect(h.sole).not.toHaveBeenCalled();
    expect(h.sender).toHaveBeenCalledWith(TENANT_A);
    expect(h.admit).toHaveBeenCalledWith(
      { site: SITE_A },
      "donor_account",
      "recovery",
      "person@example.test",
    );
    expect(h.issue).toHaveBeenCalledWith(
      expect.objectContaining({ anchor: { site: SITE_A }, kind: "recovery" }),
    );
    expect(mailedUnder()).toEqual([TENANT_A]);
    const firstCall = h.deliver.mock.calls[0];
    assert.isDefined(firstCall);
    const { requestId, ...envelope } = firstCall[0];
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(envelope).toEqual({
      tenantId: TENANT_A,
      purpose: "auth_recovery",
      recipient: { kind: "login", id: USER, email: "person@example.test" },
    });
  });

  it.each(SURFACES)(
    "recovery without an entry Site on Core's %s name mails once from the one organization's sender, linking to that Core origin",
    async (role, host, base, surface) => {
      vi.stubEnv("CORE_APP_BASE_PATH", paths ? base : "");
      h.sole.mockResolvedValue({
        membershipId: MEMBERSHIP_B,
        tenantId: TENANT_B,
      });
      await ask(recovery, { host, base: paths ? base : "", role });
      await settle();
      expect(h.sole).toHaveBeenCalledWith("person@example.test");
      expect(h.admit).toHaveBeenCalledWith(
        { membership: MEMBERSHIP_B },
        surface,
        "recovery",
        "person@example.test",
      );
      const firstCall1 = h.issue.mock.calls[0];
      assert.isDefined(firstCall1);
      const issued = firstCall1[0];
      expect(issued).toMatchObject({
        anchor: { membership: MEMBERSHIP_B },
        surface,
        kind: "recovery",
      });
      expect(issued).not.toHaveProperty("nameGeneration");
      const [submission] = submitLink.mock.calls;
      assert.isDefined(submission);
      expect(submission[0]).not.toHaveProperty("nameGeneration");
      expect(mailedUnder()).toEqual([TENANT_B]);
      const firstCall2 = h.deliver.mock.calls[0];
      assert.isDefined(firstCall2);
      const mail = firstCall2[1];
      expect(mail.text).toContain(
        `https://${host}${paths ? base : ""}/auth/link/`,
      );
    },
  );

  it("recovery sends nothing for two organizations, none, an unknown address or a missing sender, and answers every case alike", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    const sent = await answerOf(
      await (async () => {
        h.sole.mockResolvedValueOnce({
          membershipId: MEMBERSHIP_B,
          tenantId: TENANT_B,
        });

        return await ask(recovery);
      })(),
    );

    await settle();
    expect(h.deliver).toHaveBeenCalledOnce();
    h.deliver.mockClear();

    const cases: (() => void)[] = [
      () => {
        h.sole.mockResolvedValueOnce(null);
      },
      () => {
        h.token.mockResolvedValueOnce(null);
      },
      () => {
        h.sole.mockResolvedValueOnce({
          membershipId: MEMBERSHIP_B,
          tenantId: TENANT_B,
        });
        h.sender.mockResolvedValueOnce(null);
      },
      () => {
        h.sole.mockRejectedValueOnce(new ExpectedOutageError("down"));
      },
    ];

    for (const arrange of cases) {
      arrange();
      await expect(answerOf(await ask(recovery))).resolves.toEqual(sent);
      await settle();
    }

    expect(h.deliver).not.toHaveBeenCalled();
    expect(JSON.parse(sent.body)).toEqual(RECOVERY_SENT);
    expect(RECOVERY_SENT.message).toMatch(/organization.s website/);
  });

  it("registration without an entry Site sends nothing even with one assignment, and answers alike", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    h.sole.mockResolvedValue({
      membershipId: MEMBERSHIP_B,
      tenantId: TENANT_B,
    });

    const without = await answerOf(
      await ask(registration, { path: "/api/auth/registration" }),
    );

    await settle();
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.sole).not.toHaveBeenCalled();

    h.entry.mockResolvedValue({ siteId: SITE_A, tenantId: TENANT_A });

    const withSite = await answerOf(
      await ask(registration, { path: "/api/auth/registration" }),
    );

    await settle();
    expect(withSite).toEqual(without);
    expect(JSON.parse(without.body)).toEqual(REGISTRATION_SENT);
    expect(h.issue).toHaveBeenCalledWith(
      expect.objectContaining({
        anchor: { site: SITE_A },
        surface: "donor_account",
        kind: "registration",
      }),
    );
    expect(mailedUnder()).toEqual([TENANT_A]);
    const firstCall3 = h.deliver.mock.calls[0];
    assert.isDefined(firstCall3);
    expect(firstCall3[0]).toMatchObject({
      purpose: "auth_registration",
      recipient: { kind: "login", id: USER },
    });
  });

  it("an organization forged in a header, query value or body field changes neither delivery nor answer", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    h.sole.mockResolvedValue({
      membershipId: MEMBERSHIP_B,
      tenantId: TENANT_B,
    });
    const plain = await answerOf(await ask(recovery));
    await settle();

    const forged = [
      {
        headers: { "x-asym-name-tenant": TENANT_A, "x-asym-tenant": TENANT_A },
      },
      { path: `/api/auth/recovery?tenant=${TENANT_A}&site=${SITE_A}` },
      { body: { tenant: TENANT_A, tenantId: TENANT_A, site: SITE_A } },
    ];

    for (const options of forged) {
      await expect(answerOf(await ask(recovery, options))).resolves.toEqual(
        plain,
      );
      await settle();
    }

    expect(mailedUnder()).toEqual([TENANT_B, TENANT_B, TENANT_B, TENANT_B]);
    expect(
      h.consent.mock.calls.every(([asked]) => asked.tenantId === TENANT_B),
    ).toBe(true);
    expect(h.sender.mock.calls.every(([t]) => t === TENANT_B)).toBe(true);
  });

  it.each([
    ["recovery", recovery, "/api/auth/recovery"],
    ["registration", registration, "/api/auth/registration"],
  ] as const)(
    "%s mails nothing for an organization's name",
    async (_label, route, path) => {
      h.entry.mockResolvedValue({ siteId: SITE_A, tenantId: TENANT_A });
      h.sole.mockResolvedValue({
        membershipId: MEMBERSHIP_B,
        tenantId: TENANT_B,
      });
      const response = await ask(route, { host: "www.hope-mission.org", path });
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      await settle();
      expect(h.deliver).not.toHaveBeenCalled();
      expect(h.issue).not.toHaveBeenCalled();
      expect(h.entry).not.toHaveBeenCalled();
    },
  );

  describe("a donor account's own login (AL-2671)", () => {
    const MAILBOX = "person@example.test";
    const LOGIN = `${"8".repeat(32)}@donor-login.invalid`;

    const PLACES = [
      ["the shared address", {}],
      [
        "the organization's address",
        {
          host: "hope.donor.asymmetric.al",
          headers: { "x-asym-account-tenant": TENANT_A },
        },
      ],
    ] as const;

    const WAYS = [
      ["recovery", recovery, "/api/auth/recovery"],
      ["registration", registration, "/api/auth/registration"],
    ] as const;

    const CASES = WAYS.flatMap(([kind, route, path]) =>
      PLACES.map(([place, options]) => ({ kind, route, path, place, options })),
    );

    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
      vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
      h.entry.mockResolvedValue({ siteId: SITE_A, tenantId: TENANT_A });
      h.membership.mockResolvedValue(MEMBERSHIP_B);
      h.site.mockResolvedValue(SITE_A);
      h.address.mockResolvedValue(providerAddress(LOGIN));
      h.reserve.mockResolvedValue(providerAddress(LOGIN));
      h.token.mockResolvedValue({
        userId: USER,
        email: providerAddress(LOGIN),
        tokenHash: HASH,
        verificationType: "recovery",
      });
    });

    it.each(CASES)(
      "$kind on $place asks the provider for that login and mails the mailbox asked for",
      async ({ kind, route, path, options }) => {
        await ask(route, { path, ...options });
        await settle();
        expect(h.token.mock.calls.map(([, email]) => email)).toEqual([LOGIN]);
        expect(h.address.mock.calls).toEqual(
          kind === "recovery" ? [[TENANT_A, MAILBOX]] : [],
        );
        expect(h.reserve.mock.calls).toEqual(
          kind === "registration"
            ? [[{ kind: "site", siteId: SITE_A }, MAILBOX]]
            : [],
        );
        expect(h.issue).toHaveBeenCalledWith(
          expect.objectContaining({
            recipientEmail: MAILBOX,
            recipientUserId: USER,
          }),
        );
        expect(h.deliver.mock.calls.map(([asked]) => asked.recipient)).toEqual([
          { kind: "login", id: USER, email: MAILBOX },
        ]);
      },
    );

    it.each(CASES)(
      "$kind on $place mails nothing while the login cannot be read",
      async ({ route, path, options }) => {
        h.address.mockRejectedValue(new ExpectedOutageError("down"));
        h.reserve.mockRejectedValue(new ExpectedOutageError("down"));
        await ask(route, { path, ...options });
        await settle();
        expect(h.token).not.toHaveBeenCalled();
        expect(h.deliver).not.toHaveBeenCalled();
      },
    );

    it("registers no separate login where none can be reserved: on the organization's address nothing is mailed, on the shared one it goes on as before", async () => {
      h.reserve.mockResolvedValue(null);
      await ask(registration, {
        path: "/api/auth/registration",
        ...PLACES[1][1],
      });
      await settle();
      expect(h.token).not.toHaveBeenCalled();
      expect(h.deliver).not.toHaveBeenCalled();

      await ask(registration, { path: "/api/auth/registration" });
      await settle();
      expect(h.token.mock.calls.map(([, email]) => email)).toEqual([MAILBOX]);
    });

    it("leaves staff recovery at the address asked for", async () => {
      h.entry.mockResolvedValue(null);
      h.sole.mockResolvedValue({
        membershipId: MEMBERSHIP_B,
        tenantId: TENANT_B,
      });
      await ask(recovery, { host: "app.asymmetric.al", role: "staff" });
      await settle();
      expect(h.token.mock.calls.map(([, email]) => email)).toEqual([MAILBOX]);
      expect(h.address).not.toHaveBeenCalled();
    });

    it("asks for no login of its own while no zone is set", async () => {
      vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);
      await ask(recovery);
      await ask(registration, { path: "/api/auth/registration" });
      await settle();
      expect(h.token.mock.calls.map(([, email]) => email)).toEqual([
        MAILBOX,
        MAILBOX,
      ]);
      expect(h.address).not.toHaveBeenCalled();
      expect(h.reserve).not.toHaveBeenCalled();
    });
  });

  it("issues with Core's link generation, never a name generation", () => {
    expect(CORE_LINK_GENERATION).toBe(0);
  });
});
