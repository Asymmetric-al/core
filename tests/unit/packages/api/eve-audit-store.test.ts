import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, vi } from "vitest";

import {
  appendEveAuditEvent,
  loadRecentEveAuditEvents,
} from "../../../../packages/api/src/eve/audit/store";

import type { AuthenticatedContext } from "@asym/auth/context";

const RECORD = {
  id: "00000000-0000-4000-8000-000000000001",
  tenantId: "00000000-0000-4000-8000-000000000002",
  actorId: "verified-user",
  actorProfileId: "00000000-0000-4000-8000-000000000003",
  actorRole: "admin",
  identityMode: "admin",
  initiatorType: "authenticated_admin",
  initiatorId: "verified-user",
  policyId: "governance",
  policyStatus: "ready",
  governanceStateVersion: 2,
  action: "governance.inspect",
  target: "eve:global",
  result: "succeeded",
  modelRole: "not_used",
  evidenceSummary: '{"releaseEnabled":false}',
  changeSummary: '{"stateChanged":false}',
  decisionSummary: "governance.inspect succeeded. Rationale: Safe inspection.",
  debugMetadata: { requestId: "request-1" },
  redactionVersion: "eve-audit-v1",
  createdAt: "2026-07-17T00:00:00.000Z",
} as const;

const AUTH = {
  userId: RECORD.actorId,
  email: "admin@example.com",
  tenantId: RECORD.tenantId,
  role: "admin",
  memberships: [],
  profileId: RECORD.actorProfileId,
  isAuthenticated: true,
} satisfies AuthenticatedContext;

describe("Eve audit store", () => {
  it("inserts only the normalized audit record shape", async () => {
    const insert = vi.fn<(body: unknown) => void>();
    const from = vi.fn<(table: string) => void>();

    const supabaseAdmin = createFakeSupabaseClient(async (input, init) => {
      from(postgrestRequestUrl(input).pathname.replace("/rest/v1/", ""));

      if (init?.method === "POST") {
        insert(await parsePostgrestJsonBody(init, z.json()));
      }

      return new Response(null, { status: 201 });
    });

    await appendEveAuditEvent({ supabaseAdmin, record: RECORD });

    expect(from).toHaveBeenCalledWith("eve_audit_events");
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_id: "verified-user",
        actor_profile_id: "00000000-0000-4000-8000-000000000003",
        identity_mode: "admin",
        evidence_summary: '{"releaseEnabled":false}',
        debug_metadata: { requestId: "request-1" },
        redaction_version: "eve-audit-v1",
      }),
    );
    expect(insert.mock.calls[0]?.[0]).not.toHaveProperty("prompt");
    expect(insert.mock.calls[0]?.[0]).not.toHaveProperty("raw_reasoning");
    expect(insert.mock.calls[0]?.[0]).not.toHaveProperty("payload");
  });

  it("requires both verified context and tenant before starting any read", async () => {
    const supabaseAdmin = createFakeSupabaseClient(async () => {
      throw new Error("no request before tenant scope is verified");
    });

    const from = vi.spyOn(supabaseAdmin, "from");
    // Each directive sits on the line above the invalid call, where the
    // error is (review 4650094408 on #2741).
    await expect(
      // @ts-expect-error callers must supply a verified context
      loadRecentEveAuditEvents({ tenantId: RECORD.tenantId, supabaseAdmin }),
    ).rejects.toThrow(/tenant scope/);
    await expect(
      // @ts-expect-error null is not a tenant scope
      loadRecentEveAuditEvents({ auth: AUTH, tenantId: null, supabaseAdmin }),
    ).rejects.toThrow(/tenant scope/);
    expect(from).not.toHaveBeenCalled();
  });

  it("maps recent audit rows for the authorized admin view", async () => {
    const result = {
      data: [
        {
          id: RECORD.id,
          run_id: null,
          tenant_id: RECORD.tenantId,
          actor_id: RECORD.actorId,
          actor_profile_id: RECORD.actorProfileId,
          actor_role: RECORD.actorRole,
          identity_mode: RECORD.identityMode,
          initiator_type: RECORD.initiatorType,
          initiator_id: RECORD.initiatorId,
          policy_id: RECORD.policyId,
          policy_status: RECORD.policyStatus,
          governance_state_version: RECORD.governanceStateVersion,
          action: RECORD.action,
          target: RECORD.target,
          result: RECORD.result,
          tool_name: null,
          subagent_name: null,
          model_role: RECORD.modelRole,
          evidence_summary: RECORD.evidenceSummary,
          change_summary: RECORD.changeSummary,
          decision_summary: RECORD.decisionSummary,
          debug_metadata: RECORD.debugMetadata,
          redaction_version: RECORD.redactionVersion,
          created_at: RECORD.createdAt,
        },
      ],
      error: null,
    };

    const requests: URL[] = [];

    const supabaseAdmin = createFakeSupabaseClient(async (input) => {
      requests.push(postgrestRequestUrl(input));

      return Response.json(result.data);
    });

    const events = await loadRecentEveAuditEvents({
      auth: AUTH,
      supabaseAdmin,
      tenantId: RECORD.tenantId,
      limit: 20,
    });

    expect(requests).toHaveLength(1);
    const params = requests[0]?.searchParams;
    expect(requests[0]?.pathname).toBe("/rest/v1/eve_audit_events");
    expect(params?.get("tenant_id")).toBe(`eq.${RECORD.tenantId}`);
    expect(params?.get("actor_profile_id")).toBe(`eq.${RECORD.actorProfileId}`);
    expect(params?.get("order")).toBe("created_at.desc");
    expect(params?.get("limit")).toBe("20");
    expect(events).toEqual([RECORD]);
  });
});
