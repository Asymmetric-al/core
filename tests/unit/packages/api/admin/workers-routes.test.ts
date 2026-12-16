import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  POST_CONFIRM,
  POST_CREATE,
  POST_INVITE,
  POST_LIFT,
  POST_RESTRICT,
  POST_REVEAL,
} from "../../../../../packages/api/src/admin/workers/commands";
import { inviteEnvelopeSchema } from "../../../../../packages/api/src/admin/workers/envelopes";
import {
  GET,
  GET_LEGAL_ENTITIES,
  GET_RECORD,
  GET_UNREVIEWED_COUNT,
} from "../../../../../packages/api/src/admin/workers/read";

import type { JsonObject } from "@asym/database/types";
import type * as AuthModule from "../../../../../packages/auth/context";
import type { AuthContext } from "../../../../../packages/auth/context";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const OTHER_TENANT = "00000000-0000-4000-8000-0000000000b1";
const ADMIN_ROW = "00000000-0000-4000-8000-00000000a0a1";
const STAFF_ROW = "00000000-0000-4000-8000-00000000a0a2";
const WORKER = "00000000-0000-4000-8000-00000000c0c1";
const PARTY = "00000000-0000-4000-8000-00000000d0d1";
const SECRET = "Legal Kestrel";

const NOT_PERMITTED =
  "Only staff with the Restrict publication permission can change these settings.";

const FAILURE = "Something went wrong. Nothing was changed.";

const OUTCOME_UNKNOWN =
  "The change may have been saved. Reload this worker before trying again.";

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  serviceKeyUsed: vi.fn(),
  captureError: vi.fn(),
  auditLog: vi.fn(),
  capabilities: null as string[] | null,
  inviteReady: vi.fn(),
  inviteMail: vi.fn(),
}));

vi.mock(
  "../../../../../packages/api/src/auth/invitation-link",
  async (importActual) => ({
    ...(await importActual<
      typeof import("../../../../../packages/api/src/auth/invitation-link")
    >()),
    readyToInvite: h.inviteReady,
    mailInvitationLink: h.inviteMail,
  }),
);

vi.mock("@asym/auth/context", async (importOriginal) => {
  const original = await importOriginal<typeof AuthModule>();

  return {
    ...original,
    getAuthContext: h.auth,
    hasContextCapability: (
      context: Parameters<typeof original.hasContextCapability>[0],
      capability: Parameters<typeof original.hasContextCapability>[1],
    ) =>
      h.capabilities
        ? h.capabilities.includes(capability)
        : original.hasContextCapability(context, capability),
  };
});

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
  createAuditLogger: vi.fn(() => ({ log: h.auditLog })),
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({
  captureError: h.captureError,
}));

const requests = vi.fn<typeof fetch>();
let sessionRead: (url: URL, request: Request) => Promise<Response>;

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
      assignmentId: isTenantAdmin ? ADMIN_ROW : STAFF_ROW,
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
  };
}

function row(
  overrides: {
    assignment_id?: string;
    display_name?: string;
    public_alias?: string | null;
    security_level?: string;
    security_level_source?: string;
    has_legal_identity?: boolean | null;
    has_login?: boolean;
  } = {},
) {
  return {
    assignment_id: WORKER,
    party_id: PARTY,
    display_name: "Worker Kestrel",
    public_alias: null,
    security_level: "standard",
    security_level_source: "unreviewed_default",
    do_not_publish: false,
    has_legal_identity: true,
    has_login: false,
    created_at: "2026-11-26T00:00:00+00:00",
    ...overrides,
  };
}

function commandAnswer(
  overrides: {
    tenant_id?: string;
    party_id?: string;
    legal_name?: string;
  } = {},
) {
  return {
    tenant_id: TENANT,
    party_id: PARTY,
    security_level: "standard",
    security_level_source: "manual",
    do_not_publish: false,
    ...overrides,
  };
}

type Answer = { data?: unknown; error?: unknown; count?: number | null };

function stubSession(
  answers: Record<string, Answer | { readPage: (page: number) => Answer }>,
  cap = Number.POSITIVE_INFINITY,
) {
  const orders: string[][] = [];
  const ranges: [number, number][] = [];
  let pages = 0;

  const rpc = vi.fn(
    (
      fn: string,
      _args: JsonObject,
      _options?: { count: string; head: boolean },
    ) => {
      const answer = answers[fn];

      if (!answer) {
        throw new Error(`unexpected rpc ${fn}`);
      }

      return "readPage" in answer ? answer.readPage(pages++) : answer;
    },
  );

  sessionRead = async ({ pathname, searchParams }, request) => {
    if (!pathname.startsWith("/rest/v1/rpc/")) {
      throw new Error(`Unexpected worker path ${pathname}`);
    }

    const name = pathname.slice("/rest/v1/rpc/".length);

    if (
      name === "unreviewed_worker_security_levels" &&
      request.method === "HEAD" &&
      request.headers.get("prefer") === "count=exact" &&
      searchParams.size === 0
    ) {
      const result = rpc(name, {}, { count: "exact", head: true });
      const headers = new Headers();

      if (result.count !== undefined && result.count !== null) {
        headers.set("content-range", `*/${result.count}`);
      }

      return new Response(null, {
        status: result.error === undefined || result.error === null ? 200 : 400,
        headers,
      });
    }

    if (request.method !== "POST") {
      throw new Error(`Unexpected worker method ${request.method}`);
    }

    const args = z.record(z.string(), z.json()).parse(await request.json());

    if (name === "check_staff_session") {
      return Response.json({
        state: "active",
        user_id: "00000000-0000-4000-9000-000000000001",
        session_id: "session",
        proof: "password",
      });
    }

    const value = rpc(name, args);
    const order = searchParams.get("order");
    orders.push(
      order ? order.split(",").map((term) => term.replace(/\.asc$/, "")) : [],
    );
    let data = value.data ?? null;

    if (searchParams.size > 0) {
      if (
        name !== "worker_records" ||
        order !== "display_name.asc,assignment_id.asc" ||
        searchParams.size !== 3
      ) {
        throw new Error(`Unexpected worker query ${searchParams.toString()}`);
      }

      const offset = Number(
        z.string().regex(/^\d+$/).parse(searchParams.get("offset")),
      );

      const limit = Number(
        z.string().regex(/^\d+$/).parse(searchParams.get("limit")),
      );

      ranges.push([offset, offset + limit - 1]);

      if (Array.isArray(data)) {
        data = data.slice(offset, offset + limit);
      }
    }

    if (Array.isArray(data)) {
      data = data.slice(0, cap);
    }

    return Response.json(value.error ?? data, {
      status: value.error === undefined || value.error === null ? 200 : 400,
    });
  };

  return Object.assign(rpc, { orders, ranges });
}

