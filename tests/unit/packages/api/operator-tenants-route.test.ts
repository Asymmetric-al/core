import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GET } from "../../../../packages/api/src/operator/tenants";
import { createCheckedFetch } from "./checked-fetch";

const { checkedFetch, transportFailures } = createCheckedFetch();

const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const OP_USER = "00000000-0000-4000-9000-0000000000f1";
const OPS_HOST = "ops.asymmetric.al";

const NEXT_ROUTE_PATH = path.resolve(
  import.meta.dirname,
  "../../../../apps/admin/app/api/operator/tenants/route.ts",
);

const ANSWER = {
  organizations: [
    {
      id: TENANT_A,
      name: "Hope Missions",
      slug: "hope-missions",
      status: "suspended",
    },
  ],
  more: false,
};

interface Answer {
  data: unknown;
  error: { code: string; message: string } | null;
}

const rpc = vi.fn<(name: string, args: unknown) => Answer>();

function list(
  query = "",
  init: { host?: string; authorization?: string } = {},
) {
  const host = init.host ?? OPS_HOST;

  return GET(
    new NextRequest(`https://${host}/api/operator/tenants${query}`, {
      headers: {
        host,
        authorization: init.authorization ?? "Bearer operator-fixture",
      },
    }),
  );
}

function answers(options: { session?: Answer; list?: Answer } = {}) {
  rpc.mockImplementation((name) => {
    if (name === "platform_operator_session") {
      return options.session ?? { data: { operator_id: OP_USER }, error: null };
    }

    if (name === "operator_organizations") {
      return options.list ?? { data: ANSWER, error: null };
    }

    throw new Error(`Unexpected operator command ${name}`);
  });
}

const listCalls = () =>
  rpc.mock.calls.filter(([name]) => name === "operator_organizations");

beforeEach(() => {
  vi.stubEnv("OPERATIONS_NAMES", OPS_HOST);
  rpc.mockReset();
  answers();
  vi.stubGlobal(
    "fetch",
    checkedFetch(async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);

      if (request.headers.get("authorization") !== "Bearer operator-fixture") {
        throw new Error("Expected the operator session");
      }

      if (pathname === "/auth/v1/user") {
        return Response.json({ id: OP_USER });
      }

      if (!pathname.startsWith("/rest/v1/rpc/")) {
        throw new Error(`Unexpected operator query ${pathname}`);
      }

      const { data, error } = rpc(
        pathname.slice(13),
        z.json().parse(await request.json()),
      );

      return Response.json(error ?? data, { status: error ? 400 : 200 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

describe("AL-2683 WP10 FR-84: the operators' list of organizations", () => {
  it("is a thin re-export in the admin app", () => {
    expect(existsSync(NEXT_ROUTE_PATH)).toBe(true);
    expect(readFileSync(NEXT_ROUTE_PATH, "utf-8").trim()).toBe(
      'export { GET } from "@asym/api/operator/tenants";',
    );
  });

  it("answers the organizations on the operator's own token, uncached", async () => {
    const response = await list("?search=%20Hope%20");

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    await expect(response.json()).resolves.toEqual(ANSWER);
    expect(listCalls()).toEqual([
      ["operator_organizations", { p_search: "Hope", p_limit: 50 }],
    ]);
  });

  it("asks for every organization when there is no search", async () => {
    await expect(list()).resolves.toMatchObject({ status: 200 });
    expect(listCalls()).toEqual([
      ["operator_organizations", { p_search: "", p_limit: 50 }],
    ]);
  });

  it("is not found away from the operations address and asks nothing", async () => {
    const response = await list("", { host: "admin.ministry.org" });

    expect(response.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a request with no session", async () => {
    const response = await list("", { authorization: "" });

    expect(response.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a person who is no operator or has no second factor, before the list is asked", async () => {
    answers({
      session: {
        data: null,
        error: {
          code: "42501",
          message:
            "platform: a platform command needs a session verified with a second factor",
        },
      },
    });

    const response = await list();

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: "FORBIDDEN" });
    expect(listCalls()).toEqual([]);
  });

  it("refuses a search longer than 200 characters without asking the database", async () => {
    const response = await list(`?search=${"x".repeat(201)}`);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "INVALID_INPUT",
    });
    expect(listCalls()).toEqual([]);
  });

  it.each([
    ["42501", 403, "FORBIDDEN"],
    ["22023", 400, "INVALID_INPUT"],
    ["XX000", 500, "INTERNAL_ERROR"],
  ])("maps SQL error %s to HTTP %i", async (code, status, expected) => {
    answers({
      list: { data: null, error: { code, message: "private detail" } },
    });

    const response = await list();
    const text = await response.text();

    expect(response.status).toBe(status);
    expect(JSON.parse(text)).toMatchObject({ code: expected });
    expect(text).not.toContain("private detail");
  });

  it("never passes on audit details, even if the database answers them", async () => {
    answers({
      list: {
        data: {
          ...ANSWER,
          organizations: [
            {
              ...ANSWER.organizations[0],
              history: [
                {
                  id: "00000000-0000-4000-8000-0000000000e1",
                  from: "active",
                  to: "suspended",
                  reason: "Billing hold",
                  changedBy: OP_USER,
                  changedAt: "2026-12-09T10:00:00.123456+00:00",
                },
              ],
            },
          ],
        },
        error: null,
      },
    });

    const response = await list();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(ANSWER);
  });

  it("answers an error, never a partial list, when the database answers a status Core does not know", async () => {
    answers({
      list: {
        data: {
          ...ANSWER,
          organizations: [{ ...ANSWER.organizations[0], status: "paused" }],
        },
        error: null,
      },
    });

    await expect(list()).resolves.toMatchObject({ status: 500 });
  });
});
