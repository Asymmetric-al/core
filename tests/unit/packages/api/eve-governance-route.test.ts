import { createServerClient } from "@supabase/ssr";
import { AuthClient } from "@supabase/supabase-js";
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
import { z } from "zod";

const auditResponse = z.looseObject({
  auditHistory: z.array(
    z.looseObject({ id: z.string(), tenantId: z.string().optional() }),
  ),
});

const getAuthContextMock = vi.fn();
const requireRoleMock = vi.fn();
const loadEveGovernanceAdminViewMock = vi.fn();
const createAdminEveAuditIdentityMock = vi.fn();
const createEveAuditStoreMock = vi.fn();
const createSessionEveAuditStoreMock = vi.fn();
const loadRecentEveAuditEventsMock = vi.fn();
const traceEveAuditEventMock = vi.fn();
const setEveKillSwitchMock = vi.fn();

function hasMethod<T extends object, K extends keyof T>(
  prototype: unknown,
  instance: T,
  name: K,
): prototype is Pick<T, K> {
  if (
    prototype === null ||
    typeof prototype !== "object" ||
    typeof instance[name] !== "function"
  ) {
    return false;
  }

  const method = Object.getOwnPropertyDescriptor(prototype, name);

  return method
    ? method.value === instance[name]
    : hasMethod(Reflect.getPrototypeOf(prototype), instance, name);
}

function observeSession() {
  const client = createServerClient("http://127.0.0.1:54321", "test-anon-key", {
    cookies: { getAll: () => [] },
  });

  const prototype = Reflect.getPrototypeOf(client);

  if (
    !hasMethod(prototype, client, "from") ||
    !hasMethod(prototype, client, "rpc")
  ) {
    throw new Error("Session methods unavailable");
  }

  return {
    from: vi.spyOn(prototype, "from"),
    rpc: vi.spyOn(prototype, "rpc"),
  };
}

let observed: ReturnType<typeof observeSession>;
const transport = vi.fn<typeof fetch>();
const observeAuth = () => vi.spyOn(AuthClient.prototype, "onAuthStateChange");
let auth: ReturnType<typeof observeAuth>;
let auditRead: ((params: URLSearchParams) => Response) | undefined;
let tenant: string;
let assignment: string;

function adminClients() {
  return auth.mock.contexts.filter(
    (client) =>
      z
        .object({
          headers: z.object({ apikey: z.literal("governance-fixture") }),
        })
        .safeParse(client).success,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();

  const issued =
    observed.from.mock.calls.length + observed.rpc.mock.calls.length;

  vi.restoreAllMocks();

  if (issued !== transport.mock.calls.length) {
    throw new Error("Governance client opened an unexpected query");
  }

  const failed = transport.mock.settledResults.filter(
    (result) => result.type !== "fulfilled",
  );

  if (failed.length > 0) {
    throw new Error("Unexpected offline request", { cause: failed });
  }
});

/** AL-2675 (WP2c): the shared operator check, on the caller's own session client. */
const operatorRpcMock = vi.fn();

const NOT_AN_OPERATOR = {
  data: null,
  error: {
    code: "42501",
    message: "platform: the caller is not a platform operator",
  },
};

const AN_OPERATOR = { data: { operator_id: "user_1" }, error: null };
let operatorSession: typeof AN_OPERATOR | typeof NOT_AN_OPERATOR = AN_OPERATOR;

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Provide the operator cookie store for the governance handlers outside Next.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [
      {
        name: "__Host-sb-127-auth-token",
        value: JSON.stringify({
          access_token: "session",
          refresh_token: "fixture-refresh",
          expires_at: 4_102_444_800,
          user: { id: "user_1" },
        }),
      },
    ],
  }),
}));

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "governance-fixture");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: getAuthContextMock,
  requireAuth: vi.fn(),
  requireRole: requireRoleMock,
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
}));

