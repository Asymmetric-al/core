import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { updateReadersSchema } from "../../../../../packages/api/src/admin/workers/envelopes";
import {
  GET_UPDATE_READERS,
  POST_UPDATE_READER,
} from "../../../../../packages/api/src/admin/workers/update-readers";
import { staffRequests } from "./staff-requests";

import type { JsonObject } from "@asym/database/types";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const WORKER = "00000000-0000-4000-8000-00000000c0c1";
const LIST = "staff_update_readers";
const WRITE = "staff_set_update_reader";

const person = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const row = (n: number, overrides: JsonObject = {}) => ({
  donor_id: person(n),
  name: `Reader ${n}`,
  state: "reads",
  has_sign_in: true,
  ...overrides,
});

type Answer = { data?: unknown; error?: { code: string; message: string } };

let answer: Answer = {};
let calls: { name: string; args: JsonObject }[] = [];

const staff = staffRequests("update-readers", async (url, request) => {
  const name = url.pathname.slice("/rest/v1/rpc/".length);

  if (request.method !== "POST" || url.search !== "") {
    throw new Error(`Unexpected request ${url.pathname}`);
  }

  calls.push({
    name,
    args: z.record(z.string(), z.json()).parse(await request.json()),
  });

  return Response.json(answer.error ?? answer.data ?? null, {
    status: answer.error === undefined ? 200 : 400,
  });
});

function select(role: "staff" | "missionary" | "donor") {
  staff.select({
    userId: "00000000-0000-4000-9000-000000000001",
    profileId: "00000000-0000-4000-8000-000000000001",
    email: "member@example.org",
    tenantId: TENANT,
    role,
    staffRole: role === "staff" ? "mobilizer" : null,
    isTenantAdmin: false,
    assignmentId: "00000000-0000-4000-8000-00000000a0a1",
    revision: "1",
  });
}

async function send(
  body?: JsonObject,
  { query = "", worker = WORKER }: { query?: string; worker?: string } = {},
) {
  const request = new NextRequest(
    `https://admin.example.test/api/admin/workers/${worker}/update-readers${query}`,
    body
      ? {
          method: "POST",
          headers: { "content-type": "application/json", ...staff.headers() },
          body: JSON.stringify(body),
        }
      : { headers: staff.headers() },
  );

  const context = { params: Promise.resolve({ assignmentId: worker }) };

  const response = await (body ? POST_UPDATE_READER : GET_UPDATE_READERS)(
    request,
    context,
  );

  expect(response.headers.get("cache-control")).toBe("no-store");

  const answered: unknown = await response.json();

  return { status: response.status, body: answered };
}

describe("AL-3534: staff see who can read a worker's partners-only updates, and end or return it", () => {
  beforeEach(() => {
    calls = [];
    answer = { data: [] };
    select("staff");
  });

  it("answers a page of people, and the place where the next page starts", async () => {
    answer = {
      data: Array.from({ length: 26 }, (_, n) =>
        row(n, n === 1 ? { state: "removed", has_sign_in: false } : {}),
      ),
    };
    const first = await send();

    expect(first.status).toBe(200);
    const page = updateReadersSchema.parse(first.body);
    expect(page.readers).toHaveLength(25);
    expect(page.readers.slice(0, 2)).toEqual([
      { donorId: person(0), name: "Reader 0", state: "reads", hasSignIn: true },
      {
        donorId: person(1),
        name: "Reader 1",
        state: "removed",
        hasSignIn: false,
      },
    ]);

    answer = { data: [row(25)] };

    const query = new URLSearchParams({
      search: "Réa",
      after: page.next ?? "",
    });

    const second = await send(undefined, { query: `?${query}` });

    expect(updateReadersSchema.parse(second.body)).toMatchObject({
      readers: [{ donorId: person(25) }],
      next: null,
    });
    expect(calls).toEqual([
      { name: LIST, args: { p_worker_id: WORKER, p_limit: 26 } },
      {
        name: LIST,
        args: {
          p_worker_id: WORKER,
          p_limit: 26,
          p_search: "Réa",
          p_after_name: "Reader 24",
          p_after_id: person(24),
        },
      },
    ]);
  });

  it.each([true, false])(
    "asks the database command to set removed to %s, for the caller's own organization",
    async (removed) => {
      answer = { data: true };

      await expect(send({ donorId: person(1), removed })).resolves.toEqual({
        status: 200,
        body: { donorId: person(1), removed },
      });
      expect(calls).toEqual([
        {
          name: WRITE,
          args: {
            p_tenant_id: TENANT,
            p_worker_id: WORKER,
            p_donor_id: person(1),
            p_removed: removed,
          },
        },
      ]);
    },
  );

  it("says that a person cannot be found when the command knows nobody, and never that it was saved", async () => {
    answer = { data: null };
    const { status, body } = await send({ donorId: person(1), removed: true });

    expect(status).toBe(404);
    expect(body).toMatchObject({
      error: "This person or worker can’t be found.",
    });
  });

  it.each([
    ["42501", 403],
    ["P0001", 500],
  ])(
    "answers a database refusal %s with %i and none of its words",
    async (code, expected) => {
      answer = { error: { code, message: "Forbidden: secret detail" } };

      for (const body of [undefined, { donorId: person(1), removed: true }]) {
        const refused = await send(body);

        expect(refused.status).toBe(expected);
        expect(JSON.stringify(refused.body)).not.toContain("secret detail");
      }
    },
  );

  it("refuses a malformed request before it asks the database", async () => {
    for (const query of ["?after=nonsense", `?search=${"x".repeat(201)}`]) {
      await expect(send(undefined, { query })).resolves.toMatchObject({
        status: 400,
      });
    }

    for (const body of [
      { donorId: "someone", removed: true },
      { donorId: person(1), removed: "yes" },
      { donorId: person(1), removed: true, tenantId: person(2) },
    ]) {
      await expect(send(body)).resolves.toMatchObject({ status: 400 });
    }

    await expect(send(undefined, { worker: "someone" })).resolves.toMatchObject(
      { status: 404 },
    );
    expect(calls).toEqual([]);
  });

  it.each(["missionary", "donor"] as const)(
    "refuses a %s before it asks the database",
    async (role) => {
      select(role);

      await expect(send()).resolves.toMatchObject({ status: 403 });
      await expect(
        send({ donorId: person(1), removed: true }),
      ).resolves.toMatchObject({ status: 403 });
      expect(calls).toEqual([]);
    },
  );
});
