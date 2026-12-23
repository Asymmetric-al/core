import { callerFetch } from "../admin/organization-funds-fixture";
import { createHash, randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";
import type { Mock } from "vitest";
import { createAdminDomainRouteHandlers } from "../../../../../packages/api/src/domains/admin-routes";
import { EXPECTED_PROJECT_IDS } from "../../../../../packages/api/src/domains/host-validator";
import { createOperatorDomainRouteHandlers } from "../../../../../packages/api/src/domains/operator-routes";
import { verifyDomainProbe } from "../../../../../packages/auth/domain-probe";
import type { DomainOnboardingPorts } from "../../../../../packages/api/src/domains/ports";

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

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-domain-worker");
});

const observation = z.looseObject({
  proof_step: z.enum(["control", "routing", "https", "refusals"]),
  passed: z.boolean(),
  evidence: z.record(z.string(), z.json()),
});

const recordArgs = z.looseObject({
  p_observed_at: z.string().nullable(),
  p_observations: z.array(observation),
});

const h = {
  workerClaim: vi.fn<(input: unknown) => Promise<object>>(),

  workerRecordCheck:
    vi.fn<(input: z.output<typeof recordArgs>) => Promise<object>>(),
  workerIssueStart: vi.fn<() => Promise<string>>(),
};

const transport = vi.fn<typeof fetch>();

const admin = {
  userId: USER_A,
  email: "admin@hope-missions.org",
  tenantId: TENANT_A,
  role: "staff",
  staffRole: "development",
  isTenantAdmin: true,
  assignmentId: ADMIN_ROW,
  revision: "1",
  profileId: USER_A,
} as const;

function futureIso(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString();
}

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

type Rpc = (
  name: string,
  args: unknown,
) => Promise<{ data: unknown; error: unknown }>;

function serve(rpc: Rpc) {
  const dispatch = callerFetch(
    admin,
    async (url, call) => {
      if (url.pathname === "/rest/v1/rpc/check_staff_session") {
        z.strictObject({
          p_tenant_id: z.literal(TENANT_A),
          p_touch: z.literal(false),
        }).parse(await call.json());

        return Response.json({
          state: "active",
          user_id: USER_A,
          session_id: "session",
          proof: "password",
        });
      }

      if (
        url.pathname === "/rest/v1/rpc/read_tenant_domain_onboarding" ||
        url.pathname === "/rest/v1/rpc/activate_domain" ||
        url.pathname === "/rest/v1/rpc/touch_domain_verification_check"
      ) {
        const { data, error } = await rpc(
          url.pathname.slice("/rest/v1/rpc/".length),
          await call.json(),
        );

        return Response.json(error ?? data, {
          status: error === null ? 200 : 400,
        });
      }

      throw new Error(`Unexpected tenant RPC ${url}`);
    },
    "fixture-token",
  );

  transport.mockImplementation(async (input, init) => {
    const call = new Request(input, init);
    const url = new URL(call.url);
    const { pathname } = url;

    const read =
      pathname === "/auth/v1/user" || pathname === "/rest/v1/profiles";

    if (
      url.origin !== "http://127.0.0.1:54321" ||
      call.method !== (read ? "GET" : "POST") ||
      (pathname !== "/rest/v1/profiles" && url.search)
    ) {
      throw new Error(`Unexpected domain request ${call.method} ${url}`);
    }

    const auth = call.headers.get("authorization");

    if (auth === "Bearer fixture-token") {
      return await dispatch(call);
    }

    if (auth === "Bearer operator-fixture") {
      if (pathname === "/auth/v1/user") {
        return Response.json({ id: OP_USER });
      }

      if (
        pathname === "/rest/v1/rpc/platform_operator_session" ||
        pathname === "/rest/v1/rpc/read_operator_domain_onboarding" ||
        pathname === "/rest/v1/rpc/touch_operator_domain_verification_check"
      ) {
        const { data, error } = await rpc(
          pathname.slice("/rest/v1/rpc/".length),
          await call.json(),
        );

        return Response.json(error ?? data, {
          status: error === null ? 200 : 400,
        });
      }
    }

    if (auth === "Bearer fixture-domain-worker") {
      if (pathname === "/rest/v1/rpc/issue_domain_check_start") {
        return Response.json(await h.workerIssueStart());
      }

      if (pathname === "/rest/v1/rpc/record_domain_check") {
        return Response.json(
          await h.workerRecordCheck(recordArgs.parse(await call.json())),
        );
      }

      if (pathname === "/rest/v1/rpc/claim_verified_domain") {
        return Response.json(await h.workerClaim(await call.json()));
      }
    }

    throw new Error(`Unexpected domain request ${url}`);
  });
  vi.stubGlobal("fetch", transport);
}

