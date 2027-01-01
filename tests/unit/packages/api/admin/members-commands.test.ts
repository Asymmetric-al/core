import { serviceClient } from "./staff-clients";
import { staffRpc } from "./staff-requests";
import { createAuthRequests } from "../../../auth/next-auth-request";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import type { handOffMemberInvitation } from "../../../../../packages/api/src/identity/auth-mail-store";
import { getCurrentScope } from "@sentry/nextjs";

import { isObjectValue } from "../../../../../packages/auth/guards";
import { z } from "zod";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  membershipInvitationListSchema,
  membershipInvitationSummarySchema,
  readableCreatedMembershipInvitationSchema,
} from "../../../../../packages/api/src/admin/members/invitation-answer";
import {
  GET as invitationsGET,
  createMemberInvitationPost,
} from "../../../../../packages/api/src/admin/members/invitations";
import { POST as revokeMembershipPOST } from "../../../../../packages/api/src/admin/members/revoke";
import { POST as revokeInvitationPOST } from "../../../../../packages/api/src/admin/members/revoke-invitation";
import { POST as changeRolePOST } from "../../../../../packages/api/src/admin/members/role";
import { GET as usersGET } from "../../../../../packages/api/src/admin/users";

import { callerFetch, callerHeaders } from "./organization-funds-fixture";
import type { AuthContext } from "../../../../../packages/auth/context";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const ADMIN_ROW = "00000000-0000-4000-8000-00000000a0a1";
const STAFF_ROW = "00000000-0000-4000-8000-00000000a0a2";
const TARGET_ROW = "00000000-0000-4000-8000-00000000a0a3";
const INV_ID = "00000000-0000-4000-8000-00000000b0b1";

const queuedAnswer = z.object({
  delivery: z.string(),
  invitePath: z.unknown().optional(),
});

const handoffAnswer = z.object({ handoffUrl: z.string() });

type MemberReply = Promise<{ data: unknown; error?: unknown }>;

const h = {
  session:
    vi.fn<
      () => Promise<{ rpc: (name: string, args: unknown) => MemberReply }>
    >(),
  auditLog: vi.fn(),
  dispatch: vi.fn<typeof handOffMemberInvitation>(),
};

const captured = vi.spyOn(getCurrentScope(), "captureException");

afterAll(() => captured.mockRestore());

const requests = createAuthRequests();

async function invitationsPOST(
  request: NextRequest,
  issue?: Parameters<typeof createMemberInvitationPost>[1],
) {
  const post = createMemberInvitationPost(h.dispatch, issue);

  const response = await requests.inRequest(request, () =>
    runWithOperationResources(
      {
        getAdminClient: serviceClient,
        createAuditLogger: () => ({ logExport: h.auditLog, log: h.auditLog }),
      },
      () => post(request),
    ),
  );

  await requests.settle();

  return response;
}

function makeAuth(
  membershipRole: "staff" | "missionary" | "donor",
  opts?: {
    staffRole?: "development" | "finance" | null;
    isTenantAdmin?: boolean;
  },
) {
  const isTenantAdmin = opts?.isTenantAdmin ?? false;

  const staffRole =
    membershipRole === "staff" ? (opts?.staffRole ?? "development") : null;

  const assignmentId = isTenantAdmin ? ADMIN_ROW : STAFF_ROW;

  return {
    userId: "00000000-0000-4000-9000-000000000001",
    email: "member@example.org",
    tenantId: TENANT,
    role: isTenantAdmin ? "admin" : membershipRole,
    memberships: [
      {
        tenantId: TENANT,
        role: membershipRole,
        staffRole,
        isActive: true,
        isTenantAdmin,
      },
    ],
    assignment: {
      assignmentId,
      userId: "00000000-0000-4000-9000-000000000001",
      tenantId: TENANT,
      revision: "1",
      membershipRole,
      staffRole,
      isTenantAdmin,
    },
    assignmentDenial: null,
    profileId: "00000000-0000-4000-8000-000000000001",
    isAuthenticated: true,
  } satisfies AuthContext;
}

let current = makeAuth("staff");
const transport = vi.fn<typeof fetch>();

