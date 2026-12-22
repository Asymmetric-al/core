import {
  adminClient,
  eveCookie,
  eveRequest,
  stubEveSession,
} from "./eve-route-fixture";
import type { SessionRpc } from "./admin/staff-clients";
import type { Database } from "@asym/database/types";
import { createServerClient } from "@supabase/ssr";
import { AuthClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  createEveGovernanceRead,
  GET as read,
  POST as trace,
  PATCH as update,
} from "../../../../packages/api/src/eve/governance/route";
import { createClearedEveKillSwitchState } from "../../../../packages/api/src/eve/governance/types";
import { administrator } from "./admin/organization-funds-fixture";
import type { Caller } from "./admin/organization-funds-fixture";

const auditResponse = z.looseObject({
  auditHistory: z.array(
    z.looseObject({ id: z.string(), tenantId: z.string().optional() }),
  ),
});

const transports: ReturnType<typeof stubEveSession>[] = [];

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
  const client = createServerClient<Database>(
    "http://127.0.0.1:54321",
    "test-anon-key",
    {
      cookies: { getAll: () => [] },
    },
  );

  const prototype = Reflect.getPrototypeOf(client);

  if (
    !hasMethod(prototype, client, "from") ||
    !hasMethod(prototype, client, "rpc")
  ) {
    throw new Error("Session methods unavailable");
  }

  type TableReads = {
    from: (name: keyof Database["public"]["Tables"]) => void;
  };

  return {
    from: vi.spyOn<TableReads, "from">(prototype, "from"),
    rpc: vi.spyOn<SessionRpc, "rpc">(prototype, "rpc"),
  };
}

function observeClients() {
  return {
    ...observeSession(),
    user: vi.spyOn(AuthClient.prototype, "getUser"),
    auth: vi.spyOn(AuthClient.prototype, "onAuthStateChange"),
  };
}

let clients: ReturnType<typeof observeClients>;
let caller: Caller;
let confirmed: boolean;

const auditRead = vi.fn<(params: URLSearchParams) => Response>();
const auditWrite = vi.fn<(event: unknown) => void>();
const switchCommand = vi.fn<(args: unknown) => void>();
const loadView = vi.fn<(tenantId: string) => void>();
const rpc = vi.fn<(name: string, args: unknown) => void>();
let history: (tenantId: string) => unknown[];

function snapshot(changed: boolean) {
  return {
    release_enabled: false,
    emergency_off: false,
    kill_switch_state: {
      ...createClearedEveKillSwitchState(),
      github_actions: changed,
    },
    policy_status: "not_configured",
    policy_summary: null,
    state_version: changed ? 2 : 1,
    updated_at: changed
      ? "2026-07-17T00:01:00.000Z"
      : "2026-07-17T00:00:00.000Z",
  };
}

async function answer(url: URL, call: Request) {
  const { tenantId, profileId, userId } = caller;

  if (call.method === "GET") {
    const params = url.searchParams;

    if (params.get("tenant_id") !== `eq.${tenantId}`) {
      throw new Error("Unexpected governance tenant");
    }

    if (
      url.pathname === "/rest/v1/eve_audit_events" &&
      params.get("actor_profile_id") === `eq.${profileId}`
    ) {
      return auditRead(params);
    }

    if (url.pathname === "/rest/v1/eve_run_summaries") {
      return Response.json([]);
    }

    throw new Error(`Unexpected governance read ${url.pathname}`);
  }

  const name = url.pathname.slice("/rest/v1/rpc/".length);
  const args: unknown = await call.json();
  rpc(name, args);

  if (name === "platform_operator_session") {
    z.strictObject({}).parse(args);

    return confirmed
      ? Response.json({ operator_id: userId })
      : Response.json(
          {
            code: "42501",
            message: "platform: the caller is not a platform operator",
          },
          { status: 403 },
        );
  }

  if (name === "read_eve_governance_snapshot_for_session") {
    const { p_tenant_id } = z
      .strictObject({ p_tenant_id: z.literal(tenantId) })
      .parse(args);

    loadView(p_tenant_id);

    return Response.json(snapshot(false));
  }

  if (name === "read_eve_governance_view_for_operator") {
    const { p_tenant_id } = z
      .strictObject({ p_tenant_id: z.literal(tenantId) })
      .parse(args);

    return Response.json({
      governance: snapshot(true),
      recentRuns: [],
      auditHistory: history(p_tenant_id),
    });
  }

  if (name === "append_eve_audit_event_for_session") {
    const { p_event } = z
      .strictObject({
        p_tenant_id: z.literal(tenantId),
        p_event: z.record(z.string(), z.json()),
      })
      .parse(args);

    auditWrite(p_event);

    return Response.json(null);
  }

  if (name === "set_eve_kill_switch_for_operator") {
    switchCommand(args);

    const change = z
      .strictObject({
        p_tenant_id: z.literal(tenantId),
        p_switch_key: z.literal("github_actions"),
        p_enabled: z.literal(true),
        p_expected_state_version: z.literal(1),
        p_reason: z.literal("Pause GitHub effects during incident review."),
        p_audit_id: z.uuid(),
      })
      .parse(args);

    return Response.json({
      auditId: change.p_audit_id,
      changed: true,
      enabled: change.p_enabled,
      killSwitchState: snapshot(true).kill_switch_state,
      stateVersion: 2,
      switchKey: change.p_switch_key,
      updatedAt: snapshot(true).updated_at,
    });
  }

  throw new Error(`Unexpected governance RPC ${name}`);
}

