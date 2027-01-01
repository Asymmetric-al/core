import { NextRequest } from "next/server";
import type { OperationContext } from "../../../../../packages/api/src/shared/with-operation";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";
import { readWorkflowSummaries } from "../../../../../packages/api/src/admin/workflows/summaries";

import { postgrestRequestUrl } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { strictReadFetch } from "../admin/organization-funds-fixture";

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

export function summaries(
  sessionClient: OperationContext["sessionClient"],
  allowPartial = true,
) {
  const request = new NextRequest(
    allowPartial
      ? "https://admin.example.test/api/admin/workflows/summaries?allowPartial=1"
      : "https://admin.example.test/api/admin/workflows/summaries",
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

export function summaryReadFetch(
  ...args: Parameters<typeof strictReadFetch>
): typeof fetch {
  const [tables, select, rpc] = args;

  const email = z.object({ inboundEmailId: z.string() });

  const audits = tables.support_audit_log?.map((row, index) => ({
    ...row,
    id: `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, "0")}`,
    inbound_email_id:
      email.safeParse(row.metadata).data?.inboundEmailId ?? null,
  }));

  const read = strictReadFetch(
    { ...tables, support_audit_log: audits ?? [] },
    select,
    rpc,
  );

  return (input, init) => {
    const url = postgrestRequestUrl(input);

    if (
      url.pathname === "/rest/v1/rpc/admin_inbound_processing_issues" ||
      url.pathname === "/rest/v1/rpc/read_support_mail_status"
    ) {
      return Promise.resolve(Response.json([]));
    }

    if (url.pathname === "/rest/v1/support_audit_log") {
      const path = "metadata->>inboundEmailId";
      const filter = url.searchParams.get(path);

      if (!filter?.startsWith("in.(") || !url.searchParams.has("created_at")) {
        throw new Error(
          "Expected an email and time bound on the routing audit",
        );
      }

      url.searchParams.delete(path);
      url.searchParams.set("inbound_email_id", filter);
    }

    if (
      url.pathname === "/rest/v1/support_audit_log" ||
      url.pathname === "/rest/v1/support_messages"
    ) {
      url.searchParams.set(
        "limit",
        String(Math.min(1000, Number(url.searchParams.get("limit") ?? 1000))),
      );
    }

    return read(url, init);
  };
}
