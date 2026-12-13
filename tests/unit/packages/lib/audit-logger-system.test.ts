import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpcMock, createAdminClientMock } = vi.hoisted(() => {
  const rpc = vi.fn().mockResolvedValue({ data: "audit-1", error: null });

  return {
    rpcMock: rpc,
    createAdminClientMock: vi.fn(() => ({ rpc })),
  };
});

vi.mock("@asym/database/supabase/admin", () => ({
  createAdminClient: createAdminClientMock,
}));

import { createAuditLogger } from "../../../../packages/lib/audit/logger";

const CONTEXT = {
  tenantId: "tenant-1",
  userId: "user-1",
  email: null,
  profileId: "profile-1",
  memberships: [],
  role: "admin",
  isAuthenticated: true,
  assignment: {
    assignmentId: "membership-1",
    userId: "user-1",
    tenantId: "tenant-1",
    membershipRole: "staff",
    staffRole: "finance",
    isTenantAdmin: false,
    revision: "rev-1",
  },
} as const;

function request() {
  return new Request("https://example.test", {
    method: "POST",
    headers: { "user-agent": "vitest" },
    body: JSON.stringify({ userId: "other", tenantId: "other-tenant" }),
  });
}

beforeEach(() => {
  rpcMock.mockClear();
  createAdminClientMock.mockClear();
});

describe("createAuditLogger export audit (AL-2677 WP4b Wave 3 ruling 2)", () => {
  it("records the export through record_export_audit with the selected membership and the session actor, not a body identity", async () => {
    await createAuditLogger(CONTEXT as never, request()).logExport(
      "crm_export_created",
      "crm_report",
      "donors",
      { rows: 3 },
    );

    expect(rpcMock).toHaveBeenCalledWith("record_export_audit", {
      p_membership_id: "membership-1",
      p_actor_user_id: "user-1",
      p_action: "crm_export_created",
      p_resource_type: "crm_report",
      p_resource_id: "donors",
      p_details: { rows: 3 },
      p_ip_address: null,
      p_user_agent: "vitest",
    });
  });

  it("refuses an export audit without a selected membership before touching the database", async () => {
    const { assignment: _assignment, ...withoutAssignment } = CONTEXT;
    await expect(
      createAuditLogger(withoutAssignment as never, request()).logExport(
        "support_report_exported",
        "support_report",
      ),
    ).rejects.toThrow(/^Audit write failed$/);
    expect(createAdminClientMock).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("refuses the export if the audit command fails without disclosing the database message", async () => {
    rpcMock.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "private note" },
    });
    await expect(
      createAuditLogger(CONTEXT as never, request()).logExport(
        "crm_export_created",
        "crm_report",
      ),
    ).rejects.toThrow(/^Audit write failed$/);
  });
});
