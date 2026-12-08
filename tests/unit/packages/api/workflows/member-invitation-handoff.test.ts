import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  AuthMailStoreUnavailableError,
  handOffMemberInvitation,
  mintDispatchedInvitation,
} from "../../../../../packages/api/src/identity/auth-mail-store";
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

it("returns host_remapped when mint returns 42501 for a live unminted invitation whose Core host moved", async () => {
  const ref = {
    id: randomUUID(),
    tenantId: randomUUID(),
    invitationId: randomUUID(),
  };
  const inviter = randomUUID();
  const rpc = vi.fn(async (fn: string) => {
    if (fn === "mint_member_invitation")
      return {
        data: null,
        error: { code: "42501", message: "permission denied" },
      };
    if (fn === "read_member_invitation_dispatch")
      return {
        data: {
          status: "dispatched",
          dispatch_attempts: 1,
          last_error_code: null,
          inviter_user_id: inviter,
          host_remapped: true,
        },
        error: null,
      };
    return { data: null, error: { message: `unexpected ${fn}` } };
  });
  admin.mockReturnValue({ client: { rpc }, error: null });
  expect(await mintDispatchedInvitation(ref, 1)).toEqual({
    outcome: "host_remapped",
  });
  expect(rpc).toHaveBeenCalledWith("read_member_invitation_dispatch", {
    p_dispatch_id: ref.id,
    p_expected_tenant_id: ref.tenantId,
    p_invitation_id: ref.invitationId,
  });
});

it.each([
  [
    "revoked, expired, accepted, or already-minted invitation",
    {
      status: "dispatched",
      dispatch_attempts: 1,
      last_error_code: null,
      inviter_user_id: randomUUID(),
      host_remapped: false,
    },
  ],
  ["missing dispatch anchor", null],
])("returns null on 42501 for a %s", async (_label, rereadData) => {
  const ref = {
    id: randomUUID(),
    tenantId: randomUUID(),
    invitationId: randomUUID(),
  };
  const rpc = vi.fn(async (fn: string) => {
    if (fn === "mint_member_invitation")
      return {
        data: null,
        error: { code: "42501", message: "permission denied" },
      };
    if (fn === "read_member_invitation_dispatch")
      return { data: rereadData, error: null };
    return { data: null, error: { message: `unexpected ${fn}` } };
  });
  admin.mockReturnValue({ client: { rpc }, error: null });
  expect(await mintDispatchedInvitation(ref, 1)).toBeNull();
});

it("throws AuthMailStoreUnavailableError when rereading after a 42501 mint refusal fails", async () => {
  const ref = {
    id: randomUUID(),
    tenantId: randomUUID(),
    invitationId: randomUUID(),
  };
  const rpc = vi.fn(async (fn: string) => {
    if (fn === "mint_member_invitation")
      return {
        data: null,
        error: { code: "42501", message: "permission denied" },
      };
    return { data: null, error: { message: "db temporarily down" } };
  });
  admin.mockReturnValue({ client: { rpc }, error: null });
  await expect(mintDispatchedInvitation(ref, 1)).rejects.toBeInstanceOf(
    AuthMailStoreUnavailableError,
  );
});