function createRequest(method = "GET", body?: unknown): NextRequest {
  transports.push(stubEveSession(caller, answer));

  const headers = new Headers({
    cookie: eveCookie(caller.userId),
    "x-asym-role-class": "staff",
  });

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

const GET = (req: NextRequest) => eveRequest(req, read);
const POST = (req: NextRequest) => eveRequest(req, trace);
const PATCH = (req: NextRequest) => eveRequest(req, update);

describe("Eve governance admin route", () => {
  beforeEach(() => {
    clients = observeClients();
    caller = administrator;
    confirmed = true;
    history = () => [];
    auditRead.mockReturnValue(Response.json([]));
  });

  afterEach(() => {
    const issued =
      clients.from.mock.calls.length +
      clients.rpc.mock.calls.length +
      clients.user.mock.calls.length;

    const sent = transports
      .splice(0)
      .reduce((count, transport) => count + transport.mock.calls.length, 0);

    const privileged = clients.auth.mock.contexts.some(
      (client) =>
        !z
          .object({ headers: z.object({ apikey: z.literal("test-anon-key") }) })
          .safeParse(client).success,
    );

    vi.restoreAllMocks();

    if (issued !== sent || privileged) {
      throw new Error(
        `Unexpected governance client: ${issued} calls, ${sent} requests, privileged=${String(privileged)}`,
      );
    }
  });

  it("requires a tenant administrator before checking the governance operator", async () => {
    caller = { ...administrator, isTenantAdmin: false };
    expect((await GET(createRequest())).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
    expect(auditRead).not.toHaveBeenCalled();
  });

  it("returns persisted governance status to a verified platform operator", async () => {
    const response = await GET(createRequest());
    expect(response.status).toBe(200);
    expect(rpc.mock.calls).toEqual([
      ["platform_operator_session", {}],
      [
        "read_eve_governance_snapshot_for_session",
        { p_tenant_id: caller.tenantId },
      ],
    ]);
    expect(loadView).toHaveBeenCalledExactlyOnceWith(caller.tenantId);
    expect(auditRead).toHaveBeenCalledOnce();
    expect(adminClient).not.toHaveBeenCalled();
    expect(auditWrite).not.toHaveBeenCalled();

    const expectedSystem: unknown = expect.objectContaining({
      releaseEnabled: false,
      source: "persisted",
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
      auditRow("00000000-0000-4000-8000-0000000000e4", TENANT_A, OTHER_PROFILE),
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

    beforeEach(() => {
      caller = {
        ...administrator,
        tenantId: TENANT_A,
        profileId: OPERATOR_PROFILE,
        email: "operator@example.com",
        assignmentId: "00000000-0000-4000-8000-00000000000c",
      };
      history = (tenantId) => ROWS.filter((row) => row.tenant_id === tenantId);
      auditRead.mockImplementation(auditTable);
    });

    it("GET returns tenant A's history and no event of tenant B, after the operator check", async () => {
      const response = await GET(createRequest());

      expect(auditRead).toHaveBeenCalledOnce();
      expect(
        clients.from.mock.calls.filter(([name]) => name !== "profiles"),
      ).toEqual([["eve_run_summaries"], ["eve_audit_events"]]);
      expect(clients.rpc).toHaveBeenCalledWith("platform_operator_session");
      expect(response.status).toBe(200);

      const body: unknown = await response.json();
      const { auditHistory } = auditResponse.parse(body);

      expect(auditHistory.map((event) => [event.id, event.tenantId])).toEqual([
        ["00000000-0000-4000-8000-0000000000e1", TENANT_A],
      ]);
      expect(JSON.stringify(body)).not.toContain(TENANT_B);
      expect(JSON.stringify(body)).not.toContain(OTHER_PROFILE);
      expect(rpc).toHaveBeenCalledWith("platform_operator_session", {});
    });

    it("PATCH by a confirmed operator returns tenant A's history and no event of tenant B or of another admin", async () => {
      const response = await PATCH(
        createRequest("PATCH", {
          switchKey: "github_actions",
          enabled: true,
          expectedStateVersion: 1,
          reason: "Pause GitHub effects during incident review.",
        }),
      );

      expect(response.status).toBe(200);
      expect(rpc).toHaveBeenCalledWith("platform_operator_session", {});
      expect(rpc).toHaveBeenCalledWith(
        "read_eve_governance_view_for_operator",
        { p_tenant_id: TENANT_A },
      );
      expect(switchCommand).toHaveBeenCalledOnce();

      const body: unknown = await response.json();
      const { auditHistory } = auditResponse.parse(body);

      expect(auditHistory.map((event) => [event.id, event.tenantId])).toEqual([
        ["00000000-0000-4000-8000-0000000000e1", TENANT_A],
      ]);
      expect(JSON.stringify(body)).not.toContain(TENANT_B);
      expect(JSON.stringify(body)).not.toContain(OTHER_PROFILE);
    });
  });

  it("refuses a super_admin role name that the operator check refuses (ADR-0241)", async () => {
    confirmed = false;
    const { tenantId, userId, profileId, assignmentId, revision } = caller;

    const readAsSuperAdmin = createEveGovernanceRead(
      {
        readAuth: async () => ({
          userId,
          email: "super-admin@example.com",
          tenantId,
          profileId,
          role: "super_admin",
          memberships: [
            {
              tenantId,
              role: "staff",
              staffRole: "development",
              isTenantAdmin: true,
              isActive: true,
            },
          ],
          assignment: {
            assignmentId,
            tenantId,
            userId,
            membershipRole: "staff",
            staffRole: "development",
            isTenantAdmin: true,
            revision,
          },
          isAuthenticated: true,
        }),
      },
      { tenantAdministrator: true, platformOperator: true },
    );

    const response = await eveRequest(createRequest(), readAsSuperAdmin);
    expect(response.status).toBe(403);
    expect(rpc.mock.calls).toEqual([["platform_operator_session", {}]]);
    expect(loadView).not.toHaveBeenCalled();
    expect(auditRead).not.toHaveBeenCalled();
  });

  it("refuses the governance read and tracer to a tenant administrator who is not a confirmed operator (ADR-0241)", async () => {
    confirmed = false;
    expect((await GET(createRequest())).status).toBe(403);
    expect((await POST(createRequest("POST"))).status).toBe(403);
    expect(loadView).not.toHaveBeenCalled();
    expect(auditRead).not.toHaveBeenCalled();
    expect(auditWrite).not.toHaveBeenCalled();
  });

  it("records an explicit safe tracer verification under verified admin identity", async () => {
    const response = await POST(createRequest("POST"));
    expect(response.status).toBe(201);
    expect(loadView).toHaveBeenCalledExactlyOnceWith(caller.tenantId);
    expect(auditWrite).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action: "audit.tracer.verify",
        result: "succeeded",
      }),
    );

    const auditEvent: unknown = expect.objectContaining({
      actorId: caller.userId,
      actorProfileId: caller.profileId,
      tenantId: caller.tenantId,
      identityMode: "admin",
      action: "audit.tracer.verify",
      result: "succeeded",
    });

    const requestId: unknown = expect.any(String);
    await expect(response.json()).resolves.toEqual({ auditEvent, requestId });
  });

  it("deliberately changes a kill switch under verified admin identity", async () => {
    const response = await PATCH(
      createRequest("PATCH", {
        switchKey: "github_actions",
        enabled: true,
        expectedStateVersion: 1,
        reason: "Pause GitHub effects during incident review.",
      }),
    );

    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("read_eve_governance_view_for_operator", {
      p_tenant_id: caller.tenantId,
    });
    expect(switchCommand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        p_tenant_id: caller.tenantId,
        p_switch_key: "github_actions",
        p_enabled: true,
        p_expected_state_version: 1,
      }),
    );

    const routeSource = readFileSync(
      "packages/api/src/eve/governance/route.ts",
      "utf-8",
    );

    expect(routeSource).toMatch(
      /identity: createAdminEveAuditIdentity\(auth, \{\s*platformOperator: true,\s*tenantId: auth.tenantId,/u,
    );

    const mutation: unknown = expect.objectContaining({
      switchKey: "github_actions",
      enabled: true,
    });

    const requestId: unknown = expect.any(String);
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({ mutation, requestId }),
    );
  });

  it("refuses the kill switch to a tenant administrator who is not a confirmed operator (WP2c)", async () => {
    confirmed = false;

    const response = await PATCH(
      createRequest("PATCH", {
        switchKey: "github_actions",
        enabled: true,
        expectedStateVersion: 1,
        reason: "Pause GitHub effects during incident review.",
      }),
    );

    expect(response.status).toBe(403);
    expect(switchCommand).not.toHaveBeenCalled();
  });

  it("rejects an unknown kill-switch key before any mutation", async () => {
    const response = await PATCH(
      createRequest("PATCH", {
        switchKey: "prompt_granted_authority",
        enabled: true,
        expectedStateVersion: 1,
      }),
    );

    expect(response.status).toBe(400);
    expect(switchCommand).not.toHaveBeenCalled();
  });
});