function adminRpc(attempt = pendingAttempt) {
  return vi.fn(async (fn: string) => {
    if (fn === "read_tenant_domain_onboarding") {
      return {
        data: {
          onboarding_enabled: true,
          home_primary_domain: "hope-missions.org",
          domains: [claimedDomain],
          attempts: [attempt],
        },
        error: null,
      };
    }

    if (fn === "touch_domain_verification_check") {
      return { data: { id: attempt.id }, error: null };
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

function operatorRpc() {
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
      "x-asym-role-class": "staff",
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
let resolveTxt: Mock<DomainOnboardingPorts["dns"]["resolveTxt"]>;
let resolveAddress: Mock<DomainOnboardingPorts["dns"]["resolveAddress"]>;

beforeEach(() => {
  const probeKey = randomBytes(32).toString("hex").slice(0, 32);
  vi.stubEnv("FRONT_STAMP_KEY", probeKey);
  vi.stubEnv("FRONT_STAMP_KEY_ADMIN", probeKey);
  vi.stubEnv("OPERATIONS_NAMES", OPS_HOST);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-domain-worker");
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

  resolveTxt = vi.fn<DomainOnboardingPorts["dns"]["resolveTxt"]>(
    async () => [],
  );
  resolveAddress = vi.fn<DomainOnboardingPorts["dns"]["resolveAddress"]>(
    async () => ({
      a: ["76.76.21.21"],
      aaaa: [],
      cname: [],
    }),
  );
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
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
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
        serve(rpc);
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
      serve(makeRpc());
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
      serve(rpc);
      resolveTxt.mockResolvedValue(["x", ANOTHER_ATTEMPTS_TOKEN, OWN_TOKEN]);

      const response = await check();

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        ok: true,
        phase: "claimed",
      });
      expect(h.workerClaim).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ p_attempt_id: ATTEMPT_A }),
      );
    });
  },
);

test("Check again verifies the selected new challenge even when the same host already has a ready binding", async () => {
  const attempt = {
    ...pendingAttempt,
    id: "00000000-0000-4000-8000-00000000d0d2",
    host: claimedDomain.host,
    challenge_record_name: claimedDomain.claim_challenge_record_name,
    challenge_token: ANOTHER_ATTEMPTS_TOKEN,
  };

  const rpc = adminRpc(attempt);
  serve(rpc);
  const { checkPOST } = createAdminDomainRouteHandlers({ ports });

  const check = () =>
    checkPOST(
      adminPost("/api/admin/domains/check", {
        attemptId: attempt.id,
        host: attempt.host,
      }),
    );

  resolveTxt.mockResolvedValue([OWN_TOKEN]);
  await expect((await check()).json()).resolves.toMatchObject({
    ok: false,
    code: "CONTROL_PROOF_MISSING",
  });
  expect(h.workerClaim).not.toHaveBeenCalled();

  resolveTxt.mockResolvedValue([ANOTHER_ATTEMPTS_TOKEN]);
  await expect((await check()).json()).resolves.toMatchObject({
    ok: true,
    phase: "claimed",
  });
  expect(rpc).toHaveBeenCalledWith("touch_domain_verification_check", {
    p_tenant_id: TENANT_A,
    p_attempt_id: attempt.id,
  });
  expect(h.workerClaim).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ p_attempt_id: attempt.id }),
  );
  expect(h.workerRecordCheck).not.toHaveBeenCalled();

  const proofs = await checkPOST(
    adminPost("/api/admin/domains/check", {
      host: claimedDomain.host,
      generation: claimedDomain.generation,
    }),
  );

  await expect(proofs.json()).resolves.toMatchObject({
    ok: true,
    phase: "ready",
  });
  expect(h.workerRecordCheck).toHaveBeenCalledOnce();
  expect(h.workerClaim).toHaveBeenCalledOnce();
});

describe("AL-2671 A-G2: activation re-checks the claim's own TXT token", () => {
  const activate = () =>
    createAdminDomainRouteHandlers({ ports }).activatePOST(
      adminPost("/api/admin/domains/activate", { host: "hope-missions.org" }),
    );

  it.each(NOT_OUR_PROOF)(
    "refuses CONTROL_PROOF_MISSING, records the failed control proof and activates nothing when DNS holds %s",
    async (_label, answer) => {
      const rpc = adminRpc();
      serve(rpc);
      resolveTxt.mockResolvedValue([...answer]);

      const response = await activate();

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        code: "CONTROL_PROOF_MISSING",
        missingProof: "control",
      });
      expect(resolveTxt).toHaveBeenCalledWith("_asym-verify.hope-missions.org");
      expect(h.workerRecordCheck).toHaveBeenCalledOnce();
      const firstCall = h.workerRecordCheck.mock.calls[0];
      assert.isDefined(firstCall);
      expect(firstCall[0]).toMatchObject({
        p_observations: [
          {
            proof_step: "control",
            passed: false,
            evidence: {
              code: "CONTROL_PROOF_MISSING",
              matched: false,
              claimAttemptId: ATTEMPT_A,
            },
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
    serve(rpc);
    resolveTxt.mockResolvedValue(["x", OWN_TOKEN]);

    const response = await activate();

    expect(response.status).toBe(200);
    expect(
      h.workerRecordCheck.mock.calls[0]?.[0].p_observations[0],
    ).toMatchObject({
      proof_step: "control",
      passed: true,
      evidence: { claimAttemptId: ATTEMPT_A },
    });
    expect(rpc).toHaveBeenCalledWith("activate_domain", {
      p_tenant_id: TENANT_A,
      p_host: "hope-missions.org",
    });
  });
});
