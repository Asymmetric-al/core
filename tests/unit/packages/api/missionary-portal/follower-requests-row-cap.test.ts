import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import * as followers from "../../../../../packages/api/src/follower-requests";
import { callerFetch } from "../admin/organization-funds-fixture";

type RequestRow = {
  id: string;
  donor_id: string | null;
  status: string;
  access_level: string;
  created_at: string | null;
  updated_at: string;
  donor_name: string | null;
  donor_avatar_url: string | null;
  donor_total_given: number;
  donor_named_to_worker: boolean;
};

const tenant = "00000000-0000-4000-8000-0000000000c1";
const caller = "00000000-0000-4000-8000-0000000000c2";
const assignment = "00000000-0000-4000-8000-0000000000c3";

const NOT_SET_UP_ERROR = {
  code: "42501",
  message:
    "Your sign-in isn't connected to a worker record in this organization yet.",
  hint: "worker_record_not_set_up",
  details: null,
};

interface Database {
  rows: RequestRow[];
  cap: number;
  countsRows: boolean;
  calls: { query: URLSearchParams; counted: boolean; answered: number }[];
  afterCall: ((call: number) => void) | null;
  failOnCall: number | null;
}

const db: Database = {
  rows: [],
  cap: 1000,
  countsRows: true,
  calls: [],
  afterCall: null,
  failOnCall: null,
};

const rejected: unknown[] = [];

function compareValues(left: string | null, right: string | null) {
  if (left === right) {
    return 0;
  }

  if (left === null || right === null) {
    return left === null ? 1 : -1;
  }

  return left < right ? -1 : 1;
}

function answer(query: URLSearchParams, counted: boolean) {
  let rows = db.rows;

  for (const [column, filter] of query) {
    if (column === "select" || column === "order") {
      continue;
    }

    if (column === "limit" || column === "offset") {
      continue;
    }

    const value = filter.slice(filter.indexOf(".") + 1);

    const key = z
      .enum(["id", "status", "created_at"])
      .parse(column, { error: () => `Unexpected filter ${column}` });

    if (filter.startsWith("eq.")) {
      rows = rows.filter((row) => row[key] === value);
    } else if (filter.startsWith("gt.")) {
      rows = rows.filter((row) => row[key] !== null && row[key] > value);
    } else {
      throw new Error(`Unexpected filter ${column}=${filter}`);
    }
  }

  const order = (query.get("order") ?? "").split(",").filter(Boolean);

  const sorted = [...rows].sort((a, b) => {
    for (const clause of order) {
      const [column = "", direction = "asc"] = clause.split(".");
      const key = z.enum(["id", "created_at"]).parse(column);
      const by = compareValues(a[key], b[key]);

      if (by !== 0) {
        return direction === "desc" ? -by : by;
      }
    }

    return 0;
  });

  const offset = Number(query.get("offset") ?? 0);
  const limit = query.get("limit");

  const page = sorted
    .slice(offset, limit === null ? undefined : offset + Number(limit))
    .slice(0, db.cap);

  const headers = new Headers();

  if (counted) {
    headers.set(
      "content-range",
      page.length === 0
        ? `*/${sorted.length}`
        : `${offset}-${offset + page.length - 1}/${sorted.length}`,
    );
  }

  return { page, headers };
}

const send = callerFetch(
  {
    userId: caller,
    profileId: caller,
    tenantId: tenant,
    assignmentId: assignment,
    role: "missionary",
    isTenantAdmin: false,
    staffRole: null,
    revision: "1",
    email: null,
  },
  async (url, request) => {
    if (url.pathname === "/rest/v1/rpc/missionary_own_workspace_record") {
      return Response.json([{ id: caller }]);
    }

    if (url.pathname !== "/rest/v1/rpc/missionary_own_follower_requests") {
      throw new Error(`Unexpected missionary request ${url.pathname}`);
    }

    const call = db.calls.length + 1;

    const counted =
      db.countsRows &&
      (request.headers.get("prefer") ?? "").includes("count=exact");

    if (db.failOnCall === call) {
      db.calls.push({ query: url.searchParams, counted, answered: 0 });

      return Response.json(NOT_SET_UP_ERROR, { status: 403 });
    }

    const { page, headers } = answer(url.searchParams, counted);
    db.calls.push({ query: url.searchParams, counted, answered: page.length });
    db.afterCall?.(call);

    return Response.json(page, { headers });
  },
  "test-token",
);

