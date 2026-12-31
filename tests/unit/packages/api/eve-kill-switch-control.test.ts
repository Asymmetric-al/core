import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, vi } from "vitest";

import {
  createAdminEveAuditIdentity,
  createServiceEveAuditIdentity,
} from "../../../../packages/api/src/eve/audit/identity";
import { setEveKillSwitch } from "../../../../packages/api/src/eve/governance/control";
import { createClearedEveKillSwitchState } from "../../../../packages/api/src/eve/governance/types";
import { eveRpcClient } from "./eve-rpc-client";

const admin = {
  userId: "user_1",
  email: "admin@example.com",
  tenantId: "00000000-0000-4000-8000-000000000003",
  role: "admin",
  memberships: [],
  profileId: "00000000-0000-4000-8000-000000000002",
  isAuthenticated: true,
} satisfies Parameters<typeof createAdminEveAuditIdentity>[0];

describe("Eve kill-switch control", () => {
  const resultFromDatabase = {
    data: {
      auditId: "00000000-0000-4000-8000-000000000004",
      changed: true,
      enabled: true,
      killSwitchState: {
        ...createClearedEveKillSwitchState(),
        production_writes: true,
      },
      stateVersion: 2,
      switchKey: "production_writes",
      updatedAt: "2026-07-17T00:01:00.000Z",
    },
    error: null,
  };

  it("passes only verified operator session authority and redacted evidence to the operator RPC", async () => {
    const rpc = vi.fn<(name: string, args: unknown) => void>();

    const client = createFakeSupabaseClient(async (input, init) => {
      const args = await parsePostgrestJsonBody(init, z.json());

      const name = postgrestRequestUrl(input).pathname.replace(
        "/rest/v1/rpc/",
        "",
      );

      rpc(name, args);

      return Response.json(resultFromDatabase.data);
    });

    const result = await setEveKillSwitch({
      sessionClient: client,
      identity: createAdminEveAuditIdentity(admin, {
        platformOperator: true,
        tenantId: admin.tenantId,
      }),
      switchKey: "production_writes",
      enabled: true,
      expectedStateVersion: 1,
      reason: "Incident owner admin@example.com supplied Bearer secret-token.",
      auditId: "00000000-0000-4000-8000-000000000004",
    });

    expect(rpc).toHaveBeenCalledWith("set_eve_kill_switch_for_operator", {
      p_tenant_id: "00000000-0000-4000-8000-000000000003",
      p_switch_key: "production_writes",
      p_enabled: true,
      p_expected_state_version: 1,
      p_audit_id: "00000000-0000-4000-8000-000000000004",
      p_reason: "Incident owner [redacted-email] supplied Bearer [redacted]",
    });
    expect(result).toEqual(
      expect.objectContaining({
        changed: true,
        switchKey: "production_writes",
        stateVersion: 2,
      }),
    );
  });

  it("refuses a non-admin identity without a session with 403, writes no audit event, and makes no database request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    try {
      await expect(
        setEveKillSwitch({
          identity: createServiceEveAuditIdentity({
            serviceId: "eve-runtime",
            initiatorId: "model-request",
            initiatorType: "system",
            tenantId: admin.tenantId,
          }),
          switchKey: "all_automation",
          enabled: false,
          expectedStateVersion: 1,
        }),
      ).rejects.toMatchObject({
        status: 403,
        message:
          "Forbidden: kill-switch actuation requires an authenticated admin identity.",
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("refuses an admin identity without an authenticated session before any database call", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    try {
      await expect(
        setEveKillSwitch({
          identity: createAdminEveAuditIdentity(admin, {
            platformOperator: true,
            tenantId: admin.tenantId,
          }),
          switchKey: "production_writes",
          enabled: true,
          expectedStateVersion: 1,
        }),
      ).rejects.toMatchObject({
        status: 401,
        message:
          "An authenticated operator session is required to change a kill switch.",
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("refuses an operator session without a tenant before any database call", async () => {
    const transport = vi.fn<typeof fetch>(async () =>
      Response.json(resultFromDatabase.data),
    );

    const client = createFakeSupabaseClient(transport);
    const rpc = vi.spyOn(client, "rpc");

    await expect(
      setEveKillSwitch({
        sessionClient: client,
        identity: createAdminEveAuditIdentity(admin, {
          platformOperator: true,
        }),
        switchKey: "production_writes",
        enabled: true,
        expectedStateVersion: 1,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(rpc).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it("propagates a refusal for an operator outside the requested tenant", async () => {
    const otherTenant = "00000000-0000-4000-8000-000000000005";

    const { client, rpc } = eveRpcClient({
      data: null,
      error: {
        code: "42501",
        message:
          "platform: operator holds no active membership in this organization",
      },
    });

    await expect(
      setEveKillSwitch({
        sessionClient: client,
        identity: createAdminEveAuditIdentity(admin, {
          platformOperator: true,
          tenantId: otherTenant,
        }),
        switchKey: "production_writes",
        enabled: true,
        expectedStateVersion: 1,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "set_eve_kill_switch_for_operator",
      expect.objectContaining({ p_tenant_id: otherTenant }),
    );
  });

  it("rejects service and model-adjacent identities before persistence", async () => {
    const audit = vi.fn<(body: unknown) => void>();

    const client = createFakeSupabaseClient(async (input, init) => {
      if (
        postgrestRequestUrl(input).pathname !==
          "/rest/v1/rpc/append_eve_audit_event_for_session" ||
        init?.method !== "POST"
      ) {
        throw new Error("unexpected request");
      }

      audit(await parsePostgrestJsonBody(init, z.json()));

      return Response.json(true);
    });

    const rpc = vi.spyOn(client, "rpc");

    await expect(
      setEveKillSwitch({
        sessionClient: client,
        identity: createServiceEveAuditIdentity({
          serviceId: "eve-runtime",
          initiatorId: "model-request",
          initiatorType: "system",
          tenantId: admin.tenantId,
        }),
        switchKey: "all_automation",
        enabled: false,
        expectedStateVersion: 1,
      }),
    ).rejects.toMatchObject({
      status: 403,
      message:
        "Forbidden: kill-switch actuation requires an authenticated admin identity.",
    });

    const expectedEvent: unknown = expect.objectContaining({
      action: "kill_switch.actuation_rejected",
      target: "kill_switch:all_automation",
      result: "blocked",
      changeSummary: '{"stateChanged":false}',
    });

    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "append_eve_audit_event_for_session",
      expect.objectContaining({
        p_tenant_id: admin.tenantId,
        p_event: expectedEvent,
      }),
    );
    expect(audit).toHaveBeenCalledOnce();
  });

  it("still fails closed when the rejection audit write itself fails", async () => {
    const audit = vi.fn<(body: unknown) => void>();

    const client = createFakeSupabaseClient(async (input, init) => {
      if (
        postgrestRequestUrl(input).pathname !==
          "/rest/v1/rpc/append_eve_audit_event_for_session" ||
        init?.method !== "POST"
      ) {
        throw new Error("unexpected request");
      }

      audit(await parsePostgrestJsonBody(init, z.json()));

      return Response.json({ message: "insert_denied" }, { status: 403 });
    });

    const rpc = vi.spyOn(client, "rpc");

    await expect(
      setEveKillSwitch({
        sessionClient: client,
        identity: createServiceEveAuditIdentity({
          serviceId: "eve-runtime",
          initiatorId: "model-request",
          initiatorType: "system",
          tenantId: admin.tenantId,
        }),
        switchKey: "all_automation",
        enabled: false,
        expectedStateVersion: 1,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(audit).toHaveBeenCalledOnce();
    expect(rpc).not.toHaveBeenCalledWith(
      "set_eve_kill_switch_for_operator",
      expect.anything(),
    );
  });

  it("fails closed when the database rejects the atomic transition", async () => {
    const client = createFakeSupabaseClient(async () =>
      Response.json({ message: "stale_eve_governance_state" }, { status: 409 }),
    );

    await expect(
      setEveKillSwitch({
        sessionClient: client,
        identity: createAdminEveAuditIdentity(admin, {
          platformOperator: true,
          tenantId: admin.tenantId,
        }),
        switchKey: "active_runs",
        enabled: true,
        expectedStateVersion: 1,
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: "Eve governance state changed. Refresh and retry deliberately.",
    });
  });
});
