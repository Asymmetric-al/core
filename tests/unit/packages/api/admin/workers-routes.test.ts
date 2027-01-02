import { readFileSync } from "node:fs";

import { serviceClient } from "./staff-clients";
import { staffRequests } from "./staff-requests";
import { getCurrentScope } from "@sentry/nextjs";
import type { Caller } from "./organization-funds-fixture";
import type {
  mailInvitationLink,
  readyToInvite,
} from "../../../../../packages/api/src/auth/invitation-link";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import { NextRequest } from "next/server";
import {
  assert,
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import {
  POST_CONFIRM,
  POST_CREATE,
  createWorkerInvite,
  POST_LIFT,
  POST_RESTRICT,
  POST_REVEAL as revealIdentity,
} from "../../../../../packages/api/src/admin/workers/commands";
import { inviteEnvelopeSchema } from "../../../../../packages/api/src/admin/workers/envelopes";
import {
  INVITE_CAPABILITIES,
  inviteNotPermitted,
} from "../../../../../packages/api/src/admin/workers/contract";
import {
  GET,
  GET_ALIAS_WARNINGS,
  GET_FUND_NAMES,
  GET_LEGAL_ENTITIES,
  GET_RECORD,
  GET_UNREVIEWED_COUNT,
} from "../../../../../packages/api/src/admin/workers/read";

import type { JsonObject } from "@asym/database/types";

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

const h = {
  captureError: vi.spyOn(getCurrentScope(), "captureException"),
  auditLog: vi.fn(),
  inviteReady: vi.fn<typeof readyToInvite>(),
  inviteMail: vi.fn<typeof mailInvitationLink>(),
};

afterAll(() => h.captureError.mockRestore());

const POST_REVEAL = (...args: Parameters<typeof revealIdentity>) =>
  runWithOperationResources(
    {
      getAdminClient: serviceClient,
      createAuditLogger: () => ({ logExport: h.auditLog, log: h.auditLog }),
    },
    () => revealIdentity(...args),
  );

const POST_INVITE = createWorkerInvite({
  readyToInvite: h.inviteReady,
  mailInvitationLink: h.inviteMail,
});

let sessionRead: (url: URL, request: Request) => Promise<Response>;

type Who = "admin" | "staff" | "missionary" | "donor";

const staff = staffRequests(
  "worker-fixture",
  async (url, request) => await sessionRead(url, request),
);

function selectWorker(who: Who) {
  const role = who === "admin" ? "staff" : who;

  const caller: Caller = {
    userId: "00000000-0000-4000-9000-000000000001",
    profileId: "00000000-0000-4000-8000-000000000001",
    email: "member@example.org",
    tenantId: TENANT,
    role,
    staffRole: role === "staff" ? "member_care" : null,
    isTenantAdmin: who === "admin",
    assignmentId: who === "admin" ? ADMIN_ROW : STAFF_ROW,
    revision: "1",
  };

  staff.select(caller);
}

function row(
  overrides: {
    assignment_id?: string;
    display_name?: string;
    public_alias?: string | null;
    security_level?: string;
    security_level_source?: string;
    do_not_publish?: boolean;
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

const PAGED_READS = new Map([
  ["worker_records", "display_name.asc,assignment_id.asc"],
  ["worker_alias_warnings", "assignment_id.asc"],
  ["fund_names_to_review", "fund_id.asc"],
]);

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
        order === null ||
        order !== PAGED_READS.get(name) ||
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
    headers: { ...staff.headers() },
  });
}

