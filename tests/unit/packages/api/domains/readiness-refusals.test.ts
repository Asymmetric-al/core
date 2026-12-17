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
  vi,
} from "vitest";
import { z } from "zod";
import { createAdminDomainRouteHandlers } from "../../../../../packages/api/src/domains/admin-routes";
import {
  createDefaultProbeTransportPort,
  createNodeProbeLookup,
} from "../../../../../packages/api/src/domains/ports";
import { EXPECTED_PROJECT_IDS } from "../../../../../packages/api/src/domains/host-validator";
import * as domainProbe from "../../../../../packages/auth/domain-probe";
import type {
  DomainOnboardingPorts,
  RefusalProbeAnswer,
} from "../../../../../packages/api/src/domains/ports";

const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const ADMIN_ROW = "00000000-0000-4000-8000-00000000a0a1";
const USER_A = "00000000-0000-4000-9000-000000000001";
const SITE_A = "00000000-0000-4000-8000-00000000c0c1";
const ATTEMPT_A = "00000000-0000-4000-8000-00000000d0d1";
const HOST = "hope-missions.org";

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

const ISSUED_START = "2026-12-05T10:00:00.123456+00:00";

const REFUSAL_PROBES = [
  { method: "GET", path: "/login" },
  { method: "GET", path: "/auth/callback" },
  { method: "POST", path: "/api/auth/sign-in" },
  { method: "GET", path: "/donor-dashboard" },
] as const;

const refusalEvidence = z.object({
  requests: z.array(z.looseObject({ method: z.string(), path: z.string() })),
});

const REFUSED: RefusalProbeAnswer = {
  kind: "answered",
  status: 404,
  cacheControl: "no-store",
  setCookieCount: 0,
  location: null,
};