function selectMember(member: ReturnType<typeof makeAuth>) {
  current = member;
  const assignment = member.assignment;
  transport.mockImplementation(
    callerFetch(
      {
        ...assignment,
        profileId: member.profileId,
        email: member.email,
        role: assignment.membershipRole,
      },
      async (url, request) => {
        if (url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL) {
          throw new Error("Unexpected member destination");
        }

        if (
          url.pathname === "/rest/v1/rpc/tenant_member_directory" &&
          request.method === "POST" &&
          url.searchParams.get("limit") === "50" &&
          url.searchParams.get("offset") === "0" &&
          url.searchParams.get("order") ===
            "display_name.asc.nullslast,membership_id.asc"
        ) {
          const args = z
            .object({ p_tenant_id: z.literal(TENANT) })
            .strict()
            .parse(await request.json());

          const { rpc } = await h.session();
          const result = await rpc("tenant_member_directory", args);

          return Response.json(result.data);
        }

        return await staffRpc(
          url,
          request,
          member.userId,
          TENANT,
          async (name, args) => {
            if (
              ![
                "tenant_membership_invitations_list",
                "tenant_membership_invitations",
                "create_member_invitation",
                "revoke_membership_invitation",
                "change_membership_role",
                "revoke_membership",
              ].includes(name)
            ) {
              throw new Error(`Unexpected member RPC ${name}`);
            }

            const { rpc } = await h.session();
            const result = await rpc(name, args);

            return { data: result.data, error: result.error ?? null };
          },
        );
      },
      "member-command-fixture",
    ),
  );
  vi.stubGlobal("fetch", transport);
}

function memberHeaders() {
  const assignment = current.assignment;

  return {
    ...callerHeaders(
      {
        ...assignment,
        role: assignment.membershipRole,
        profileId: current.profileId,
        email: current.email,
      },
      "member-command-fixture",
    ),
    "x-asym-name-tenant": "core",
  };
}

afterEach(() => {
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected member transport", { cause: result.value });
    }
  }
});