const hex = (index: number) => index.toString(16).padStart(12, "0");

function requestRows(count: number, status = "pending"): RequestRow[] {
  return Array.from({ length: count }, (_, index) => {
    const minute = (index * 7919) % count;
    const tied = index % 7 === 0 && minute > 0 ? minute - 1 : minute;
    const created = new Date(Date.UTC(2026, 0, 1) + tied * 60_000);

    return {
      id: `00000000-0000-4000-8${status === "pending" ? "000" : "001"}-${hex(index)}`,
      donor_id: `00000000-0000-4000-9000-${hex(index)}`,
      status,
      access_level: "view",
      created_at: created.toISOString(),
      updated_at: created.toISOString(),
      donor_name: `Donor ${index}`,
      donor_avatar_url: null,
      donor_total_given: index % 2,
      donor_named_to_worker: index % 3 !== 0,
    };
  });
}

function expectedOrder(rows: readonly RequestRow[]) {
  return [...rows]
    .sort(
      (a, b) =>
        compareValues(b.created_at, a.created_at) || compareValues(a.id, b.id),
    )
    .map((row) => row.id);
}

const listed = z.object({
  requests: z.array(
    z.object({
      id: z.string(),
      donor_id: z.string().nullable(),
      name: z.string(),
      status: z.string(),
      created_at: z.string(),
    }),
  ),
});

async function list(status = "pending") {
  return await followers.GET(
    new NextRequest(`https://app.test/api/follower-requests?status=${status}`, {
      headers: {
        authorization: "Bearer test-token",
        "x-asym-role-class": "missionary",
      },
    }),
  );
}

async function listIds(status = "pending") {
  const response = await list(status);
  expect(response.status).toBe(200);

  return listed.parse(await response.json()).requests;
}

beforeEach(() => {
  rejected.length = 0;
  db.rows = [];
  db.cap = 1000;
  db.countsRows = true;
  db.calls = [];
  db.afterCall = null;
  db.failOnCall = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        return await send(input, init);
      } catch (error) {
        rejected.push(error);
        throw error;
      }
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (rejected.length > 0) {
    throw new AggregateError(rejected.splice(0), "Unexpected offline request");
  }
});

