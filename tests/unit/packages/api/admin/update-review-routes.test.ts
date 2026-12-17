import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  GET as GET_POLICIES,
  PUT as PUT_POLICY,
} from "../../../../../packages/api/src/admin/publication-policies";
import { POST as REVIEW } from "../../../../../packages/api/src/admin/posts/review";
import { POST as WITHDRAW_OWN } from "../../../../../packages/api/src/posts/withdraw";

import type * as SessionModule from "../../../../../packages/api/src/shared/request-session-client";
import type * as AuthModule from "../../../../../packages/auth/context";
import type { AuthContext } from "../../../../../packages/auth/context";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const POST_ID = "00000000-0000-4000-8000-00000000e0e1";
const WORKER = "00000000-0000-4000-8000-00000000c0c1";

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  session: vi.fn(),
  serviceKeyUsed: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: h.auth,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({
    client: new Proxy(
      {},
      {
        get: (_target, key) => {
          h.serviceKeyUsed(String(key));
          throw new Error(`service-key client used: ${String(key)}`);
        },
      },
    ),
    error: null,
  }),
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: vi.fn(() => ({ log: vi.fn() })),
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({
  captureError: h.captureError,
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (original) => ({
    ...(await original<typeof SessionModule>()),
    createRequestSessionClient: h.session,
  }),
);

type Who = "admin" | "staff" | "missionary" | "donor";

function makeAuth(who: Who): AuthContext {
  const membershipRole = who === "admin" || who === "staff" ? "staff" : who;
  const isTenantAdmin = who === "admin";
  const staffRole = membershipRole === "staff" ? "member_care" : null;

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
      assignmentId: "00000000-0000-4000-8000-00000000a0a1",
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
  } as AuthContext;
}

type Answer = { data?: unknown; error?: { code: string; message: string } };

