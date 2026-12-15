import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminDomainRouteHandlers } from "../../../../../packages/api/src/domains/admin-routes";
import { decorateDomainView } from "../../../../../packages/api/src/domains/contract";
import type { DomainRecord } from "../../../../../packages/api/src/domains/contract";
import { createOperatorDomainRouteHandlers } from "../../../../../packages/api/src/domains/operator-routes";
import type { DomainOnboardingPorts } from "../../../../../packages/api/src/domains/ports";
import type * as RequestSessionClientModule from "../../../../../packages/api/src/shared/request-session-client";
import type * as AuthModule from "../../../../../packages/auth/context";
import type { AuthContext } from "../../../../../packages/auth/context";

const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const ADMIN_ROW = "00000000-0000-4000-8000-00000000a0a1";
const USER_A = "00000000-0000-4000-9000-000000000001";
const OP_USER = "00000000-0000-4000-9000-0000000000f1";
const SITE_A = "00000000-0000-4000-8000-00000000c0c1";
const ATTEMPT_A = "00000000-0000-4000-8000-00000000d0d1";
const HOST = "hope-missions.org";
const OPS_HOST = "ops.asymmetric.al";

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  session: vi.fn(),
}));

vi.mock("@asym/auth/staff-session", () => ({
  readStaffSession: async () => ({
    state: "active",
    userId: USER_A,
    sessionId: "session",
    proof: "password",
  }),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: h.auth,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: vi.fn(() => ({ log: vi.fn() })),
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({
  captureError: vi.fn(),
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (original) => ({
    ...(await original<typeof RequestSessionClientModule>()),
    createRequestSessionClient: h.session,
  }),
);

vi.mock("../../../../../packages/api/src/identity/domains", () => ({
  claimVerifiedDomain: vi.fn(),
  recordDomainCheck: vi.fn(),
  issueDomainCheckStart: vi.fn(async () => "2026-12-02T00:00:00.654321+00:00"),
}));

const ports = {
  dns: { resolveTxt: vi.fn(), resolveAddress: vi.fn() },
  projectReadback: { readAttachment: vi.fn() },
  probeTransport: { fetchSignedProbe: vi.fn(), probeRefusal: vi.fn() },
  authMail: { isTenantMailReady: vi.fn(async () => true) },
} satisfies DomainOnboardingPorts;

function auth(): AuthContext {
  return {
    userId: USER_A,
    email: "admin@hope-missions.org",
    tenantId: TENANT_A,
    role: "admin",
    memberships: [
      {
        tenantId: TENANT_A,
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin: true,
      },
    ],
    assignment: {
      assignmentId: ADMIN_ROW,
      userId: USER_A,
      tenantId: TENANT_A,
      revision: "1",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: true,
    },
    assignmentDenial: null,
    profileId: USER_A,
    isAuthenticated: true,
  };
}

function staffPost(path: string, body: unknown) {
  return new NextRequest(`https://${HOST}/admin${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer fixture-token",
    },
    body: JSON.stringify(body),
  });
}

function operatorPost(path: string, body: unknown) {
  return new NextRequest(`https://${OPS_HOST}${path}`, {
    method: "POST",
    headers: {
      host: OPS_HOST,
      authorization: "Bearer operator-fixture",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function legacyRecord(
  surfaces: DomainRecord["surfaces"],
  state: DomainRecord["state"],
): DomainRecord {
  return {
    host: HOST,
    generation: 4,
    site_id: SITE_A,
    surfaces,
    expected_project: "donor",
    state,
    is_home: false,
    control_proved_at: "2026-12-01T00:00:00Z",
    attached_at: "2026-12-01T00:01:00Z",
    attached_by: null,
    routing_proved_at: "2026-12-01T00:02:00Z",
    https_proved_at: "2026-12-01T00:03:00Z",
    sign_in_ready_at: "2026-12-01T00:04:00Z",
    refusals_check: null,
    activation_proved_at: state === "active" ? "2026-12-01T00:05:00Z" : null,
    claim_attempt_id: null,
    claim_challenge_record_name: null,
    claim_challenge_sha256: null,
  };
}

describe("domain commands are limited to website names (AL-2671 N5 part 2 PR 1b, test 9)", () => {
  type Rpc = (
    fn: string,
  ) => Promise<
    | { data: object; error: null }
    | { data: null; error: { code: string; message?: string } }
  >;

  let rpc: ReturnType<typeof vi.fn<Rpc>>;

  beforeEach(() => {
    vi.stubEnv("OPERATIONS_NAMES", OPS_HOST);
    h.auth.mockResolvedValue(auth());
    rpc = vi.fn<Rpc>(async (fn: string) => {
      if (fn === "platform_operator_session") {
        return { data: { operator_id: OP_USER }, error: null };
      }

      return { data: { attempt: { id: "x" } }, error: null };
    });
    h.session.mockResolvedValue({
      rpc,
      auth: {
        getUser: async () => ({ data: { user: { id: OP_USER } }, error: null }),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    [["website", "donor_account"]],
    [["donor_account", "staff", "missionary"]],
    [["staff"]],
  ])(
    "staff Add refuses surfaces %j with 400 before any command",
    async (surfaces) => {
      const handlers = createAdminDomainRouteHandlers({ ports });

      const res = await handlers.addPOST(
        staffPost("/api/admin/domains", {
          host: HOST,
          siteId: SITE_A,
          surfaces,
        }),
      );

      expect(res.status).toBe(400);
      expect(rpc).not.toHaveBeenCalledWith(
        "start_domain_verification",
        expect.anything(),
      );
    },
  );

  it("staff Add of a website name reaches the command with surfaces ['website']", async () => {
    const handlers = createAdminDomainRouteHandlers({ ports });
    await handlers.addPOST(
      staffPost("/api/admin/domains", {
        host: HOST,
        siteId: SITE_A,
        surfaces: ["website"],
      }),
    );
    expect(rpc).toHaveBeenCalledWith(
      "start_domain_verification",
      expect.objectContaining({ p_surfaces: ["website"] }),
    );
  });

  it.each([
    ["another surface", ["website", "donor_account"], "donor"],
    ["another project", ["website"], "admin"],
    ["a project the read does not show", ["website"], undefined],
  ] as const)(
    "a staff Check on a pending attempt for %s is refused with 409 before any DNS request and never touches the attempt",
    async (_label, surfaces, project) => {
      const token = "asym-verify=fixture-token";
      vi.mocked(ports.dns.resolveTxt).mockReset().mockResolvedValue([token]);
      rpc.mockImplementation(async (fn: string) => {
        if (fn === "read_tenant_domain_onboarding") {
          return {
            data: {
              onboarding_enabled: true,
              home_primary_domain: null,
              domains: [],
              attempts: [
                {
                  id: ATTEMPT_A,
                  environment: "production",
                  host: HOST,
                  site_id: SITE_A,
                  surfaces,
                  expected_project: project,
                  challenge_record_name: `_asym-verify.${HOST}`,
                  challenge_token: token,
                  attempt_status: "pending",
                  last_checked_at: null,
                  expires_at: new Date(Date.now() + 86_400_000).toISOString(),
                  created_at: new Date().toISOString(),
                },
              ],
            },
            error: null,
          };
        }

        return {
          data: null,
          error: {
            code: "23514",
            message:
              "touch_domain_verification_check: Core serves only website names",
          },
        };
      });
      const handlers = createAdminDomainRouteHandlers({ ports });

      const res = await handlers.checkPOST(
        staffPost("/api/admin/domains/check", { attemptId: ATTEMPT_A }),
      );

      expect(ports.dns.resolveTxt).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalledWith(
        "touch_domain_verification_check",
        expect.anything(),
      );
      expect(res.status).toBe(409);
    },
  );

  it.each([
    ["another surface", ["website", "donor_account"], "donor"],
    ["another project", ["website"], "admin"],
  ] as const)(
    "activation of a ready name for %s with no mail sender ready answers 409 PROOF_RECORD_FAILED, not MAIL_SENDER_NOT_READY, and never reaches the command",
    async (_label, surfaces, project) => {
      vi.mocked(ports.authMail.isTenantMailReady)
        .mockReset()
        .mockResolvedValue(false);
      rpc.mockImplementation(async (fn: string) => {
        if (fn === "read_tenant_domain_onboarding") {
          return {
            data: {
              onboarding_enabled: true,
              home_primary_domain: null,
              domains: [
                {
                  ...legacyRecord([...surfaces], "ready"),
                  expected_project: project,
                },
              ],
              attempts: [],
            },
            error: null,
          };
        }

        return { data: null, error: { code: "23514" } };
      });
      const handlers = createAdminDomainRouteHandlers({ ports });

      const res = await handlers.activatePOST(
        staffPost("/api/admin/domains/activate", { host: HOST }),
      );

      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("PROOF_RECORD_FAILED");
      expect(rpc).not.toHaveBeenCalledWith(
        "activate_domain",
        expect.anything(),
      );
    },
  );

  it("the operator's first challenge refuses any surface but the website with 400 before any command", async () => {
    const handlers = createOperatorDomainRouteHandlers({ ports });

    const res = await handlers.startFirstPOST(
      operatorPost("/api/operator/domains", {
        tenantId: TENANT_A,
        host: HOST,
        siteId: SITE_A,
        surfaces: ["website", "donor_account", "staff", "missionary"],
        reason: "First domain",
      }),
    );

    expect(res.status).toBe(400);
    expect(rpc).not.toHaveBeenCalledWith(
      "start_first_domain_verification",
      expect.anything(),
    );
  });

  it("staff home designation answers 403 no-store and never reaches designate_home", async () => {
    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.homePOST(
      staffPost("/api/admin/domains/home", { host: HOST }),
    );

    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect((await res.json()).code).toBe("HOME_DESIGNATION_CLOSED");
    expect(rpc).not.toHaveBeenCalledWith("designate_home", expect.anything());
  });

  it("the operator's first-home designation answers 403 no-store and never reaches designate_first_home", async () => {
    const handlers = createOperatorDomainRouteHandlers({ ports });

    const res = await handlers.designateFirstHomePOST(
      operatorPost("/api/operator/domains/first-home", {
        tenantId: TENANT_A,
        host: HOST,
        reason: "Designate initial tenant home",
      }),
    );

    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect((await res.json()).code).toBe("HOME_DESIGNATION_CLOSED");
    expect(rpc).not.toHaveBeenCalledWith(
      "designate_first_home",
      expect.anything(),
    );
  });

  it("operators have no activation route; only staff activate", () => {
    const handlers = createOperatorDomainRouteHandlers({ ports });
    expect(Object.keys(handlers).some((name) => /activ/i.test(name))).toBe(
      false,
    );
  });

  it("an active website name links to https://<host>/, a ready one shows no link, and no name links to /admin", () => {
    expect(
      decorateDomainView(legacyRecord(["website"], "active")).reviewUrl,
    ).toBe(`https://${HOST}/`);
    expect(
      decorateDomainView(legacyRecord(["website"], "ready")).reviewUrl,
    ).toBeNull();
    expect(
      decorateDomainView(
        legacyRecord(
          ["website", "donor_account", "staff", "missionary"],
          "active",
        ),
      ).reviewUrl,
    ).toBeNull();
  });
});