function jsonRequest(path: string, body: unknown) {
  return new NextRequest(`https://admin.asymmetric.al${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...memberHeaders(),
    },
    body: JSON.stringify(
      path === "/api/admin/members/invitations" && isObjectValue(body)
        ? { issuanceKey: ADMIN_ROW, ...body }
        : body,
    ),
  });
}

describe("AL-2676 WP3c item 7: member directory access and member management command routes", () => {
  beforeEach(() => {
    h.session.mockReset();

    captured.mockClear();
    h.auditLog.mockReset();
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    h.dispatch.mockClear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("R3: opens GET /api/admin/users to all live staff assignments and refuses missionary and donor sessions", async () => {
    const directory = vi.fn().mockResolvedValue({ data: [], error: null });
    h.session.mockResolvedValue({ rpc: directory });

    selectMember(makeAuth("staff", { isTenantAdmin: false }));

    const staffRes = await usersGET(
      new NextRequest("https://admin.example.test/api/admin/users?limit=50", {
        headers: memberHeaders(),
      }),
    );

    expect(staffRes.status).toBe(200);
    expect(directory).toHaveBeenCalledExactlyOnceWith(
      "tenant_member_directory",
      { p_tenant_id: TENANT },
    );

    for (const deniedRole of ["missionary", "donor"] as const) {
      selectMember(makeAuth(deniedRole));

      const deniedRes = await usersGET(
        new NextRequest("https://admin.example.test/api/admin/users?limit=50", {
          headers: memberHeaders(),
        }),
      );

      expect(deniedRes.status, deniedRole).toBe(403);
    }

    expect(directory).toHaveBeenCalledOnce();
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("refuses a non-admin staff member on every member-management route", async () => {
    selectMember(makeAuth("staff", { isTenantAdmin: false }));

    const rpc = vi
      .fn()
      .mockResolvedValue({ data: { changed: true }, error: null });

    h.session.mockResolvedValue({ rpc });

    expect(
      (
        await invitationsGET(
          new NextRequest(
            "https://admin.example.test/api/admin/members/invitations",
            { headers: memberHeaders() },
          ),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await invitationsPOST(
          jsonRequest("/api/admin/members/invitations", {
            email: "new@example.org",
            role: "staff",
            staffRole: "finance",
            isTenantAdmin: false,
            reason: "Onboarding",
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await revokeInvitationPOST(
          jsonRequest(`/api/admin/members/invitations/${INV_ID}/revoke`, {
            reason: "Mistyped",
          }),
          { params: Promise.resolve({ invitationId: INV_ID }) },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await changeRolePOST(
          jsonRequest("/api/admin/members/role", {
            membershipId: TARGET_ROW,
            role: "staff",
            staffRole: "finance",
            isTenantAdmin: false,
            reason: "Reassigned",
            expectedUpdatedAt: "2026-11-23T09:00:00.000Z",
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await revokeMembershipPOST(
          jsonRequest("/api/admin/members/revoke", {
            membershipId: TARGET_ROW,
            reason: "Departed",
          }),
        )
      ).status,
      "revoking a membership requires people.manage_members",
    ).toBe(403);

    expect(rpc).not.toHaveBeenCalled();
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("executes invite, list invitations, revoke invitation, change role (with p_expected_updated_at), and revoke membership on sessionClient for admins", async () => {
    selectMember(makeAuth("staff", { isTenantAdmin: true }));

    const rpc = vi.fn(async (fn: string) => {
      if (fn === "tenant_membership_invitations_list") {
        return {
          data: [
            {
              id: INV_ID,
              tenant_id: TENANT,
              email: "new@example.org",
              role: "staff",
              staff_role: "finance",
              is_tenant_admin: false,
              purpose: "member_invite",
              delivery_mode: "email",
              status: "issued",
              expires_at: "2026-11-30T00:00:00.000Z",
              created_at: "2026-11-23T00:00:00.000Z",
              revoked_at: null,
              revocation_reason: null,
            },
          ],
          error: null,
        };
      }

      if (fn === "create_member_invitation") {
        return {
          data: {
            invitation_id: INV_ID,
            tenant_id: TENANT,
            outcome: "queued",
            dispatch_id: TARGET_ROW,
            selector: "a".repeat(32),
            verifier: "b".repeat(43),
            expires_at: "2026-11-30T00:00:00.000Z",
            role: "staff",
            staff_role: "finance",
            is_tenant_admin: false,
          },
          error: null,
        };
      }

      if (fn === "revoke_membership_invitation") {
        return {
          data: {
            invitation_id: INV_ID,
            tenant_id: TENANT,
            status: "revoked",
            revoked_at: "2026-11-23T09:05:00.000Z",
          },
          error: null,
        };
      }

      if (fn === "change_membership_role") {
        return {
          data: {
            changed: true,
            tenant_id: TENANT,
            user_id: "00000000-0000-4000-9000-000000000002",
            membership_id: TARGET_ROW,
            previous_membership_id: TARGET_ROW,
            role: "staff",
            staff_role: "hr",
            is_tenant_admin: true,
            updated_at: "2026-11-23T09:06:00.000Z",
          },
          error: null,
        };
      }

      if (fn === "revoke_membership") {
        return {
          data: {
            changed: true,
            tenant_id: TENANT,
            user_id: "00000000-0000-4000-9000-000000000002",
            membership_id: TARGET_ROW,
            revoked_at: "2026-11-23T09:07:00.000Z",
          },
          error: null,
        };
      }

      throw new Error(`unexpected rpc ${fn}`);
    });

    h.session.mockResolvedValue({ rpc });

    const listRes = await invitationsGET(
      new NextRequest(
        "https://admin.example.test/api/admin/members/invitations",
        { headers: memberHeaders() },
      ),
    );

    expect(listRes.status).toBe(200);
    expect(
      membershipInvitationListSchema.parse(await listRes.json()).invitations,
    ).toHaveLength(1);

    const inviteRes = await invitationsPOST(
      jsonRequest("/api/admin/members/invitations", {
        email: "new@example.org",
        role: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
        reason: "Onboarding",
      }),
    );

    expect(inviteRes.status).toBe(201);
    expect(inviteRes.headers.get("cache-control")).toBe(
      "private, no-store, no-transform, max-age=0",
    );
    expect(inviteRes.headers.get("cdn-cache-control")).toBe("no-store");
    expect(inviteRes.headers.get("vercel-cdn-cache-control")).toBe("no-store");
    expect(inviteRes.headers.get("referrer-policy")).toBe("no-referrer");
    const invitedBody: unknown = await inviteRes.json();
    const invited = queuedAnswer.parse(invitedBody);
    expect(invited).toMatchObject({ delivery: "queued" });
    expect(invited.invitePath).toBeUndefined();
    expect(JSON.stringify(invitedBody)).not.toContain("b".repeat(43));

    const revInvRes = await revokeInvitationPOST(
      jsonRequest(`/api/admin/members/invitations/${INV_ID}/revoke`, {
        reason: "Mistyped",
      }),
      { params: Promise.resolve({ invitationId: INV_ID }) },
    );

    expect(revInvRes.status).toBe(200);

    const roleRes = await changeRolePOST(
      jsonRequest("/api/admin/members/role", {
        membershipId: TARGET_ROW,
        role: "staff",
        staffRole: "hr",
        isTenantAdmin: true,
        reason: "Co-admin promotion",
        expectedUpdatedAt: "2026-11-23T09:00:00.000Z",
      }),
    );

    expect(roleRes.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("change_membership_role", {
      p_tenant_id: TENANT,
      p_membership_id: TARGET_ROW,
      p_role: "staff",
      p_staff_role: "hr",
      p_is_tenant_admin: true,
      p_reason: "Co-admin promotion",
      p_expected_updated_at: "2026-11-23T09:00:00.000Z",
    });

    const revMemRes = await revokeMembershipPOST(
      jsonRequest("/api/admin/members/revoke", {
        membershipId: TARGET_ROW,
        reason: "Departed",
      }),
    );

    expect(revMemRes.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("revoke_membership", {
      p_tenant_id: TENANT,
      p_membership_id: TARGET_ROW,
      p_reason: "Departed",
    });
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("maps optimistic concurrency conflict (40001) to HTTP 409 and rejects missing expectedUpdatedAt with 400", async () => {
    selectMember(makeAuth("staff", { isTenantAdmin: true }));

    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: {
        code: "40001",
        message:
          "This membership was changed by someone else; reload and try again",
      },
    });

    h.session.mockResolvedValue({ rpc });

    const missingTs = await changeRolePOST(
      jsonRequest("/api/admin/members/role", {
        membershipId: TARGET_ROW,
        role: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
        reason: "No timestamp",
      }),
    );

    expect(missingTs.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();

    const conflict = await changeRolePOST(
      jsonRequest("/api/admin/members/role", {
        membershipId: TARGET_ROW,
        role: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
        reason: "Stale timestamp",
        expectedUpdatedAt: "2026-11-23T09:00:00.000Z",
      }),
    );

    expect(conflict.status).toBe(409);
    await expect(conflict.json()).resolves.toMatchObject({
      code: "CONCURRENT_MODIFICATION",
    });
  });

  it("R13: marks invite responses private/no-store for browser and CDN and never writes raw verifier or link to logs, Sentry, or error bodies", async () => {
    const sentinelSelector = `r13sel${"a".repeat(26)}`;
    const sentinelVerifier = `r13ver${"b".repeat(37)}`;
    const sentinelLink = `/invite/${sentinelSelector}#${sentinelVerifier}`;

    const consoleSpies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "info").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "debug").mockImplementation(() => {}),
    ];

    try {
      selectMember(makeAuth("staff", { isTenantAdmin: true }));
      h.session.mockResolvedValue({
        rpc: vi.fn().mockResolvedValue({
          data: {
            invitation_id: INV_ID,
            tenant_id: TENANT,
            outcome: "queued",
            dispatch_id: TARGET_ROW,
            selector: sentinelSelector,
            verifier: sentinelVerifier,
            expires_at: "2026-11-30T00:00:00.000Z",
            role: "staff",
            staff_role: "finance",
            is_tenant_admin: false,
          },
          error: null,
        }),
      });

      const okRes = await invitationsPOST(
        jsonRequest("/api/admin/members/invitations", {
          email: "r13@example.org",
          role: "staff",
          staffRole: "finance",
          isTenantAdmin: false,
          reason: "R13 privacy proof",
        }),
      );

      expect(okRes.status).toBe(201);
      expect(okRes.headers.get("cache-control")).toBe(
        "private, no-store, no-transform, max-age=0",
      );
      expect(okRes.headers.get("cdn-cache-control")).toBe("no-store");
      expect(okRes.headers.get("vercel-cdn-cache-control")).toBe("no-store");
      expect(okRes.headers.get("referrer-policy")).toBe("no-referrer");
      const okPayloadBody: unknown = await okRes.json();
      const okPayload = queuedAnswer.parse(okPayloadBody);
      expect(okPayload.invitePath).toBeUndefined();
      expect(okPayload.delivery).toBe("queued");
      expect(JSON.stringify(okPayloadBody)).not.toContain(sentinelVerifier);

      const crash = vi.fn(async () => {
        throw new Error(
          `unexpected rpc crash with ${sentinelVerifier} and ${sentinelLink}`,
        );
      });

      const thrownRes = await invitationsPOST(
        jsonRequest("/api/admin/members/invitations", {
          email: "r13@example.org",
          role: "staff",
          staffRole: "finance",
          isTenantAdmin: false,
          reason: "R13 thrown crash proof",
        }),
        crash,
      );

      expect(crash).toHaveBeenCalledOnce();

      expect(thrownRes.status).toBe(500);
      const thrownText = await thrownRes.text();
      expect(thrownText).not.toContain(sentinelVerifier);
      expect(thrownText).not.toContain(sentinelLink);

      h.session.mockResolvedValue({
        rpc: vi.fn().mockResolvedValue({
          data: null,
          error: {
            code: "XX000",
            message: `db failure echoing ${sentinelVerifier} and ${sentinelLink}`,
          },
        }),
      });

      const rpcErrRes = await invitationsPOST(
        jsonRequest("/api/admin/members/invitations", {
          email: "r13@example.org",
          role: "staff",
          staffRole: "finance",
          isTenantAdmin: false,
          reason: "R13 rpc 500 proof",
        }),
      );

      expect(rpcErrRes.status).toBe(503);
      expect(rpcErrRes.headers.get("cache-control")).toBe(
        "private, no-store, no-transform, max-age=0",
      );
      expect(rpcErrRes.headers.get("cdn-cache-control")).toBe("no-store");
      const rpcErrText = await rpcErrRes.text();
      expect(rpcErrText).not.toContain(sentinelVerifier);
      expect(rpcErrText).not.toContain(sentinelLink);

      const serializedDiagnostics = JSON.stringify([
        ...consoleSpies.flatMap((spy) => spy.mock.calls),
        ...captured.mock.calls.map(([err, hint]) => ({
          name: err instanceof Error ? err.name : null,
          message: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : null,
          hint,
        })),
        ...h.auditLog.mock.calls,
      ]);

      expect(serializedDiagnostics).not.toContain(sentinelVerifier);
      expect(serializedDiagnostics).not.toContain(sentinelLink);
      expect(captured).toHaveBeenCalledOnce();
    } finally {
      for (const spy of consoleSpies) {
        spy.mockRestore();
      }
    }
  });
});

