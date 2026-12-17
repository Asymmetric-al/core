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

function createAdminIdentity() {
  return createAdminEveAuditIdentity({
    userId: "user_1",
    email: "admin@example.com",
    tenantId: "00000000-0000-4000-8000-000000000003",
    role: "admin",
    memberships: [],
    profileId: "00000000-0000-4000-8000-000000000002",
    isAuthenticated: true,
  });
}

describe("Eve kill-switch control", () => {
  it("passes only verified admin authority and redacted evidence to the atomic RPC", async () => {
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
      supabaseAdmin: client,
      identity: createAdminIdentity(),
      switchKey: "production_writes",
      enabled: true,
      expectedStateVersion: 1,
      reason: "Incident owner admin@example.com supplied Bearer secret-token.",
      auditId: "00000000-0000-4000-8000-000000000004",
    });

    expect(rpc).toHaveBeenCalledWith("set_eve_kill_switch", {
      p_switch_key: "production_writes",
      p_enabled: true,
      p_expected_state_version: 1,
      p_audit_id: "00000000-0000-4000-8000-000000000004",
      p_actor_id: "user_1",
      p_actor_profile_id: "00000000-0000-4000-8000-000000000002",
      p_actor_role: "admin",
      p_tenant_id: "00000000-0000-4000-8000-000000000003",
      p_initiator_type: "authenticated_admin",
      p_initiator_id: "user_1",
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

  it("rejects service and model-adjacent identities before persistence", async () => {
    const insert = vi.fn<(body: unknown) => void>();

    const client = createFakeSupabaseClient(async (input, init) => {
      if (
        postgrestRequestUrl(input).pathname !== "/rest/v1/eve_audit_events" ||
        init?.method !== "POST"
      ) {
        throw new Error("unexpected request");
      }

      insert(await parsePostgrestJsonBody(init, z.json()));

      return new Response(null, { status: 201 });
    });

    const rpc = vi.spyOn(client, "rpc");

    await expect(
      setEveKillSwitch({
        supabaseAdmin: client,
        identity: createServiceEveAuditIdentity({
          serviceId: "eve-runtime",
          initiatorId: "model-request",
          initiatorType: "system",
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
    expect(rpc).not.toHaveBeenCalled();
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kill_switch.actuation_rejected",
        target: "kill_switch:all_automation",
        result: "blocked",
        identity_mode: "service",
        change_summary: '{"stateChanged":false}',
      }),
    );
  });

  it("still fails closed when the rejection audit write itself fails", async () => {
    const insert = vi.fn<(body: unknown) => void>();

    const client = createFakeSupabaseClient(async (input, init) => {
      if (
        postgrestRequestUrl(input).pathname !== "/rest/v1/eve_audit_events" ||
        init?.method !== "POST"
      ) {
        throw new Error("unexpected request");
      }

      insert(await parsePostgrestJsonBody(init, z.json()));

      return Response.json({ message: "insert_denied" }, { status: 403 });
    });

    const rpc = vi.spyOn(client, "rpc");

    await expect(
      setEveKillSwitch({
        supabaseAdmin: client,
        identity: createServiceEveAuditIdentity({
          serviceId: "eve-runtime",
          initiatorId: "model-request",
          initiatorType: "system",
        }),
        switchKey: "all_automation",
        enabled: false,
        expectedStateVersion: 1,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kill_switch.actuation_rejected",
        target: "kill_switch:all_automation",
        result: "blocked",
        identity_mode: "service",
      }),
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("fails closed when the database rejects the atomic transition", async () => {
    const client = createFakeSupabaseClient(async () =>
      Response.json({ message: "stale_eve_governance_state" }, { status: 409 }),
    );

    await expect(
      setEveKillSwitch({
        supabaseAdmin: client,
        identity: createAdminIdentity(),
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