function post(path: string, body: unknown) {
  return new NextRequest(`https://${HOST}/admin${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer fixture-token",
      "x-asym-role-class": "staff",
    },
    body: JSON.stringify(body),
  });
}

const CONTROL_TOKEN = `asym-verify=${"f".repeat(64)}`;

const CONTROL_SHA = createHash("sha256")
  .update(CONTROL_TOKEN, "utf-8")
  .digest("hex");

function domainRow() {
  return {
    host: HOST,
    generation: 40,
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
    claim_challenge_record_name: `_asym-verify.${HOST}`,
    claim_challenge_sha256: CONTROL_SHA,
  };
}

type DomainRow = Omit<
  ReturnType<typeof domainRow>,
  "surfaces" | "claim_challenge_record_name" | "claim_challenge_sha256"
> & {
  surfaces: readonly string[];
  claim_challenge_record_name: string | null;
  claim_challenge_sha256: string | null;
};

describe("a website name is proved ready by its tested refusals (AL-2671 N5 part 2 PR 1b, test 8)", () => {
  let probeKey = "";
  let ports: DomainOnboardingPorts;

  let resolveTxt: ReturnType<
    typeof vi.fn<DomainOnboardingPorts["dns"]["resolveTxt"]>
  >;

  let resolveAddress: ReturnType<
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

  type Rpc = (
    fn: string,
    args: unknown,
  ) => Promise<
    | { data: object; error: null }
    | { data: null; error: { code: string; message?: string } }
  >;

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
          url.pathname === "/rest/v1/rpc/activate_domain"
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

      if (auth === "Bearer fixture-domain-worker") {
        if (pathname === "/rest/v1/rpc/issue_domain_check_start") {
          try {
            return Response.json(await h.workerIssueStart());
          } catch (error) {
            if (
              !(error instanceof Error) ||
              error.message !== "database unavailable"
            ) {
              throw error;
            }

            return Response.json({ message: error.message }, { status: 400 });
          }
        }

        if (pathname === "/rest/v1/rpc/record_domain_check") {
          return Response.json(
            await h.workerRecordCheck(recordArgs.parse(await call.json())),
          );
        }
      }

      throw new Error(`Unexpected domain request ${url}`);
    });
    vi.stubGlobal("fetch", transport);
  }

  let rpc: ReturnType<typeof vi.fn<Rpc>>;

  beforeEach(() => {
    probeKey = randomBytes(32).toString("hex").slice(0, 32);
    vi.stubEnv("FRONT_STAMP_KEY", probeKey);
    vi.stubEnv("OPERATIONS_NAMES", "ops.asymmetric.al");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-domain-worker");
    h.workerIssueStart.mockReset();
    h.workerIssueStart.mockResolvedValue(ISSUED_START);
    h.workerRecordCheck.mockReset();
    h.workerRecordCheck.mockResolvedValue({
      recorded: true,
      tenant_id: TENANT_A,
      domain: { host: HOST, state: "ready" },
    });
    rpc = vi.fn<Rpc>(async (fn: string) => {
      if (fn === "read_tenant_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: true,
            home_primary_domain: null,
            domains: [domainRow()],
            attempts: [],
          },
          error: null,
        };
      }

      if (fn === "activate_domain") {
        return {
          data: { domain: { host: HOST, state: "active" } },
          error: null,
        };
      }

      return { data: null, error: { code: "P0001" } };
    });
    serve(rpc);
    fetchSignedProbe = vi.fn<
      DomainOnboardingPorts["probeTransport"]["fetchSignedProbe"]
    >(async (input: { url: string; host: string; probeHeader: string }) => {
      const verified = await domainProbe.verifyDomainProbe({
        host: input.host,
        target: "front",
        header: input.probeHeader,
        keys: { key: probeKey },
      });

      return verified.ok
        ? {
            ok: true as const,
            status: 200,
            digest: verified.digest,
            tlsValid: true,
            tlsHostMatched: true,
          }
        : {
            ok: true as const,
            status: 404,
            digest: null,
            tlsValid: true,
            tlsHostMatched: true,
          };
    });
    probeRefusal = vi.fn<
      DomainOnboardingPorts["probeTransport"]["probeRefusal"]
    >(async () => REFUSED);
    resolveTxt = vi.fn<DomainOnboardingPorts["dns"]["resolveTxt"]>(async () => [
      CONTROL_TOKEN,
    ]);
    resolveAddress = vi.fn<DomainOnboardingPorts["dns"]["resolveAddress"]>(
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
    ports = {
      dns: {
        resolveTxt,
        resolveAddress,
      },
      projectReadback: {
        readAttachment,
      },
      probeTransport: {
        fetchSignedProbe,
        probeRefusal,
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

  it("a passing check sends the signed front probe, then GET /login, GET /auth/callback, POST /api/auth/sign-in and GET /donor-dashboard on the website origin, and never the admin probe or /admin/login", async () => {
    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: HOST }),
    );

    await expect(res.json()).resolves.toMatchObject({ ok: true });
    expect(fetchSignedProbe).toHaveBeenCalledOnce();
    const firstCall = fetchSignedProbe.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0].url).toBe(
      `https://${HOST}${domainProbe.DOMAIN_PROBE_PATH}`,
    );
    expect(
      probeRefusal.mock.calls.map(([input]) => [input.method, input.url]),
    ).toEqual(
      REFUSAL_PROBES.map((probe) => [
        probe.method,
        `https://${HOST}${probe.path}`,
      ]),
    );

    for (const [input] of probeRefusal.mock.calls) {
      expect(input.host).toBe(HOST);
    }

    expect("ADMIN_DOMAIN_PROBE_PATH" in domainProbe).toBe(false);
    expect(h.workerRecordCheck).toHaveBeenCalledOnce();
    const firstCall1 = h.workerRecordCheck.mock.calls[0];
    assert.isDefined(firstCall1);
    const payload = firstCall1[0];
    expect(payload.p_observations.map((o) => o.proof_step)).toEqual([
      "routing",
      "https",
      "refusals",
    ]);
    expect(payload.p_observations[2]).toMatchObject({
      proof_step: "refusals",
      passed: true,
    });
    expect(payload.p_observations[2]?.evidence.requests).toHaveLength(4);
  });

  it.each([
    ["a 200", { ...REFUSED, status: 200 }],
    ["a redirect", { ...REFUSED, status: 307, location: "/login?next=%2F" }],
    [
      "a 404 without no-store",
      { ...REFUSED, cacheControl: "public, max-age=60" },
    ],
    ["a 404 that sets a session cookie", { ...REFUSED, setCookieCount: 1 }],
  ] as const)(
    "%s on any refused path records the refusals proof failed and the check names it missing",
    async (_label, answer) => {
      probeRefusal.mockImplementation(async (input: { url: string }) =>
        input.url.endsWith("/auth/callback") ? answer : REFUSED,
      );
      const handlers = createAdminDomainRouteHandlers({ ports });

      const res = await handlers.checkPOST(
        post("/api/admin/domains/check", { host: HOST }),
      );

      await expect(res.json()).resolves.toMatchObject({
        ok: false,
        missingProof: "refusals",
      });
      const firstCall2 = h.workerRecordCheck.mock.calls[0];
      assert.isDefined(firstCall2);
      const payload = firstCall2[0];
      expect(payload.p_observations.at(-1)).toMatchObject({
        proof_step: "refusals",
        passed: false,
      });
    },
  );

  it("the four refusal requests are sent together, and the evidence keeps their order whatever order they answer in", async () => {
    const pending: { url: string; release: () => void }[] = [];
    probeRefusal.mockImplementation(
      (input: { url: string }) =>
        new Promise<RefusalProbeAnswer>((resolve) => {
          pending.push({ url: input.url, release: () => resolve(REFUSED) });
        }),
    );
    const handlers = createAdminDomainRouteHandlers({ ports });

    const answer = handlers.checkPOST(
      post("/api/admin/domains/check", { host: HOST }),
    );

    await vi.waitFor(() => expect(pending).toHaveLength(REFUSAL_PROBES.length));

    for (const request of [...pending].reverse()) {
      request.release();
    }

    expect((await answer).status).toBe(200);
    const firstCall3 = h.workerRecordCheck.mock.calls[0];
    assert.isDefined(firstCall3);
    const refusals = firstCall3[0].p_observations.at(-1);
    expect(refusals).toMatchObject({ proof_step: "refusals", passed: true });
    expect(
      refusalEvidence
        .parse(refusals?.evidence)
        .requests.map((request) => `${request.method} ${request.path}`),
    ).toEqual(REFUSAL_PROBES.map((probe) => `${probe.method} ${probe.path}`));
  });

  it("a lookup outage on a refusal request answers 503 and records nothing, so it blocks activation without negative evidence", async () => {
    probeRefusal.mockResolvedValue({ kind: "lookup_outage" });
    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: HOST }),
    );

    expect(res.status).toBe(503);
    expect(h.workerRecordCheck).not.toHaveBeenCalled();

    const activate = await handlers.activatePOST(
      post("/api/admin/domains/activate", { host: HOST }),
    );

    expect(activate.status).toBe(503);
    expect(rpc).not.toHaveBeenCalledWith("activate_domain", expect.anything());
    expect(h.workerRecordCheck).not.toHaveBeenCalled();
  });

  it.each([
    [
      "finds no address, then a later one times out at lookup",
      "/login",
      "/api/auth/sign-in",
    ],
    [
      "times out at lookup, then a later one finds no address",
      "/api/auth/sign-in",
      "/login",
    ],
  ] as const)(
    "when one refusal request %s, the certain failure is recorded and the check and activation answer a failed check, not a 503",
    async (_label, noAddressPath, outagePath) => {
      probeRefusal.mockImplementation(
        async (input: { url: string }): Promise<RefusalProbeAnswer> => {
          if (input.url.endsWith(noAddressPath)) {
            return { kind: "failed", reason: "The name has no address." };
          }

          if (input.url.endsWith(outagePath)) {
            return { kind: "lookup_outage" };
          }

          return REFUSED;
        },
      );
      const handlers = createAdminDomainRouteHandlers({ ports });

      const res = await handlers.checkPOST(
        post("/api/admin/domains/check", { host: HOST }),
      );

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toMatchObject({
        ok: false,
        missingProof: "refusals",
      });
      expect(h.workerRecordCheck).toHaveBeenCalledOnce();

      const firstCall4 = h.workerRecordCheck.mock.calls[0];
      assert.isDefined(firstCall4);

      const refusals = firstCall4[0].p_observations.at(-1);

      expect(refusals).toMatchObject({ proof_step: "refusals", passed: false });
      expect(refusalEvidence.parse(refusals?.evidence).requests).toContainEqual(
        expect.objectContaining({
          path: noAddressPath,
          passed: false,
          reason: "The name has no address.",
        }),
      );

      const activate = await handlers.activatePOST(
        post("/api/admin/domains/activate", { host: HOST }),
      );

      expect(activate.status).toBe(409);
      expect(h.workerRecordCheck).toHaveBeenCalledTimes(2);
      expect(rpc).not.toHaveBeenCalledWith(
        "activate_domain",
        expect.anything(),
      );
    },
  );

  it("a lookup outage on the signed front probe answers 503 and records nothing", async () => {
    fetchSignedProbe.mockResolvedValue({
      ok: false,
      reason: "lookup outage",
      outage: true,
    });
    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: HOST }),
    );

    expect(res.status).toBe(503);
    expect(h.workerRecordCheck).not.toHaveBeenCalled();
    expect(probeRefusal).not.toHaveBeenCalled();
  });

  function nodeLookupAnswering(code: string) {
    const request = vi.fn(() => {
      throw new Error("no request is sent without an address");
    });

    ports.probeTransport = createDefaultProbeTransportPort({
      lookup: createNodeProbeLookup(async () => {
        throw Object.assign(new Error(code), { code });
      }),
      request,
    });

    return request;
  }

  it("a name whose address is gone (ENOTFOUND from the node lookup) is recorded as a failed check, not a 503, and activation records it and never reaches the command", async () => {
    const request = nodeLookupAnswering("ENOTFOUND");
    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: HOST }),
    );

    expect(res.status).not.toBe(503);
    await expect(res.json()).resolves.toMatchObject({ ok: false });
    expect(h.workerRecordCheck).toHaveBeenCalledOnce();
    const firstCall5 = h.workerRecordCheck.mock.calls[0];
    assert.isDefined(firstCall5);
    const payload = firstCall5[0];
    expect(payload.p_observations.some((o) => !o.passed)).toBe(true);

    const activate = await handlers.activatePOST(
      post("/api/admin/domains/activate", { host: HOST }),
    );

    expect(activate.status).toBe(409);
    expect(h.workerRecordCheck).toHaveBeenCalledTimes(2);
    expect(rpc).not.toHaveBeenCalledWith("activate_domain", expect.anything());
    expect(request).not.toHaveBeenCalled();
  });

  it("a node lookup that answers EAI_AGAIN is an outage: the check and activation answer 503, nothing is recorded and the command is never called", async () => {
    nodeLookupAnswering("EAI_AGAIN");
    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: HOST }),
    );

    expect(res.status).toBe(503);

    const activate = await handlers.activatePOST(
      post("/api/admin/domains/activate", { host: HOST }),
    );

    expect(activate.status).toBe(503);
    expect(h.workerRecordCheck).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalledWith("activate_domain", expect.anything());
  });

  function serveRow(row: DomainRow) {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "read_tenant_domain_onboarding") {
        return {
          data: {
            onboarding_enabled: true,
            home_primary_domain: null,
            domains: [row],
            attempts: [],
          },
          error: null,
        };
      }

      return { data: null, error: { code: "P0001" } };
    });
  }

  function outboundCalls() {
    return [
      resolveTxt,
      resolveAddress,
      readAttachment,
      fetchSignedProbe,
      probeRefusal,
    ].reduce((sum, fn) => sum + fn.mock.calls.length, 0);
  }

  it.each([
    ["for another project", { expected_project: "admin" }],
    ["for another surface", { surfaces: ["website", "donor_account"] }],
  ] as const)(
    "an older claimed name %s is refused by check and activation as the database refuses it, 409 PROOF_RECORD_FAILED, before any DNS, hosting, probe or refusal request",
    async (_label, change) => {
      serveRow({ ...domainRow(), ...change });
      const handlers = createAdminDomainRouteHandlers({ ports });

      const res = await handlers.checkPOST(
        post("/api/admin/domains/check", { host: HOST }),
      );

      expect(res.status).toBe(409);
      await expect(res.json()).resolves.toMatchObject({
        code: "PROOF_RECORD_FAILED",
      });

      const activate = await handlers.activatePOST(
        post("/api/admin/domains/activate", { host: HOST }),
      );

      expect(activate.status).toBe(409);
      await expect(activate.json()).resolves.toMatchObject({
        code: "PROOF_RECORD_FAILED",
      });
      expect(outboundCalls()).toBe(0);
      expect(h.workerRecordCheck).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalledWith(
        "activate_domain",
        expect.anything(),
      );
    },
  );

  function outboundPorts() {
    return [
      resolveTxt,
      resolveAddress,
      readAttachment,
      fetchSignedProbe,
      probeRefusal,
    ];
  }

  function expectAskedBeforeEveryPort() {
    expect(h.workerIssueStart).toHaveBeenCalledOnce();
    const asked = h.workerIssueStart.mock.invocationCallOrder[0];
    assert.isDefined(asked);

    const portCalls = outboundPorts().flatMap(
      (port) => port.mock.invocationCallOrder,
    );

    expect(portCalls.length).toBeGreaterThan(0);

    for (const order of portCalls) {
      expect(order).toBeGreaterThan(asked);
    }
  }

  it("a check asks the database for its start before any DNS, hosting, probe or refusal request, and records every observation with that one value", async () => {
    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: HOST }),
    );

    await expect(res.json()).resolves.toMatchObject({ ok: true });
    expectAskedBeforeEveryPort();
    expect(h.workerRecordCheck).toHaveBeenCalledOnce();
    const firstCall6 = h.workerRecordCheck.mock.calls[0];
    assert.isDefined(firstCall6);
    expect(firstCall6[0].p_observed_at).toBe(ISSUED_START);
  });

  it("activation asks the database for its start before its TXT request and every other request, and records its check with that one value", async () => {
    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.activatePOST(
      post("/api/admin/domains/activate", { host: HOST }),
    );

    expect(res.status).toBe(200);
    expect(resolveTxt).toHaveBeenCalledOnce();
    expectAskedBeforeEveryPort();
    expect(h.workerRecordCheck).toHaveBeenCalledOnce();
    const firstCall7 = h.workerRecordCheck.mock.calls[0];
    assert.isDefined(firstCall7);
    expect(firstCall7[0].p_observed_at).toBe(ISSUED_START);
  });

  it("when the database cannot be asked for the start, the check and activation answer 503 and send no request", async () => {
    h.workerIssueStart.mockRejectedValue(new Error("database unavailable"));
    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: HOST }),
    );

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({
      code: "CHECK_START_UNAVAILABLE",
    });

    const activate = await handlers.activatePOST(
      post("/api/admin/domains/activate", { host: HOST }),
    );

    expect(activate.status).toBe(503);
    await expect(activate.json()).resolves.toMatchObject({
      code: "CHECK_START_UNAVAILABLE",
    });
    expect(outboundCalls()).toBe(0);
    expect(h.workerRecordCheck).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalledWith("activate_domain", expect.anything());
  });

  it("activation of a name whose attempt kept no claim challenge answers 409 CONTROL_PROOF_MISSING before it asks for a start or sends any request", async () => {
    serveRow({
      ...domainRow(),
      claim_challenge_record_name: null,
      claim_challenge_sha256: null,
    });
    const handlers = createAdminDomainRouteHandlers({ ports });

    const activate = await handlers.activatePOST(
      post("/api/admin/domains/activate", { host: HOST }),
    );

    expect(activate.status).toBe(409);
    await expect(activate.json()).resolves.toMatchObject({
      code: "CONTROL_PROOF_MISSING",
      missingProof: "control",
    });
    expect(h.workerIssueStart).not.toHaveBeenCalled();
    expect(outboundCalls()).toBe(0);
    expect(h.workerRecordCheck).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalledWith("activate_domain", expect.anything());
  });

  it("with no probe signing key, the check and activation answer PROBE_UNAVAILABLE as before, but before they ask for a start or send any request", async () => {
    vi.stubEnv("FRONT_STAMP_KEY", "");
    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.checkPOST(
      post("/api/admin/domains/check", { host: HOST }),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      code: "PROBE_UNAVAILABLE",
      missingProof: "https",
    });

    const activate = await handlers.activatePOST(
      post("/api/admin/domains/activate", { host: HOST }),
    );

    await expect(activate.json()).resolves.toMatchObject({
      code: "PROBE_UNAVAILABLE",
      missingProof: "https",
    });
    expect(h.workerIssueStart).not.toHaveBeenCalled();
    expect(outboundCalls()).toBe(0);
    expect(h.workerRecordCheck).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalledWith("activate_domain", expect.anything());
  });

  it("activation runs the same refusal requests on the website origin before the command, and none of them is the admin probe", async () => {
    const handlers = createAdminDomainRouteHandlers({ ports });

    const res = await handlers.activatePOST(
      post("/api/admin/domains/activate", { host: HOST }),
    );

    expect(res.status).toBe(200);
    expect(probeRefusal).toHaveBeenCalledTimes(4);
    expect(fetchSignedProbe).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("activate_domain", {
      p_tenant_id: TENANT_A,
      p_host: HOST,
    });
  });
});
