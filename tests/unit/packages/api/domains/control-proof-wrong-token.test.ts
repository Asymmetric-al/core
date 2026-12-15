import { createHash, randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const ADMIN_ROW = "00000000-0000-4000-8000-00000000a0a1";
const USER_A = "00000000-0000-4000-9000-000000000001";
const OP_USER = "00000000-0000-4000-9000-0000000000f1";
const SITE_A = "00000000-0000-4000-8000-00000000c0c1";
const ATTEMPT_A = "00000000-0000-4000-8000-00000000d0d1";
const OPS_HOST = "ops.asymmetric.al";
const ISSUED_START = "2026-12-02T00:00:00.654321+00:00";

const OWN_TOKEN = `asym-verify=${"c".repeat(64)}`;
const ANOTHER_ATTEMPTS_TOKEN = `asym-verify=${"d".repeat(64)}`;

const NOT_OUR_PROOF = [
  ["another attempt's token", [ANOTHER_ATTEMPTS_TOKEN]],
  [
    "another attempt's token differing only in its last digit",
    [`${OWN_TOKEN.slice(0, -1)}d`],
  ],
  ["an unrelated value", ["x"]],
  ["no TXT value", []],
] as const;

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  session: vi.fn(),
  workerClaim: vi.fn(),
  workerRecordCheck: vi.fn(),
  workerIssueStart: vi.fn(),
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
  claimVerifiedDomain: h.workerClaim,
  recordDomainCheck: h.workerRecordCheck,
  issueDomainCheckStart: h.workerIssueStart,
}));

import { createAdminDomainRouteHandlers } from "../../../../../packages/api/src/domains/admin-routes";
import { EXPECTED_PROJECT_IDS } from "../../../../../packages/api/src/domains/host-validator";
import { createOperatorDomainRouteHandlers } from "../../../../../packages/api/src/domains/operator-routes";
import { verifyDomainProbe } from "../../../../../packages/auth/domain-probe";

import type { DomainOnboardingPorts } from "../../../../../packages/api/src/domains/ports";
import type * as RequestSessionClientModule from "../../../../../packages/api/src/shared/request-session-client";
import type * as AuthModule from "../../../../../packages/auth/context";
import type { AuthContext } from "../../../../../packages/auth/context";

function futureIso(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString();
}

