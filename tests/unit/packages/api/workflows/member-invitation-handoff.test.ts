import { SupabaseQuery } from "../../../../../packages/api/tests/fixtures/supabase-query";
import { randomUUID } from "node:crypto";
import { afterEach, assert, expect, test, vi } from "vitest";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  AuthMailStoreUnavailableError,
  handOffMemberInvitation,
  mintDispatchedInvitation,
  recordInvitationFailure,
} from "../../../../../packages/api/src/identity/auth-mail-store";
import { MEMBER_INVITATION_EVENT } from "../../../../../packages/api/src/workflows/events";

const admin = vi.hoisted(() => vi.fn());

vi.mock("@asym/database/supabase/admin", () => ({ getAdminClient: admin }));

afterEach(() => vi.restoreAllMocks());

test.each(["read", "claim", "send"])(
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
    const dispatch = vi.fn();

    if (failure === "claim") {
      dispatch.mockRejectedValue(new Error("private diagnostic"));
    } else {
      dispatch.mockResolvedValue({
        outcome: "failed",
        request: {},
        error: "private diagnostic",
      });
    }

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await handOffMemberInvitation(ref, { dispatchWithWorkClaim: dispatch });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[members] invitation_dispatch_deferred",
      { requestId: ref.id },
    );
  },
);

test("returns host_remapped when mint returns 42501 for a live unminted invitation whose Core host moved", async () => {
  const ref = {
    id: randomUUID(),
    tenantId: randomUUID(),
    invitationId: randomUUID(),
  };

  const inviter = randomUUID();

  const rpc = vi.fn(async (fn: string) => {
    if (fn === "mint_member_invitation") {
      return {
        data: null,
        error: { code: "42501", message: "permission denied" },
      };
    }

    if (fn === "read_member_invitation_dispatch") {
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
    }

    return { data: null, error: { message: `unexpected ${fn}` } };
  });

  admin.mockReturnValue({ client: { rpc }, error: null });
  await expect(mintDispatchedInvitation(ref, 1)).resolves.toEqual({
    outcome: "host_remapped",
  });
  expect(rpc).toHaveBeenCalledWith("read_member_invitation_dispatch", {
    p_dispatch_id: ref.id,
    p_expected_tenant_id: ref.tenantId,
    p_invitation_id: ref.invitationId,
  });
});

test.each([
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
    if (fn === "mint_member_invitation") {
      return {
        data: null,
        error: { code: "42501", message: "permission denied" },
      };
    }

    if (fn === "read_member_invitation_dispatch") {
      return { data: rereadData, error: null };
    }

    return { data: null, error: { message: `unexpected ${fn}` } };
  });

  admin.mockReturnValue({ client: { rpc }, error: null });
  await expect(mintDispatchedInvitation(ref, 1)).resolves.toBeNull();
});

test("throws AuthMailStoreUnavailableError when rereading after a 42501 mint refusal fails", async () => {
  const ref = {
    id: randomUUID(),
    tenantId: randomUUID(),
    invitationId: randomUUID(),
  };

  const rpc = vi.fn(async (fn: string) => {
    if (fn === "mint_member_invitation") {
      return {
        data: null,
        error: { code: "42501", message: "permission denied" },
      };
    }

    return { data: null, error: { message: "db temporarily down" } };
  });

  admin.mockReturnValue({ client: { rpc }, error: null });
  await expect(mintDispatchedInvitation(ref, 1)).rejects.toBeInstanceOf(
    AuthMailStoreUnavailableError,
  );
});

test("recovers and mints when a live unminted invitation remaps A -> B -> A between 42501 mint and reread", async () => {
  const ref = {
    id: randomUUID(),
    tenantId: randomUUID(),
    invitationId: randomUUID(),
  };

  const inviter = randomUUID();

  const mintedPayload = {
    outcome: "minted" as const,
    tenant_id: ref.tenantId,
    invitation_id: ref.invitationId,
    submission_id: ref.id,
    email: "invited@example.test",
    host: "staff.asymmetric.al",
    surface: "staff" as const,
    inviter_user_id: inviter,
    selector: "s".repeat(32),
    verifier: "v".repeat(43),
    expires_at: "2030-01-01T00:00:00Z",
  };

  let mintCalls = 0;

  const rpc = vi.fn(async (fn: string) => {
    if (fn === "mint_member_invitation") {
      mintCalls += 1;

      if (mintCalls === 1) {
        return {
          data: null,
          error: { code: "42501", message: "permission denied" },
        };
      }

      return { data: mintedPayload, error: null };
    }

    if (fn === "read_member_invitation_dispatch") {
      return {
        data: {
          status: "dispatched",
          dispatch_attempts: 1,
          last_error_code: null,
          inviter_user_id: inviter,
          host_remapped: false,
        },
        error: null,
      };
    }

    return { data: null, error: { message: `unexpected ${fn}` } };
  });

  admin.mockReturnValue({ client: { rpc }, error: null });
  await expect(mintDispatchedInvitation(ref, 1)).resolves.toEqual(
    mintedPayload,
  );
  expect(mintCalls).toBe(2);
});

