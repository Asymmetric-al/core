import { createHash, randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Mock } from "vitest";
import { z } from "zod";
import { createAdminDomainRouteHandlers } from "../../../../../packages/api/src/domains/admin-routes";
import { EXPECTED_PROJECT_IDS } from "../../../../../packages/api/src/domains/host-validator";
import {
  DOMAIN_PROBE_PATH,
  verifyDomainProbe,
} from "../../../../../packages/auth/domain-probe";
import type { recordDomainCheck } from "../../../../../packages/api/src/identity/domains";
import type { AuthContext } from "../../../../../packages/auth/context";
import type { DomainOnboardingPorts } from "../../../../../packages/api/src/domains/ports";

const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const ADMIN_ROW = "00000000-0000-4000-8000-00000000a0a1";
const STAFF_ROW = "00000000-0000-4000-8000-00000000a0a2";
const USER_A = "00000000-0000-4000-9000-000000000001";
const SITE_A = "00000000-0000-4000-8000-00000000c0c1";
const ATTEMPT_A = "00000000-0000-4000-8000-00000000d0d1";
const ATTEMPT_B = "00000000-0000-4000-8000-00000000d0d2";

function futureIso(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString();
}

const h = vi.hoisted(() => ({
  session: vi.fn(),
  workerClaim: vi.fn(),
  workerRecordCheck: vi.fn<typeof recordDomainCheck>(),
  workerIssueStart: vi.fn(),
}));

const ISSUED_START = "2026-12-02T00:00:00.654321+00:00";

vi.mock("../../../../../packages/api/src/identity/domains", () => ({
  claimVerifiedDomain: h.workerClaim,
  recordDomainCheck: h.workerRecordCheck,
  issueDomainCheckStart: h.workerIssueStart,
}));

function makeAuth(isTenantAdmin = true): AuthContext {
  return {
    userId: USER_A,
    email: "admin@hope-missions.org",
    tenantId: TENANT_A,
    role: isTenantAdmin ? "admin" : "staff",
    memberships: [
      {
        tenantId: TENANT_A,
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin,
      },
    ],
    assignment: {
      assignmentId: isTenantAdmin ? ADMIN_ROW : STAFF_ROW,
      userId: USER_A,
      tenantId: TENANT_A,
      revision: "1",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin,
    },
    assignmentDenial: null,
    profileId: USER_A,
    isAuthenticated: true,
  };
}

let actor: AuthContext;

const transportErrors: unknown[] = [];

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const token = request.headers.get("authorization");

        const auth = actor;
        const assignment = auth?.assignment;

        if (
          !assignment ||
          url.origin !== "http://127.0.0.1:54321" ||
          token !== "Bearer fixture-token"
        ) {
          throw new Error("Unexpected caller or missing assignment");
        }

        if (request.method === "GET" && url.pathname === "/auth/v1/user") {
          return Response.json({ id: auth.userId, email: auth.email });
        }

        if (
          request.method === "GET" &&
          url.pathname === "/rest/v1/profiles" &&
          url.searchParams.get("user_id") === `eq.${auth.userId}` &&
          url.searchParams.get("select") === "id"
        ) {
          return Response.json({ id: auth.profileId });
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/current_user_assignments"
        ) {
          return Response.json([
            {
              id: assignment.assignmentId,
              user_id: assignment.userId,
              tenant_id: assignment.tenantId,
              role: assignment.membershipRole,
              staff_role: assignment.staffRole,
              is_tenant_admin: assignment.isTenantAdmin,
              updated_at: assignment.revision,
            },
          ]);
        }

        if (
          request.method === "POST" &&
          url.pathname.startsWith("/rest/v1/rpc/") &&
          request.headers.get("x-asym-tenant") === TENANT_A &&
          request.headers.get("x-asym-assignment") === assignment.assignmentId
        ) {
          const name = url.pathname.slice("/rest/v1/rpc/".length);

          const args = z
            .record(z.string(), z.json())
            .parse(await request.json());

          if (name === "check_staff_session" && args.p_tenant_id === TENANT_A) {
            return Response.json({
              state: "active",
              user_id: USER_A,
              session_id: "session",
              proof: "password",
            });
          }

          if (
            [
              "read_tenant_domain_onboarding",
              "start_domain_verification",
              "touch_domain_verification_check",
              "activate_domain",
              "cancel_domain_verification",
            ].includes(name)
          ) {
            const result = z
              .object({ data: z.json(), error: z.json() })
              .parse(await h.session(name, args));

            return result.error === null
              ? Response.json(result.data)
              : Response.json(result.error, { status: 400 });
          }
        }

        throw new Error(
          `Unexpected domain identity request: ${request.method} ${url.pathname}`,
        );
      } catch (error) {
        transportErrors.push(error);
        throw error;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (transportErrors.length > 0) {
    throw new AggregateError(
      transportErrors.splice(0),
      "Unexpected domain identity transport",
    );
  }
});

