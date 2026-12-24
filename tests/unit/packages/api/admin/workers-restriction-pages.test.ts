import { getCurrentScope } from "@sentry/nextjs";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  GET_WITHDRAWN_PAGES,
  POST_RESTRICT_PREVIEW,
} from "../../../../../packages/api/src/admin/workers/restriction-pages";
import { staffRequests } from "./staff-requests";

import type { JsonObject } from "@asym/database/types";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const WORKER = "00000000-0000-4000-8000-00000000c0c1";
const PARTY = "00000000-0000-4000-8000-00000000d0d1";
const PAGE = "00000000-0000-4000-8000-00000000f0f1";
const MENU = "00000000-0000-4000-8000-00000000f0f2";
const SITE = "00000000-0000-4000-8000-00000000f0f9";
const SECRET = "Legal Kestrel";
const FAILURE = "Something went wrong. Nothing was changed.";

const NOT_PERMITTED =
  "Only staff with the Restrict publication permission can change these settings.";

const captureError = vi.spyOn(getCurrentScope(), "captureException");

afterAll(() => captureError.mockRestore());

type Answer = { data?: unknown; error?: unknown; count?: number | null };

const answers = new Map<string, Answer>();
let calls: { name: string; args: JsonObject; prefer: string | null }[] = [];

const staff = staffRequests("restriction-pages", async (url, request) => {
  const name = url.pathname.slice("/rest/v1/rpc/".length);

  if (request.method !== "POST" || url.search !== "") {
    throw new Error(`Unexpected request ${url.pathname}`);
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

  const answer = answers.get(name);

  if (!answer) {
    throw new Error(`Unexpected function ${name}`);
  }

  calls.push({ name, args, prefer: request.headers.get("prefer") });

  const headers = new Headers();

  if (answer.count !== undefined && answer.count !== null) {
    headers.set("content-range", `0-0/${answer.count}`);
  }

  return Response.json(answer.error ?? answer.data ?? null, {
    status: answer.error === undefined ? 200 : 400,
    headers,
  });
});

function select(who: "admin" | "member_care" | "missionary" | "donor") {
  const isStaff = who === "admin" || who === "member_care";

  staff.select({
    userId: "00000000-0000-4000-9000-000000000001",
    profileId: "00000000-0000-4000-8000-000000000001",
    email: "member@example.org",
    tenantId: TENANT,
    role: isStaff ? "staff" : who,
    staffRole: isStaff ? "member_care" : null,
    isTenantAdmin: who === "admin",
    assignmentId: "00000000-0000-4000-8000-00000000a0a1",
    revision: "1",
  });
}

const workerRow = {
  assignment_id: WORKER,
  party_id: PARTY,
  display_name: "Worker Kestrel",
  public_alias: null,
  security_level: "standard",
  security_level_source: "manual",
  do_not_publish: false,
  has_legal_identity: true,
  has_login: false,
  created_at: "2026-11-26T00:00:00+00:00",
};

const previewRow = (overrides: JsonObject = {}) => ({
  doc_kind: "page",
  doc_id: PAGE,
  site_id: SITE,
  locale: "en",
  title: "Well project",
  path: "/wells",
  basis: "worker",
  ...overrides,
});

const downRow = (overrides: JsonObject = {}) => ({
  ...previewRow(),
  withdrawn_at: "2026-12-24T09:00:00+00:00",
  ...overrides,
});

const params = (assignmentId = WORKER) => ({
  params: Promise.resolve({ assignmentId }),
});

function preview(body: unknown, assignmentId = WORKER) {
  return POST_RESTRICT_PREVIEW(
    new NextRequest(
      `https://admin.example.test/api/admin/workers/${assignmentId}/restrict/preview`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-asym-name-tenant": "core",
          ...staff.headers(),
        },
        body: JSON.stringify(body),
      },
    ),
    params(assignmentId),
  );
}

function withdrawn(assignmentId = WORKER) {
  return GET_WITHDRAWN_PAGES(
    new NextRequest(
      `https://admin.example.test/api/admin/workers/${assignmentId}/withdrawn-pages`,
      { headers: staff.headers() },
    ),
    params(assignmentId),
  );
}

async function read(response: Response) {
  expect(response.headers.get("cache-control")).toBe("no-store");

  const { requestId: _requestId, ...body } = z
    .looseObject({ requestId: z.string().optional() })
    .parse(await response.json());

  return body;
}

const ROUTES = [
  [
    "the preview",
    "preview_worker_restriction",
    () => preview({ level: "restricted" }),
    previewRow,
  ],
  ["the worker's list", "worker_withdrawn_pages", () => withdrawn(), downRow],
] as const;