test("returns host_remapped when a flapping host remaps A -> B -> A -> B across the retry", async () => {
  const ref = {
    id: randomUUID(),
    tenantId: randomUUID(),
    invitationId: randomUUID(),
  };

  const inviter = randomUUID();
  let readCalls = 0;

  const rpc = vi.fn(async (fn: string) => {
    if (fn === "mint_member_invitation") {
      return {
        data: null,
        error: { code: "42501", message: "permission denied" },
      };
    }

    if (fn === "read_member_invitation_dispatch") {
      readCalls += 1;

      return {
        data: {
          status: "dispatched",
          dispatch_attempts: 1,
          last_error_code: null,
          inviter_user_id: inviter,
          host_remapped: readCalls >= 2,
        },
        error: null,
      };
    }

    return { data: null, error: { message: `unexpected ${fn}` } };
  });

  admin.mockReturnValue({ client: { rpc }, error: null });
  await expect(mintDispatchedInvitation(ref, 1)).resolves.toEqual({
    outcome: "host_remapped",
  });
  expect(readCalls).toBe(2);
});

test.each(["pending", "dispatched", "failed"] as const)(
  "records invitation failure on %s dispatch rows without overwriting terminal or already-recorded rows",
  async (status) => {
    const ref = {
      id: randomUUID(),
      tenantId: randomUUID(),
      invitationId: randomUUID(),
    };

    type DispatchRow = {
      id: string;
      tenant_id: string;
      subject_id: string;
      subject_type: string;
      product_area: string;
      workflow_name: string;
      status: string;
      last_error_code: string | null;
    };

    const rows: DispatchRow[] = [
      {
        id: ref.id,
        tenant_id: ref.tenantId,
        subject_id: ref.invitationId,
        subject_type: "membership_invitation",
        product_area: "identity",
        workflow_name: MEMBER_INVITATION_EVENT,
        status,
        last_error_code: null,
      },
      {
        id: ref.id,
        tenant_id: ref.tenantId,
        subject_id: ref.invitationId,
        subject_type: "membership_invitation",
        product_area: "identity",
        workflow_name: MEMBER_INVITATION_EVENT,
        status: "dead_letter",
        last_error_code: null,
      },
      {
        id: ref.id,
        tenant_id: ref.tenantId,
        subject_id: ref.invitationId,
        subject_type: "membership_invitation",
        product_area: "identity",
        workflow_name: MEMBER_INVITATION_EVENT,
        status,
        last_error_code: "invitation_sender_unready",
      },
    ];

    const client = {
      from: (table: string) => {
        expect(table).toBe("workflow_dispatch_requests");

        return {
          update: (patch: Partial<DispatchRow>) => {
            const filters: ((row: DispatchRow) => boolean)[] = [];

            class DispatchUpdate extends SupabaseQuery<{ error: null }> {
              eq(col: keyof DispatchRow, value: unknown) {
                filters.push((row) => row[col] === value);

                return this;
              }
              in(col: keyof DispatchRow, values: readonly unknown[]) {
                filters.push((row) => values.includes(row[col]));

                return this;
              }
              is(col: keyof DispatchRow, value: unknown) {
                filters.push((row) => row[col] === value);

                return this;
              }
              protected async result() {
                for (const row of rows) {
                  if (filters.every((keep) => keep(row))) {
                    Object.assign(row, patch);
                  }
                }

                return { error: null };
              }
            }

            return new DispatchUpdate();
          },
        };
      },
    };

    admin.mockReturnValue({ client, error: null });
    await recordInvitationFailure(ref, "invitation_reissue_required");
    const row1 = rows[0];
    assert.isDefined(row1);
    expect(row1.last_error_code).toBe("invitation_reissue_required");
    const row2 = rows[1];
    assert.isDefined(row2);
    expect(row2.last_error_code).toBeNull();
    const row3 = rows[2];
    assert.isDefined(row3);
    expect(row3.last_error_code).toBe("invitation_sender_unready");
  },
);
