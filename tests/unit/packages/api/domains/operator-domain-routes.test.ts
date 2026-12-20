import type { Database } from "@asym/database/types";
import type { CookieMethodsServer } from "@supabase/ssr";
import type { SupabaseClientOptions } from "@supabase/supabase-js";
import { domainWorker } from "./worker-transport";
import { z } from "zod";
import { randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createOperatorDomainRouteHandlers } from "../../../../../packages/api/src/domains/operator-routes";
import { EXPECTED_PROJECT_IDS } from "../../../../../packages/api/src/domains/host-validator";
import {
  domainCheckAnswerSchema,
  operatorAttachmentAnswerSchema,
  operatorDomainsAnswerSchema,
  operatorFirstChallengeAnswerSchema,
} from "../../../../../packages/api/src/domains/operator-answers";
import {
  DOMAIN_PROBE_PATH,
  verifyDomainProbe,
} from "../../../../../packages/auth/domain-probe";
import type { DomainOnboardingPorts } from "../../../../../packages/api/src/domains/ports";

const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const SITE_A = "00000000-0000-4000-8000-00000000c0c1";
const ATTEMPT_A = "00000000-0000-4000-8000-00000000d0d1";

function futureIso(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString();
}

const OP_USER = "00000000-0000-4000-9000-0000000000f1";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-domain-worker");
});

afterAll(() => vi.unstubAllEnvs());

const sessionClient = vi.hoisted(() => vi.fn());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Reject session construction on refused hosts and inspect its initial scope. An unused SSR client emits no request.
vi.mock("@supabase/ssr", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/ssr")>();

  return {
    ...sdk,
    createServerClient: (
      url: string,
      key: string,
      options: SupabaseClientOptions<"public"> & {
        cookies: CookieMethodsServer;
      },
    ) => {
      sessionClient(options.global?.headers);

      return sdk.createServerClient<Database>(url, key, options);
    },
  };
});

const h = { ...domainWorker(), sessionClient };

type OperatorCommand = (
  fn: string,
  args: unknown,
) => Promise<{ data: unknown; error: unknown }>;

const command = vi.fn<OperatorCommand>();

const transport = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const token = request.headers.get("authorization");

  if (token === "Bearer offline-domain-worker") {
    return await h.respond(request);
  }

  if (
    url.origin !== "http://127.0.0.1:54321" ||
    url.search ||
    token !== "Bearer operator-fixture" ||
    request.headers.has("x-asym-tenant") ||
    request.headers.has("x-asym-assignment")
  ) {
    throw new Error("Unexpected domain operator scope");
  }

  if (request.method === "GET" && url.pathname === "/auth/v1/user") {
    return Response.json({ id: OP_USER });
  }

  const fn = url.pathname.slice("/rest/v1/rpc/".length);

  if (
    request.method !== "POST" ||
    !url.pathname.startsWith("/rest/v1/rpc/") ||
    ![
      "platform_operator_session",
      "start_first_domain_verification",
      "record_domain_attachment",
      "read_operator_domain_onboarding",
      "touch_domain_verification_check",
    ].includes(fn)
  ) {
    throw new Error(`Unexpected operator call ${url.pathname}`);
  }

  const args = z.record(z.string(), z.json()).parse(await request.json());
  const { data, error } = await command(fn, args);

  return Response.json(error ?? data, { status: error === null ? 200 : 400 });
});

const OPS_HOST = "ops.asymmetric.al";