vi.mock("../../../../packages/api/src/eve/governance/store", async () => {
  const actual = await vi.importActual<
    typeof import("../../../../packages/api/src/eve/governance/store")
  >("../../../../packages/api/src/eve/governance/store");

  return {
    ...actual,
    loadEveGovernanceAdminView: loadEveGovernanceAdminViewMock,
  };
});

vi.mock("../../../../packages/api/src/eve/audit/identity", () => ({
  createAdminEveAuditIdentity: createAdminEveAuditIdentityMock,
}));

vi.mock("../../../../packages/api/src/eve/audit/record", () => ({
  traceEveAuditEvent: traceEveAuditEventMock,
}));

vi.mock("../../../../packages/api/src/eve/audit/store", () => ({
  createEveAuditStore: createEveAuditStoreMock,
  createSessionEveAuditStore: createSessionEveAuditStoreMock,
  loadRecentEveAuditEvents: loadRecentEveAuditEventsMock,
}));

vi.mock("../../../../packages/api/src/eve/governance/control", async () => {
  const actual = await vi.importActual<
    typeof import("../../../../packages/api/src/eve/governance/control")
  >("../../../../packages/api/src/eve/governance/control");

  return {
    ...actual,
    setEveKillSwitch: setEveKillSwitchMock,
  };
});

/** A signed-in request: it carries the Supabase session cookie (review WC3). */
function createRequest(method = "GET", body?: unknown): NextRequest {
  const headers = new Headers({ cookie: "__Host-sb-127-auth-token=session" });

  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }

  return new NextRequest(
    "https://admin.example.test/api/admin/eve/governance",
    {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers,
      method,
    },
  );
}

