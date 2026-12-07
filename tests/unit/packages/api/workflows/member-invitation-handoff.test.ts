import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { handOffMemberInvitation } from "../../../../../packages/api/src/identity/auth-mail-store";
import { MEMBER_INVITATION_EVENT } from "../../../../../packages/api/src/workflows/events";
import * as ledger from "../../../../../packages/api/src/workflows/ledger";
const admin = vi.hoisted(() => vi.fn());
vi.mock("@asym/database/supabase/admin", () => ({ getAdminClient: admin }));
afterEach(() => vi.restoreAllMocks());
it.each(["read", "claim", "send"])(
  "reports a deferred %s using only the dispatch ID",
  async (failure) => {
    const ref = {
      id: randomUUID(),
      tenantId: randomUUID(),
      invitationId: randomUUID(),
    };
    const client = strictTableClient(
      {
        workflow_dispatch_requests: [
          {
            id: ref.id,
            tenant_id: ref.tenantId,
            subject_id: ref.invitationId,
            subject_type: "membership_invitation",
            workflow_name: MEMBER_INVITATION_EVENT,
            product_area: "identity",
            status: "pending",
            dispatch_attempts: 0,
            context: {},
          },
        ],
      },
      failure === "read"
        ? {
            failures: {
              workflow_dispatch_requests: { message: "private diagnostic" },
            },
          }
        : {},
    );
    admin.mockReturnValue({ client, error: null });
    const dispatch = vi.spyOn(ledger, "dispatchWithWorkClaim");
    if (failure === "claim")
      dispatch.mockRejectedValue(new Error("private diagnostic"));
    else
      dispatch.mockResolvedValue({
        outcome: "failed",
        request: {} as ledger.WorkflowDispatchRequest,
        error: "private diagnostic",
      });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await handOffMemberInvitation(ref);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[members] invitation_dispatch_deferred",
      { requestId: ref.id },
    );
  },
);