function opRequest(
  path: string,
  init: {
    method?: "GET" | "POST";
    host?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
) {
  const host = init.host ?? OPS_HOST;
  const method = init.method ?? "GET";

  if (init.body === undefined) {
    return new NextRequest(`https://${host}${path}`, {
      method,
      headers: {
        host,
        authorization: "Bearer operator-fixture",
        ...init.headers,
      },
    });
  }

  return new NextRequest(`https://${host}${path}`, {
    method,
    headers: {
      host,
      authorization: "Bearer operator-fixture",
      "content-type": "application/json",
      ...init.headers,
    },
    body: JSON.stringify(init.body),
  });
}

describe("N5 PR 1 operator domain onboarding routes", () => {
  let probeKey = "";
  let ports: DomainOnboardingPorts;

  let dnsResolveTxt: ReturnType<
    typeof vi.fn<DomainOnboardingPorts["dns"]["resolveTxt"]>
  >;

  let dnsResolveAddress: ReturnType<
    typeof vi.fn<DomainOnboardingPorts["dns"]["resolveAddress"]>
  >;

  let readAttachment: ReturnType<
    typeof vi.fn<DomainOnboardingPorts["projectReadback"]["readAttachment"]>
  >;

  let fetchSignedProbe: ReturnType<
    typeof vi.fn<DomainOnboardingPorts["probeTransport"]["fetchSignedProbe"]>
  >;

  let probeRefusal: ReturnType<
    typeof vi.fn<DomainOnboardingPorts["probeTransport"]["probeRefusal"]>
  >;

  async function signedProbe({
    url,
    host,
    probeHeader,
  }: Parameters<
    DomainOnboardingPorts["probeTransport"]["fetchSignedProbe"]
  >[0]) {
    expect(url.endsWith(DOMAIN_PROBE_PATH)).toBe(true);
    const target = "front";

    const verified = await verifyDomainProbe({
      host,
      target,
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
  }

  beforeEach(() => {
    command.mockReset();
    vi.stubGlobal("fetch", transport);
    probeKey = randomBytes(32).toString("hex").slice(0, 32);
    vi.stubEnv("OPERATIONS_NAMES", OPS_HOST);
    vi.stubEnv("FRONT_STAMP_KEY", probeKey);
    h.workerClaim.mockReset();
    h.workerRecordCheck.mockReset();
    h.workerIssueStart.mockReset();
    h.workerIssueStart.mockResolvedValue("2026-12-02T00:00:00.654321+00:00");

    dnsResolveTxt = vi.fn<DomainOnboardingPorts["dns"]["resolveTxt"]>(
      async () => [],
    );
    dnsResolveAddress = vi.fn<DomainOnboardingPorts["dns"]["resolveAddress"]>(
      async () => ({
        a: ["76.76.21.21"],
        aaaa: [],
        cname: [],
      }),
    );
    readAttachment = vi.fn<
      DomainOnboardingPorts["projectReadback"]["readAttachment"]
    >(async () => ({
      kind: "attached" as const,
      projectId: EXPECTED_PROJECT_IDS.donor,
      verificationTxt: null,
    }));
    fetchSignedProbe = vi.fn(signedProbe);
    probeRefusal = vi.fn<
      DomainOnboardingPorts["probeTransport"]["probeRefusal"]
    >(async () => ({
      kind: "answered" as const,
      status: 404,
      cacheControl: "no-store",
      setCookieCount: 0,
      location: null,
    }));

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
        isTenantMailReady: vi.fn(async () => false),
      },
    };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();

    for (const result of transport.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected operator transport", {
          cause: result.value,
        });
      }
    }
  });

  it("refuses non-operations host and front-stamped requests with 404 no-store before any session read", async () => {
    const handlers = createOperatorDomainRouteHandlers({ ports });

    const badHost = await handlers.readGET(
      opRequest(`/api/operator/domains?tenantId=${TENANT_A}`, {
        host: "tenant.hope-missions.org",
      }),
    );

    expect(badHost.status).toBe(404);
    expect(badHost.headers.get("cache-control")).toBe("no-store");
    expect(h.sessionClient).not.toHaveBeenCalled();

    const stamped = await handlers.readGET(
      opRequest(`/api/operator/domains?tenantId=${TENANT_A}`, {
        headers: { "x-asym-front-stamp": "v2.1.abc" },
      }),
    );

    expect(stamped.status).toBe(404);
    expect(h.sessionClient).not.toHaveBeenCalled();
  });

  it("refuses aal1 or non-operator callers with 403 no-store without touching tenant headers", async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === "platform_operator_session") {
        return {
          data: null,
          error: { code: "42501", message: "aal2 required" },
        };
      }

      return { data: null, error: null };
    });

    command.mockImplementation(rpc);

    const handlers = createOperatorDomainRouteHandlers({ ports });

    const res = await handlers.readGET(
      opRequest(`/api/operator/domains?tenantId=${TENANT_A}`),
    );

    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(h.sessionClient).toHaveBeenCalledExactlyOnceWith({
      Authorization: "Bearer operator-fixture",
    });
  });

  it("admits AAL2 operator on OPERATIONS_NAMES to start first TXT, record manual attachment, check proofs with the website name refusing sign-in rather than serving /admin/login; first-home designation answers 403 because Core never makes an organization's name its home", async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === "platform_operator_session") {
        return { data: { operator_id: OP_USER }, error: null };
      }

      if (fn === "start_first_domain_verification") {
        return {
          data: {
            resumed: false,
            attempt: {
              id: ATTEMPT_A,
              host: "first.hope-missions.org",
              challenge_record_name: "_asym-verify.first.hope-missions.org",
              challenge_token: `asym-verify=${"a".repeat(64)}`,
              attempt_status: "pending",
              expires_at: futureIso(7),
              created_at: "2026-12-01T00:00:00Z",
            },
          },
          error: null,
        };
      }

      if (fn === "record_domain_attachment") {
        return {
          data: {
            host: "first.hope-missions.org",
            tenant_id: TENANT_A,
            generation: 51,
            surfaces: ["website"],
            site_id: SITE_A,
            expected_project: "donor",
            control_proved_at: "2026-12-01T00:00:00Z",
            attached_at: "2026-12-01T00:01:00Z",
            attached_by: OP_USER,
            routing_proved_at: null,
            https_proved_at: null,
            sign_in_ready_at: null,
            activation_proved_at: null,
            activation_proved_by: null,
            state: "claimed",
            claim_attempt_id: ATTEMPT_A,
          },
          error: null,
        };
      }

      if (fn === "read_operator_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: true,
            tenant_status: "active",
            home_primary_domain: "first.hope-missions.org",
            sites: [],
            domains: [
              {
                host: "first.hope-missions.org",
                generation: 51,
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
        };
      }

      return { data: null, error: null };
    });

    command.mockImplementation(rpc);
    h.workerRecordCheck.mockResolvedValue({
      recorded: true,
      tenant_id: TENANT_A,
      domain: { host: "first.hope-missions.org", state: "ready" },
    });

    const handlers = createOperatorDomainRouteHandlers({ ports });

    const blankStart = await handlers.startFirstPOST(
      opRequest("/api/operator/domains", {
        method: "POST",
        body: {
          tenantId: TENANT_A,
          host: "first.hope-missions.org",
          siteId: SITE_A,
          surfaces: ["website"],
          reason: " \u200B ",
        },
      }),
    );

    expect(blankStart.status).toBe(400);

    const started = await handlers.startFirstPOST(
      opRequest("/api/operator/domains", {
        method: "POST",
        body: {
          tenantId: TENANT_A,
          host: "first.hope-missions.org",
          siteId: SITE_A,
          surfaces: ["website"],
          reason: "First domain before tenant admin sign-in",
        },
      }),
    );

    expect(started.status).toBe(201);
    expect(
      operatorFirstChallengeAnswerSchema.safeParse(await started.json())
        .success,
    ).toBe(true);

    const attached = await handlers.attachPOST(
      opRequest("/api/operator/domains/attach", {
        method: "POST",
        body: {
          tenantId: TENANT_A,
          host: "first.hope-missions.org",
          reason: "Attached manually in Vercel donor project",
        },
      }),
    );

    expect(attached.status).toBe(200);
    expect(
      operatorAttachmentAnswerSchema.safeParse(await attached.json()).success,
    ).toBe(true);

    const firstHome = await handlers.designateFirstHomePOST(
      opRequest("/api/operator/domains/first-home", {
        method: "POST",
        body: {
          tenantId: TENANT_A,
          host: "first.hope-missions.org",
          reason: "Designate initial tenant home",
        },
      }),
    );

    expect(firstHome.status).toBe(403);
    expect(rpc).not.toHaveBeenCalledWith(
      "designate_first_home",
      expect.anything(),
    );

    const checked = await handlers.checkPOST(
      opRequest("/api/operator/domains/check", {
        method: "POST",
        body: {
          tenantId: TENANT_A,
          host: "first.hope-missions.org",
        },
      }),
    );

    expect(checked.status).toBe(200);
    const checkedBody: unknown = await checked.json();
    expect(checkedBody).toMatchObject({ ok: true });
    expect(domainCheckAnswerSchema.safeParse(checkedBody).success).toBe(true);
    expect(
      probeRefusal.mock.calls.map(([input]) => [input.method, input.url]),
    ).toEqual([
      ["GET", "https://first.hope-missions.org/login"],
      ["GET", "https://first.hope-missions.org/auth/callback"],
      ["POST", "https://first.hope-missions.org/api/auth/sign-in"],
      ["GET", "https://first.hope-missions.org/donor-dashboard"],
    ]);
  });

  it.each([
    ["for another project", { expected_project: "admin" }],
    ["for another surface", { surfaces: ["website", "staff"] }],
  ] as const)(
    "operator checkPOST refuses an older claimed name %s as the database refuses it, 409 PROOF_RECORD_FAILED, before any DNS, hosting, probe or refusal request",
    async (_label, change) => {
      const rpc = vi.fn(async (fn: string) => {
        if (fn === "platform_operator_session") {
          return { data: { operator_id: OP_USER }, error: null };
        }

        if (fn === "read_operator_domain_onboarding") {
          return {
            data: {
              onboarding_enabled: true,
              tenant_status: "active",
              home_primary_domain: null,
              sites: [],
              domains: [
                {
                  host: "older.hope-missions.org",
                  generation: 52,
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
                  ...change,
                },
              ],
              attempts: [],
            },
            error: null,
          };
        }

        return { data: null, error: null };
      });

      command.mockImplementation(rpc);
      const handlers = createOperatorDomainRouteHandlers({ ports });

      const res = await handlers.checkPOST(
        opRequest("/api/operator/domains/check", {
          method: "POST",
          body: { tenantId: TENANT_A, host: "older.hope-missions.org" },
        }),
      );

      expect(res.status).toBe(409);
      await expect(res.json()).resolves.toMatchObject({
        code: "PROOF_RECORD_FAILED",
      });

      for (const fn of [
        dnsResolveTxt,
        dnsResolveAddress,
        readAttachment,
        fetchSignedProbe,
        probeRefusal,
      ]) {
        expect(fn).not.toHaveBeenCalled();
      }

      expect(h.workerRecordCheck).not.toHaveBeenCalled();
    },
  );

  it("operator checkPOST with no probe signing key answers PROBE_UNAVAILABLE as before, but before it asks for a start or sends any request", async () => {
    vi.stubEnv("FRONT_STAMP_KEY", "");

    const rpc = vi.fn(async (fn: string) => {
      if (fn === "platform_operator_session") {
        return { data: { operator_id: OP_USER }, error: null };
      }

      if (fn === "read_operator_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: true,
            tenant_status: "active",
            home_primary_domain: null,
            sites: [],
            domains: [
              {
                host: "keyless.hope-missions.org",
                generation: 53,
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
        };
      }

      return { data: null, error: null };
    });

    command.mockImplementation(rpc);
    const handlers = createOperatorDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      opRequest("/api/operator/domains/check", {
        method: "POST",
        body: { tenantId: TENANT_A, host: "keyless.hope-missions.org" },
      }),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      code: "PROBE_UNAVAILABLE",
      missingProof: "https",
    });
    expect(h.workerIssueStart).not.toHaveBeenCalled();

    for (const fn of [
      dnsResolveTxt,
      dnsResolveAddress,
      readAttachment,
      fetchSignedProbe,
      probeRefusal,
    ]) {
      expect(fn).not.toHaveBeenCalled();
    }

    expect(h.workerRecordCheck).not.toHaveBeenCalled();
  });

  it("R4: operator checkPOST re-validates attempt host against OPERATIONS_NAMES before DNS lookup or claim", async () => {
    const addedOpsHost = "ops-added-later.hope-missions.org";
    vi.stubEnv("OPERATIONS_NAMES", `${OPS_HOST},${addedOpsHost}`);

    const rpc = vi.fn(async (fn: string) => {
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
            attempts: [
              {
                id: ATTEMPT_A,
                environment: "production",
                host: addedOpsHost,
                site_id: SITE_A,
                surfaces: ["website", "donor_account", "staff", "missionary"],
                expected_project: "donor",
                challenge_record_name: `_asym-verify.${addedOpsHost}`,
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

    command.mockImplementation(rpc);

    const handlers = createOperatorDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      opRequest("/api/operator/domains/check", {
        method: "POST",
        body: { tenantId: TENANT_A, attemptId: ATTEMPT_A },
      }),
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "RESERVED_HOST" });
    expect(dnsResolveTxt).not.toHaveBeenCalled();
    expect(h.workerClaim).not.toHaveBeenCalled();
  });

  it("A1: startFirstPOST calls start_first_domain_verification without supplying a challenge token or digest", async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === "platform_operator_session") {
        return { data: { operator_id: OP_USER }, error: null };
      }

      return {
        data: {
          resumed: false,
          attempt: {
            id: ATTEMPT_A,
            host: "a1-op.hope-missions.org",
            challenge_record_name: "_asym-verify.a1-op.hope-missions.org",
            challenge_token: `asym-verify=${"2".repeat(64)}`,
            attempt_status: "pending",
            expires_at: futureIso(7),
            created_at: "2026-12-01T00:00:00Z",
          },
        },
        error: null,
      };
    });

    command.mockImplementation(rpc);

    const handlers = createOperatorDomainRouteHandlers({ ports });

    const res = await handlers.startFirstPOST(
      opRequest("/api/operator/domains", {
        method: "POST",
        body: {
          tenantId: TENANT_A,
          host: "a1-op.hope-missions.org",
          siteId: SITE_A,
          surfaces: ["website"],
          reason: "A1 first home without caller token",
        },
      }),
    );

    expect(res.status).toBe(201);
    expect(rpc).toHaveBeenCalledWith("start_first_domain_verification", {
      p_tenant_id: TENANT_A,
      p_host: "a1-op.hope-missions.org",
      p_site_id: SITE_A,
      p_surfaces: ["website"],
      p_environment: "production",
      p_reason: "A1 first home without caller token",
    });
  });

  it("A3: operator checkPOST answers truthfully pending when a pending attempt's challenge token is hidden from operators", async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === "platform_operator_session") {
        return { data: { operator_id: OP_USER }, error: null };
      }

      if (fn === "read_operator_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: true,
            tenant_status: "active",
            home_primary_domain: "first.hope-missions.org",
            sites: [],
            domains: [],
            attempts: [
              {
                id: ATTEMPT_A,
                environment: "production",
                host: "www.hope-missions.org",
                site_id: SITE_A,
                surfaces: ["website"],
                expected_project: "donor",
                challenge_record_name: "_asym-verify.www.hope-missions.org",
                challenge_token: null,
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

    command.mockImplementation(rpc);

    const handlers = createOperatorDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      opRequest("/api/operator/domains/check", {
        method: "POST",
        body: { tenantId: TENANT_A, attemptId: ATTEMPT_A },
      }),
    );

    expect(res.status).toBe(200);

    const body: unknown = await res.json();
    expect(body).toMatchObject({
      ok: false,
      attemptStatus: "pending",
      code: "CHALLENGE_PENDING_UNAVAILABLE_TO_OPERATOR",
    });
    expect(body).toHaveProperty("message", expect.stringMatching(/pending/i));
    expect(body).not.toHaveProperty(
      "message",
      expect.stringMatching(/no longer pending/i),
    );
    expect(dnsResolveTxt).not.toHaveBeenCalled();
  });

  it("A5: operator checkPOST refuses 403 ONBOARDING_CLOSED pre-probe and operator writes map closed gate to 403 ONBOARDING_CLOSED", async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === "platform_operator_session") {
        return { data: { operator_id: OP_USER }, error: null };
      }

      if (fn === "read_operator_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: false,
            tenant_status: "active",
            home_primary_domain: null,
            sites: [],
            domains: [],
            attempts: [
              {
                id: ATTEMPT_A,
                environment: "production",
                host: "closed.hope-missions.org",
                site_id: SITE_A,
                surfaces: ["website", "donor_account", "staff", "missionary"],
                expected_project: "donor",
                challenge_record_name: "_asym-verify.closed.hope-missions.org",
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

      return {
        data: null,
        error: {
          code: "42501",
          message:
            "platform: domain onboarding is not enabled for this organization",
        },
      };
    });

    command.mockImplementation(rpc);

    const handlers = createOperatorDomainRouteHandlers({ ports });

    const readRes = await handlers.readGET(
      opRequest(`/api/operator/domains?tenantId=${TENANT_A}`),
    );

    expect(readRes.status).toBe(200);
    await expect(readRes.json()).resolves.toMatchObject({
      onboarding_enabled: false,
    });

    const checkRes = await handlers.checkPOST(
      opRequest("/api/operator/domains/check", {
        method: "POST",
        body: { tenantId: TENANT_A, attemptId: ATTEMPT_A },
      }),
    );

    expect(checkRes.status).toBe(403);
    expect(checkRes.headers.get("cache-control")).toContain("no-store");
    await expect(checkRes.json()).resolves.toMatchObject({
      code: "ONBOARDING_CLOSED",
    });
    expect(dnsResolveTxt).not.toHaveBeenCalled();
    expect(fetchSignedProbe).not.toHaveBeenCalled();

    const startRes = await handlers.startFirstPOST(
      opRequest("/api/operator/domains", {
        method: "POST",
        body: {
          tenantId: TENANT_A,
          host: "closed.hope-missions.org",
          siteId: SITE_A,
          surfaces: ["website"],
          reason: "Closed org attempt",
        },
      }),
    );

    expect(startRes.status).toBe(403);
    await expect(startRes.json()).resolves.toMatchObject({
      code: "ONBOARDING_CLOSED",
    });
  });

  it("A8: operator readGET omits an unparseable stored attempt row and reports omission instead of failing 500", async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === "platform_operator_session") {
        return { data: { operator_id: OP_USER }, error: null };
      }

      if (fn === "read_operator_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: true,
            tenant_status: "active",
            home_primary_domain: null,
            sites: [],
            domains: [],
            attempts: [
              {
                id: ATTEMPT_A,
                environment: "production",
                host: "good-op.hope-missions.org",
                site_id: SITE_A,
                surfaces: ["website"],
                expected_project: "donor",
                challenge_record_name: "_asym-verify.good-op.hope-missions.org",
                challenge_token: `asym-verify=${"a".repeat(64)}`,
                attempt_status: "pending",
                last_checked_at: null,
                expires_at: futureIso(7),
                created_at: "2026-12-01T00:00:00Z",
              },
              {
                id: "00000000-0000-4000-8000-00000000d0d9",
                environment: "local",
                host: "bad-env.hope-missions.org",
                site_id: SITE_A,
                surfaces: ["website"],
                expected_project: "donor",
                challenge_record_name: "_asym-verify.bad-env.hope-missions.org",
                challenge_token: null,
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

    command.mockImplementation(rpc);

    const handlers = createOperatorDomainRouteHandlers({ ports });

    const res = await handlers.readGET(
      opRequest(`/api/operator/domains?tenantId=${TENANT_A}`),
    );

    expect(res.status).toBe(200);

    const body: unknown = await res.json();
    expect(body).toMatchObject({ attempts: [{ id: ATTEMPT_A }] });
    expect(body).toHaveProperty("omitted_rows", { domains: 0, attempts: 1 });
  });

  it("G4: operator readGET returns valid admin-project and missionary-project domains and omits only constraint-breaking rows", async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === "platform_operator_session") {
        return { data: { operator_id: OP_USER }, error: null };
      }

      if (fn === "read_operator_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: true,
            tenant_status: "active",
            home_primary_domain: null,
            sites: [],
            attempts: [],
            domains: [
              {
                host: "staff.hope-missions.org",
                generation: 201,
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
                generation: 202,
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
                host: "bad-project.hope-missions.org",
                generation: 203,
                site_id: null,
                surfaces: ["staff"],
                expected_project: "bogus",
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

    command.mockImplementation(rpc);

    const handlers = createOperatorDomainRouteHandlers({ ports });

    const res = await handlers.readGET(
      opRequest(`/api/operator/domains?tenantId=${TENANT_A}`),
    );

    expect(res.status).toBe(200);

    const body: unknown = await res.json();
    expect(body).toMatchObject({
      domains: [
        { host: "staff.hope-missions.org", expected_project: "admin" },
        { host: "field.hope-missions.org", expected_project: "missionary" },
      ],
    });
    expect(body).toHaveProperty("omitted_rows", { domains: 1, attempts: 0 });
    expect(operatorDomainsAnswerSchema.safeParse(body).success).toBe(true);
  });
});