describe.each([
  ["on", "1"],
  ["off", ""],
] as const)(
  "Member invitation receipt with path routing %s",
  (_mode, value) => {
    const summary = {
      invitation_id: INV_ID,
      tenant_id: TENANT,
      role: "staff",
      staff_role: "finance",
      is_tenant_admin: false,
      expires_at: "2026-12-07T00:00:00Z",
    };

    const invite = () =>
      invitationsPOST(
        jsonRequest("/api/admin/members/invitations", {
          email: "finance@example.org",
          role: "staff",
          staffRole: "finance",
          reason: "Finance team",
        }),
      );

    const rpc = vi.fn();
    beforeEach(() => {
      selectMember(makeAuth("staff", { isTenantAdmin: true }));
      h.session.mockResolvedValue({ rpc });
      h.dispatch.mockClear();
      rpc.mockReset();
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
    });
    afterEach(() => vi.unstubAllEnvs());

    it("invites nobody at the generated address of a donor login (AL-2671)", async () => {
      const response = await invitationsPOST(
        jsonRequest("/api/admin/members/invitations", {
          email: `${"a".repeat(32)}@donor-login.invalid`,
          role: "staff",
          staffRole: "finance",
          reason: "Finance team",
        }),
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: "A valid email address is required",
      });
      expect(rpc).not.toHaveBeenCalled();
    });

    it("queues only IDs and never returns a credential for an emailed invitation", async () => {
      rpc.mockResolvedValue({
        data: { ...summary, outcome: "queued", dispatch_id: TARGET_ROW },
        error: null,
      });
      const response = await invite();
      await expect(response.json()).resolves.toEqual({
        invitation: summary,
        delivery: "queued",
      });
      expect(h.dispatch).toHaveBeenCalledWith({
        tenantId: TENANT,
        id: TARGET_ROW,
        invitationId: INV_ID,
      });
      expect(rpc).toHaveBeenCalledWith(
        "create_member_invitation",
        expect.objectContaining({
          p_tenant_id: TENANT,
          p_issuance_key: ADMIN_ROW,
        }),
      );
    });

    it("shows the mapped issuer handoff once and never dispatches it", async () => {
      const selector = "s".repeat(32);
      const verifier = "v".repeat(43);

      rpc
        .mockResolvedValueOnce({
          data: {
            ...summary,
            outcome: "handoff",
            selector,
            verifier,
            host: "staff.asymmetric.al",
          },
        })
        .mockResolvedValueOnce({
          data: { ...summary, outcome: "already_issued" },
        });
      const first = await invite();
      expect(first.headers.get("cache-control")).toContain("no-store");
      const copy = handoffAnswer.parse(await first.json());
      expect(copy.handoffUrl).toBe(
        `https://staff.asymmetric.al${value ? "/admin" : ""}/invite/${selector}#${verifier}`,
      );
      await expect((await invite()).json()).resolves.toEqual({
        invitation: summary,
        delivery: "already_issued",
      });
      expect(h.dispatch).not.toHaveBeenCalled();
    });

    it.each(["42501", "55000", "XX000"])(
      "returns no handoff or database detail on refusal %s",
      async (code) => {
        rpc.mockResolvedValue({
          data: null,
          error: { code, message: "private database detail" },
        });
        const answer = await invite();
        expect(answer.status).toBeGreaterThanOrEqual(400);

        const failure = z
          .strictObject({ requestId: z.unknown(), error: z.unknown() })
          .parse(await answer.json());

        expect(failure.requestId).toBeTypeOf("string");
        expect(failure.error).toBe(
          "Could not create the invitation. Check pending invitations before trying again.",
        );
        expect(h.dispatch).not.toHaveBeenCalled();
      },
    );
  },
);