const params = (assignmentId = WORKER) => ({
  params: Promise.resolve({ assignmentId }),
});

function get(path: string) {
  return new NextRequest(`https://admin.example.test${path}`, {
    headers: { authorization: "Bearer worker-fixture" },
  });
}

function post(path: string, body: unknown, type = "application/json") {
  const raw = z.string().safeParse(body);

  return new NextRequest(`https://admin.example.test${path}`, {
    method: "POST",
    headers: { "content-type": type, authorization: "Bearer worker-fixture" },
    body: raw.success ? raw.data : JSON.stringify(body),
  });
}

async function read(response: Response) {
  expect(response.headers.get("cache-control")).toBe("no-store");

  const { requestId, ...body } = z
    .looseObject({ requestId: z.string().optional() })
    .parse(await response.json());

  return body;
}

const COMMANDS = [
  ["restrict", POST_RESTRICT, { level: "sensitive", reason: "Review" }],
  ["lift", POST_LIFT, { clearDoNotPublish: true, reason: "Review" }],
  ["confirm", POST_CONFIRM, { level: "standard", reason: "Review" }],
  ["reveal", POST_REVEAL, { reason: "Review" }],
] as const;

describe("AL-2678 WP5 part 2-r2b1: the workers' routes (contract, error map, alias rule, confirm's pre-check)", () => {
  beforeEach(() => {
    h.auth.mockReset();
    sessionRead = async (url) => {
      throw new Error(`Unexpected worker query ${url.pathname}`);
    };

    requests.mockImplementation(async (input, init) => {
      const request = new Request(input, init);

      if (
        new URL(request.url).origin !== process.env.NEXT_PUBLIC_SUPABASE_URL
      ) {
        throw new Error("Unexpected database destination");
      }

      const assignment = request.headers.get("x-asym-assignment");

      if (
        request.headers.get("authorization") !== "Bearer worker-fixture" ||
        request.headers.get("x-asym-tenant") !== TENANT ||
        (assignment !== ADMIN_ROW && assignment !== STAFF_ROW)
      ) {
        throw new Error("Missing worker session scope");
      }

      return await sessionRead(new URL(request.url), request);
    });
    vi.stubGlobal("fetch", requests);
    h.serviceKeyUsed.mockReset();
    h.captureError.mockReset();
    h.auditLog.mockReset();
    h.capabilities = null;
    h.inviteReady.mockReset().mockResolvedValue({
      sender: {
        apiKey: "re_fixture",
        fromEmail: "care@a.example.test",
        fromName: "Give Hope",
        replyTo: null,
      },
    });
    h.inviteMail.mockReset().mockResolvedValue("sent");
  });

  afterEach(() => {
    vi.unstubAllGlobals();

    for (const result of requests.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error(`Unexpected worker request: ${String(result.value)}`, {
          cause: result.value,
        });
      }
    }
  });

  it("the directory answers every staff member the ten fields in camelCase with no-store, has_legal_identity passed as it came (null without the capability)", async () => {
    h.auth.mockResolvedValue(makeAuth("staff"));

    const rpc = stubSession({
      worker_records: { data: [row({ has_legal_identity: null })] },
    });

    const response = await GET(get("/api/admin/workers"));
    expect(response.status).toBe(200);
    await expect(read(response)).resolves.toEqual({
      workers: [
        {
          assignmentId: WORKER,
          partyId: PARTY,
          displayName: "Worker Kestrel",
          publicAlias: null,
          securityLevel: "standard",
          securityLevelSource: "unreviewed_default",
          doNotPublish: false,
          hasLegalIdentity: null,
          hasLogin: false,
          createdAt: "2026-11-26T00:00:00+00:00",
        },
      ],
    });
    expect(rpc).toHaveBeenCalledWith("worker_records", {});
    expect(h.serviceKeyUsed).not.toHaveBeenCalled();
  });

  it("B1 (bot round): when the Data API cuts every answer at its row cap, the directory still answers every worker once, page by page in the order display_name then assignment_id, never the first page as the whole list", async () => {
    h.auth.mockResolvedValue(makeAuth("staff"));

    const ids = [1, 2, 3, 4, 5].map(
      (n) => `00000000-0000-4000-8000-00000000c0c${n}`,
    );

    const rpc = stubSession(
      {
        worker_records: {
          data: ids.map((id, n) =>
            row({ assignment_id: id, display_name: `Worker ${n}` }),
          ),
        },
      },
      2,
    );

    const response = await GET(get("/api/admin/workers"));
    expect(response.status).toBe(200);

    const body = z
      .object({ workers: z.array(z.object({ assignmentId: z.string() })) })
      .parse(await read(response));

    expect(body.workers.map((w) => w.assignmentId)).toEqual(ids);
    expect(rpc.orders.length).toBeGreaterThan(1);

    for (const order of rpc.orders) {
      expect(order).toEqual(["display_name", "assignment_id"]);
    }

    expect(rpc.ranges[0]?.[0]).toBe(0);
    expect(rpc.ranges.map(([from]) => from)).toEqual([0, 2, 4, 5]);
  });

  it("B1 (bot round): a later page that fails answers the route's failure with its request id, never the rows read so far", async () => {
    h.auth.mockResolvedValue(makeAuth("staff"));

    const rows = [1, 2, 3].map((n) =>
      row({
        assignment_id: `00000000-0000-4000-8000-00000000c0c${n}`,
        display_name: `Worker ${n}`,
      }),
    );

    stubSession(
      {
        worker_records: {
          readPage: (page) =>
            page === 0
              ? { data: rows }
              : { error: { code: "57014", message: "canceling statement" } },
        },
      },
      2,
    );
    const response = await GET(get("/api/admin/workers"));
    expect(response.status).toBe(500);

    const raw = z
      .looseObject({ requestId: z.string() })
      .parse(await response.clone().json());

    expect(raw.requestId).toBeTypeOf("string");
    await expect(read(response)).resolves.toEqual({ error: FAILURE });
    expect(h.captureError).toHaveBeenCalledOnce();
  });

  it("the reads refuse a missionary and a donor with withOperation's own 403 and a signed-out request with its 401, each with no-store", async () => {
    stubSession({});

    for (const who of ["missionary", "donor"] as const) {
      h.auth.mockResolvedValue(makeAuth(who));

      for (const response of [
        await GET(get("/api/admin/workers")),
        await GET_UNREVIEWED_COUNT(get("/api/admin/workers/unreviewed-count")),
        await GET_RECORD(get(`/api/admin/workers/${WORKER}`), params()),
      ]) {
        expect(response.status, who).toBe(403);
        const body = await read(response);
        expect(body.error).toBe("Forbidden: requires a staff membership");
        expect(body.code).toBeUndefined();
      }
    }

    h.auth.mockResolvedValue({
      isAuthenticated: false,
      userId: null,
      tenantId: null,
      memberships: [],
    });

    for (const response of [
      await GET(get("/api/admin/workers")),
      await POST_REVEAL(
        post(`/api/admin/workers/${WORKER}/reveal`, { reason: "x" }),
        params(),
      ),
    ]) {
      expect(response.status).toBe(401);
      await expect(read(response)).resolves.toEqual({ error: "Unauthorized" });
    }
  });

  it("a read whose answer fails its strict schema, or errors, is 500 with the fixed text, reported by code only, and no unexpected key or database text is returned", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    for (const answer of [
      { data: [{ ...row(), legal_name: SECRET }] },
      { data: [row({ security_level: "unknown" })] },
      { error: { code: "XX000", message: `boom ${SECRET}`, details: SECRET } },
    ]) {
      h.captureError.mockReset();
      stubSession({ worker_records: answer });
      const response = await GET(get("/api/admin/workers"));
      expect(response.status).toBe(500);
      const body = await read(response);
      expect(body).toEqual({ error: FAILURE });
      expect(JSON.stringify(body)).not.toContain(SECRET);
      expect(h.captureError).toHaveBeenCalledOnce();
      expect(JSON.stringify(h.captureError.mock.calls)).not.toContain(SECRET);
    }
  });

  it("the Home count reads the unreviewed signal with an exact head count, so the row cap cannot cut it; an error or a null count is 500, never 0", async () => {
    h.auth.mockResolvedValue(makeAuth("staff"));

    const rpc = stubSession({
      unreviewed_worker_security_levels: { count: 1234 },
    });

    const response = await GET_UNREVIEWED_COUNT(
      get("/api/admin/workers/unreviewed-count"),
    );

    expect(response.status).toBe(200);
    await expect(read(response)).resolves.toEqual({ count: 1234 });
    expect(rpc).toHaveBeenCalledWith(
      "unreviewed_worker_security_levels",
      {},
      { count: "exact", head: true },
    );

    for (const answer of [
      { count: null },
      { error: { code: "57014", message: SECRET } },
    ]) {
      stubSession({ unreviewed_worker_security_levels: answer });

      const failed = await GET_UNREVIEWED_COUNT(
        get("/api/admin/workers/unreviewed-count"),
      );

      expect(failed.status).toBe(500);
      await expect(read(failed)).resolves.toEqual({ error: FAILURE });
    }
  });

  it("the record answers one worker by assignment; a non-UUID id is 404 before any call, and an unknown id is 404", async () => {
    h.auth.mockResolvedValue(makeAuth("staff"));
    let rpc = stubSession({ worker_records: { data: [row()] } });

    const found = await GET_RECORD(
      get(`/api/admin/workers/${WORKER}`),
      params(),
    );

    expect(found.status).toBe(200);
    expect((await read(found)).worker).toMatchObject({
      assignmentId: WORKER,
      hasLegalIdentity: true,
    });
    expect(rpc).toHaveBeenCalledWith("worker_records", {
      p_assignment_id: WORKER,
    });
    rpc = stubSession({ worker_records: { data: [] } });

    const bad = await GET_RECORD(
      get("/api/admin/workers/not-a-uuid"),
      params("not-a-uuid"),
    );

    expect(bad.status).toBe(404);
    await expect(read(bad)).resolves.toEqual({
      error: "Worker not found.",
      code: "NOT_FOUND",
    });
    expect(rpc).not.toHaveBeenCalled();

    const unknown = await GET_RECORD(
      get(`/api/admin/workers/${WORKER}`),
      params(),
    );

    expect(unknown.status).toBe(404);
    await expect(read(unknown)).resolves.toEqual({
      error: "Worker not found.",
      code: "NOT_FOUND",
    });
  });

  it.each(COMMANDS)(
    "%s refuses staff without safety.restrict_publication with 403 NOT_PERMITTED and the fixed text before any call, with no-store",
    async (_name, handler, body) => {
      h.auth.mockResolvedValue(makeAuth("staff"));
      const rpc = stubSession({});

      const response = await handler(
        post(`/api/admin/workers/${WORKER}/x`, body),
        params(),
      );

      expect(response.status).toBe(403);
      await expect(read(response)).resolves.toEqual({
        error: NOT_PERMITTED,
        code: "NOT_PERMITTED",
      });
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it.each(COMMANDS)(
    "%s refuses a body with an unknown key, tenantId included, a non-JSON body and a blank reason before any call",
    async (_name, handler, body) => {
      h.auth.mockResolvedValue(makeAuth("admin"));
      const rpc = stubSession({});

      for (const extra of [{ tenantId: OTHER_TENANT }, { other: 1 }]) {
        const response = await handler(
          post(`/api/admin/workers/${WORKER}/x`, { ...body, ...extra }),
          params(),
        );

        expect(response.status).toBe(400);
        await expect(read(response)).resolves.toEqual({
          error: "Check the form and try again.",
          code: "INVALID_INPUT",
        });
      }

      const text = await handler(
        post(`/api/admin/workers/${WORKER}/x`, "reason", "text/plain"),
        params(),
      );

      expect(text.status).toBe(415);
      await expect(read(text)).resolves.toEqual({
        error: "Check the form and try again.",
        code: "INVALID_INPUT",
      });

      const long = await handler(
        post(`/api/admin/workers/${WORKER}/x`, {
          ...body,
          reason: "x".repeat(501),
        }),
        params(),
      );

      expect(long.status).toBe(400);
      await expect(read(long)).resolves.toEqual({
        error: "Check the form and try again.",
        code: "INVALID_INPUT",
      });

      for (const reason of ["", "   ", "\u00A0\u2003\n"]) {
        const blank = await handler(
          post(`/api/admin/workers/${WORKER}/x`, { ...body, reason }),
          params(),
        );

        expect(blank.status).toBe(400);
        await expect(read(blank)).resolves.toEqual({
          error: "Give a reason.",
          code: "REASON_REQUIRED",
        });
      }

      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["42501", "tenant_guard: anything", 403, "NOT_PERMITTED", NOT_PERMITTED],
    [
      "P0002",
      "No Party with that id in this organization",
      404,
      "NOT_FOUND",
      "Worker not found.",
    ],
    ["22023", "A reason is required", 400, "REASON_REQUIRED", "Give a reason."],
    [
      "22023",
      "Nothing to change",
      400,
      "NOTHING_TO_CHANGE",
      "Choose what to change.",
    ],
    [
      "22023",
      "Lowering a level is lift_worker_restriction's",
      409,
      "LEVEL_CHANGED",
      "This worker's level has changed. Reload to see it.",
    ],
    [
      "22023",
      "Unknown security level",
      400,
      "INVALID_CHANGE",
      "That change is not allowed here.",
    ],
    [
      "22023",
      "Clearing do-not-publish is lift_worker_restriction's",
      400,
      "INVALID_CHANGE",
      "That change is not allowed here.",
    ],
    [
      "23514",
      "a restricted or high-risk worker needs a public alias",
      400,
      "ALIAS_REQUIRED",
      "A restricted or high-risk worker needs a public alias.",
    ],
    [
      "23514",
      "a restricted or high-risk worker's public alias must differ from the legal name",
      400,
      "ALIAS_IS_LEGAL_NAME",
      "The public alias must differ from the worker's legal name.",
    ],
    [
      "55P03",
      "lock timeout",
      503,
      "RETRY",
      "Mission Control is busy. Try again.",
    ],
    ["40001", "serialize", 503, "RETRY", "Mission Control is busy. Try again."],
    ["40P01", "deadlock", 503, "RETRY", "Mission Control is busy. Try again."],
    ["22023", "something new", 500, undefined, FAILURE],
    ["XX000", "internal", 500, undefined, FAILURE],
  ] as const)(
    "restrict maps %s %s to %i %s with the fixed text, never the database's own",
    async (code, message, status, errorCode, text) => {
      h.auth.mockResolvedValue(makeAuth("admin"));
      stubSession({
        worker_records: { data: [row()] },
        restrict_worker_publication: {
          error: { code, message, details: SECRET, hint: SECRET },
        },
      });

      const response = await POST_RESTRICT(
        post(`/api/admin/workers/${WORKER}/restrict`, {
          level: "sensitive",
          reason: "Review",
        }),
        params(),
      );

      expect(response.status).toBe(status);
      const body = await read(response);
      expect(body.error).toBe(text);
      expect(body.code).toBe(errorCode);
      expect(JSON.stringify(body)).not.toContain(message);
      expect(JSON.stringify(body)).not.toContain(SECRET);
      expect(JSON.stringify(h.captureError.mock.calls)).not.toContain(SECRET);
      expect(h.captureError).toHaveBeenCalledTimes(status === 500 ? 1 : 0);
    },
  );

  it("lift maps Raising a level to 409 LEVEL_CHANGED and the reveal maps a missing private row to 404 NO_IDENTITY", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));
    stubSession({
      worker_records: { data: [row()] },
      lift_worker_restriction: {
        error: {
          code: "22023",
          message: "Raising a level is restrict_worker_publication's",
        },
      },
      reveal_worker_identity: {
        error: {
          code: "P0002",
          message: "No private identity for that worker",
        },
      },
    });

    const lift = await POST_LIFT(
      post(`/api/admin/workers/${WORKER}/lift`, {
        level: "restricted",
        reason: "Review",
      }),
      params(),
    );

    expect(lift.status).toBe(409);
    expect((await read(lift)).code).toBe("LEVEL_CHANGED");

    const reveal = await POST_REVEAL(
      post(`/api/admin/workers/${WORKER}/reveal`, { reason: "Review" }),
      params(),
    );

    expect(reveal.status).toBe(404);
    await expect(read(reveal)).resolves.toEqual({
      error: "No legal name is recorded for this worker.",
      code: "NO_IDENTITY",
    });
  });

  it("a command on an id that is not a UUID, or that worker_records does not return, is 404 and calls no command", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    for (const [, handler, body] of COMMANDS) {
      const rpc = stubSession({ worker_records: { data: [] } });

      const unknown = await handler(
        post(`/api/admin/workers/${WORKER}/x`, body),
        params(),
      );

      expect(unknown.status).toBe(404);
      expect((await read(unknown)).code).toBe("NOT_FOUND");
      expect(rpc.mock.calls.map(([fn]) => fn)).toEqual(["worker_records"]);

      const bad = await handler(
        post("/api/admin/workers/nope/x", body),
        params("nope"),
      );

      expect(bad.status).toBe(404);
      expect(rpc).toHaveBeenCalledOnce();
    }
  });

  it("confirm calls nothing and answers 409 LEVEL_CHANGED unless the row is still unreviewed at the body's level; then it sends confirm_worker_security_level that level, the source it read and the organization from the session, never restrict (WP5 rest 2b, issue 2835: the stale confirm; red: restrict without the level and source it read)", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    for (const current of [
      row({ security_level_source: "manual" }),
      row({ security_level: "sensitive" }),
    ]) {
      const rpc = stubSession({ worker_records: { data: [current] } });

      const response = await POST_CONFIRM(
        post(`/api/admin/workers/${WORKER}/confirm`, {
          level: "standard",
          reason: "Review",
        }),
        params(),
      );

      expect(response.status).toBe(409);
      await expect(read(response)).resolves.toEqual({
        error: "This worker's level has changed. Reload to see it.",
        code: "LEVEL_CHANGED",
      });
      expect(rpc.mock.calls.map(([fn]) => fn)).toEqual(["worker_records"]);
    }

    let reads = 0;

    const rpc = stubSession({
      worker_records: {
        readPage: () => ({
          data: [
            reads++ === 0 ? row() : row({ security_level_source: "manual" }),
          ],
        }),
      },
      confirm_worker_security_level: { data: commandAnswer() },
    });

    const response = await POST_CONFIRM(
      post(`/api/admin/workers/${WORKER}/confirm`, {
        level: "standard",
        reason: "Reviewed with the field director",
      }),
      params(),
    );

    expect(response.status).toBe(200);
    expect((await read(response)).worker).toMatchObject({
      securityLevelSource: "manual",
    });
    expect(rpc).toHaveBeenCalledWith("confirm_worker_security_level", {
      p_tenant_id: TENANT,
      p_party_id: PARTY,
      p_expected_level: "standard",
      p_expected_source: "unreviewed_default",
      p_reason: "Reviewed with the field director",
    });
    expect(rpc.mock.calls.map(([fn]) => fn)).not.toContain(
      "restrict_worker_publication",
    );
  });

  it("a confirm whose level or source another command changed after the read answers 409 LEVEL_CHANGED with the reload text, as the entry refuses it (WP5 rest 2b, issue 2835: the stale confirm; red: the change was overwritten)", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));
    stubSession({
      worker_records: { data: [row()] },
      confirm_worker_security_level: {
        error: {
          code: "22023",
          message: "The level changed since it was read",
        },
      },
    });

    const response = await POST_CONFIRM(
      post(`/api/admin/workers/${WORKER}/confirm`, {
        level: "standard",
        reason: "Review",
      }),
      params(),
    );

    expect(response.status).toBe(409);
    await expect(read(response)).resolves.toEqual({
      error: "This worker's level has changed. Reload to see it.",
      code: "LEVEL_CHANGED",
    });
  });

  it("restrict sends p_public_alias null for an absent or blank alias, so raising a level or setting do-not-publish never clears a stored alias, and the alias as given otherwise; the answer is the row read again", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    for (const [body, alias] of [
      [{ doNotPublish: true, reason: "Review" }, null],
      [{ level: "restricted", alias: "  ", reason: "Review" }, null],
      [{ level: "restricted", alias: "Heron", reason: "Review" }, "Heron"],
    ] as const) {
      const rpc = stubSession({
        worker_records: { data: [row({ public_alias: "Birch" })] },
        restrict_worker_publication: { data: commandAnswer() },
      });

      const response = await POST_RESTRICT(
        post(`/api/admin/workers/${WORKER}/restrict`, body),
        params(),
      );

      expect(response.status).toBe(200);
      expect((await read(response)).worker).toMatchObject({
        publicAlias: "Birch",
      });
      expect(rpc.mock.calls[1]).toEqual([
        "restrict_worker_publication",
        expect.objectContaining({
          p_tenant_id: TENANT,
          p_party_id: PARTY,
          p_public_alias: alias,
          p_do_not_publish: "doNotPublish" in body ? true : null,
        }),
      ]);
      expect(rpc.mock.calls.map(([fn]) => fn)).toEqual([
        "worker_records",
        "restrict_worker_publication",
        "worker_records",
      ]);
    }
  });

  it.each([
    ["a zero-width space", "\u200B"],
    ["no-break and em spaces", "\u00A0\u2003"],
    ["a byte-order mark and a word joiner", "\uFEFF\u2060"],
    ["a Mongolian vowel separator and a joiner", "\u180E\u200D"],
    ["a Hangul filler", "\u3164"],
    ["a Braille blank", "\u2800"],
    ["tag characters", "\u{E0020}\u{E0041}"],
    ["spaces, a tab and a zero-width space", " \t\u200B "],
  ])(
    "restrict treats an alias of %s, which the database's safety normalization reduces to nothing, as no alias and sends p_public_alias null, so it cannot clear the stored alias (review fix)",
    async (_label, alias) => {
      h.auth.mockResolvedValue(makeAuth("admin"));

      const rpc = stubSession({
        worker_records: { data: [row({ public_alias: "Birch" })] },
        restrict_worker_publication: { data: commandAnswer() },
      });

      const response = await POST_RESTRICT(
        post(`/api/admin/workers/${WORKER}/restrict`, {
          doNotPublish: true,
          alias,
          reason: "Review",
        }),
        params(),
      );

      expect(response.status).toBe(200);
      expect(rpc.mock.calls[1]).toEqual([
        "restrict_worker_publication",
        expect.objectContaining({
          p_public_alias: null,
          p_do_not_publish: true,
        }),
      ]);
    },
  );

  it("restrict sends an alias with visible text as given, invisible characters and all, for the database to normalize (review fix)", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    const rpc = stubSession({
      worker_records: { data: [row()] },
      restrict_worker_publication: { data: commandAnswer() },
    });

    await POST_RESTRICT(
      post(`/api/admin/workers/${WORKER}/restrict`, {
        level: "restricted",
        alias: "\u200BHeron\u00A0",
        reason: "Review",
      }),
      params(),
    );
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({
      p_public_alias: "\u200BHeron\u00A0",
    });
  });

  it.each(COMMANDS)(
    "%s keeps withOperation's request id when it turns the capability refusal into 403 NOT_PERMITTED (review fix)",
    async (_name, handler, body) => {
      h.auth.mockResolvedValue(makeAuth("staff"));
      stubSession({});

      const response = await handler(
        post(`/api/admin/workers/${WORKER}/x`, body),
        params(),
      );

      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const raw: unknown = await response.json();
      expect(raw).toEqual({
        error: NOT_PERMITTED,
        code: "NOT_PERMITTED",
        requestId: z
          .object({
            requestId: z
              .string()
              .regex(
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
              ),
          })
          .parse(raw).requestId,
      });
    },
  );

  it.each(
    COMMANDS.slice(0, 3).flatMap(([name, handler, body]) =>
      (
        [
          ["its answer does not parse", { legal_name: SECRET }, null],
          [
            "the worker cannot be read again",
            {},
            { error: { code: "57014", message: SECRET } },
          ],
          ["the worker read again is not one row", {}, { data: [] }],
        ] as const
      ).map(
        ([path, extra, reread]) =>
          [name, path, handler, body, extra, reread] as const,
      ),
    ),
  )(
    "B2 (bot round): %s, once the command call returned without an error, answers OUTCOME_UNKNOWN, never that nothing was changed, when %s",
    async (_name, _path, handler, body, extra, reread) => {
      h.auth.mockResolvedValue(makeAuth("admin"));
      stubSession({
        worker_records: {
          readPage: (page) =>
            page === 0 || reread === null ? { data: [row()] } : reread,
        },
        restrict_worker_publication: { data: commandAnswer(extra) },
        lift_worker_restriction: { data: commandAnswer(extra) },
        confirm_worker_security_level: { data: commandAnswer(extra) },
      });

      const response = await handler(
        post(`/api/admin/workers/${WORKER}/x`, body),
        params(),
      );

      expect(response.status).toBe(500);

      const raw = z
        .looseObject({ requestId: z.string() })
        .parse(await response.clone().json());

      expect(raw.requestId).toBeTypeOf("string");
      const answer = await read(response);
      expect(answer).toEqual({
        error: OUTCOME_UNKNOWN,
        code: "OUTCOME_UNKNOWN",
      });
      expect(JSON.stringify(answer)).not.toContain(FAILURE);
      expect(JSON.stringify(answer)).not.toContain(SECRET);
    },
  );

  it("lift sends the level and clear flag as given; a command answer with an extra key, another organization or another Party is 500", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    const rpc = stubSession({
      worker_records: { data: [row({ security_level: "restricted" })] },
      lift_worker_restriction: { data: commandAnswer() },
    });

    const ok = await POST_LIFT(
      post(`/api/admin/workers/${WORKER}/lift`, {
        level: "standard",
        reason: "Review",
      }),
      params(),
    );

    expect(ok.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("lift_worker_restriction", {
      p_tenant_id: TENANT,
      p_party_id: PARTY,
      p_security_level: "standard",
      p_clear_do_not_publish: false,
      p_reason: "Review",
    });

    for (const answer of [
      commandAnswer({ legal_name: SECRET }),
      commandAnswer({ tenant_id: OTHER_TENANT }),
      commandAnswer({ party_id: WORKER }),
    ]) {
      stubSession({
        worker_records: { data: [row()] },
        lift_worker_restriction: { data: answer },
      });

      const response = await POST_LIFT(
        post(`/api/admin/workers/${WORKER}/lift`, {
          clearDoNotPublish: true,
          reason: "Review",
        }),
        params(),
      );

      expect(response.status).toBe(500);
      expect(JSON.stringify(await read(response))).not.toContain(SECRET);
    }
  });

  it("the reveal answers only the three values from the database's answer, never logged or audited by the route; an answer with an extra key or another Party is 500 and returns no value", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const rpc = stubSession({
        worker_records: { data: [row()] },
        reveal_worker_identity: {
          data: {
            party_id: PARTY,
            legal_name: SECRET,
            real_country: "Country Kestrel",
            precise_location: null,
          },
        },
      });

      const response = await POST_REVEAL(
        post(`/api/admin/workers/${WORKER}/reveal`, { reason: "Field visit" }),
        params(),
      );

      expect(response.status).toBe(200);
      await expect(read(response)).resolves.toEqual({
        legalName: SECRET,
        realCountry: "Country Kestrel",
        preciseLocation: null,
      });
      expect(rpc).toHaveBeenCalledWith("reveal_worker_identity", {
        p_tenant_id: TENANT,
        p_party_id: PARTY,
        p_reason: "Field visit",
      });

      for (const data of [
        {
          party_id: PARTY,
          legal_name: SECRET,
          real_country: null,
          precise_location: null,
          extra: SECRET,
        },
        {
          party_id: WORKER,
          legal_name: SECRET,
          real_country: null,
          precise_location: null,
        },
      ]) {
        stubSession({
          worker_records: { data: [row()] },
          reveal_worker_identity: { data },
        });

        const failed = await POST_REVEAL(
          post(`/api/admin/workers/${WORKER}/reveal`, { reason: "x" }),
          params(),
        );

        expect(failed.status).toBe(500);
        expect(JSON.stringify(await read(failed))).not.toContain(SECRET);
      }

      expect(h.auditLog).not.toHaveBeenCalled();

      for (const spy of [consoleError, consoleLog, h.captureError]) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
      }
    } finally {
      consoleError.mockRestore();
      consoleLog.mockRestore();
    }
  });

  it("a reveal whose answer is malformed has already written its audit row, so it answers the outcome-unknown text and code, never that nothing was changed, and returns no value (WP5 rest 2b, issue 2835; red: the failure text)", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      for (const data of [
        null,
        { party_id: PARTY, legal_name: SECRET },
        {
          party_id: PARTY,
          legal_name: SECRET,
          real_country: null,
          precise_location: null,
          extra: SECRET,
        },
      ]) {
        stubSession({
          worker_records: { data: [row()] },
          reveal_worker_identity: { data },
        });

        const failed = await POST_REVEAL(
          post(`/api/admin/workers/${WORKER}/reveal`, { reason: "x" }),
          params(),
        );

        expect(failed.status).toBe(500);
        const body = await read(failed);
        expect(body).toEqual({
          error: OUTCOME_UNKNOWN,
          code: "OUTCOME_UNKNOWN",
        });
        expect(JSON.stringify(body)).not.toContain(SECRET);
      }
    } finally {
      consoleError.mockRestore();
    }
  });

  it("create sends create_worker the names, level, alias, legal entity and reason with the organization from the session, then answers 201 with the worker read back by its id and never the legal name (WP5 rest 2b, create_worker; red: no create route)", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      const rpc = stubSession({
        create_worker: {
          data: {
            tenant_id: TENANT,
            party_id: PARTY,
            assignment_id: WORKER,
            security_level: "standard",
            security_level_source: "unreviewed_default",
          },
        },
        worker_records: { data: [row()] },
      });

      const response = await POST_CREATE(
        post("/api/admin/workers", {
          displayName: "Worker Kestrel",
          legalName: SECRET,
          reason: "New field worker",
        }),
      );

      expect(response.status).toBe(201);
      const body = await read(response);
      expect(body.worker).toMatchObject({
        assignmentId: WORKER,
        securityLevelSource: "unreviewed_default",
      });
      expect(JSON.stringify(body)).not.toContain(SECRET);
      expect(rpc).toHaveBeenCalledWith("create_worker", {
        p_tenant_id: TENANT,
        p_display_name: "Worker Kestrel",
        p_legal_name: SECRET,
        p_real_country: null,
        p_precise_location: null,
        p_security_level: null,
        p_public_alias: null,
        p_legal_entity_id: null,
        p_reason: "New field worker",
      });
      expect(rpc).toHaveBeenCalledWith("worker_records", {
        p_assignment_id: WORKER,
      });

      for (const spy of [consoleError, h.captureError]) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
      }
    } finally {
      consoleError.mockRestore();
    }
  });

  it.each([
    [
      "A display name is required",
      "22023",
      400,
      "DISPLAY_NAME_REQUIRED",
      "Give a display name.",
    ],
    [
      "A legal name is required",
      "22023",
      400,
      "LEGAL_NAME_REQUIRED",
      "Give the worker's legal name.",
    ],
    [
      "Name the legal entity",
      "22023",
      400,
      "LEGAL_ENTITY_REQUIRED",
      "Choose the legal entity this worker serves under.",
    ],
    [
      "No legal entity with that id in this organization",
      "P0002",
      404,
      "LEGAL_ENTITY_NOT_FOUND",
      "That legal entity is not this organization's.",
    ],
    [
      "tenant_guard: missing capability",
      "42501",
      403,
      "NOT_PERMITTED",
      NOT_PERMITTED,
    ],
  ])(
    "create answers %s (%s) with %i %s and its fixed text, never the legal name (WP5 rest 2b, create_worker; red: no create route)",
    async (message, code, status, errorCode, text) => {
      h.auth.mockResolvedValue(makeAuth("admin"));
      stubSession({ create_worker: { error: { code, message } } });

      const response = await POST_CREATE(
        post("/api/admin/workers", {
          displayName: "Worker Kestrel",
          legalName: SECRET,
          reason: "New",
        }),
      );

      expect(response.status).toBe(status);
      const body = await read(response);
      expect(body).toEqual({ error: text, code: errorCode });
    },
  );

  const INVITATION = "00000000-0000-4000-8000-00000000e0e1";
  const SELECTOR = "s".repeat(32);
  const VERIFIER = "v".repeat(43);

  const inviteAnswer = (
    overrides: { tenant_id?: string; party_id?: string; extra?: number } = {},
  ) => ({
    invitation_id: INVITATION,
    tenant_id: TENANT,
    selector: SELECTOR,
    verifier: VERIFIER,
    expires_at: "2026-12-05T09:00:00+00:00",
    role: "missionary",
    staff_role: null,
    is_tenant_admin: false,
    party_id: PARTY,
    assignment_id: WORKER,
    ...overrides,
  });

  it("invite sends invite_worker the worker's Party, the address and the reason with the organization from the session, and answers 201 with the invitation's id, address, expiry and its delivery, no link, no-store and no-referrer, the verifier in no report (WP5 rest 2b, worker invitations; AL-2671: mailed with the switch off too)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    h.auth.mockResolvedValue(makeAuth("admin"));

    const rpc = stubSession({
      worker_records: { data: [row()] },
      invite_worker: { data: inviteAnswer() },
    });

    const response = await POST_INVITE(
      post(`/api/admin/workers/${WORKER}/invite`, {
        email: "heron@example.org",
        reason: "Sign in to your record",
      }),
      params(),
    );

    expect(response.status).toBe(201);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    await expect(read(response)).resolves.toEqual({
      invitation: {
        invitationId: INVITATION,
        email: "heron@example.org",
        expiresAt: "2026-12-05T09:00:00+00:00",
      },
      delivery: "mailed",
    });
    expect(rpc).toHaveBeenCalledWith("invite_worker", {
      p_tenant_id: TENANT,
      p_email: "heron@example.org",
      p_party_id: PARTY,
      p_display_name: null,
      p_legal_name: null,
      p_real_country: null,
      p_precise_location: null,
      p_legal_entity_id: null,
      p_reason: "Sign in to your record",
    });
    expect(JSON.stringify(h.captureError.mock.calls)).not.toContain(VERIFIER);
    vi.unstubAllEnvs();
  });

  it.each([
    ["on", "1"],
    ["off", ""],
  ])(
    "with the switch %s, invite mails the worker's invitation from the organization and answers with no link; with no ready sender it creates nothing (AL-2671 N4 2b, invariants 5, 7 and 12)",
    async (_mode, value) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);

      try {
        const SENDER = {
          apiKey: "re_fixture",
          fromEmail: "care@a.example.test",
          fromName: "Give Hope",
          replyTo: null,
        };

        h.auth.mockResolvedValue(makeAuth("admin"));
        h.inviteReady.mockReset().mockResolvedValue({
          refusal: {
            status: 503,
            body: {
              error:
                "This organization can’t send email yet, so the invitation wasn’t created. Connect the organization’s email first.",
              code: "INVITATION_MAIL_UNAVAILABLE",
            },
          },
        });
        h.inviteMail.mockReset().mockResolvedValue("sent");

        const refusedRpc = stubSession({
          worker_records: { data: [row()] },
          invite_worker: { data: inviteAnswer() },
        });

        const refused = await POST_INVITE(
          post(`/api/admin/workers/${WORKER}/invite`, {
            email: "heron@example.org",
            reason: "Sign in to your record",
          }),
          params(),
        );

        expect(refused.status).toBe(503);
        await expect(read(refused)).resolves.toMatchObject({
          code: "INVITATION_MAIL_UNAVAILABLE",
        });
        expect(refusedRpc).not.toHaveBeenCalledWith(
          "invite_worker",
          expect.anything(),
        );
        expect(h.inviteReady).toHaveBeenCalledWith(
          expect.any(Request),
          TENANT,
          "missionary",
        );

        h.inviteReady.mockResolvedValue({ sender: SENDER });
        stubSession({
          worker_records: { data: [row()] },
          invite_worker: { data: inviteAnswer() },
        });

        const response = await POST_INVITE(
          post(`/api/admin/workers/${WORKER}/invite`, {
            email: "heron@example.org",
            reason: "Sign in to your record",
          }),
          params(),
        );

        expect(response.status).toBe(201);
        const body = await read(response);
        expect(body).toEqual({
          invitation: {
            invitationId: INVITATION,
            email: "heron@example.org",
            expiresAt: "2026-12-05T09:00:00+00:00",
          },
          delivery: "mailed",
        });
        expect(h.inviteMail).toHaveBeenCalledWith(
          expect.objectContaining({
            tenantId: TENANT,
            inviterId: "00000000-0000-4000-8000-000000000001",
            email: "heron@example.org",
            role: "missionary",
            invitation: {
              selector: SELECTOR,
              verifier: VERIFIER,
              expiresAt: "2026-12-05T09:00:00+00:00",
            },
            sender: SENDER,
          }),
        );
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each(["suppressed", "do_not_contact", "unavailable"] as const)(
    "invite answers 201 not-mailed with the reason (%s) when nothing was mailed, in the envelope the screen reads (AL-2681 P3b-2a)",
    async (reason) => {
      h.auth.mockResolvedValue(makeAuth("admin"));
      h.inviteMail.mockResolvedValue(reason);
      stubSession({
        worker_records: { data: [row()] },
        invite_worker: { data: inviteAnswer() },
      });

      const response = await POST_INVITE(
        post(`/api/admin/workers/${WORKER}/invite`, {
          email: "heron@example.org",
          reason: "Sign in to your record",
        }),
        params(),
      );

      expect(response.status).toBe(201);
      const body = await read(response);
      expect(body).toEqual({
        invitation: {
          invitationId: INVITATION,
          email: "heron@example.org",
          expiresAt: "2026-12-05T09:00:00+00:00",
        },
        delivery: "not-mailed",
        reason,
      });
      expect(inviteEnvelopeSchema.parse(body)).toEqual(body);
      expect(JSON.stringify(body)).not.toContain(VERIFIER);
    },
  );

  it("invite calls no command for a worker that already has a login (409 HAS_LOGIN), an invalid address (400 INVALID_INPUT) or a blank reason (400 REASON_REQUIRED) (WP5 rest 2b, worker invitations; red: no invite route)", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    for (const [name, body, worker, status, code] of [
      [
        "has a login",
        { email: "a@example.org", reason: "R" },
        row({ has_login: true }),
        409,
        "HAS_LOGIN",
      ],
      [
        "invalid address",
        { email: "not an address", reason: "R" },
        row(),
        400,
        "INVALID_INPUT",
      ],
      [
        "blank reason",
        { email: "a@example.org", reason: " " },
        row(),
        400,
        "REASON_REQUIRED",
      ],
    ] as const) {
      const rpc = stubSession({ worker_records: { data: [worker] } });

      const response = await POST_INVITE(
        post(`/api/admin/workers/${WORKER}/invite`, body),
        params(),
      );

      expect([name, response.status]).toEqual([name, status]);
      expect([name, (await read(response)).code]).toEqual([name, code]);
      expect(rpc.mock.calls.map(([fn]) => fn)).not.toContain("invite_worker");
    }
  });

  it.each([
    [
      "This worker already has a login",
      "55006",
      409,
      "HAS_LOGIN",
      "This worker already has a login.",
    ],
    [
      "A valid email address is required",
      "22023",
      400,
      "EMAIL_REQUIRED",
      "Give a valid e-mail address.",
    ],
    [
      "No worker with that id in this organization",
      "P0002",
      404,
      "NOT_FOUND",
      "Worker not found.",
    ],
  ])(
    "invite answers %s (%s) with %i %s and its fixed text (WP5 rest 2b, worker invitations; red: no invite route)",
    async (message, code, status, errorCode, text) => {
      h.auth.mockResolvedValue(makeAuth("admin"));
      stubSession({
        worker_records: { data: [row()] },
        invite_worker: { error: { code, message } },
      });

      const response = await POST_INVITE(
        post(`/api/admin/workers/${WORKER}/invite`, {
          email: "heron@example.org",
          reason: "Sign in",
        }),
        params(),
      );

      expect(response.status).toBe(status);
      await expect(read(response)).resolves.toEqual({
        error: text,
        code: errorCode,
      });
    },
  );

  it.each(COMMANDS)(
    "W6 (fix round of 2869): %s refuses a reason made only of invisible characters with 400 REASON_REQUIRED before any call, as the database's normalization would (red: it calls the command)",
    async (_name, handler, body) => {
      h.auth.mockResolvedValue(makeAuth("admin"));

      const refused = {
        error: { code: "22023", message: "A reason is required" },
      };

      const rpc = stubSession({
        worker_records: { data: [row()] },
        restrict_worker_publication: refused,
        lift_worker_restriction: refused,
        confirm_worker_security_level: refused,
        reveal_worker_identity: refused,
      });

      const response = await handler(
        post(`/api/admin/workers/${WORKER}/x`, {
          ...body,
          reason: "​⁠",
        }),
        params(),
      );

      expect(response.status).toBe(400);
      await expect(read(response)).resolves.toEqual({
        error: "Give a reason.",
        code: "REASON_REQUIRED",
      });
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("W1 (fix round of 2869): the legal-entities read answers this organization's entities, id and name only, ordered by name, with no-store, to staff holding Restrict publication; a missionary is refused 403 and nothing is read (red: no read)", async () => {
    const from = vi.fn((table: string, query: [string, string][]) => {
      if (table !== "legal_entities" || query.length !== 3) {
        throw new Error("Unexpected legal entities query");
      }

      return Response.json([
        { id: "00000000-0000-4000-8000-0000000000e1", name: "Give Hope UK" },
        { id: "00000000-0000-4000-8000-0000000000e2", name: "Give Hope US" },
      ]);
    });

    sessionRead = async ({ pathname, searchParams }, request) => {
      if (request.method !== "GET" || !pathname.startsWith("/rest/v1/")) {
        throw new Error("Expected the legal entities read");
      }

      return from(pathname.slice("/rest/v1/".length), [...searchParams]);
    };

    h.auth.mockResolvedValue(makeAuth("admin"));

    const response = await GET_LEGAL_ENTITIES(
      get("/api/admin/workers/legal-entities"),
    );

    expect(response.status).toBe(200);
    await expect(read(response)).resolves.toEqual({
      legalEntities: [
        { id: "00000000-0000-4000-8000-0000000000e1", name: "Give Hope UK" },
        { id: "00000000-0000-4000-8000-0000000000e2", name: "Give Hope US" },
      ],
    });
    expect(from).toHaveBeenCalledExactlyOnceWith("legal_entities", [
      ["select", "id,name"],
      ["tenant_id", `eq.${TENANT}`],
      ["order", "name.asc,id.asc"],
    ]);
    from.mockClear();
    h.auth.mockResolvedValue(makeAuth("missionary"));

    const refused = await GET_LEGAL_ENTITIES(
      get("/api/admin/workers/legal-entities"),
    );

    expect(refused.status).toBe(403);
    expect(from).not.toHaveBeenCalled();
  });

  it.each([
    [
      ["safety.restrict_publication"],
      "Inviting a worker to sign in needs the Manage members permission.",
    ],
    [
      ["people.manage_members"],
      "Inviting a worker to sign in needs the Restrict publication permission.",
    ],
    [
      [],
      "Inviting a worker to sign in needs the Manage members and Restrict publication permissions.",
    ],
  ])(
    "W5 (fix round of 2869): the invite route asks for both capabilities before it reads the worker: holding %j, the answer is 403 naming only what is missing (proposed text), never 409 for a worker with a login, and nothing is read or called (red: it passes on Restrict publication alone and answers in that permission's words)",
    async (held, text) => {
      h.auth.mockResolvedValue(makeAuth("admin"));
      h.capabilities = held;

      const rpc = stubSession({
        worker_records: { data: [row({ has_login: true })] },
      });

      const response = await POST_INVITE(
        post(`/api/admin/workers/${WORKER}/invite`, {
          email: "heron@example.org",
          reason: "Sign in",
        }),
        params(),
      );

      expect(response.status).toBe(403);
      await expect(read(response)).resolves.toEqual({
        error: text,
        code: "NOT_PERMITTED",
      });
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("W5 (fix round of 2869): when the session held both capabilities but the database refuses (42501, a capability removed meanwhile), the invite answers 403 saying the permissions changed, naming none the person may still hold (proposed text; red: the Restrict publication sentence)", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));
    stubSession({
      worker_records: { data: [row()] },
      invite_worker: {
        error: {
          code: "42501",
          message:
            "tenant_guard: the selected assignment does not hold the capability this command requires",
        },
      },
    });

    const response = await POST_INVITE(
      post(`/api/admin/workers/${WORKER}/invite`, {
        email: "heron@example.org",
        reason: "Sign in",
      }),
      params(),
    );

    expect(response.status).toBe(403);
    await expect(read(response)).resolves.toEqual({
      error:
        "Your permissions here have changed. Reload the page to see what you can do.",
      code: "NOT_PERMITTED",
    });
  });

  it("W6 (fix round of 2869): create refuses a reason made only of invisible characters with 400 REASON_REQUIRED and calls nothing (red: it calls create_worker)", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    const rpc = stubSession({
      create_worker: {
        error: { code: "22023", message: "A reason is required" },
      },
    });

    const response = await POST_CREATE(
      post("/api/admin/workers", {
        displayName: "Worker Kestrel",
        legalName: SECRET,
        reason: "​",
      }),
    );

    expect(response.status).toBe(400);
    await expect(read(response)).resolves.toEqual({
      error: "Give a reason.",
      code: "REASON_REQUIRED",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("an invite answer with an extra key, another organization or another Party is the outcome-unknown 500, since an invitation may have been issued, and returns no link (WP5 rest 2b, worker invitations; red: no invite route)", async () => {
    h.auth.mockResolvedValue(makeAuth("admin"));

    for (const answer of [
      inviteAnswer({ extra: 1 }),
      inviteAnswer({ tenant_id: OTHER_TENANT }),
      inviteAnswer({ party_id: WORKER }),
    ]) {
      stubSession({
        worker_records: { data: [row()] },
        invite_worker: { data: answer },
      });

      const response = await POST_INVITE(
        post(`/api/admin/workers/${WORKER}/invite`, {
          email: "heron@example.org",
          reason: "Sign in",
        }),
        params(),
      );

      expect(response.status).toBe(500);
      const body = await read(response);
      expect(body).toEqual({ error: OUTCOME_UNKNOWN, code: "OUTCOME_UNKNOWN" });
      expect(JSON.stringify(body)).not.toContain(VERIFIER);
    }
  });
});
