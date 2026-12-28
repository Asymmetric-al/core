import { NextRequest } from "next/server";
import type { OperationContext } from "../../../../../packages/api/src/shared/with-operation";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";
import { readWorkflowSummaries } from "../../../../../packages/api/src/admin/workflows/summaries";

export const rows = [
  {
    dispatch_request_id: "dispatch-1",
    product_area: "giving",
    workflow_name: "receipt",
    subject_type: "donation",
    subject_id: "donation-1",
    state: "failed",
    attempts: 3,
    last_error_code: "provider_down",
    created_at: "2026-12-01T00:00:00.000Z",
    dispatched_at: null,
  },
];

export function summaries(sessionClient: OperationContext["sessionClient"]) {
  const request = new NextRequest(
    "https://admin.example.test/api/admin/workflows/summaries?allowPartial=1",
  );

  const auth: OperationContext["auth"] = {
    tenantId: "tenant-1",
    userId: "user-1",
    profileId: "profile-1",
    email: null,
    isAuthenticated: true,
    role: "admin",
    memberships: membershipsForRole("admin", "tenant-1"),
  };

  return readWorkflowSummaries({
    sessionClient,
    auth,
    request,
    requestId: "req-1",
    audit: createAuditLogger(auth, request),
    isPlatformOperator: async () => false,
  });
}