describe("a missionary's invitation is made from their worker record, never from the Members command (FR-109)", () => {
  const rpc = vi.fn();

  beforeEach(() => {
    selectMember(makeAuth("staff", { isTenantAdmin: true }));
    h.dispatch.mockClear();
    rpc.mockReset().mockResolvedValue({
      data: {
        invitation_id: INV_ID,
        tenant_id: TENANT,
        role: "missionary",
        staff_role: null,
        is_tenant_admin: false,
        expires_at: "2026-12-07T00:00:00Z",
        outcome: "queued",
        dispatch_id: TARGET_ROW,
      },
      error: null,
    });
    h.session.mockResolvedValue({ rpc });
  });

  it.each([
    ["as Members sent it before", { staffRole: null, isTenantAdmin: false }],
    ["with a staff sub-role", { staffRole: "finance", isTenantAdmin: false }],
    ["as an administrator", { staffRole: null, isTenantAdmin: true }],
    ["with no reason", { staffRole: null, isTenantAdmin: false, reason: " " }],
  ])(
    "refuses a missionary %s with 400 and what to do, and never reaches the database or the mail queue",
    async (_case, fields) => {
      const response = await invitationsPOST(
        jsonRequest("/api/admin/members/invitations", {
          email: "missionary@example.org",
          role: "missionary",
          reason: "Joining the field team",
          ...fields,
        }),
      );

      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toContain("no-store");
      await expect(response.json()).resolves.toMatchObject({
        error:
          "A missionary's invitation names their worker record. Reload Members and choose the worker.",
      });
      expect(rpc).not.toHaveBeenCalled();
      expect(h.dispatch).not.toHaveBeenCalled();
    },
  );

  it("refuses a class it does not know without the missionary's words, and never reaches the database", async () => {
    const response = await invitationsPOST(
      jsonRequest("/api/admin/members/invitations", {
        email: "donor@example.org",
        role: "donor",
        reason: "Not a member class",
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.text()).resolves.not.toContain("worker record");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("membershipInvitationSummarySchema mail_delivery bounds", () => {
  const base = {
    id: INV_ID,
    tenant_id: TENANT,
    email: "member@example.org",
    role: "staff" as const,
    staff_role: "finance",
    is_tenant_admin: false,
    purpose: "member_invite",
    delivery_mode: "email",
    status: "issued" as const,
    expires_at: "2026-12-07T00:00:00Z",
    created_at: "2026-12-01T00:00:00Z",
  };

  it("rejects the retired sender_name_missing mail_delivery value", () => {
    expect(
      membershipInvitationSummarySchema.safeParse({
        ...base,
        mail_delivery: "sender_name_missing",
      }).success,
    ).toBe(false);
    expect(
      membershipInvitationSummarySchema.safeParse({
        ...base,
        mail_delivery: "sender_unready",
      }).success,
    ).toBe(true);
    expect(
      membershipInvitationSummarySchema.safeParse({
        ...base,
        mail_delivery: "not_sent",
      }).success,
    ).toBe(true);
  });

  it("preserves optional nullable revocation_reason and revoked_at on revoked invitations", () => {
    const revokedParsed = membershipInvitationSummarySchema.safeParse({
      ...base,
      status: "revoked",
      revoked_at: "2026-12-02T12:00:00.000Z",
      revocation_reason:
        "Issuer is no longer an active organization administrator",
    });

    expect(revokedParsed.success).toBe(true);
    expect(revokedParsed.success ? revokedParsed.data : null).toMatchObject({
      status: "revoked",
      revoked_at: "2026-12-02T12:00:00.000Z",
      revocation_reason:
        "Issuer is no longer an active organization administrator",
    });

    const nullableParsed = membershipInvitationSummarySchema.safeParse({
      ...base,
      revoked_at: null,
      revocation_reason: null,
    });

    expect(nullableParsed.success).toBe(true);
    expect(nullableParsed.success ? nullableParsed.data : null).toMatchObject({
      revoked_at: null,
      revocation_reason: null,
    });
  });
});

describe("AL-2676: GET /api/admin/members/invitations expand-only reader and rolling-deploy fallback", () => {
  beforeEach(() => {
    h.session.mockReset();

    selectMember(makeAuth("staff", { isTenantAdmin: true }));
  });

  it("reads revoked invitations with revocation_reason from tenant_membership_invitations_list", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        {
          id: INV_ID,
          tenant_id: TENANT,
          email: "revoked@example.org",
          role: "staff",
          staff_role: "finance",
          is_tenant_admin: true,
          purpose: "member_invite",
          delivery_mode: "email",
          status: "revoked",
          expires_at: "2026-12-07T00:00:00Z",
          created_at: "2026-12-01T00:00:00Z",
          mail_delivery: null,
          revoked_at: "2026-12-02T00:00:00Z",
          revocation_reason:
            "Issuer is no longer an active organization administrator",
        },
      ],
      error: null,
    });

    h.session.mockResolvedValue({ rpc });

    const res = await invitationsGET(
      new NextRequest(
        "https://admin.example.test/api/admin/members/invitations",
        { headers: memberHeaders() },
      ),
    );

    expect(res.status).toBe(200);
    expect(rpc.mock.calls).toEqual([
      ["tenant_membership_invitations_list", { p_tenant_id: TENANT }],
      ["tenant_membership_invitations_list", { p_tenant_id: TENANT }],
    ]);
    await expect(res.json()).resolves.toEqual({
      invitations: [
        expect.objectContaining({
          id: INV_ID,
          status: "revoked",
          revoked_at: "2026-12-02T00:00:00Z",
          revocation_reason:
            "Issuer is no longer an active organization administrator",
        }),
      ],
    });
  });

  it.each(["PGRST202", "42883"])(
    "falls back to tenant_membership_invitations when tenant_membership_invitations_list is absent (%s)",
    async (missingCode) => {
      const rpc = vi
        .fn()
        .mockResolvedValueOnce({
          data: null,
          error: {
            code: missingCode,
            message: "Could not find the function in the schema cache",
          },
        })
        .mockResolvedValue({
          data: [
            {
              id: INV_ID,
              tenant_id: TENANT,
              email: "pending@example.org",
              role: "missionary",
              staff_role: null,
              is_tenant_admin: false,
              purpose: "member_invite",
              delivery_mode: "email",
              status: "issued",
              expires_at: "2026-12-07T00:00:00Z",
              created_at: "2026-12-01T00:00:00Z",
              mail_delivery: "waiting",
            },
          ],
          error: null,
        });

      h.session.mockResolvedValue({ rpc });

      const res = await invitationsGET(
        new NextRequest(
          "https://admin.example.test/api/admin/members/invitations",
          { headers: memberHeaders() },
        ),
      );

      expect(res.status).toBe(200);
      expect(rpc).toHaveBeenNthCalledWith(
        1,
        "tenant_membership_invitations_list",
        { p_tenant_id: TENANT },
      );
      expect(rpc.mock.calls.slice(1)).toEqual([
        ["tenant_membership_invitations", { p_tenant_id: TENANT }],
        ["tenant_membership_invitations", { p_tenant_id: TENANT }],
      ]);
      expect(
        membershipInvitationListSchema.parse(await res.json()).invitations,
      ).toHaveLength(1);
    },
  );

  it.each([
    [
      { code: "42501", message: "Sign in", hint: "SESSION_EXPIRED" },
      401,
      "Sign in again.",
    ],
    [{ code: "42501", message: "Not yours" }, 403, "Not yours"],
    [
      { code: "57014", message: "canceling statement" },
      500,
      "Could not load invitations",
    ],
    [
      { code: "PGRST202", message: "Could not find the function" },
      500,
      "Could not load invitations",
    ],
  ])(
    "keeps the code of an error on the second page (%j answers %i) and never falls back or answers a partial list",
    async (refusal, status, text) => {
      const rpc = vi
        .fn<(name: string, args: unknown) => MemberReply>()
        .mockResolvedValueOnce({ data: [{ id: INV_ID }], error: null })
        .mockResolvedValue({ data: null, error: refusal });

      h.session.mockResolvedValue({ rpc });

      const res = await invitationsGET(
        new NextRequest(
          "https://admin.example.test/api/admin/members/invitations",
          { headers: memberHeaders() },
        ),
      );

      expect(res.status).toBe(status);
      const answer = z.looseObject({}).parse(await res.json());
      expect(answer).toHaveProperty("error", text);
      expect(answer).not.toHaveProperty("invitations");
      expect(rpc.mock.calls.map(([name]) => name)).toEqual([
        "tenant_membership_invitations_list",
        "tenant_membership_invitations_list",
      ]);
    },
  );

  it("never falls back to tenant_membership_invitations on 42501 authorization refusal", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "42501", message: "Forbidden" },
    });

    h.session.mockResolvedValue({ rpc });

    const res = await invitationsGET(
      new NextRequest(
        "https://admin.example.test/api/admin/members/invitations",
        { headers: memberHeaders() },
      ),
    );

    expect(res.status).toBe(403);
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "tenant_membership_invitations_list",
      {
        p_tenant_id: TENANT,
      },
    );
  });
});