describe("AL-2671 FR-82: which live pages a restriction takes down", () => {
  beforeEach(() => {
    captureError.mockReset();
    calls = [];
    answers.clear();
    answers.set("worker_records", { data: [workerRow] });
    select("admin");
  });

  it("the preview asks the database once for the worker's Party with the level, alias and do-not-publish chosen, and answers each page with its reason and the full count", async () => {
    answers.set("preview_worker_restriction", {
      data: [
        previewRow(),
        previewRow({
          doc_kind: "navigation",
          doc_id: MENU,
          title: null,
          path: null,
          basis: "name",
        }),
      ],
      count: 1200,
    });

    const response = await preview({
      level: "restricted",
      alias: "The Radio Worker",
      doNotPublish: true,
    });

    expect(response.status).toBe(200);
    await expect(read(response)).resolves.toEqual({
      count: 1200,
      pages: [
        {
          docKind: "page",
          docId: PAGE,
          locale: "en",
          title: "Well project",
          path: "/wells",
          basis: "worker",
        },
        {
          docKind: "navigation",
          docId: MENU,
          locale: "en",
          title: null,
          path: null,
          basis: "name",
        },
      ],
    });
    expect(calls.filter(({ name }) => name !== "worker_records")).toEqual([
      {
        name: "preview_worker_restriction",
        args: {
          p_party_id: PARTY,
          p_security_level: "restricted",
          p_public_alias: "The Radio Worker",
          p_do_not_publish: true,
        },
        prefer: "count=exact",
      },
    ]);
  });

  it("the preview sends NULL for what is not chosen and for an alias of invisible characters, as Restrict does", async () => {
    answers.set("preview_worker_restriction", { data: [], count: 0 });

    const response = await preview({ alias: "\u200B\u2060 " });

    await expect(read(response)).resolves.toEqual({ count: 0, pages: [] });
    expect(calls.at(-1)?.args).toEqual({
      p_party_id: PARTY,
      p_security_level: null,
      p_public_alias: null,
      p_do_not_publish: null,
    });
  });

  it("the preview refuses an unknown key, a reason, an unknown level and a long alias before it reads anything", async () => {
    for (const body of [
      { level: "restricted", tenantId: TENANT },
      { level: "restricted", reason: "Review" },
      { level: "secret" },
      { alias: "x".repeat(201) },
      { doNotPublish: false },
    ]) {
      const response = await preview(body);

      expect(response.status).toBe(400);
      await expect(read(response)).resolves.toEqual({
        error: "Check the form and try again.",
        code: "INVALID_INPUT",
      });
    }

    expect(calls).toEqual([]);
  });

  it("the worker's list answers the pages still down with the date each was taken down", async () => {
    answers.set("worker_withdrawn_pages", { data: [downRow()], count: 1 });

    const response = await withdrawn();

    expect(response.status).toBe(200);
    await expect(read(response)).resolves.toEqual({
      count: 1,
      pages: [
        {
          docKind: "page",
          docId: PAGE,
          locale: "en",
          title: "Well project",
          path: "/wells",
          basis: "worker",
          withdrawnAt: "2026-12-24T09:00:00+00:00",
        },
      ],
    });
    expect(calls.at(-1)).toEqual({
      name: "worker_withdrawn_pages",
      args: { p_party_id: PARTY },
      prefer: "count=exact",
    });
  });

  describe.each(ROUTES)("%s", (_label, fn, ask, rowOf) => {
    it.each(["member_care", "missionary", "donor"] as const)(
      "answers a %s without the Restrict publication permission 403 and reads nothing",
      async (who) => {
        select(who);
        const response = await ask();

        expect(response.status).toBe(403);
        await read(response);
        expect(calls).toEqual([]);
      },
    );

    it("answers 404 for a worker this organization does not have, and asks for no page", async () => {
      answers.set("worker_records", { data: [] });
      const response = await ask();

      expect(response.status).toBe(404);
      await expect(read(response)).resolves.toEqual({
        error: "Worker not found.",
        code: "NOT_FOUND",
      });
      expect(calls.map(({ name }) => name)).toEqual(["worker_records"]);
    });

    it.each([
      [
        "the database refuses the caller",
        { error: { code: "42501", message: SECRET } },
        403,
        NOT_PERMITTED,
      ],
      [
        "the worker left the organization in between",
        { error: { code: "P0002", message: SECRET } },
        404,
        "Worker not found.",
      ],
      [
        "the read runs out of time",
        { error: { code: "57014", message: SECRET, details: SECRET } },
        500,
        FAILURE,
      ],
      ["the count is missing", { data: [], count: null }, 500, FAILURE],
      [
        "the count is lower than the pages",
        { data: [rowOf()], count: 0 },
        500,
        FAILURE,
      ],
      [
        "a page carries another field",
        { data: [rowOf({ legal_name: SECRET })], count: 1 },
        500,
        FAILURE,
      ],
      [
        "a reason is unknown",
        { data: [rowOf({ basis: SECRET })], count: 1 },
        500,
        FAILURE,
      ],
    ] as const)(
      "when %s, answers a fixed text and repeats nothing from the database, in the answer or the report",
      async (_case, answer, status, error) => {
        answers.set(fn, answer);

        const response = await ask();

        expect(response.status).toBe(status);
        const body = await read(response);

        expect(body.error).toBe(error);
        expect(JSON.stringify(body)).not.toContain(SECRET);
        expect(JSON.stringify(captureError.mock.calls)).not.toContain(SECRET);
        expect(captureError).toHaveBeenCalledTimes(status === 500 ? 1 : 0);
      },
    );
  });

  it("neither route asks for a worker with an id that is not a UUID", async () => {
    for (const response of [
      await preview({ level: "restricted" }, "not-a-uuid"),
      await withdrawn("not-a-uuid"),
    ]) {
      expect(response.status).toBe(404);
      await read(response);
    }

    expect(calls).toEqual([]);
  });
});