describe("AL-3339 ISM-44: a missionary's follow requests are read past the Data API row cap", () => {
  it("answers all 1,001 waiting requests, newest first and then by id, where the cap answers 1,000 (red: one read stops at 1,000)", async () => {
    const pending = requestRows(1001);
    db.rows = [...pending, ...requestRows(40, "approved")];

    const requests = await listIds();

    expect(requests.map((row) => row.id)).toEqual(expectedOrder(pending));
    expect(new Set(requests.map((row) => row.status))).toEqual(
      new Set(["pending"]),
    );
  });

  it("keeps the database order for undated requests and sub-millisecond ties across pages", async () => {
    const times = [
      null,
      "2026-01-01T10:10:10.000001+00:00",
      "2026-01-01T10:10:10.000002+00:00",
      null,
    ];

    db.cap = 2;
    db.rows = requestRows(4).map((row, index) => ({
      ...row,
      created_at: times[index] ?? null,
    }));

    const response = await list();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      requests: [0, 3, 2, 1].map((index) => ({
        id: db.rows[index]?.id,
        created_at: times[index],
      })),
    });
  });

  it("keeps each request's redaction when it reads past the cap", async () => {
    const pending = requestRows(1001);
    db.rows = pending;

    const requests = await listIds();

    const shown = new Map(
      requests.map((row) => [
        row.id,
        { donor_id: row.donor_id, name: row.name },
      ]),
    );

    const named = new Map(
      pending.map((row) => [
        row.id,
        row.donor_named_to_worker
          ? { donor_id: row.donor_id, name: row.donor_name }
          : { donor_id: null, name: "Anonymous partner" },
      ]),
    );

    expect(shown).toEqual(named);
  });

  it("reads every request where a lower hosted cap answers fewer rows than a page asks for", async () => {
    const pending = requestRows(1001);
    db.rows = pending;
    db.cap = 120;

    const requests = await listIds();

    expect(requests.map((row) => row.id)).toEqual(expectedOrder(pending));
  });

  it("skips no request when one is decided between two pages", async () => {
    const pending = requestRows(1001);
    db.rows = pending;
    db.cap = 300;

    const decided = [...pending].sort((a, b) => compareValues(a.id, b.id))[10]
      ?.id;

    db.afterCall = (call) => {
      if (call === 1) {
        db.rows = db.rows.map((row) =>
          row.id === decided ? { ...row, status: "approved" } : row,
        );
      }
    };

    const requests = await listIds();

    expect(requests.map((row) => row.id)).toEqual(expectedOrder(pending));
  });

  it("drops no other request when one is deleted between two pages", async () => {
    const pending = requestRows(1001);
    db.rows = pending;
    db.cap = 300;
    const byId = [...pending].sort((a, b) => compareValues(a.id, b.id));
    const deleted = byId[450]?.id;
    db.afterCall = (call) => {
      if (call === 1) {
        db.rows = db.rows.filter((row) => row.id !== deleted);
      }
    };

    const requests = await listIds();

    expect(requests.map((row) => row.id)).toEqual(
      expectedOrder(pending.filter((row) => row.id !== deleted)),
    );
  });

  it("stops when all pending requests after the first page have been decided", async () => {
    const pending = requestRows(4);
    db.rows = pending;
    db.cap = 2;

    db.afterCall = () => {
      db.rows = pending.slice(0, 2);
    };

    const requests = await listIds();
    expect(requests.map((row) => row.id)).toEqual(
      expectedOrder(pending.slice(0, 2)),
    );
    expect(db.calls.map((call) => call.answered)).toEqual([2, 0]);
  });

  it("reads an ordinary list in one database call, as before (no second pass of the requesters' giving figures)", async () => {
    const pending = requestRows(3);
    db.rows = [...pending, ...requestRows(2, "approved")];

    const requests = await listIds();

    expect(requests.map((row) => row.id)).toEqual(expectedOrder(pending));
    expect(db.calls).toHaveLength(1);
  });

  it("reads a list up to the row cap in one database call, as before", async () => {
    const pending = requestRows(1000);
    db.rows = pending;

    const requests = await listIds();

    expect(requests.map((row) => row.id)).toEqual(expectedOrder(pending));
    expect(db.calls).toHaveLength(1);
  });

  it("reads 1,001 requests in two database calls", async () => {
    db.rows = requestRows(1001);

    await expect(listIds()).resolves.toHaveLength(1001);
    expect(db.calls).toHaveLength(2);
  });

  it("reads an empty list in one database call", async () => {
    db.rows = requestRows(2, "approved");

    await expect(listIds()).resolves.toEqual([]);
    expect(db.calls).toHaveLength(1);
  });

  it("still reads to the end when the server answers no count", async () => {
    const pending = requestRows(1001);
    db.rows = pending;
    db.cap = 400;
    db.countsRows = false;

    const requests = await listIds();

    expect(requests.map((row) => row.id)).toEqual(expectedOrder(pending));
  });

  it("keeps the status filter", async () => {
    const approved = requestRows(5, "approved");
    db.rows = [...requestRows(4), ...approved];

    const requests = await listIds("approved");

    expect(requests.map((row) => row.id)).toEqual(expectedOrder(approved));
  });

  it("answers 409 for a worker record not set up, on a later page too", async () => {
    db.rows = requestRows(1001);
    db.failOnCall = 2;

    const response = await list();

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "WORKER_RECORD_NOT_SET_UP",
    });
  });
});