describe("readableCreatedMembershipInvitationSchema handoffUrl host rules", () => {
  const selector = "s".repeat(32);
  const verifier = "v".repeat(43);

  const invitation = {
    invitation_id: INV_ID,
    tenant_id: TENANT,
    expires_at: "2026-12-07T00:00:00Z",
    role: "staff" as const,
    staff_role: "finance",
    is_tenant_admin: false,
  };

  it.each([
    `http://[::1]:3000/invite/${selector}#${verifier}`,
    `http://[::1]/invite/${selector}#${verifier}`,
    `http://[::1]:3030/admin/invite/${selector}#${verifier}`,
    `http://localhost:3030/invite/${selector}#${verifier}`,
    `http://127.0.0.1:3030/invite/${selector}#${verifier}`,
    `https://staff.asymmetric.al/invite/${selector}#${verifier}`,
  ])("accepts local loopback and https handoff URL %s", (handoffUrl) => {
    expect(
      readableCreatedMembershipInvitationSchema.safeParse({
        invitation,
        delivery: "handoff",
        handoffUrl,
      }).success,
    ).toBe(true);
  });

  it.each([
    `http://[::2]:3000/invite/${selector}#${verifier}`,
    `http://staff.asymmetric.al/invite/${selector}#${verifier}`,
  ])("rejects non-loopback http handoff URL %s", (handoffUrl) => {
    expect(
      readableCreatedMembershipInvitationSchema.safeParse({
        invitation,
        delivery: "handoff",
        handoffUrl,
      }).success,
    ).toBe(false);
  });

  it("parses an IPv6 loopback handoff URL emitted by POST /api/admin/members/invitations", async () => {
    selectMember(makeAuth("staff", { isTenantAdmin: true }));
    h.session.mockResolvedValue({
      rpc: vi.fn().mockResolvedValue({
        data: {
          ...invitation,
          outcome: "handoff",
          host: "[::1]:3000",
          selector,
          verifier,
        },
        error: null,
      }),
    });

    const response = await invitationsPOST(
      jsonRequest("/api/admin/members/invitations", {
        email: "ipv6@example.org",
        role: "staff",
        staffRole: "finance",
        reason: "Local IPv6 loopback handoff",
      }),
    );

    expect(response.status).toBe(201);
    const body: unknown = await response.json();
    expect(handoffAnswer.parse(body).handoffUrl).toBe(
      `http://[::1]:3000/invite/${selector}#${verifier}`,
    );
    expect(
      readableCreatedMembershipInvitationSchema.safeParse(body).success,
    ).toBe(true);
  });
});