const tenantAdmin: AuthContext = {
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

const pendingAttempt = {
  id: ATTEMPT_A,
  environment: "production",
  host: "pending.hope-missions.org",
  site_id: SITE_A,
  surfaces: ["website"],
  expected_project: "donor",
  challenge_record_name: "_asym-verify.pending.hope-missions.org",
  challenge_token: OWN_TOKEN,
  attempt_status: "pending",
  last_checked_at: null,
  expires_at: futureIso(7),
  created_at: "2026-12-01T00:00:00Z",
};

const claimedDomain = {
  host: "hope-missions.org",
  generation: 40,
  site_id: SITE_A,
  surfaces: ["website"],
  expected_project: "donor",
  state: "ready",
  is_home: true,
  control_proved_at: "2026-12-01T00:00:00Z",
  attached_at: "2026-12-01T00:01:00Z",
  routing_proved_at: "2026-12-01T00:02:00Z",
  https_proved_at: "2026-12-01T00:03:00Z",
  sign_in_ready_at: "2026-12-01T00:04:00Z",
  activation_proved_at: null,
  claim_attempt_id: ATTEMPT_A,
  claim_challenge_record_name: "_asym-verify.hope-missions.org",
  claim_challenge_sha256: createHash("sha256")
    .update(OWN_TOKEN, "utf-8")
    .digest("hex"),
};

type Rpc = ReturnType<typeof vi.fn>;

function adminRpc(): Rpc {
  return vi.fn(async (fn: string) => {
    if (fn === "read_tenant_domain_onboarding") {
      return {
        data: {
          onboarding_enabled: true,
          home_primary_domain: "hope-missions.org",
          domains: [claimedDomain],
          attempts: [pendingAttempt],
        },
        error: null,
      };
    }

    if (fn === "touch_domain_verification_check") {
      return { data: { id: ATTEMPT_A }, error: null };
    }

    if (fn === "activate_domain") {
      return {
        data: {
          domain: {
            host: "hope-missions.org",
            generation: 40,
            state: "active",
          },
          bound_site_primary: true,
        },
        error: null,
      };
    }

    return { data: null, error: { code: "P0001" } };
  });
}

function operatorRpc(): Rpc {
  return vi.fn(async (fn: string) => {
    if (fn === "platform_operator_session") {
      return { data: { operator_id: OP_USER }, error: null };
    }

    if (fn === "read_operator_domain_onboarding") {
      return {
        data: {
          onboarding_enabled: true,
          tenant_status: "active",
          home_primary_domain: null,
          sites: [
            {
              id: SITE_A,
              name: "Default Site",
              is_default: true,
              status: "active",
              primary_domain: null,
            },
          ],
          domains: [],
          attempts: [pendingAttempt],
        },
        error: null,
      };
    }

    if (fn === "touch_operator_domain_verification_check") {
      return { data: { id: ATTEMPT_A }, error: null };
    }

    return { data: null, error: { code: "P0001" } };
  });
}

function adminPost(path: string, body: unknown) {
  return new NextRequest(`https://hope-missions.org/admin${path}`, {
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

let ports: DomainOnboardingPorts;
let resolveTxt: ReturnType<typeof vi.fn>;
let resolveAddress: ReturnType<typeof vi.fn>;

beforeEach(() => {
  const probeKey = randomBytes(32).toString("hex").slice(0, 32);
  vi.stubEnv("FRONT_STAMP_KEY", probeKey);
  vi.stubEnv("FRONT_STAMP_KEY_ADMIN", probeKey);
  vi.stubEnv("OPERATIONS_NAMES", OPS_HOST);
  h.auth.mockReset().mockResolvedValue(tenantAdmin);
  h.session.mockReset();
  h.workerClaim.mockReset().mockResolvedValue({
    claimed: true,
    tenant_id: TENANT_A,
    domain: { host: "pending.hope-missions.org", state: "claimed" },
  });
  h.workerRecordCheck.mockReset().mockResolvedValue({
    recorded: true,
    tenant_id: TENANT_A,
    domain: { host: "hope-missions.org", state: "ready" },
  });
  h.workerIssueStart.mockReset().mockResolvedValue(ISSUED_START);

  resolveTxt = vi.fn(async () => []);
  resolveAddress = vi.fn(async () => ({
    a: ["76.76.21.21"],
    aaaa: [],
    cname: [],
  }));
  ports = {
    dns: { resolveTxt, resolveAddress },
    projectReadback: {
      readAttachment: vi.fn(async () => ({
        kind: "attached" as const,
        projectId: EXPECTED_PROJECT_IDS.donor,
        verificationTxt: null,
      })),
    },
    probeTransport: {
      fetchSignedProbe: vi.fn(
        async ({
          host,
          probeHeader,
        }: {
          host: string;
          probeHeader: string;
        }) => {
          const verified = await verifyDomainProbe({
            host,
            target: "front",
            header: probeHeader,
            keys: { key: probeKey },
          });

          return {
            ok: true as const,
            status: verified.ok ? 200 : 404,
            digest: verified.ok ? verified.digest : null,
            tlsHostMatched: true,
            tlsValid: true,
          };
        },
      ),
      probeRefusal: vi.fn(async () => ({
        kind: "answered" as const,
        status: 404,
        cacheControl: "no-store",
        setCookieCount: 0,
        location: null,
      })),
    },
    authMail: { isTenantMailReady: vi.fn(async () => true) },
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const claimSurfaces = [
  {
    name: "a tenant administrator's check",
    touch: "touch_domain_verification_check",
    rpc: adminRpc,
    check: () =>
      createAdminDomainRouteHandlers({ ports }).checkPOST(
        adminPost("/api/admin/domains/check", { attemptId: ATTEMPT_A }),
      ),
  },
  {
    name: "a platform operator's check",
    touch: "touch_operator_domain_verification_check",
    rpc: operatorRpc,
    check: () =>
      createOperatorDomainRouteHandlers({ ports }).checkPOST(
        operatorPost("/api/operator/domains/check", {
          tenantId: TENANT_A,
          attemptId: ATTEMPT_A,
        }),
      ),
  },
] as const;

describe.each(claimSurfaces)(
  "AL-2671 A-G2: $name claims a name only on the attempt's own TXT token",
  ({ touch, rpc: makeRpc, check }) => {
    it.each(NOT_OUR_PROOF)(
      "answers CONTROL_PROOF_MISSING and claims nothing when DNS holds %s",
      async (_label, answer) => {
        const rpc = makeRpc();
        h.session.mockResolvedValue({
          auth: {
            getUser: async () => ({
              data: { user: { id: OP_USER } },
              error: null,
            }),
          },
          rpc,
        });
        resolveTxt.mockResolvedValue([...answer]);

        const response = await check();

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toMatchObject({
          ok: false,
          code: "CONTROL_PROOF_MISSING",
          missingProof: "control",
        });
        expect(resolveTxt).toHaveBeenCalledWith(
          "_asym-verify.pending.hope-missions.org",
        );
        expect(h.workerClaim).not.toHaveBeenCalled();
        expect(rpc).not.toHaveBeenCalledWith(touch, expect.anything());
      },
    );

    it("answers HOST_UNAVAILABLE when the matching attempt disappeared before the claim", async () => {
      h.session.mockResolvedValue({
        auth: {
          getUser: async () => ({
            data: { user: { id: OP_USER } },
            error: null,
          }),
        },
        rpc: makeRpc(),
      });
      resolveTxt.mockResolvedValue([OWN_TOKEN]);
      h.workerClaim.mockResolvedValueOnce({
        claimed: false,
        code: "UNKNOWN_ATTEMPT",
      });

      const response = await check();

      expect(h.workerClaim).toHaveBeenCalledOnce();
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        code: "HOST_UNAVAILABLE",
        missingProof: "control",
      });
    });

    it("claims the name when DNS holds the attempt's own token beside other values", async () => {
      const rpc = makeRpc();
      h.session.mockResolvedValue({
        auth: {
          getUser: async () => ({
            data: { user: { id: OP_USER } },
            error: null,
          }),
        },
        rpc,
      });
      resolveTxt.mockResolvedValue(["x", ANOTHER_ATTEMPTS_TOKEN, OWN_TOKEN]);

      const response = await check();

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        ok: true,
        phase: "claimed",
      });
      expect(h.workerClaim).toHaveBeenCalledOnce();
      expect(h.workerClaim).toHaveBeenCalledWith(
        expect.objectContaining({ attemptId: ATTEMPT_A }),
      );
    });
  },
);

describe("AL-2671 A-G2: activation re-checks the claim's own TXT token", () => {
  const activate = () =>
    createAdminDomainRouteHandlers({ ports }).activatePOST(
      adminPost("/api/admin/domains/activate", { host: "hope-missions.org" }),
    );

  it.each(NOT_OUR_PROOF)(
    "refuses CONTROL_PROOF_MISSING, records the failed control proof and activates nothing when DNS holds %s",
    async (_label, answer) => {
      const rpc = adminRpc();
      h.session.mockResolvedValue({ rpc });
      resolveTxt.mockResolvedValue([...answer]);

      const response = await activate();

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        code: "CONTROL_PROOF_MISSING",
        missingProof: "control",
      });
      expect(resolveTxt).toHaveBeenCalledWith("_asym-verify.hope-missions.org");
      expect(h.workerRecordCheck).toHaveBeenCalledOnce();
      expect(h.workerRecordCheck.mock.calls[0]![0]).toMatchObject({
        observations: [
          {
            proofStep: "control",
            passed: false,
            evidence: { code: "CONTROL_PROOF_MISSING", matched: false },
          },
        ],
      });
      expect(resolveAddress).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalledWith(
        "activate_domain",
        expect.anything(),
      );
    },
  );

  it("activates when DNS still holds the claim's own token", async () => {
    const rpc = adminRpc();
    h.session.mockResolvedValue({ rpc });
    resolveTxt.mockResolvedValue(["x", OWN_TOKEN]);

    const response = await activate();

    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("activate_domain", {
      p_tenant_id: TENANT_A,
      p_host: "hope-missions.org",
    });
  });
});