describe("Eve governance admin route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth = observeAuth();
    observed = observeSession();
    tenant = "tenant_1";
    assignment = "assignment_1";
    auditRead = undefined;
    transport.mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (
        url.origin !== "http://127.0.0.1:54321" ||
        request.headers.get("apikey") !== "test-anon-key" ||
        request.headers.get("authorization") !== "Bearer session" ||
        request.headers.get("x-asym-tenant") !== tenant ||
        request.headers.get("x-asym-assignment") !== assignment
      ) {
        throw new Error("Unexpected governance scope");
      }

      if (
        request.method === "GET" &&
        url.pathname === "/rest/v1/eve_audit_events" &&
        auditRead
      ) {
        return auditRead(url.searchParams);
      }

      if (
        request.method !== "POST" ||
        ![
          "/rest/v1/rpc/platform_operator_session",
          "/rest/v1/rpc/read_eve_governance_view_for_operator",
        ].includes(url.pathname)
      ) {
        throw new Error(`Unexpected governance request ${url.pathname}`);
      }

      const fn = url.pathname.slice("/rest/v1/rpc/".length);
      const args = z.record(z.string(), z.json()).parse(await request.json());

      if (fn === "platform_operator_session" && Object.keys(args).length > 0) {
        throw new Error("Operator check expects no arguments");
      }

      const reply: unknown = await operatorRpcMock(fn, args);

      const { data, error } = z
        .object({ data: z.json(), error: z.json() })
        .parse(reply);

      return Response.json(error ?? data, {
        status: error === null ? 200 : 403,
      });
    });
    vi.stubGlobal("fetch", transport);
    getAuthContextMock.mockResolvedValue({
      userId: "user_1",
      email: "admin@example.com",
      tenantId: "tenant_1",
      role: "admin",
      memberships: [],
      assignment: {
        assignmentId: "assignment_1",
        tenantId: "tenant_1",
        userId: "user_1",
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: true,
        revision: "1",
      },
      profileId: "profile_1",
      isAuthenticated: true,
    });
    operatorSession = AN_OPERATOR;
    operatorRpcMock.mockImplementation(async (fn: string) => {
      if (fn === "read_eve_governance_view_for_operator") {
        return {
          data: {
            governance: {
              release_enabled: false,
              emergency_off: false,
              kill_switch_state: {
                all_automation: false,
                active_runs: false,
                github_actions: false,
                production_writes: false,
                sandbox_networking: false,
                dynamic_workflows: false,
                model_policy_changes: false,
                force_approval: false,
              },
              policy_status: "not_configured",
              policy_summary: null,
              state_version: 1,
              updated_at: "2026-07-17T00:00:00.000Z",
            },
            recentRuns: [],
            auditHistory: [],
          },
          error: null,
        };
      }

      if (fn === "platform_operator_session") {
        return operatorSession;
      }

      return NOT_AN_OPERATOR;
    });
    createAdminEveAuditIdentityMock.mockReturnValue({
      verified: true,
      tenantId: "tenant_1",
    });
    createEveAuditStoreMock.mockReturnValue({ append: vi.fn() });
    createSessionEveAuditStoreMock.mockReturnValue({ append: vi.fn() });
    traceEveAuditEventMock.mockResolvedValue({});
    setEveKillSwitchMock.mockResolvedValue({
      auditId: "00000000-0000-4000-8000-000000000004",
      changed: true,
      enabled: true,
      killSwitchState: {
        all_automation: false,
        active_runs: false,
        github_actions: true,
        production_writes: false,
        sandbox_networking: false,
        dynamic_workflows: false,
        model_policy_changes: false,
        force_approval: false,
      },
      stateVersion: 2,
      switchKey: "github_actions",
      updatedAt: "2026-07-17T00:01:00.000Z",
    });
    loadRecentEveAuditEventsMock.mockResolvedValue([]);
    loadEveGovernanceAdminViewMock.mockResolvedValue({
      system: {
        source: "persisted",
        releaseEnabled: false,
        emergencyOff: false,
        killSwitchState: {
          all_automation: false,
          active_runs: false,
          github_actions: false,
          production_writes: false,
          sandbox_networking: false,
          dynamic_workflows: false,
          model_policy_changes: false,
          force_approval: false,
        },
        policyStatus: "not_configured",
        stateVersion: 1,
        updatedAt: "2026-07-17T00:00:00.000Z",
      },
      recentRuns: [],
    });
  });

  it("returns persisted governance status to a verified platform operator", async () => {
    const { GET } =
      await import("../../../../packages/api/src/eve/governance/route");

    const response = await GET(createRequest());

    expect(response.status).toBe(200);
    expect(observed.rpc).toHaveBeenCalledWith("platform_operator_session");
    expect(requireRoleMock).toHaveBeenCalledOnce();
    const from: unknown = expect.any(Function);
    const sessionClient: unknown = expect.objectContaining({ from });
    expect(loadEveGovernanceAdminViewMock).toHaveBeenCalledWith({
      sessionClient,
      tenantId: "tenant_1",
    });

    const expectedAuth: unknown = expect.objectContaining({
      userId: "user_1",
      tenantId: "tenant_1",
      profileId: "profile_1",
    });

    expect(loadRecentEveAuditEventsMock).toHaveBeenCalledWith({
      auth: expectedAuth,
      sessionClient,
      tenantId: "tenant_1",
    });
    expect(adminClients()).toEqual([]);
    expect(traceEveAuditEventMock).not.toHaveBeenCalled();

    const expectedSystem: unknown = expect.objectContaining({
      releaseEnabled: false,
    });

    const requestId: unknown = expect.any(String);
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({
        auditHistory: [],
        system: expectedSystem,
        recentRuns: [],
        requestId,
      }),
    );
  });

  // Rewritten by AL-2675 (WP2c, part 1), and again by its review (WC1). The
  // global audit history was the `super_admin` role name's, which no
  // membership holds since WP2a; part 1 gave it to a confirmed operator. The
  // plan says an operator "sees a tenant's data only through an ordinary
  // membership", so an operator working in tenant A reads tenant A's history,
  // as a tenant administrator does, on GET and after a PATCH, and never an
  // event of tenant B. The audit reader runs for real here, over a table that
  // holds both tenants' events, the operator's own among them.
  describe("an operator working in one tenant (WC1)", () => {
    const TENANT_A = "00000000-0000-4000-8000-00000000000a";
    const TENANT_B = "00000000-0000-4000-8000-00000000000b";
    const OPERATOR_PROFILE = "00000000-0000-4000-8000-0000000000c1";
    const OTHER_PROFILE = "00000000-0000-4000-8000-0000000000c2";

    function auditRow(id: string, tenantId: string, profileId: string) {
      return {
        id,
        run_id: null,
        tenant_id: tenantId,
        actor_id: `admin:${profileId}`,
        actor_profile_id: profileId,
        actor_role: "admin",
        identity_mode: "admin",
        initiator_type: "admin",
        initiator_id: profileId,
        policy_id: "eve-governance-kernel",
        policy_status: "not_configured",
        governance_state_version: 1,
        action: "audit.tracer.verify",
        target: "eve:global",
        result: "succeeded",
        tool_name: null,
        subagent_name: null,
        model_role: "none",
        evidence_summary: "{}",
        change_summary: "{}",
        decision_summary: "{}",
        debug_metadata: { tenant: tenantId },
        redaction_version: "eve-audit-v1",
        created_at: "2026-11-19T00:00:00.000Z",
      };
    }

    const ROWS = [
      auditRow(
        "00000000-0000-4000-8000-0000000000e1",
        TENANT_A,
        OPERATOR_PROFILE,
      ),
      auditRow(
        "00000000-0000-4000-8000-0000000000e2",
        TENANT_B,
        OPERATOR_PROFILE,
      ),
      auditRow("00000000-0000-4000-8000-0000000000e3", TENANT_B, OTHER_PROFILE),
    ];

    /** `eve_audit_events` holding both tenants' rows, filtered as PostgREST would. */
    function auditTable(params: URLSearchParams) {
      const tenantFilter = params.get("tenant_id");
      const actorFilter = params.get("actor_profile_id");
      const limit = z.string().regex(/^\d+$/).parse(params.get("limit"));

      const rows = ROWS.filter(
        (row) =>
          (tenantFilter === null || tenantFilter === `eq.${row.tenant_id}`) &&
          (actorFilter === null ||
            actorFilter === `eq.${row.actor_profile_id}`),
      );

      return Response.json(rows.slice(0, Number(limit)));
    }

    beforeEach(async () => {
      const actual = await vi.importActual<
        typeof import("../../../../packages/api/src/eve/audit/store")
      >("../../../../packages/api/src/eve/audit/store");

      loadRecentEveAuditEventsMock.mockImplementation(
        actual.loadRecentEveAuditEvents,
      );
      tenant = TENANT_A;
      assignment = "assignment_a";
      auditRead = auditTable;
      getAuthContextMock.mockResolvedValue({
        userId: "user_1",
        email: "operator@example.com",
        tenantId: TENANT_A,
        role: "admin",
        memberships: [],
        assignment: {
          assignmentId: "assignment_a",
          tenantId: TENANT_A,
          userId: "user_1",
          membershipRole: "staff",
          staffRole: "development",
          isTenantAdmin: true,
          revision: "1",
        },
        profileId: OPERATOR_PROFILE,
        isAuthenticated: true,
      });
      operatorRpcMock.mockImplementation(
        async (fn: string, args?: { p_tenant_id?: string }) => {
          if (fn === "read_eve_governance_view_for_operator") {
            return {
              data: {
                governance: {
                  release_enabled: false,
                  emergency_off: false,
                  kill_switch_state: {
                    all_automation: false,
                    active_runs: false,
                    github_actions: true,
                    production_writes: false,
                    sandbox_networking: false,
                    dynamic_workflows: false,
                    model_policy_changes: false,
                    force_approval: false,
                  },
                  policy_status: "not_configured",
                  policy_summary: null,
                  state_version: 2,
                  updated_at: "2026-07-17T00:01:00.000Z",
                },
                recentRuns: [],
                auditHistory: ROWS.filter(
                  (row) => row.tenant_id === args?.p_tenant_id,
                ),
              },
              error: null,
            };
          }

          return AN_OPERATOR;
        },
      );
    });

    it("GET returns tenant A's history and no event of tenant B, after the operator check", async () => {
      const { GET } =
        await import("../../../../packages/api/src/eve/governance/route");

      const response = await GET(createRequest());

      expect(observed.from).toHaveBeenCalledExactlyOnceWith("eve_audit_events");
      expect(response.status).toBe(200);

      const body: unknown = await response.json();
      const { auditHistory } = auditResponse.parse(body);

      expect(auditHistory.map((event) => [event.id, event.tenantId])).toEqual([
        ["00000000-0000-4000-8000-0000000000e1", TENANT_A],
      ]);
      expect(JSON.stringify(body)).not.toContain(TENANT_B);
      expect(observed.rpc).toHaveBeenCalledWith("platform_operator_session");
    });

    it("PATCH by a confirmed operator returns tenant A's history and no event of tenant B", async () => {
      const { PATCH } =
        await import("../../../../packages/api/src/eve/governance/route");

      const response = await PATCH(
        createRequest("PATCH", {
          switchKey: "github_actions",
          enabled: true,
          expectedStateVersion: 1,
          reason: "Pause GitHub effects during incident review.",
        }),
      );

      expect(response.status).toBe(200);
      expect(observed.rpc).toHaveBeenCalledWith("platform_operator_session");
      expect(observed.rpc).toHaveBeenCalledWith(
        "read_eve_governance_view_for_operator",
        { p_tenant_id: TENANT_A },
      );
      expect(setEveKillSwitchMock).toHaveBeenCalledOnce();

      const body: unknown = await response.json();
      const { auditHistory } = auditResponse.parse(body);

      expect(auditHistory.map((event) => [event.id, event.tenantId])).toEqual([
        ["00000000-0000-4000-8000-0000000000e1", TENANT_A],
      ]);
      expect(JSON.stringify(body)).not.toContain(TENANT_B);
    });
  });

  it("refuses a super_admin role name that the operator check refuses (ADR-0241)", async () => {
    operatorSession = NOT_AN_OPERATOR;
    getAuthContextMock.mockResolvedValue({
      userId: "user_1",
      email: "super-admin@example.com",
      tenantId: "tenant_1",
      role: "super_admin",
      memberships: [],
      assignment: {
        assignmentId: "assignment_1",
        tenantId: "tenant_1",
        userId: "user_1",
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: true,
        revision: "1",
      },
      profileId: "profile_1",
      isAuthenticated: true,
    });

    const { GET } =
      await import("../../../../packages/api/src/eve/governance/route");

    const response = await GET(createRequest());

    expect(response.status).toBe(403);
    expect(loadEveGovernanceAdminViewMock).not.toHaveBeenCalled();
    expect(loadRecentEveAuditEventsMock).not.toHaveBeenCalled();
  });

  it("refuses the governance read and tracer to a tenant administrator who is not a confirmed operator (ADR-0241)", async () => {
    operatorSession = NOT_AN_OPERATOR;

    const { GET, POST } =
      await import("../../../../packages/api/src/eve/governance/route");

    expect((await GET(createRequest())).status).toBe(403);
    expect((await POST(createRequest("POST"))).status).toBe(403);
    expect(loadEveGovernanceAdminViewMock).not.toHaveBeenCalled();
    expect(loadRecentEveAuditEventsMock).not.toHaveBeenCalled();
    expect(traceEveAuditEventMock).not.toHaveBeenCalled();
  });

  it("records an explicit safe tracer verification under verified admin identity", async () => {
    const { POST } =
      await import("../../../../packages/api/src/eve/governance/route");

    const response = await POST(createRequest("POST"));

    expect(response.status).toBe(201);
    const from: unknown = expect.any(Function);
    const sessionClient: unknown = expect.objectContaining({ from });
    expect(loadEveGovernanceAdminViewMock).toHaveBeenCalledWith({
      sessionClient,
      tenantId: "tenant_1",
    });
    expect(createAdminEveAuditIdentityMock).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "profile_1" }),
    );

    const expectedEvent: unknown = expect.objectContaining({
      action: "audit.tracer.verify",
      identity: { verified: true, tenantId: "tenant_1" },
      result: "succeeded",
    });

    expect(traceEveAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expectedEvent,
      }),
    );
    const requestId: unknown = expect.any(String);
    await expect(response.json()).resolves.toEqual({
      auditEvent: {},
      requestId,
    });
  });

  it("deliberately changes a kill switch under verified admin identity", async () => {
    operatorRpcMock.mockImplementation(async (fn: string) => {
      if (fn === "read_eve_governance_view_for_operator") {
        return {
          data: {
            governance: {
              release_enabled: false,
              emergency_off: false,
              kill_switch_state: {
                all_automation: false,
                active_runs: false,
                github_actions: true,
                production_writes: false,
                sandbox_networking: false,
                dynamic_workflows: false,
                model_policy_changes: false,
                force_approval: false,
              },
              policy_status: "not_configured",
              policy_summary: null,
              state_version: 2,
              updated_at: "2026-07-17T00:01:00.000Z",
            },
            recentRuns: [],
            auditHistory: [],
          },
          error: null,
        };
      }

      return AN_OPERATOR;
    });

    const { PATCH } =
      await import("../../../../packages/api/src/eve/governance/route");

    const response = await PATCH(
      createRequest("PATCH", {
        switchKey: "github_actions",
        enabled: true,
        expectedStateVersion: 1,
        reason: "Pause GitHub effects during incident review.",
      }),
    );

    expect(response.status).toBe(200);
    expect(observed.rpc).toHaveBeenCalledWith(
      "read_eve_governance_view_for_operator",
      { p_tenant_id: "tenant_1" },
    );
    expect(createAdminEveAuditIdentityMock).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "profile_1" }),
      { platformOperator: true, tenantId: "tenant_1" },
    );
    expect(setEveKillSwitchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        switchKey: "github_actions",
        enabled: true,
        expectedStateVersion: 1,
        identity: { verified: true, tenantId: "tenant_1" },
      }),
    );

    const expectedMutation: unknown = expect.objectContaining({
      switchKey: "github_actions",
      enabled: true,
    });

    const requestId: unknown = expect.any(String);
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({
        mutation: expectedMutation,
        requestId,
      }),
    );
  });

  it("refuses the kill switch to a tenant administrator who is not a confirmed operator (WP2c)", async () => {
    operatorSession = NOT_AN_OPERATOR;

    const { PATCH } =
      await import("../../../../packages/api/src/eve/governance/route");

    const response = await PATCH(
      createRequest("PATCH", {
        switchKey: "github_actions",
        enabled: true,
        expectedStateVersion: 1,
        reason: "Pause GitHub effects during incident review.",
      }),
    );

    expect(response.status).toBe(403);
    expect(setEveKillSwitchMock).not.toHaveBeenCalled();
  });

  it("rejects an unknown kill-switch key before any mutation", async () => {
    operatorRpcMock.mockResolvedValue(AN_OPERATOR);

    const { PATCH } =
      await import("../../../../packages/api/src/eve/governance/route");

    const response = await PATCH(
      createRequest("PATCH", {
        switchKey: "prompt_granted_authority",
        enabled: true,
        expectedStateVersion: 1,
      }),
    );

    expect(response.status).toBe(400);
    expect(setEveKillSwitchMock).not.toHaveBeenCalled();
  });
});
