import { z } from "zod";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, assert, expect, test, vi } from "vitest";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  AuthMailStoreUnavailableError,
  handOffMemberInvitation,
  mintDispatchedInvitation,
  recordInvitationFailure,
} from "../../../../../packages/api/src/identity/auth-mail-store";
import { MEMBER_INVITATION_EVENT } from "../../../../../packages/api/src/workflows/events";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
});

afterAll(() => vi.unstubAllEnvs());

const transport = vi.fn<typeof fetch>();

function offline(handle: (url: URL, request: Request) => Promise<Response>) {
  transport.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (
      url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
      request.headers.get("authorization") !== "Bearer offline-admin"
    ) {
      throw new Error("Unexpected invitation client");
    }

    return await handle(url, request);
  });
  vi.stubGlobal("fetch", transport);
}

function commands(
  rpc: (
    name: string,
    args: unknown,
  ) => Promise<{ data: unknown; error: unknown }>,
) {
  offline(async (url, request) => {
    if (
      request.method !== "POST" ||
      !url.pathname.startsWith("/rest/v1/rpc/")
    ) {
      throw new Error("Expected invitation command");
    }

    const name = z
      .enum(["mint_member_invitation", "read_member_invitation_dispatch"])
      .parse(url.pathname.slice("/rest/v1/rpc/".length));

    const { data, error } = await rpc(name, await request.json());

    return Response.json(error ?? data, { status: error === null ? 200 : 400 });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type === "rejected") {
      throw new Error("Unexpected invitation request", { cause: result.value });
    }
  }
});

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

    offline(async (url, request) => {
      if (
        request.method !== "GET" ||
        url.pathname !== "/rest/v1/workflow_dispatch_requests"
      ) {
        throw new Error("Expected invitation read");
      }

      const query = client
        .from("workflow_dispatch_requests")
        .select(z.string().parse(url.searchParams.get("select")));

      for (const [column, value] of url.searchParams) {
        if (column === "select") {
          continue;
        }

        if (!value.startsWith("eq.")) {
          throw new Error("Expected dispatch equality");
        }

        query.eq(column, value.slice(3));
      }

      const { data, error } = await query;

      return Response.json(error ?? data, { status: error ? 400 : 200 });
    });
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
          live_unminted: true,
        },
        error: null,
      };
    }

    return { data: null, error: { message: `unexpected ${fn}` } };
  });

  commands(rpc);
  await expect(mintDispatchedInvitation(ref, 1)).resolves.toEqual({
    outcome: "host_remapped",
  });
  expect(rpc).toHaveBeenCalledWith("read_member_invitation_dispatch", {
    p_dispatch_id: ref.id,
    p_expected_tenant_id: ref.tenantId,
    p_invitation_id: ref.invitationId,
  });
});

const outstanding = {
  status: "dispatched",
  dispatch_attempts: 1,
  last_error_code: null,
  inviter_user_id: randomUUID(),
  host_remapped: false,
  live_unminted: true,
};

test.each([
  [
    "revoked, expired, accepted, or already-minted invitation",
    { ...outstanding, live_unminted: false },
    null,
  ],
  ["missing dispatch anchor", null, null],
  ["new dispatch attempt", { ...outstanding, dispatch_attempts: 2 }, null],
  [
    "stopped dispatch",
    { ...outstanding, last_error_code: "invitation_sender_unready" },
    { outcome: "stopped" },
  ],
  ["live unminted invitation", outstanding, { outcome: "mint_refused" }],
])("classifies 42501 for a %s", async (_label, rereadData, expected) => {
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

  commands(rpc);
  await expect(mintDispatchedInvitation(ref, 1)).resolves.toEqual(expected);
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

  commands(rpc);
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
          live_unminted: true,
        },
        error: null,
      };
    }

    return { data: null, error: { message: `unexpected ${fn}` } };
  });

  commands(rpc);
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
          live_unminted: true,
        },
        error: null,
      };
    }

    return { data: null, error: { message: `unexpected ${fn}` } };
  });

  commands(rpc);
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

    offline(async (url, request) => {
      if (
        request.method !== "PATCH" ||
        url.pathname !== "/rest/v1/workflow_dispatch_requests"
      ) {
        throw new Error("Expected invitation update");
      }

      const patch = z
        .strictObject({ last_error_code: z.string() })
        .parse(await request.json());

      const conditions = [...url.searchParams].map(([name, value]) => {
        const column = z
          .enum([
            "id",
            "tenant_id",
            "subject_id",
            "subject_type",
            "product_area",
            "workflow_name",
            "status",
            "last_error_code",
          ])
          .parse(name);

        if (value.startsWith("eq.")) {
          return (row: DispatchRow) => row[column] === value.slice(3);
        }

        if (value === "is.null") {
          return (row: DispatchRow) => row[column] === null;
        }

        if (
          column === "status" &&
          value.startsWith("in.(") &&
          value.endsWith(")")
        ) {
          const allowed = value.slice(4, -1).split(",");

          return (row: DispatchRow) => allowed.includes(row.status);
        }

        throw new Error("Unexpected dispatch filter");
      });

      for (const row of rows) {
        if (conditions.every((matches) => matches(row))) {
          Object.assign(row, patch);
        }
      }

      return new Response(null, { status: 204 });
    });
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