function post(path: string, body: unknown, type = "application/json") {
  const raw = z.string().safeParse(body);

  return new NextRequest(`https://admin.example.test${path}`, {
    method: "POST",
    headers: {
      "content-type": type,
      "x-asym-name-tenant": "core",
      ...staff.headers(),
    },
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
    sessionRead = async (url) => {
      throw new Error(`Unexpected worker query ${url.pathname}`);
    };

    h.captureError.mockReset();
    h.auditLog.mockReset();
    h.inviteReady.mockReset().mockResolvedValue({
      sender: {
        apiKey: "re_fixture",
        fromEmail: "care@a.example.test",
        fromName: "Give Hope",
        replyTo: null,
        id: "sender",
        organization: "Give Hope",
      },
    });
    h.inviteMail.mockReset().mockResolvedValue("sent");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    assert.deepEqual(serviceClient.mock.calls, []);
  });

  it("the directory answers every staff member the ten fields in camelCase with no-store, has_legal_identity passed as it came (null without the capability)", async () => {
    selectWorker("staff");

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
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("B1 (bot round): when the Data API cuts every answer at its row cap, the directory still answers every worker once, page by page in the order display_name then assignment_id, never the first page as the whole list", async () => {
    selectWorker("staff");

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
    selectWorker("staff");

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
      selectWorker(who);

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

    staff.select(null);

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
    selectWorker("admin");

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
    selectWorker("staff");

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

  it.each([true, false])(
    "AL-2687: the record of a hidden worker says whether a country hold is in force (%s) to staff who may restrict publication",
    async (held) => {
      selectWorker("admin");

      const rpc = stubSession({
        worker_records: { data: [row({ do_not_publish: true })] },
        worker_has_country_hold: { data: held },
      });

      const response = await GET_RECORD(
        get(`/api/admin/workers/${WORKER}`),
        params(),
      );

      expect(response.status).toBe(200);
      expect((await read(response)).worker).toMatchObject({
        countryHold: held,
      });
      expect(rpc).toHaveBeenCalledWith("worker_has_country_hold", {
        p_party_id: PARTY,
      });
    },
  );

  it("AL-2687: the record asks about no hold for other staff or a worker who is not hidden", async () => {
    selectWorker("staff");
    stubSession({ worker_records: { data: [row({ do_not_publish: true })] } });

    const other = await GET_RECORD(
      get(`/api/admin/workers/${WORKER}`),
      params(),
    );

    expect((await read(other)).worker).not.toHaveProperty("countryHold");

    selectWorker("admin");
    stubSession({ worker_records: { data: [row()] } });

    const shown = await GET_RECORD(
      get(`/api/admin/workers/${WORKER}`),
      params(),
    );

    expect((await read(shown)).worker).toMatchObject({ countryHold: false });
  });

  it.each([{ error: { code: "XX000", message: SECRET } }, { data: null }])(
    "AL-2687: the record is not shown when the hold could not be read",
    async (answer) => {
      selectWorker("admin");
      stubSession({
        worker_records: { data: [row({ do_not_publish: true })] },
        worker_has_country_hold: answer,
      });

      const response = await GET_RECORD(
        get(`/api/admin/workers/${WORKER}`),
        params(),
      );

      expect(response.status).toBe(500);
      await expect(read(response)).resolves.toEqual({ error: FAILURE });
    },
  );

  it("the record answers one worker by assignment; a non-UUID id is 404 before any call, and an unknown id is 404", async () => {
    selectWorker("staff");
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
      selectWorker("staff");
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
      selectWorker("admin");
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
      selectWorker("admin");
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
    selectWorker("admin");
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
    selectWorker("admin");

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
    selectWorker("admin");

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
    selectWorker("admin");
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
    selectWorker("admin");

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
      selectWorker("admin");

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
    selectWorker("admin");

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
      selectWorker("staff");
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
      selectWorker("admin");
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
    selectWorker("admin");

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
    selectWorker("admin");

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
    selectWorker("admin");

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
    selectWorker("admin");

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
        p_alias_is_pseudonym: false,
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
      selectWorker("admin");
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

  const KNOWN_NAME_REFUSAL = {
    code: "23514",
    message:
      "a name Core already holds for a restricted or high-risk worker is not an alias; the worker needs a public alias",
    hint: "alias_repeats_known_name",
  };

  const NOT_CONFIRMABLE_REFUSAL = {
    code: "23514",
    message:
      "this alias cannot be confirmed as a pseudonym; a restricted or high-risk worker needs a public alias",
    hint: "alias_confirmation_refused",
  };

  it.each([
    [
      "ALIAS_ALREADY_KNOWN",
      KNOWN_NAME_REFUSAL,
      "Core already uses this name for the worker, so people may know it. Choose a different alias, or confirm below.",
    ],
    [
      "PSEUDONYM_NOT_CONFIRMABLE",
      NOT_CONFIRMABLE_REFUSAL,
      "This name can't be confirmed as a pseudonym. Choose a different alias.",
    ],
  ] as const)(
    "AL-2671: restrict and create answer %s from the refusal's hint, before its message, with the fixed text and none of the database's",
    async (code, error, text) => {
      selectWorker("admin");
      stubSession({
        worker_records: { data: [row()] },
        restrict_worker_publication: { error: { ...error, details: SECRET } },
        create_worker: { error: { ...error, details: SECRET } },
      });

      const answers = [
        await POST_RESTRICT(
          post(`/api/admin/workers/${WORKER}/restrict`, {
            level: "restricted",
            alias: "Heron",
            reason: "Review",
          }),
          params(),
        ),
        await POST_CREATE(
          post("/api/admin/workers", {
            displayName: "Worker Kestrel",
            legalName: SECRET,
            level: "restricted",
            alias: "Heron",
            reason: "New",
          }),
        ),
      ];

      for (const response of answers) {
        expect(response.status).toBe(400);
        await expect(read(response)).resolves.toEqual({ error: text, code });
      }

      expect(h.captureError).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["ends a do not publish", { clearDoNotPublish: true }],
    ["lowers a level", { level: "standard" }],
  ])(
    "AL-2687: a lift that %s without the worker's agreement answers 409 and says what is missing, and is no fault",
    async (_, change) => {
      selectWorker("admin");
      stubSession({
        worker_records: { data: [row({ do_not_publish: true })] },
        lift_worker_restriction: {
          error: {
            code: "55000",
            message:
              "Lowering a worker's protection needs the worker's recorded agreement",
            hint: "WORKER_CONSENT_REQUIRED",
            details: SECRET,
          },
        },
      });

      const response = await POST_LIFT(
        post(`/api/admin/workers/${WORKER}/lift`, {
          ...change,
          reason: "Review",
        }),
        params(),
      );

      expect(response.status).toBe(409);
      await expect(read(response)).resolves.toEqual({
        error:
          "Record the worker's agreement before you lower their protection or end this do not publish.",
        code: "WORKER_CONSENT_REQUIRED",
      });
      expect(h.captureError).not.toHaveBeenCalled();
    },
  );

  it("AL-2671: the build that reads refusals by message alone shows both new ones as the alias refusal it already has", () => {
    const readByMessage = ({ message }: { message: string }) => {
      if (message.endsWith("needs a public alias")) {
        return "ALIAS_REQUIRED";
      }

      if (message.endsWith("must differ from the legal name")) {
        return "ALIAS_IS_LEGAL_NAME";
      }

      return null;
    };

    expect(
      [KNOWN_NAME_REFUSAL, NOT_CONFIRMABLE_REFUSAL].map(readByMessage),
    ).toEqual(["ALIAS_REQUIRED", "ALIAS_REQUIRED"]);
  });

  it("AL-2671: a hint counts only on a check violation, and an unknown hint leaves the message to decide", async () => {
    selectWorker("admin");

    for (const [error, status, code] of [
      [{ ...KNOWN_NAME_REFUSAL, code: "XX000" }, 500, undefined],
      [{ ...KNOWN_NAME_REFUSAL, hint: "other" }, 400, "ALIAS_REQUIRED"],
      [{ ...KNOWN_NAME_REFUSAL, hint: null }, 400, "ALIAS_REQUIRED"],
    ] as const) {
      stubSession({
        worker_records: { data: [row()] },
        restrict_worker_publication: { error },
      });

      const response = await POST_RESTRICT(
        post(`/api/admin/workers/${WORKER}/restrict`, {
          level: "restricted",
          alias: "Heron",
          reason: "Review",
        }),
        params(),
      );

      expect(response.status).toBe(status);
      expect((await read(response)).code).toBe(code);
    }
  });

  it.each([
    [undefined, false],
    [false, false],
    [true, true],
  ])(
    "AL-2671: restrict and create given aliasIsPseudonym %s send p_alias_is_pseudonym %s, so a rise is always held to a typed alias",
    async (aliasIsPseudonym, sent) => {
      selectWorker("admin");

      const rpc = stubSession({
        worker_records: { data: [row()] },
        restrict_worker_publication: { data: commandAnswer() },
        create_worker: { error: { code: "40001", message: "serialize" } },
      });

      const alias = { level: "restricted", alias: "Heron", aliasIsPseudonym };

      await POST_RESTRICT(
        post(`/api/admin/workers/${WORKER}/restrict`, {
          ...alias,
          reason: "Review",
        }),
        params(),
      );
      await POST_CREATE(
        post("/api/admin/workers", {
          ...alias,
          displayName: "Worker Kestrel",
          legalName: SECRET,
          reason: "New",
        }),
      );

      for (const command of ["restrict_worker_publication", "create_worker"]) {
        expect(
          rpc.mock.calls.find(([fn]) => fn === command)?.[1],
        ).toMatchObject({
          p_public_alias: "Heron",
          p_alias_is_pseudonym: sent,
        });
      }
    },
  );

  it("AL-2671: restrict and create refuse a pseudonym confirmation that is not true or false before any command", async () => {
    selectWorker("admin");
    const rpc = stubSession({});

    const alias = {
      level: "restricted",
      alias: "Heron",
      aliasIsPseudonym: "yes",
      reason: "Review",
    };

    const answers = [
      await POST_RESTRICT(
        post(`/api/admin/workers/${WORKER}/restrict`, alias),
        params(),
      ),
      await POST_CREATE(
        post("/api/admin/workers", {
          ...alias,
          displayName: "Worker Kestrel",
          legalName: SECRET,
        }),
      ),
    ];

    for (const response of answers) {
      expect(response.status).toBe(400);
      expect((await read(response)).code).toBe("INVALID_INPUT");
    }

    expect(rpc).not.toHaveBeenCalled();
  });

  const SECOND = "00000000-0000-4000-8000-00000000c0c2";

  it("AL-2671: the alias warnings answer the assignment and the kinds of name only, every page, with no-store", async () => {
    selectWorker("admin");

    const rpc = stubSession(
      {
        worker_alias_warnings: {
          data: [
            { assignment_id: WORKER, sources: ["display_name", "fund"] },
            { assignment_id: SECOND, sources: ["profile_revision"] },
          ],
        },
      },
      1,
    );

    const response = await GET_ALIAS_WARNINGS(
      get("/api/admin/workers/alias-warnings"),
    );

    expect(response.status).toBe(200);
    await expect(read(response)).resolves.toEqual({
      warnings: [
        { assignmentId: WORKER, sources: ["display_name", "fund"] },
        { assignmentId: SECOND, sources: ["profile_revision"] },
      ],
    });
    expect(new Set(rpc.mock.calls.map(([fn]) => fn))).toEqual(
      new Set(["worker_alias_warnings"]),
    );
    expect(
      rpc.orders.every((order) => order.join(",") === "assignment_id"),
    ).toBe(true);
  });

  it.each(["staff", "missionary", "donor"] as const)(
    "AL-2671: the alias warnings refuse a %s without safety.restrict_publication with 403 and read nothing",
    async (who) => {
      selectWorker(who);
      const rpc = stubSession({});

      const response = await GET_ALIAS_WARNINGS(
        get("/api/admin/workers/alias-warnings"),
      );

      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("AL-2671: the alias warnings answer 403 when the database refuses the caller, and 500 with the fixed text for a failure, a name in the answer or an unknown kind", async () => {
    selectWorker("admin");

    for (const [answer, status, error] of [
      [{ error: { code: "42501", message: SECRET } }, 403, NOT_PERMITTED],
      [{ error: { code: "57014", message: SECRET } }, 500, FAILURE],
      [
        {
          data: [
            { assignment_id: WORKER, sources: ["fund"], legal_name: SECRET },
          ],
        },
        500,
        FAILURE,
      ],
      [{ data: [{ assignment_id: WORKER, sources: [SECRET] }] }, 500, FAILURE],
    ] as const) {
      stubSession({ worker_alias_warnings: answer });

      const response = await GET_ALIAS_WARNINGS(
        get("/api/admin/workers/alias-warnings"),
      );

      expect(response.status).toBe(status);
      const body = await read(response);
      expect(body.error).toBe(error);
      expect(JSON.stringify(body)).not.toContain(SECRET);
    }
  });

  const fundRow = (id: string, inName: boolean) => ({
    fund_id: id,
    fund_name: "Clean water",
    fund_code: "WATER",
    public_visibility: "listed",
    is_active: true,
    in_name: inName,
    in_public_note: !inName,
    assignment_ids: [WORKER],
  });

  it("AL-2671: the fund names to review answer every page with no-store", async () => {
    selectWorker("admin");

    const rpc = stubSession(
      {
        fund_names_to_review: {
          data: [fundRow(WORKER, true), fundRow(SECOND, false)],
        },
      },
      1,
    );

    const response = await GET_FUND_NAMES(get("/api/admin/workers/fund-names"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(read(response)).resolves.toEqual({
      funds: [
        { id: WORKER, inName: true },
        { id: SECOND, inName: false },
      ].map(({ id, inName }) => ({
        id,
        name: "Clean water",
        code: "WATER",
        visibility: "listed",
        isActive: true,
        inName,
        inPublicNote: !inName,
        assignmentIds: [WORKER],
      })),
    });
    expect(new Set(rpc.mock.calls.map(([fn]) => fn))).toEqual(
      new Set(["fund_names_to_review"]),
    );
    expect(rpc.orders.every((order) => order.join(",") === "fund_id")).toBe(
      true,
    );
  });

  it.each(["staff", "missionary", "donor"] as const)(
    "AL-2671: the fund names to review refuse a %s without safety.restrict_publication with 403 and read nothing",
    async (who) => {
      selectWorker(who);
      const rpc = stubSession({});

      const response = await GET_FUND_NAMES(
        get("/api/admin/workers/fund-names"),
      );

      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("AL-2671: the fund names to review answer 403 when the database refuses the caller, and 500 with the fixed text for a failure or an unexpected row", async () => {
    selectWorker("admin");

    for (const [answer, status, error] of [
      [{ error: { code: "42501", message: SECRET } }, 403, NOT_PERMITTED],
      [{ error: { code: "57014", message: SECRET } }, 500, FAILURE],
      [
        { data: [{ ...fundRow(WORKER, true), legal_name: SECRET }] },
        500,
        FAILURE,
      ],
    ] as const) {
      stubSession({ fund_names_to_review: answer });

      const response = await GET_FUND_NAMES(
        get("/api/admin/workers/fund-names"),
      );

      expect(response.status).toBe(status);
      const body = await read(response);
      expect(body.error).toBe(error);
      expect(JSON.stringify(body)).not.toContain(SECRET);
    }
  });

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
    selectWorker("admin");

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
          id: "sender",
          organization: "Give Hope",
        };

        selectWorker("admin");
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
      selectWorker("admin");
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
    selectWorker("admin");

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
        "generated address of a donor login",
        { email: `${"a".repeat(32)}@donor-login.invalid`, reason: "R" },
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
      selectWorker("admin");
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
      selectWorker("admin");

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
      if (table !== "legal_entities" || query.length !== 5) {
        throw new Error("Unexpected legal entities query");
      }

      const offset = Number(new URLSearchParams(query).get("offset"));

      return Response.json(
        [
          { id: "00000000-0000-4000-8000-0000000000e1", name: "Give Hope UK" },
          { id: "00000000-0000-4000-8000-0000000000e2", name: "Give Hope US" },
        ].slice(offset),
      );
    });

    sessionRead = async ({ pathname, searchParams }, request) => {
      if (request.method !== "GET" || !pathname.startsWith("/rest/v1/")) {
        throw new Error("Expected the legal entities read");
      }

      return from(pathname.slice("/rest/v1/".length), [...searchParams]);
    };

    selectWorker("admin");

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
    expect(from.mock.calls).toEqual(
      ["0", "2"].map((offset) => [
        "legal_entities",
        [
          ["select", "id,name"],
          ["tenant_id", `eq.${TENANT}`],
          ["order", "name.asc,id.asc"],
          ["offset", offset],
          ["limit", "500"],
        ],
      ]),
    );
    from.mockClear();
    selectWorker("missionary");

    const refused = await GET_LEGAL_ENTITIES(
      get("/api/admin/workers/legal-entities"),
    );

    expect(refused.status).toBe(403);
    expect(from).not.toHaveBeenCalled();
  });

  it("reports the database's own code when a later page of legal entities fails, and answers no partial list", async () => {
    selectWorker("admin");
    sessionRead = async ({ searchParams }) =>
      searchParams.get("offset") === "1"
        ? Response.json(
            { code: "57014", message: `canceling ${SECRET}` },
            { status: 400 },
          )
        : Response.json([
            {
              id: "00000000-0000-4000-8000-0000000000e1",
              name: "Give Hope UK",
            },
          ]);

    const response = await GET_LEGAL_ENTITIES(
      get("/api/admin/workers/legal-entities"),
    );

    expect(response.status).toBe(500);
    await expect(read(response)).resolves.toEqual({ error: FAILURE });
    expect(h.captureError).toHaveBeenCalledOnce();
    const reported = JSON.stringify(h.captureError.mock.calls);
    expect(reported).toContain("57014");
    expect(reported).not.toContain(SECRET);
  });

  it("checks each invite capability under its own name, so holding one cannot pass for the other", () => {
    const source = readFileSync(
      "packages/api/src/admin/workers/commands.ts",
      "utf-8",
    );

    const checked = [
      ...source.matchAll(
        /"([\w.]+)":\s*hasContextCapability\(\s*auth,\s*"([\w.]+)",?\s*\)/g,
      ),
    ].map((match) => [match[1], match[2]]);

    expect(checked).toEqual(
      INVITE_CAPABILITIES.map((capability) => [capability, capability]),
    );
  });

  it("W5 (fix round of 2869): the invite route asks for both capabilities before it reads the worker: a staff row holding neither gets 403 naming both (proposed text), never 409 for a worker with a login, and nothing is read or called (red: it passes on Restrict publication alone and answers in that permission's words)", async () => {
    selectWorker("staff");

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
      error:
        "Inviting a worker to sign in needs the Manage members and Restrict publication permissions.",
      code: "NOT_PERMITTED",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    [
      ["people.manage_members"],
      "Inviting a worker to sign in needs the Manage members permission.",
    ],
    [
      ["safety.restrict_publication"],
      "Inviting a worker to sign in needs the Restrict publication permission.",
    ],
  ] as const)(
    "W5 (fix round of 2869): missing only %j, the invite refusal is 403 naming only that permission (proposed text)",
    async (missing, text) => {
      const response = inviteNotPermitted(missing);

      expect(response.status).toBe(403);
      await expect(read(response)).resolves.toEqual({
        error: text,
        code: "NOT_PERMITTED",
      });
    },
  );

  it("W5 (fix round of 2869): when the session held both capabilities but the database refuses (42501, a capability removed meanwhile), the invite answers 403 saying the permissions changed, naming none the person may still hold (proposed text; red: the Restrict publication sentence)", async () => {
    selectWorker("admin");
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
    selectWorker("admin");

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
    selectWorker("admin");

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