function stubSession(answers: Record<string, Answer>) {
  const reads: [string, ...unknown[]][] = [];

  const rpc = vi.fn((fn: string) => {
    let bounds: [number, number] | null = null;

    const resolveAnswer = async () => {
      const answer = answers[fn];

      if (!answer) {
        throw new Error(`unexpected rpc ${fn}`);
      }

      const data =
        bounds && Array.isArray(answer.data)
          ? answer.data.slice(bounds[0], bounds[1] + 1)
          : (answer.data ?? null);

      return { data, error: answer.error ?? null };
    };

    const query = {
      order: () => query,
      range: (from: number, to: number) => {
        bounds = [from, to];

        return query;
      },
      then: (
        onFulfilled: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => resolveAnswer().then(onFulfilled, onRejected),
    };

    return query;
  });

  const from = (table: string) => {
    reads.push(["from", table]);

    const query = {
      select: (columns: string) => {
        reads.push(["select", columns]);

        return query;
      },
      eq: (column: string, value: unknown) => {
        reads.push(["eq", column, value]);

        return query;
      },
      range: (from: number, to: number) => {
        reads.push(["range", from, to]);

        return query;
      },
      order: () => query,
      then: (resolve: (value: unknown) => unknown) =>
        resolve({
          data: answers[`from:${table}`]?.data ?? [],
          error: answers[`from:${table}`]?.error ?? null,
        }),
    };

    return query;
  };

  h.session.mockResolvedValue({ rpc, from });

  return Object.assign(rpc, { reads });
}

function send(path: string, method: string, body?: unknown) {
  return new NextRequest(`https://core.example.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: "Bearer review-fixture",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const routeParams = { params: Promise.resolve({ postId: POST_ID }) };

async function body(response: Response) {
  const { requestId: _requestId, ...rest } = (await response.json()) as Record<
    string,
    unknown
  >;

  return rest;
}

beforeEach(() => {
  h.auth.mockReset();
  h.session.mockReset();
  h.serviceKeyUsed.mockReset();
});

describe("POST /api/admin/posts/[postId]/review: approve, reject or withdraw another person's update (AL-2680, invariant 3)", () => {
  it("approves through approve_ministry_update on the reviewer's own token, naming the version the reviewer read, never the service key (fix round S4)", async () => {
    h.auth.mockResolvedValue(makeAuth("staff"));
    const rpc = stubSession({ approve_ministry_update: {} });

    const response = await REVIEW(
      send(`/api/admin/posts/${POST_ID}/review`, "POST", {
        decision: "approve",
        version: 3,
      }),
      routeParams,
    );

    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("approve_ministry_update", {
      p_tenant_id: TENANT,
      p_post_id: POST_ID,
      p_version: 3,
    });
    expect(h.serviceKeyUsed).not.toHaveBeenCalled();
  });

  it("refuses an approval or a rejection that names no version the reviewer read, before any command (fix round S4)", async () => {
    h.auth.mockResolvedValue(makeAuth("staff"));
    const rpc = stubSession({});

    for (const payload of [
      { decision: "approve" },
      { decision: "reject", reason: "Too long" },
      { decision: "approve", version: 0 },
      { decision: "approve", version: "2" },
    ]) {
      const refused = await REVIEW(
        send(`/api/admin/posts/${POST_ID}/review`, "POST", payload),
        routeParams,
      );

      expect(refused.status, JSON.stringify(payload)).toBe(400);
    }

    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects and withdraws only with a reason that is not blank once normalised, and sends the reason to the command", async () => {
    h.auth.mockResolvedValue(makeAuth("staff"));

    const rpc = stubSession({
      reject_ministry_update: {},
      withdraw_ministry_update: {},
    });

    for (const decision of ["reject", "withdraw"]) {
      for (const reason of [undefined, "", "   ", "​"]) {
        const refused = await REVIEW(
          send(`/api/admin/posts/${POST_ID}/review`, "POST", {
            decision,
            version: 2,
            ...(reason === undefined ? {} : { reason }),
          }),
          routeParams,
        );

        expect(refused.status, `${decision} ${String(reason)}`).toBe(400);
        await expect(body(refused)).resolves.toEqual({
          error: "Give a reason.",
        });
      }
    }

    expect(rpc).not.toHaveBeenCalled();

    for (const [decision, fn] of [
      ["reject", "reject_ministry_update"],
      ["withdraw", "withdraw_ministry_update"],
    ] as const) {
      const done = await REVIEW(
        send(`/api/admin/posts/${POST_ID}/review`, "POST", {
          decision,
          version: 2,
          reason: "Names a partner church",
        }),
        routeParams,
      );

      expect(done.status).toBe(200);
      expect(rpc).toHaveBeenCalledWith(
        fn,
        decision === "reject"
          ? {
              p_tenant_id: TENANT,
              p_post_id: POST_ID,
              p_version: 2,
              p_reason: "Names a partner church",
            }
          : {
              p_tenant_id: TENANT,
              p_post_id: POST_ID,
              p_reason: "Names a partner church",
            },
      );
    }
  });

  it("refuses a caller without updates.review before any command, and answers the command's refusals: 403 for its authority, 409 with its words for the update's state", async () => {
    h.auth.mockResolvedValue(makeAuth("donor"));
    const rpc = stubSession({});

    const forbidden = await REVIEW(
      send(`/api/admin/posts/${POST_ID}/review`, "POST", {
        decision: "approve",
        version: 1,
      }),
      routeParams,
    );

    expect(forbidden.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();

    h.auth.mockResolvedValue(makeAuth("staff"));
    stubSession({
      approve_ministry_update: {
        error: {
          code: "42501",
          message:
            "tenant_guard: an update is approved by a person other than its author",
        },
      },
    });

    const own = await REVIEW(
      send(`/api/admin/posts/${POST_ID}/review`, "POST", {
        decision: "approve",
        version: 1,
      }),
      routeParams,
    );

    expect(own.status).toBe(403);
    await expect(body(own)).resolves.toEqual({
      error: "You can’t review this update.",
    });

    stubSession({
      approve_ministry_update: {
        error: {
          code: "22023",
          message: "Only a submitted update can be approved",
        },
      },
    });

    const stale = await REVIEW(
      send(`/api/admin/posts/${POST_ID}/review`, "POST", {
        decision: "approve",
        version: 1,
      }),
      routeParams,
    );

    expect(stale.status).toBe(409);
    await expect(body(stale)).resolves.toEqual({
      error: "Only a submitted update can be approved",
    });
  });

  it("answers a decision whose outcome it cannot know as unconfirmed, never 'Nothing was changed.', and keeps the answer to an error the database gave with its code (WP7 1c, item 22)", async () => {
    h.auth.mockResolvedValue(makeAuth("staff"));
    stubSession({
      reject_ministry_update: {
        error: { code: "", message: "TypeError: fetch failed" },
      },
    });

    const lost = await REVIEW(
      send(`/api/admin/posts/${POST_ID}/review`, "POST", {
        decision: "reject",
        version: 1,
        reason: "Names a partner church",
      }),
      routeParams,
    );

    expect(lost.status).toBe(503);
    await expect(body(lost)).resolves.toEqual({
      error:
        "Couldn’t confirm whether that went through. Check the update before you try again.",
      code: "UNCONFIRMED",
    });

    stubSession({
      reject_ministry_update: {
        error: {
          code: "57014",
          message: "canceling statement due to statement timeout",
        },
      },
    });

    const failed = await REVIEW(
      send(`/api/admin/posts/${POST_ID}/review`, "POST", {
        decision: "reject",
        version: 1,
        reason: "Names a partner church",
      }),
      routeParams,
    );

    expect(failed.status).toBe(500);
    await expect(body(failed)).resolves.toEqual({
      error: "Something went wrong. Nothing was changed.",
    });
  });

  it("says 'Nothing was changed' only for a code that proves the command rolled back; a connection ended or lost after the command may have committed is unconfirmed (WP7 1c fix round, F1)", async () => {
    h.auth.mockResolvedValue(makeAuth("staff"));

    const decide = async (code: string) => {
      stubSession({
        approve_ministry_update: { error: { code, message: code } },
      });

      const response = await REVIEW(
        send(`/api/admin/posts/${POST_ID}/review`, "POST", {
          decision: "approve",
          version: 1,
        }),
        routeParams,
      );

      return [code, response.status, await body(response)];
    };

    for (const code of [
      "57P01",
      "57P02",
      "08006",
      "08003",
      "PGRST000",
      "PGRST001",
      "XX000",
    ]) {
      await expect(decide(code)).resolves.toEqual([
        code,
        503,
        {
          error:
            "Couldn’t confirm whether that went through. Check the update before you try again.",
          code: "UNCONFIRMED",
        },
      ]);
    }

    for (const code of ["40P01", "40001", "55P03", "57014", "P0001", "23505"]) {
      await expect(decide(code)).resolves.toEqual([
        code,
        500,
        { error: "Something went wrong. Nothing was changed." },
      ]);
    }
  });
});

describe("/api/admin/publication-policies: one policy per missionary path, set with safety.restrict_publication and a reason (AL-2680, invariant 2 and 3)", () => {
  it("sets a path's mode through set_publication_policy on the administrator's own token", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));
    const rpc = stubSession({ set_publication_policy: {} });

    const response = await PUT_POLICY(
      send("/api/admin/publication-policies", "PUT", {
        ministryAssignmentId: WORKER,
        path: "update",
        mode: "automatic",
        reason: "Trusted writer",
      }),
    );

    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("set_publication_policy", {
      p_tenant_id: TENANT,
      p_ministry_assignment_id: WORKER,
      p_path: "update",
      p_mode: "automatic",
      p_reason: "Trusted writer",
    });
    expect(h.serviceKeyUsed).not.toHaveBeenCalled();
  });

  it("refuses staff without the capability, and a blank reason, before any command", async () => {
    h.auth.mockResolvedValue(makeAuth("staff"));
    const rpc = stubSession({});

    const forbidden = await PUT_POLICY(
      send("/api/admin/publication-policies", "PUT", {
        ministryAssignmentId: WORKER,
        path: "update",
        mode: "automatic",
        reason: "Trusted writer",
      }),
    );

    expect(forbidden.status).toBe(403);
    h.auth.mockResolvedValue(makeAuth("admin"));

    const blank = await PUT_POLICY(
      send("/api/admin/publication-policies", "PUT", {
        ministryAssignmentId: WORKER,
        path: "update",
        mode: "automatic",
        reason: " ​ ",
      }),
    );

    expect(blank.status).toBe(400);
    await expect(body(blank)).resolves.toEqual({ error: "Give a reason." });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("answers a change whose outcome it cannot know as unconfirmed, never 'Nothing was changed.' (WP7 1c, item 22)", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));
    stubSession({
      set_publication_policy: {
        error: { code: "", message: "TypeError: fetch failed" },
      },
    });

    const lost = await PUT_POLICY(
      send("/api/admin/publication-policies", "PUT", {
        ministryAssignmentId: WORKER,
        path: "update",
        mode: "automatic",
        reason: "Trusted writer",
      }),
    );

    expect(lost.status).toBe(503);
    await expect(body(lost)).resolves.toEqual({
      error:
        "Couldn’t confirm whether that went through. Check the policy before you try again.",
      code: "UNCONFIRMED",
    });
  });

  it("says 'Nothing was changed' only for a code that proves the command rolled back; a connection ended or lost after it may have committed is unconfirmed (WP7 1c fix round, F1)", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    const change = async (code: string) => {
      stubSession({
        set_publication_policy: { error: { code, message: code } },
      });

      const response = await PUT_POLICY(
        send("/api/admin/publication-policies", "PUT", {
          ministryAssignmentId: WORKER,
          path: "update",
          mode: "automatic",
          reason: "Trusted writer",
        }),
      );

      return [code, response.status, await body(response)];
    };

    for (const code of ["57P01", "08006", "PGRST001", "XX000"]) {
      await expect(change(code)).resolves.toEqual([
        code,
        503,
        {
          error:
            "Couldn’t confirm whether that went through. Check the policy before you try again.",
          code: "UNCONFIRMED",
        },
      ]);
    }

    for (const code of ["40P01", "55P03", "57014", "P0001"]) {
      await expect(change(code)).resolves.toEqual([
        code,
        500,
        { error: "Something went wrong. Nothing was changed." },
      ]);
    }
  });

  it("lists the organization's policies to a reviewer on their own token", async () => {
    h.auth.mockResolvedValue(makeAuth("staff"));

    const rows = [
      {
        ministry_assignment_id: WORKER,
        path: "update",
        mode: "automatic",
        reason: "Trusted writer",
        set_at: "2026-11-27T00:00:00Z",
      },
    ];

    const rpc = stubSession({ "from:publication_policies": { data: rows } });

    const response = await GET_POLICIES(
      send("/api/admin/publication-policies", "GET"),
    );

    expect(response.status).toBe(200);
    await expect(body(response)).resolves.toEqual({ policies: rows });
    expect(rpc.reads).toContainEqual(["from", "publication_policies"]);
    expect(rpc.reads).toContainEqual(["eq", "tenant_id", TENANT]);
  });
});

describe("POST /api/posts/[postId]/withdraw: a missionary withdraws their own update without a reason (AL-2680, invariant 1)", () => {
  it("withdraws through withdraw_own_ministry_update on the missionary's own token", async () => {
    h.auth.mockResolvedValue(makeAuth("missionary"));
    const rpc = stubSession({ withdraw_own_ministry_update: {} });

    const response = await WITHDRAW_OWN(
      send(`/api/posts/${POST_ID}/withdraw`, "POST"),
      routeParams,
    );

    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("withdraw_own_ministry_update", {
      p_tenant_id: TENANT,
      p_post_id: POST_ID,
    });
  });

  it("answers 404 when the update is not the caller's own, and 403 to anyone who is not a missionary", async () => {
    h.auth.mockResolvedValue(makeAuth("missionary"));
    stubSession({
      withdraw_own_ministry_update: {
        error: {
          code: "42501",
          message: "tenant_guard: the update is not the caller's own",
        },
      },
    });

    const other = await WITHDRAW_OWN(
      send(`/api/posts/${POST_ID}/withdraw`, "POST"),
      routeParams,
    );

    expect(other.status).toBe(404);
    await expect(body(other)).resolves.toEqual({ error: "Update not found" });

    h.auth.mockResolvedValue(makeAuth("donor"));
    const rpc = stubSession({});

    const donor = await WITHDRAW_OWN(
      send(`/api/posts/${POST_ID}/withdraw`, "POST"),
      routeParams,
    );

    expect(donor.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("answers 409 with the command's words when the update is no longer submitted or approved (fix round C2)", async () => {
    h.auth.mockResolvedValue(makeAuth("missionary"));
    stubSession({
      withdraw_own_ministry_update: {
        error: {
          code: "22023",
          message: "Only a submitted or approved update can be withdrawn",
        },
      },
    });

    const late = await WITHDRAW_OWN(
      send(`/api/posts/${POST_ID}/withdraw`, "POST"),
      routeParams,
    );

    expect(late.status).toBe(409);
    await expect(body(late)).resolves.toEqual({
      error: "Only a submitted or approved update can be withdrawn",
    });
  });
});

describe("profile revision review", () => {
  const routes = () =>
    import("../../../../../apps/admin/app/api/admin/profile-revisions/route");

  const path = "/api/admin/profile-revisions";

  it("reads the requested page on the reviewer's assignment and disables caching", async () => {
    const { GET } = await routes();
    h.auth.mockResolvedValue(makeAuth("staff"));

    const rpc = stubSession({
      "from:ministry_profile_revisions": { data: [] },
    });

    const response = await GET(send(`${path}?offset=20`, "GET"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(rpc.reads).toContainEqual(["from", "ministry_profile_revisions"]);
    expect(rpc.reads).toContainEqual(["eq", "tenant_id", TENANT]);
    expect(rpc.reads).toContainEqual(["range", 20, 40]);
    await expect(body(response)).resolves.toEqual({
      revisions: [],
      hasMore: false,
    });
  });

  it("attaches Mission Control worker identity from worker_records on the reviewer session without service-role reads (R3)", async () => {
    const { GET } = await routes();
    h.auth.mockResolvedValue(makeAuth("staff"));
    const PARTY = "00000000-0000-4000-8000-00000000d0d1";

    const rpc = stubSession({
      "from:ministry_profile_revisions": {
        data: [
          {
            id: POST_ID,
            ministry_assignment_id: WORKER,
            display_name: "Jordan Hale",
            story: "Proposed story",
            tagline: "Proposed tagline",
            photo_asset_id: null,
            review_state: "submitted",
            submitted_at: "2026-11-30T10:00:00.000Z",
          },
        ],
      },
      worker_records: {
        data: [
          {
            assignment_id: WORKER,
            party_id: PARTY,
            display_name: "Sam Rivera",
            public_alias: "Cedar",
            security_level: "sensitive",
            security_level_source: "unreviewed_default",
            do_not_publish: true,
            has_legal_identity: null,
            has_login: true,
            created_at: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    });

    const response = await GET(send(path, "GET"));
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("worker_records", {});
    expect(h.serviceKeyUsed).not.toHaveBeenCalled();
    await expect(body(response)).resolves.toEqual({
      revisions: [
        {
          id: POST_ID,
          ministry_assignment_id: WORKER,
          display_name: "Jordan Hale",
          story: "Proposed story",
          tagline: "Proposed tagline",
          photo_asset_id: null,
          review_state: "submitted",
          submitted_at: "2026-11-30T10:00:00.000Z",
          worker: {
            display_name: "Sam Rivera",
            public_alias: "Cedar",
            security_level: "sensitive",
            security_level_source: "unreviewed_default",
            do_not_publish: true,
          },
        },
      ],
      hasMore: false,
    });
  });

  it.each(["approve", "reject", "withdraw"])(
    "reviews an immutable revision by id for %s",
    async (decision) => {
      const { POST } = await routes();
      h.auth.mockResolvedValue(makeAuth("staff"));
      const rpc = stubSession({ review_profile_revision: {} });

      const reason =
        decision === "approve" ? undefined : "Remove identifying details";

      const response = await POST(
        send(path, "POST", { revisionId: POST_ID, decision, reason }),
      );

      expect(response.status).toBe(200);
      expect(rpc).toHaveBeenCalledWith("review_profile_revision", {
        p_tenant_id: TENANT,
        p_revision_id: POST_ID,
        p_decision: decision,
        p_reason: reason ?? null,
      });
      expect(h.serviceKeyUsed).not.toHaveBeenCalled();
    },
  );

  it("refuses a nonreviewer and distinguishes an unconfirmed decision", async () => {
    const { POST } = await routes();
    const payload = { revisionId: POST_ID, decision: "approve" };
    h.auth.mockResolvedValue(makeAuth("donor"));
    expect((await POST(send(path, "POST", payload))).status).toBe(403);
    expect(h.session).not.toHaveBeenCalled();
    h.auth.mockResolvedValue(makeAuth("staff"));

    const rpc = stubSession({
      review_profile_revision: {
        error: { code: "08006", message: "connection lost" },
      },
    });

    expect(
      (
        await POST(
          send(path, "POST", { ...payload, decision: "reject", reason: " " }),
        )
      ).status,
    ).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
    const response = await POST(send(path, "POST", payload));
    expect(response.status).toBe(503);
    await expect(body(response)).resolves.toMatchObject({
      code: "UNCONFIRMED",
    });
  });

  it("maps a plain worker_records 42501 RpcError to 403 and fails closed with 500 on generic or malformed worker reads", async () => {
    const { GET } = await routes();
    h.auth.mockResolvedValue(makeAuth("staff"));

    const revisionRow = {
      id: POST_ID,
      ministry_assignment_id: WORKER,
      display_name: "Jordan Hale",
      story: "Proposed story",
      tagline: "Proposed tagline",
      photo_asset_id: null,
      review_state: "submitted",
      submitted_at: "2026-11-30T10:00:00.000Z",
    };

    stubSession({
      "from:ministry_profile_revisions": { data: [revisionRow] },
      worker_records: {
        error: {
          code: "42501",
          message: "permission denied for worker_records",
        },
      },
    });

    const forbidden = await GET(send(path, "GET"));
    expect(forbidden.status).toBe(403);

    stubSession({
      "from:ministry_profile_revisions": { data: [revisionRow] },
      worker_records: {
        error: { message: "worker_records offline secret detail" },
      },
    });

    const failed = await GET(send(path, "GET"));
    expect(failed.status).toBe(500);
    expect(JSON.stringify(await body(failed))).not.toContain("secret detail");

    stubSession({
      "from:ministry_profile_revisions": { data: [revisionRow] },
      worker_records: {
        data: [{ bad: true }],
      },
    });

    const malformed = await GET(send(path, "GET"));
    expect(malformed.status).toBe(500);
  });
});