function post(path: string, body: unknown) {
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

function get(path: string) {
  return new NextRequest(`https://hope-missions.org/admin${path}`, {
    method: "GET",
    headers: {
      authorization: "Bearer fixture-token",
      "x-asym-role-class": "staff",
    },
  });
}

describe("N5 PR 1 admin domain onboarding routes", () => {
  type SignedProbe =
    DomainOnboardingPorts["probeTransport"]["fetchSignedProbe"];

  type ProbeFixture = (
    input: Parameters<SignedProbe>[0],
  ) => Promise<
    | Awaited<ReturnType<SignedProbe>>
    | { ok: false; code: "TLS_ERROR"; message: "Certificate mismatch" }
  >;

  let probeKey = "";
  let ports: DomainOnboardingPorts;
  let dnsResolveTxt: Mock<DomainOnboardingPorts["dns"]["resolveTxt"]>;

  let dnsResolveAddress: ReturnType<
    typeof vi.fn<DomainOnboardingPorts["dns"]["resolveAddress"]>
  >;

  let readAttachment: Mock<
    DomainOnboardingPorts["projectReadback"]["readAttachment"]
  >;

  let fetchSignedProbe: ReturnType<typeof vi.fn<ProbeFixture>>;

  let probeRefusal: Mock<
    DomainOnboardingPorts["probeTransport"]["probeRefusal"]
  >;

  let isTenantMailReady: Mock<
    DomainOnboardingPorts["authMail"]["isTenantMailReady"]
  >;

  beforeEach(() => {
    probeKey = randomBytes(32).toString("hex").slice(0, 32);
    vi.stubEnv("FRONT_STAMP_KEY", probeKey);
    vi.stubEnv("OPERATIONS_NAMES", "ops.asymmetric.al");
    actor = makeAuth(true);
    h.workerClaim.mockReset();
    h.workerRecordCheck.mockReset();
    h.workerIssueStart.mockReset();
    h.workerIssueStart.mockResolvedValue(ISSUED_START);

    dnsResolveTxt = vi.fn<DomainOnboardingPorts["dns"]["resolveTxt"]>(
      async () => [],
    );
    dnsResolveAddress = vi.fn<DomainOnboardingPorts["dns"]["resolveAddress"]>(
      async () => ({ a: [], aaaa: [], cname: [] }),
    );
    readAttachment = vi.fn<
      DomainOnboardingPorts["projectReadback"]["readAttachment"]
    >(async () => ({ kind: "not_attached" }));
    fetchSignedProbe = vi.fn<ProbeFixture>(
      async ({
        url,
        host,
        probeHeader,
      }: {
        url: string;
        host: string;
        probeHeader: string;
      }) => {
        assert.isTrue(url.endsWith(DOMAIN_PROBE_PATH));
        const target = "front";

        const verified = await verifyDomainProbe({
          host,
          target,
          header: probeHeader,
          keys: { key: probeKey },
        });

        if (!verified.ok) {
          return {
            ok: true as const,
            status: 404,
            digest: null,
            tlsHostMatched: true,
            tlsValid: true,
          };
        }

        return {
          ok: true as const,
          status: 200,
          digest: verified.digest,
          tlsHostMatched: true,
          tlsValid: true,
        };
      },
    );
    probeRefusal = vi.fn<
      DomainOnboardingPorts["probeTransport"]["probeRefusal"]
    >(async () => ({
      kind: "answered",
      status: 404,
      cacheControl: "no-store",
      setCookieCount: 0,
      location: null,
    }));
    isTenantMailReady = vi.fn<
      DomainOnboardingPorts["authMail"]["isTenantMailReady"]
    >(async () => true);

    ports = {
      dns: {
        resolveTxt: dnsResolveTxt,
        resolveAddress: dnsResolveAddress,
      },
      projectReadback: {
        readAttachment,
      },
      probeTransport: {
        fetchSignedProbe,
        probeRefusal,
      },
      authMail: {
        isTenantMailReady,
      },
    };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("hides A/CNAME pointing before attachment and reveals pointing only after attachment, and links no name before activation because staff review is no longer served on an organization's name", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        onboarding_enabled: true,
        home_primary_domain: null,
        domains: [
          {
            host: "claimed.hope-missions.org",
            generation: 10,
            site_id: SITE_A,
            surfaces: ["website"],
            expected_project: "donor",
            state: "claimed",
            is_home: false,
            control_proved_at: "2026-12-01T00:00:00Z",
            attached_at: null,
            routing_proved_at: null,
            https_proved_at: null,
            sign_in_ready_at: null,
            activation_proved_at: null,
            claim_attempt_id: ATTEMPT_A,
          },
          {
            host: "ready.hope-missions.org",
            generation: 11,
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
          },
        ],
        attempts: [],
      },
      error: null,
    }));

    h.session.mockImplementation(rpc);

    const handlers = createAdminDomainRouteHandlers({ ports });
    const response = await handlers.listGET(get("/api/admin/domains"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const body = z
      .object({
        domains: z.array(
          z.object({
            host: z.string(),
            pointing: z.object({
              visible: z.boolean(),
              records: z.array(z.unknown()),
            }),
            reviewUrl: z.string().nullable(),
          }),
        ),
      })
      .parse(await response.json());

    const claimed = body.domains.find(
      (d) => d.host === "claimed.hope-missions.org",
    );

    assert.isDefined(claimed);

    const ready = body.domains.find(
      (d) => d.host === "ready.hope-missions.org",
    );

    assert.isDefined(ready);

    expect(claimed.pointing.visible).toBe(false);
    expect(claimed.pointing.records).toEqual([]);
    expect(claimed.reviewUrl).toBeNull();
    expect(ready.pointing.visible).toBe(true);
    expect(ready.pointing.records.length).toBeGreaterThan(0);
    expect(ready.reviewUrl).toBeNull();
  });

  it("Org A naming Org B's host or generation on Check starts zero external checks and writes nothing", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        onboarding_enabled: true,
        home_primary_domain: null,
        domains: [],
        attempts: [],
      },
      error: null,
    }));

    h.session.mockImplementation(rpc);

    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      post("/api/admin/domains/check", {
        host: "org-b.hope-missions.org",
        generation: 999,
        attemptId: ATTEMPT_B,
      }),
    );

    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(dnsResolveTxt).not.toHaveBeenCalled();
    expect(dnsResolveAddress).not.toHaveBeenCalled();
    expect(readAttachment).not.toHaveBeenCalled();
    expect(fetchSignedProbe).not.toHaveBeenCalled();
    expect(h.workerClaim).not.toHaveBeenCalled();
    expect(h.workerRecordCheck).not.toHaveBeenCalled();
  });

  it("refuses reserved hosts before any RPC on Add, and rejects non-sites.manage callers with 403", async () => {
    const rpc = vi.fn();
    h.session.mockImplementation(rpc);
    const handlers = createAdminDomainRouteHandlers({ ports });

    const reservedRes = await handlers.addPOST(
      post("/api/admin/domains", {
        host: "evil.asymmetric.al",
        siteId: SITE_A,
        surfaces: ["website"],
      }),
    );

    expect(reservedRes.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();

    actor = makeAuth(false);

    const forbiddenRes = await handlers.addPOST(
      post("/api/admin/domains", {
        host: "good.hope-missions.org",
        siteId: SITE_A,
        surfaces: ["website"],
      }),
    );

    expect(forbiddenRes.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("writes nothing and names the missing proof on partial or failed check, and labels hosting-provider 2nd TXT correctly", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        onboarding_enabled: true,
        home_primary_domain: null,
        domains: [
          {
            host: "apex.hope-missions.org",
            generation: 20,
            site_id: SITE_A,
            surfaces: ["website"],
            expected_project: "donor",
            state: "claimed",
            is_home: false,
            control_proved_at: "2026-12-01T00:00:00Z",
            attached_at: "2026-12-01T00:01:00Z",
            routing_proved_at: null,
            https_proved_at: null,
            sign_in_ready_at: null,
            activation_proved_at: null,
            claim_attempt_id: ATTEMPT_A,
          },
        ],
        attempts: [],
      },
      error: null,
    }));

    h.session.mockImplementation(rpc);
    dnsResolveAddress.mockResolvedValue({
      a: ["76.76.21.21"],
      aaaa: [],
      cname: [],
    });
    readAttachment.mockResolvedValue({
      kind: "attached",
      projectId: EXPECTED_PROJECT_IDS.donor,
      verificationTxt: {
        name: "_vercel.apex.hope-missions.org",
        value: "vc-domain-verify=example",
      },
    });

    const handlers = createAdminDomainRouteHandlers({ ports });

    const secondTxtRes = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: "apex.hope-missions.org" }),
    );

    expect(secondTxtRes.status).toBe(200);

    const secondTxtBody: unknown = await secondTxtRes.json();
    expect(secondTxtBody).toHaveProperty("ok", false);
    expect(secondTxtBody).toHaveProperty("missingProof", "routing");
    expect(secondTxtBody).toHaveProperty(
      "hostingProviderVerification.label",
      "Verify with the hosting provider",
    );
    expect(h.workerRecordCheck).not.toHaveBeenCalled();

    readAttachment.mockResolvedValue({
      kind: "attached",
      projectId: EXPECTED_PROJECT_IDS.donor,
      verificationTxt: null,
    });
    h.workerRecordCheck.mockResolvedValue({
      recorded: true,
      tenant_id: TENANT_A,
      domain: { host: "apex.hope-missions.org", state: "claimed" },
    });
    fetchSignedProbe.mockImplementation(async ({ url }: { url: string }) => {
      if (url.endsWith(DOMAIN_PROBE_PATH)) {
        return { ok: false, reason: "TLS certificate mismatch" };
      }

      return { ok: false, reason: "unreachable" };
    });

    const partialRes = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: "apex.hope-missions.org" }),
    );

    expect(partialRes.status).toBe(200);

    const partialBody: unknown = await partialRes.json();
    expect(partialBody).toHaveProperty("ok", false);
    expect(partialBody).toHaveProperty("missingProof", "https");
    expect(h.workerRecordCheck).toHaveBeenCalledOnce();
    expect(h.workerRecordCheck).toHaveBeenLastCalledWith(
      expect.objectContaining({
        observations: [
          expect.objectContaining({ proofStep: "routing", passed: true }),
          expect.objectContaining({ proofStep: "https", passed: false }),
        ],
      }),
    );
  });

  it("checks apex and www separately and records proofs 3-5 in order only when all pass", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        onboarding_enabled: true,
        home_primary_domain: null,
        domains: [
          {
            host: "hope-missions.org",
            generation: 30,
            site_id: SITE_A,
            surfaces: ["website"],
            expected_project: "donor",
            state: "claimed",
            is_home: false,
            control_proved_at: "2026-12-01T00:00:00Z",
            attached_at: "2026-12-01T00:01:00Z",
            routing_proved_at: null,
            https_proved_at: null,
            sign_in_ready_at: null,
            activation_proved_at: null,
            claim_attempt_id: ATTEMPT_A,
          },
          {
            host: "www.hope-missions.org",
            generation: 31,
            site_id: SITE_A,
            surfaces: ["website"],
            expected_project: "donor",
            state: "claimed",
            is_home: false,
            control_proved_at: "2026-12-01T00:00:00Z",
            attached_at: "2026-12-01T00:01:00Z",
            routing_proved_at: null,
            https_proved_at: null,
            sign_in_ready_at: null,
            activation_proved_at: null,
            claim_attempt_id: ATTEMPT_B,
          },
        ],
        attempts: [],
      },
      error: null,
    }));

    h.session.mockImplementation(rpc);
    dnsResolveAddress.mockImplementation(async (host: string) =>
      host === "hope-missions.org"
        ? { a: ["76.76.21.21"], aaaa: [], cname: [] }
        : { a: [], aaaa: [], cname: [] },
    );
    readAttachment.mockResolvedValue({
      kind: "attached",
      projectId: EXPECTED_PROJECT_IDS.donor,
      verificationTxt: null,
    });
    h.workerRecordCheck.mockResolvedValue({
      recorded: true,
      tenant_id: TENANT_A,
      domain: { host: "hope-missions.org", state: "ready" },
    });

    const handlers = createAdminDomainRouteHandlers({ ports });

    const wwwRes = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: "www.hope-missions.org" }),
    );

    await expect(wwwRes.json()).resolves.toHaveProperty("ok", false);
    expect(h.workerRecordCheck).toHaveBeenCalledOnce();
    expect(h.workerRecordCheck).toHaveBeenLastCalledWith(
      expect.objectContaining({
        generation: 31,
        observations: [
          expect.objectContaining({ proofStep: "routing", passed: false }),
        ],
      }),
    );

    h.workerRecordCheck.mockClear();

    const apexRes = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: "hope-missions.org" }),
    );

    await expect(apexRes.json()).resolves.toHaveProperty("ok", true);
    expect(h.workerRecordCheck).toHaveBeenCalledOnce();
    const firstCall = h.workerRecordCheck.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0]).toMatchObject({
      generation: 30,
      observations: [
        expect.objectContaining({ proofStep: "routing", passed: true }),
        expect.objectContaining({ proofStep: "https", passed: true }),
        expect.objectContaining({ proofStep: "refusals", passed: true }),
      ],
    });
  });

  it("refuses activation when tenant mail sender is not ready (no Asym fallback), and activates once checks and mail pass", async () => {
    const controlToken = `asym-verify=${"f".repeat(64)}`;

    const controlSha = createHash("sha256")
      .update(controlToken, "utf-8")
      .digest("hex");

    const rpc = vi.fn(async (fn: string) => {
      if (fn === "read_tenant_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: true,
            home_primary_domain: "hope-missions.org",
            domains: [
              {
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
                claim_challenge_sha256: controlSha,
              },
            ],
            attempts: [],
          },
          error: null,
        };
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

    h.session.mockImplementation(rpc);
    dnsResolveTxt.mockResolvedValue([controlToken]);
    dnsResolveAddress.mockResolvedValue({
      a: ["76.76.21.21"],
      aaaa: [],
      cname: [],
    });
    readAttachment.mockResolvedValue({
      kind: "attached",
      projectId: EXPECTED_PROJECT_IDS.donor,
      verificationTxt: null,
    });
    h.workerRecordCheck.mockResolvedValue({
      recorded: true,
      tenant_id: TENANT_A,
      domain: { host: "hope-missions.org", state: "ready" },
    });

    const handlers = createAdminDomainRouteHandlers({ ports });
    isTenantMailReady.mockResolvedValue(false);

    const noMail = await handlers.activatePOST(
      post("/api/admin/domains/activate", { host: "hope-missions.org" }),
    );

    expect(noMail.status).toBe(409);
    await expect(noMail.json()).resolves.toHaveProperty(
      "code",
      "MAIL_SENDER_NOT_READY",
    );
    expect(rpc).not.toHaveBeenCalledWith("activate_domain", expect.anything());
    expect(h.workerRecordCheck).not.toHaveBeenCalled();

    isTenantMailReady.mockResolvedValue(true);

    const okRes = await handlers.activatePOST(
      post("/api/admin/domains/activate", { host: "hope-missions.org" }),
    );

    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("no-store");
    await expect(okRes.json()).resolves.toHaveProperty(
      "domain.state",
      "active",
    );
    expect(rpc).toHaveBeenCalledWith(
      "activate_domain",
      expect.objectContaining({
        p_tenant_id: TENANT_A,
        p_host: "hope-missions.org",
      }),
    );
  });

  it("R2: refuses check and activate with 403 ONBOARDING_CLOSED no-store before any probe or DNS lookup when onboarding is closed", async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === "read_tenant_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: false,
            home_primary_domain: null,
            domains: [
              {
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
              },
            ],
            attempts: [
              {
                id: ATTEMPT_A,
                environment: "production",
                host: "pending.hope-missions.org",
                site_id: SITE_A,
                surfaces: ["website"],
                expected_project: "donor",
                challenge_record_name: "_asym-verify.pending.hope-missions.org",
                challenge_token: `asym-verify=${"a".repeat(64)}`,
                attempt_status: "pending",
                last_checked_at: null,
                expires_at: futureIso(7),
                created_at: "2026-12-01T00:00:00Z",
              },
            ],
          },
          error: null,
        };
      }

      return { data: null, error: { code: "42501" } };
    });

    h.session.mockImplementation(rpc);

    const handlers = createAdminDomainRouteHandlers({ ports });
    const listRes = await handlers.listGET(get("/api/admin/domains"));
    expect(listRes.status).toBe(200);
    await expect(listRes.json()).resolves.toHaveProperty(
      "onboarding_enabled",
      false,
    );

    const checkRes = await handlers.checkPOST(
      post("/api/admin/domains/check", { attemptId: ATTEMPT_A }),
    );

    expect(checkRes.status).toBe(403);
    expect(checkRes.headers.get("cache-control")).toBe("no-store");
    await expect(checkRes.json()).resolves.toHaveProperty(
      "code",
      "ONBOARDING_CLOSED",
    );
    expect(dnsResolveTxt).not.toHaveBeenCalled();
    expect(fetchSignedProbe).not.toHaveBeenCalled();

    const activateRes = await handlers.activatePOST(
      post("/api/admin/domains/activate", { host: "hope-missions.org" }),
    );

    expect(activateRes.status).toBe(403);
    expect(activateRes.headers.get("cache-control")).toBe("no-store");
    await expect(activateRes.json()).resolves.toHaveProperty(
      "code",
      "ONBOARDING_CLOSED",
    );
    expect(isTenantMailReady).not.toHaveBeenCalled();
    expect(fetchSignedProbe).not.toHaveBeenCalled();
  });

  it("R3: activatePOST calls activate_domain with only tenant and host (no caller observation time or evidence)", async () => {
    const controlToken = `asym-verify=${"e".repeat(64)}`;

    const controlSha = createHash("sha256")
      .update(controlToken, "utf-8")
      .digest("hex");

    const rpc = vi.fn(
      async (fn: string, _args: { p_tenant_id: string; p_host?: string }) => {
        if (fn === "read_tenant_domain_onboarding") {
          return {
            data: {
              onboarding_enabled: true,
              home_primary_domain: "hope-missions.org",
              domains: [
                {
                  host: "hope-missions.org",
                  generation: 40,
                  site_id: SITE_A,
                  surfaces: ["website"],
                  expected_project: "donor",
                  state: "ready",
                  is_home: true,
                  control_proved_at: "2026-12-01T00:00:00Z",
                  attached_at: "2026-12-01T00:01:00Z",
                  attached_by: USER_A,
                  routing_proved_at: "2026-12-01T00:02:00Z",
                  https_proved_at: "2026-12-01T00:03:00Z",
                  sign_in_ready_at: "2026-12-01T00:04:00Z",
                  activation_proved_at: null,
                  claim_attempt_id: ATTEMPT_A,
                  claim_challenge_record_name: "_asym-verify.hope-missions.org",
                  claim_challenge_sha256: controlSha,
                },
              ],
              attempts: [],
            },
            error: null,
          };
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
      },
    );

    h.session.mockImplementation(rpc);
    dnsResolveTxt.mockResolvedValue([controlToken]);
    dnsResolveAddress.mockResolvedValue({
      a: ["76.76.21.21"],
      aaaa: [],
      cname: [],
    });
    readAttachment.mockResolvedValue({
      kind: "manual_operator_record",
    });
    h.workerRecordCheck.mockResolvedValue({
      recorded: true,
      tenant_id: TENANT_A,
      domain: { host: "hope-missions.org", state: "ready" },
    });
    isTenantMailReady.mockResolvedValue(true);

    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.activatePOST(
      post("/api/admin/domains/activate", { host: "hope-missions.org" }),
    );

    expect(res.status).toBe(200);

    const activateCall = rpc.mock.calls.find(
      (call) => call[0] === "activate_domain",
    );

    expect(activateCall?.[1]).toEqual({
      p_tenant_id: TENANT_A,
      p_host: "hope-missions.org",
    });
  });

  it("R4: checkPOST re-validates attempt host against OPERATIONS_NAMES and reserved suffixes before any DNS lookup or claim", async () => {
    const opsHost = "ops-late-entry.hope-missions.org";
    vi.stubEnv("OPERATIONS_NAMES", `ops.asymmetric.al,${opsHost}`);

    const rpc = vi.fn(async (fn: string) => {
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
                host: opsHost,
                site_id: SITE_A,
                surfaces: ["website"],
                expected_project: "donor",
                challenge_record_name: `_asym-verify.${opsHost}`,
                challenge_token: `asym-verify=${"a".repeat(64)}`,
                attempt_status: "pending",
                last_checked_at: null,
                expires_at: futureIso(7),
                created_at: "2026-12-01T00:00:00Z",
              },
            ],
          },
          error: null,
        };
      }

      return { data: null, error: null };
    });

    h.session.mockImplementation(rpc);

    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      post("/api/admin/domains/check", { attemptId: ATTEMPT_A }),
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toHaveProperty("code", "RESERVED_HOST");
    expect(dnsResolveTxt).not.toHaveBeenCalled();
    expect(h.workerClaim).not.toHaveBeenCalled();
  });

  it("R6: records the claim at the database clock (observedAt: null) and the proofs at the time the check began, so a newer observed failure outranks an older success, and bases proof 3 on the operator's attachment without a fabricated projectId", async () => {
    const token = `asym-verify=${"c".repeat(64)}`;
    const opUserId = "00000000-0000-4000-9000-0000000000f9";

    const rpc = vi.fn(async (fn: string) => {
      if (fn === "read_tenant_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: true,
            home_primary_domain: null,
            domains: [
              {
                host: "attached.hope-missions.org",
                generation: 45,
                site_id: SITE_A,
                surfaces: ["website"],
                expected_project: "donor",
                state: "claimed",
                is_home: false,
                control_proved_at: "2026-12-01T00:00:00Z",
                attached_at: "2026-12-01T00:01:00Z",
                attached_by: opUserId,
                routing_proved_at: null,
                https_proved_at: null,
                sign_in_ready_at: null,
                activation_proved_at: null,
                claim_attempt_id: ATTEMPT_A,
              },
            ],
            attempts: [
              {
                id: ATTEMPT_A,
                environment: "production",
                host: "pending.hope-missions.org",
                site_id: SITE_A,
                surfaces: ["website"],
                expected_project: "donor",
                challenge_record_name: "_asym-verify.pending.hope-missions.org",
                challenge_token: token,
                attempt_status: "pending",
                last_checked_at: null,
                expires_at: futureIso(7),
                created_at: "2026-12-01T00:00:00Z",
              },
            ],
          },
          error: null,
        };
      }

      if (fn === "touch_domain_verification_check") {
        return { data: { id: ATTEMPT_A }, error: null };
      }

      return { data: null, error: null };
    });

    h.session.mockImplementation(rpc);
    dnsResolveTxt.mockResolvedValue([token]);
    dnsResolveAddress.mockResolvedValue({
      a: ["76.76.21.21"],
      aaaa: [],
      cname: [],
    });
    readAttachment.mockResolvedValue({
      kind: "manual_operator_record",
    });
    h.workerClaim.mockResolvedValue({
      claimed: true,
      tenant_id: TENANT_A,
      domain: { host: "pending.hope-missions.org", state: "claimed" },
    });
    h.workerRecordCheck.mockResolvedValue({
      recorded: true,
      tenant_id: TENANT_A,
      domain: { host: "attached.hope-missions.org", state: "ready" },
    });

    const handlers = createAdminDomainRouteHandlers({ ports });

    const claimRes = await handlers.checkPOST(
      post("/api/admin/domains/check", { attemptId: ATTEMPT_A }),
    );

    expect(claimRes.status).toBe(200);
    expect(h.workerClaim).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptId: ATTEMPT_A,
        observedAt: null,
      }),
    );

    const proofRes = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: "attached.hope-missions.org" }),
    );

    expect(proofRes.status).toBe(200);
    expect(h.workerRecordCheck).toHaveBeenCalledOnce();

    const firstCall1 = h.workerRecordCheck.mock.calls[0];
    assert.isDefined(firstCall1);

    const checkArg = firstCall1[0];

    expect(checkArg.observedAt).toBe(ISSUED_START);

    const routingObs = checkArg.observations.find(
      (obs) => obs.proofStep === "routing",
    );

    expect(routingObs?.passed).toBe(true);
    expect(routingObs?.evidence).toEqual({
      attachmentSource: "operator_recorded",
      attachedBy: opUserId,
      attachedAt: "2026-12-01T00:01:00Z",
      aCount: 1,
      aaaaCount: 0,
      cnameCount: 0,
    });
    expect("projectId" in (routingObs?.evidence ?? {})).toBe(false);
  });

  it("A1: addPOST calls start_domain_verification without supplying a challenge token or digest", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        resumed: false,
        attempt: {
          id: ATTEMPT_A,
          host: "a1.hope-missions.org",
          challenge_record_name: "_asym-verify.a1.hope-missions.org",
          challenge_token: `asym-verify=${"1".repeat(64)}`,
          attempt_status: "pending",
          expires_at: futureIso(7),
          created_at: "2026-12-01T00:00:00Z",
        },
      },
      error: null,
    }));

    h.session.mockImplementation(rpc);

    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.addPOST(
      post("/api/admin/domains", {
        host: "a1.hope-missions.org",
        siteId: SITE_A,
        surfaces: ["website"],
      }),
    );

    expect(res.status).toBe(201);
    expect(rpc).toHaveBeenCalledWith("start_domain_verification", {
      p_tenant_id: TENANT_A,
      p_host: "a1.hope-missions.org",
      p_site_id: SITE_A,
      p_surfaces: ["website"],
      p_environment: "production",
    });
  });

  it("A2: activatePOST re-verifies the control TXT record against claim_challenge_sha256 and refuses when missing", async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === "read_tenant_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: true,
            home_primary_domain: "transferred.hope-missions.org",
            domains: [
              {
                host: "transferred.hope-missions.org",
                generation: 41,
                site_id: SITE_A,
                surfaces: ["website"],
                expected_project: "donor",
                state: "ready",
                is_home: true,
                control_proved_at: "2026-12-01T00:00:00Z",
                attached_at: "2026-12-01T00:01:00Z",
                attached_by: USER_A,
                routing_proved_at: "2026-12-01T00:02:00Z",
                https_proved_at: "2026-12-01T00:03:00Z",
                sign_in_ready_at: "2026-12-01T00:04:00Z",
                activation_proved_at: null,
                claim_attempt_id: ATTEMPT_A,
                claim_challenge_record_name:
                  "_asym-verify.transferred.hope-missions.org",
                claim_challenge_sha256: "a".repeat(64),
              },
            ],
            attempts: [],
          },
          error: null,
        };
      }

      return { data: null, error: null };
    });

    h.session.mockImplementation(rpc);
    dnsResolveTxt.mockResolvedValue([]);
    h.workerRecordCheck.mockResolvedValue({
      recorded: true,
      tenant_id: TENANT_A,
      domain: { host: "transferred.hope-missions.org", state: "ready" },
    });
    dnsResolveAddress.mockResolvedValue({
      a: ["76.76.21.21"],
      aaaa: [],
      cname: [],
    });
    readAttachment.mockResolvedValue({
      kind: "manual_operator_record",
    });
    isTenantMailReady.mockResolvedValue(true);

    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.activatePOST(
      post("/api/admin/domains/activate", {
        host: "transferred.hope-missions.org",
      }),
    );

    expect(res.status).toBe(409);
    const body: unknown = await res.json();
    expect(body).toHaveProperty("code", "CONTROL_PROOF_MISSING");
    expect(body).toHaveProperty("missingProof", "control");
    expect(dnsResolveTxt).toHaveBeenCalledWith(
      "_asym-verify.transferred.hope-missions.org",
    );
    expect(rpc).not.toHaveBeenCalledWith("activate_domain", expect.anything());
  });

  it("A8: admin listGET omits an unparseable stored row and reports omission instead of failing 500", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        onboarding_enabled: true,
        home_primary_domain: null,
        domains: [
          {
            host: "good.hope-missions.org",
            generation: 10,
            site_id: SITE_A,
            surfaces: ["website"],
            expected_project: "donor",
            state: "claimed",
            is_home: false,
            control_proved_at: "2026-12-01T00:00:00Z",
            attached_at: null,
            routing_proved_at: null,
            https_proved_at: null,
            sign_in_ready_at: null,
            activation_proved_at: null,
            claim_attempt_id: ATTEMPT_A,
          },
          {
            host: "corrupt-domain.hope-missions.org",
            generation: "not-a-number",
            state: "unknown_state",
          },
        ],
        attempts: [
          {
            id: ATTEMPT_A,
            environment: "production",
            host: "valid-attempt.hope-missions.org",
            site_id: SITE_A,
            surfaces: ["website"],
            expected_project: "donor",
            challenge_record_name:
              "_asym-verify.valid-attempt.hope-missions.org",
            challenge_token: `asym-verify=${"a".repeat(64)}`,
            attempt_status: "pending",
            last_checked_at: null,
            expires_at: futureIso(7),
            created_at: "2026-12-01T00:00:00Z",
          },
          {
            id: ATTEMPT_B,
            environment: "development",
            host: "legacy-env.hope-missions.org",
            site_id: SITE_A,
            surfaces: ["website"],
            expected_project: "donor",
            challenge_record_name: "_asym-verify.legacy-env.hope-missions.org",
            challenge_token: `asym-verify=${"b".repeat(64)}`,
            attempt_status: "pending",
            last_checked_at: null,
            expires_at: futureIso(7),
            created_at: "2026-12-01T00:00:00Z",
          },
        ],
      },
      error: null,
    }));

    h.session.mockImplementation(rpc);

    const handlers = createAdminDomainRouteHandlers({ ports });
    const res = await handlers.listGET(get("/api/admin/domains"));
    expect(res.status).toBe(200);

    const body = z
      .object({
        domains: z.array(z.object({ host: z.string() })),
        attempts: z.array(z.object({ id: z.string() })),
        omitted_rows: z.looseObject({
          domains: z.number(),
          attempts: z.number(),
        }),
      })
      .parse(await res.json());

    expect(body.domains.map((d) => d.host)).toEqual(["good.hope-missions.org"]);
    expect(body.attempts.map((a) => a.id)).toEqual([ATTEMPT_A]);
    expect(body.omitted_rows).toEqual({ domains: 1, attempts: 1 });
  });

  it("A6: checkPOST records failed observations atomically, stamped with the time the check began, and records a full passing check in one recordDomainCheck call", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        onboarding_enabled: true,
        home_primary_domain: null,
        domains: [
          {
            host: "atomic.hope-missions.org",
            generation: 55,
            site_id: SITE_A,
            surfaces: ["website"],
            expected_project: "donor",
            state: "ready",
            is_home: false,
            control_proved_at: "2026-12-01T00:00:00Z",
            attached_at: "2026-12-01T00:01:00Z",
            attached_by: USER_A,
            routing_proved_at: "2026-12-01T00:02:00Z",
            https_proved_at: "2026-12-01T00:03:00Z",
            sign_in_ready_at: "2026-12-01T00:04:00Z",
            activation_proved_at: null,
            claim_attempt_id: ATTEMPT_A,
          },
        ],
        attempts: [],
      },
      error: null,
    }));

    h.session.mockImplementation(rpc);
    readAttachment.mockResolvedValue({
      kind: "manual_operator_record",
    });
    h.workerRecordCheck.mockResolvedValue({
      recorded: true,
      tenant_id: TENANT_A,
      domain: { host: "atomic.hope-missions.org", state: "claimed" },
    });

    const handlers = createAdminDomainRouteHandlers({ ports });

    dnsResolveAddress.mockResolvedValue({ a: [], aaaa: [], cname: [] });

    const failRoutingRes = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: "atomic.hope-missions.org" }),
    );

    expect(failRoutingRes.status).toBe(200);
    await expect(failRoutingRes.json()).resolves.toHaveProperty("ok", false);
    expect(h.workerRecordCheck).toHaveBeenCalledOnce();
    expect(h.workerRecordCheck).toHaveBeenLastCalledWith(
      expect.objectContaining({
        generation: 55,
        observedAt: ISSUED_START,
        observations: [
          expect.objectContaining({
            proofStep: "routing",
            passed: false,
          }),
        ],
      }),
    );

    h.workerRecordCheck.mockClear();
    dnsResolveAddress.mockResolvedValue({
      a: ["76.76.21.21"],
      aaaa: [],
      cname: [],
    });
    fetchSignedProbe.mockResolvedValue({
      ok: false,
      code: "TLS_ERROR",
      message: "Certificate mismatch",
    });

    const failHttpsRes = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: "atomic.hope-missions.org" }),
    );

    expect(failHttpsRes.status).toBe(200);
    await expect(failHttpsRes.json()).resolves.toHaveProperty("ok", false);
    expect(h.workerRecordCheck).toHaveBeenCalledOnce();
    expect(h.workerRecordCheck).toHaveBeenLastCalledWith(
      expect.objectContaining({
        generation: 55,
        observations: [
          expect.objectContaining({ proofStep: "routing", passed: true }),
          expect.objectContaining({ proofStep: "https", passed: false }),
        ],
      }),
    );

    h.workerRecordCheck.mockClear();
    fetchSignedProbe.mockImplementation(
      async ({
        url,
        host,
        probeHeader,
      }: {
        url: string;
        host: string;
        probeHeader: string;
      }) => {
        expect(url.endsWith(DOMAIN_PROBE_PATH)).toBe(true);
        const target = "front";

        const verified = await verifyDomainProbe({
          host,
          target,
          header: probeHeader,
          keys: { key: probeKey },
        });

        return {
          ok: true,
          status: 200,
          digest: verified.ok ? verified.digest : null,
          tlsValid: true,
          tlsHostMatched: true,
        };
      },
    );

    const okRes = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: "atomic.hope-missions.org" }),
    );

    expect(okRes.status).toBe(200);
    await expect(okRes.json()).resolves.toHaveProperty("ok", true);
    expect(h.workerRecordCheck).toHaveBeenCalledOnce();
    expect(h.workerRecordCheck).toHaveBeenLastCalledWith(
      expect.objectContaining({
        generation: 55,
        observations: [
          expect.objectContaining({ proofStep: "routing", passed: true }),
          expect.objectContaining({ proofStep: "https", passed: true }),
          expect.objectContaining({ proofStep: "refusals", passed: true }),
        ],
      }),
    );
  });

  it("B5: transient DNS lookup failure returns DNS_LOOKUP_FAILED without reporting record missing or recording a failed observation", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        onboarding_enabled: true,
        home_primary_domain: null,
        domains: [
          {
            host: "dnsfail.hope-missions.org",
            generation: 56,
            site_id: SITE_A,
            surfaces: ["website"],
            expected_project: "donor",
            state: "ready",
            is_home: false,
            control_proved_at: "2026-12-01T00:00:00Z",
            attached_at: "2026-12-01T00:01:00Z",
            attached_by: USER_A,
            routing_proved_at: "2026-12-01T00:02:00Z",
            https_proved_at: "2026-12-01T00:03:00Z",
            sign_in_ready_at: "2026-12-01T00:04:00Z",
            activation_proved_at: null,
            claim_attempt_id: ATTEMPT_A,
          },
        ],
        attempts: [
          {
            id: ATTEMPT_A,
            environment: "production",
            host: "pending-dnsfail.hope-missions.org",
            site_id: SITE_A,
            surfaces: ["website"],
            expected_project: "donor",
            challenge_record_name:
              "_asym-verify.pending-dnsfail.hope-missions.org",
            challenge_token: `asym-verify=${"a".repeat(64)}`,
            attempt_status: "pending",
            last_checked_at: null,
            expires_at: futureIso(7),
            created_at: "2026-12-01T00:00:00Z",
          },
        ],
      },
      error: null,
    }));

    h.session.mockImplementation(rpc);
    readAttachment.mockResolvedValue({
      kind: "manual_operator_record",
    });

    const handlers = createAdminDomainRouteHandlers({ ports });

    dnsResolveTxt.mockRejectedValue(
      Object.assign(new Error("queryTxt ESERVFAIL"), { code: "ESERVFAIL" }),
    );

    const txtFailRes = await handlers.checkPOST(
      post("/api/admin/domains/check", { attemptId: ATTEMPT_A }),
    );

    expect(txtFailRes.status).toBe(503);

    const dnsFailure = z.object({
      ok: z.boolean(),
      code: z.string(),
      message: z.string(),
    });

    const txtBody = dnsFailure.parse(await txtFailRes.json());

    expect(txtBody.ok).toBe(false);
    expect(txtBody.code).toBe("DNS_LOOKUP_FAILED");
    expect(txtBody.message).not.toMatch(/not found/i);

    dnsResolveAddress.mockRejectedValue(
      Object.assign(new Error("queryA ETIMEOUT"), { code: "ETIMEOUT" }),
    );

    const addrFailRes = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: "dnsfail.hope-missions.org" }),
    );

    expect(addrFailRes.status).toBe(503);

    const addrBody = dnsFailure.parse(await addrFailRes.json());

    expect(addrBody.ok).toBe(false);
    expect(addrBody.code).toBe("DNS_LOOKUP_FAILED");
    expect(addrBody.message).not.toMatch(/not found/i);
    expect(h.workerRecordCheck).not.toHaveBeenCalled();
  });

  it("B6(T7): signs the front probe at the moment it is sent, not when the check began; the admin probe it once compared with is gone, as a website name is proved by its refusals", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        onboarding_enabled: true,
        home_primary_domain: null,
        domains: [
          {
            host: "fresh-sign.hope-missions.org",
            generation: 57,
            site_id: SITE_A,
            surfaces: ["website"],
            expected_project: "donor",
            state: "claimed",
            is_home: false,
            control_proved_at: "2026-12-01T00:00:00Z",
            attached_at: "2026-12-01T00:01:00Z",
            attached_by: USER_A,
            routing_proved_at: null,
            https_proved_at: null,
            sign_in_ready_at: null,
            activation_proved_at: null,
            claim_attempt_id: ATTEMPT_A,
          },
        ],
        attempts: [],
      },
      error: null,
    }));

    h.session.mockImplementation(rpc);
    readAttachment.mockResolvedValue({
      kind: "manual_operator_record",
    });
    dnsResolveAddress.mockResolvedValue({
      a: ["76.76.21.21"],
      aaaa: [],
      cname: [],
    });
    h.workerRecordCheck.mockResolvedValue({
      recorded: true,
      tenant_id: TENANT_A,
      domain: { host: "fresh-sign.hope-missions.org", state: "ready" },
    });

    let currentMs = Date.parse("2026-12-02T00:00:00Z");
    const began = currentMs;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => currentMs);
    dnsResolveAddress.mockImplementation(async () => {
      currentMs += 45_000;

      return { a: ["76.76.21.21"], aaaa: [], cname: [] };
    });
    const seenIssuedAt: number[] = [];
    fetchSignedProbe.mockImplementation(
      async ({
        host,
        probeHeader,
      }: {
        url: string;
        host: string;
        probeHeader: string;
      }) => {
        seenIssuedAt.push(Number(probeHeader.split(".")[1]));

        const verified = await verifyDomainProbe({
          header: probeHeader,
          host,
          target: "front",
          keys: { key: probeKey },
          now: currentMs,
        });

        return {
          ok: true,
          status: 200,
          digest: verified.ok ? verified.digest : null,
          tlsValid: true,
          tlsHostMatched: true,
        };
      },
    );

    try {
      const handlers = createAdminDomainRouteHandlers({ ports });

      const res = await handlers.checkPOST(
        post("/api/admin/domains/check", {
          host: "fresh-sign.hope-missions.org",
        }),
      );

      expect(res.status).toBe(200);
      expect(seenIssuedAt).toEqual([Math.floor((began + 45_000) / 1000)]);

      const [firstCheck] = h.workerRecordCheck.mock.calls;
      assert.isDefined(firstCheck, "the check was recorded");
      expect(firstCheck[0].observedAt).toBe(ISSUED_START);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("G4: returns valid admin-project and missionary-project claimed domains instead of omitting them, counting only constraint-breaking rows", async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === "read_tenant_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: true,
            home_primary_domain: null,
            attempts: [],
            domains: [
              {
                host: "front.hope-missions.org",
                generation: 101,
                site_id: SITE_A,
                surfaces: ["website"],
                expected_project: "donor",
                state: "claimed",
                is_home: false,
                control_proved_at: "2026-12-01T00:00:00Z",
                attached_at: null,
                routing_proved_at: null,
                https_proved_at: null,
                sign_in_ready_at: null,
                activation_proved_at: null,
                claim_attempt_id: ATTEMPT_A,
              },
              {
                host: "staff.hope-missions.org",
                generation: 102,
                site_id: null,
                surfaces: ["staff"],
                expected_project: "admin",
                state: "ready",
                is_home: false,
                control_proved_at: "2026-12-01T00:00:00Z",
                attached_at: "2026-12-01T00:01:00Z",
                routing_proved_at: "2026-12-01T00:02:00Z",
                https_proved_at: "2026-12-01T00:03:00Z",
                sign_in_ready_at: "2026-12-01T00:04:00Z",
                activation_proved_at: null,
                claim_attempt_id: null,
              },
              {
                host: "field.hope-missions.org",
                generation: 103,
                site_id: null,
                surfaces: ["missionary"],
                expected_project: "missionary",
                state: "active",
                is_home: false,
                control_proved_at: "2026-12-01T00:00:00Z",
                attached_at: "2026-12-01T00:01:00Z",
                routing_proved_at: "2026-12-01T00:02:00Z",
                https_proved_at: "2026-12-01T00:03:00Z",
                sign_in_ready_at: "2026-12-01T00:04:00Z",
                activation_proved_at: "2026-12-01T00:05:00Z",
                claim_attempt_id: null,
              },
              {
                host: "corrupt.hope-missions.org",
                generation: 104,
                site_id: null,
                surfaces: ["staff"],
                expected_project: "unknown_project",
                state: "claimed",
                is_home: false,
                control_proved_at: "2026-12-01T00:00:00Z",
                attached_at: null,
                routing_proved_at: null,
                https_proved_at: null,
                sign_in_ready_at: null,
                activation_proved_at: null,
                claim_attempt_id: null,
              },
            ],
          },
          error: null,
        };
      }

      return { data: null, error: null };
    });

    h.session.mockImplementation(rpc);

    const handlers = createAdminDomainRouteHandlers({ ports });
    const res = await handlers.listGET(get("/api/admin/domains"));
    expect(res.status).toBe(200);

    const body = z
      .object({
        domains: z.array(
          z.object({ host: z.string(), expected_project: z.string() }),
        ),
        omitted_rows: z.looseObject({
          domains: z.number(),
          attempts: z.number(),
        }),
      })
      .parse(await res.json());

    expect(body.domains.map((d) => [d.host, d.expected_project])).toEqual([
      ["front.hope-missions.org", "donor"],
      ["staff.hope-missions.org", "admin"],
      ["field.hope-missions.org", "missionary"],
    ]);
    expect(body.omitted_rows).toEqual({ domains: 1, attempts: 0 });
  });
});
