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
  POST as recovery,
  RECOVERY_SENT,
} from "../../../packages/api/src/auth/recovery-request";
import {
  POST as registration,
  REGISTRATION_SENT,
} from "../../../packages/api/src/auth/registration-request";

import type { AuthMail } from "../../../packages/api/src/auth/auth-mail";
import type {
  AuthMailRequest,
  authMailConsent,
  AuthMailAnchor,
} from "../../../packages/api/src/identity/auth-mail-store";
import type { issueProtectedLink } from "../../../packages/api/src/identity/protected-links";

const h = vi.hoisted(() => ({
  after: new Array<() => Promise<void>>(),
  entry: vi.fn(),
  sole: vi.fn(),
  sender: vi.fn(),
  deliver:
    vi.fn<
      (
        request: AuthMailRequest,
        mail: AuthMail,
        anchor: AuthMailAnchor,
      ) => Promise<{ status: string }>
    >(),
  token: vi.fn(),
  issue: vi.fn<typeof issueProtectedLink>(),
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

vi.mock("next/server", async (importActual) => ({
  ...(await importActual<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => {
    h.after.push(task);
  },
}));

vi.mock("../../../packages/api/src/auth/website-hand-off", () => ({
  readEntrySite: h.entry,
}));

vi.mock("../../../packages/api/src/auth/auth-mail", async (importActual) => ({
  ...(await importActual<
    typeof import("../../../packages/api/src/auth/auth-mail")
  >()),
  readAuthSender: h.sender,
}));

vi.mock("../../../packages/api/src/auth/auth-links", () => ({
  generateProviderToken: h.token,
}));

vi.mock("../../../packages/api/src/identity/protected-links", () => ({
  readSoleRecoveryAssignment: h.sole,
  issueProtectedLink: h.issue,
  admitLinkRecipient: h.admit,
  takeLinkIssuance: h.take,
  takeLinkIssuanceLease: h.lease,
  releaseLinkIssuanceLease: h.release,
  extendLinkIssuanceLease: h.extend,
}));

vi.mock("../../../packages/api/src/identity/auth-mail-store", () => ({
  authMailConsent: h.consent,
  deliverAuthMail: h.deliver,
}));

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

  return route(
    new Request(
      `https://${host}${base}${options.path ?? "/api/auth/recovery"}`,
      {
        method: "POST",
        headers: {
          host,
          "content-type": "application/json",
          "x-asym-role-class": options.role ?? "donor",
          "x-asym-front-visitor": "198.51.100.23",
          "x-forwarded-for": "198.51.100.23",
          ...options.headers,
        },
        body: JSON.stringify({ email: "person@example.test", ...options.body }),
      },
    ),
  );
}

async function settle() {
  while (h.after.length > 0) {
    const task = h.after.shift();
    assert.isDefined(task);
    await task();
  }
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
    if (paths) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);
    } else {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    }

    h.after.length = 0;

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
      email: "person@example.test",
      tokenHash: HASH,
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
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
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
        h.sole.mockRejectedValueOnce(new Error("down"));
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

  it("issues with Core's link generation, never a name generation", () => {
    expect(CORE_LINK_GENERATION).toBe(0);
  });
});
