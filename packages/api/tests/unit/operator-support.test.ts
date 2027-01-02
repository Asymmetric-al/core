import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  operatorSupportEndPOST,
  operatorSupportGET,
  operatorSupportPOST,
  operatorSupportReadGET,
} from "../../src/admin/operator-support/operator-routes";
import { SUPPORT_RESOURCES } from "../../src/admin/operator-support/support-context";

const pageSchema = z.object({ more: z.boolean(), rows: z.array(z.unknown()) });

const HOST = "ops.asymmetric.al";
const OPERATOR = "00000000-0000-4000-9000-0000000000f1";
const TENANT = "00000000-0000-4000-8000-0000000000a1";
const GRANT = "00000000-0000-4000-8000-0000000000c1";

const opened = {
  grant_id: GRANT,
  tenant_id: TENANT,
  operator_id: OPERATOR,
  reason: "Receipts are late",
  opened_at: "2027-01-01T10:00:00+00:00",
  expires_at: "2027-01-01T10:15:00+00:00",
};

const context = {
  kind: "operator_support",
  grant_id: GRANT,
  tenant_id: TENANT,
  operator_id: OPERATOR,
  expires_at: opened.expires_at,
  capabilities: ["admin.dashboard.access", "admin.reports.view"],
};

interface Sent {
  path: string;
  query: URLSearchParams;
  tenant: string | null;
  assignment: string | null;
  body: unknown;
}

type Answers = Record<string, () => Response>;

let sent: Sent[];
let answers: Answers;

const refusal = (code: string, hint?: string) => () =>
  Response.json({ code, message: "refused", hint }, { status: 400 });

beforeEach(() => {
  vi.stubEnv("OPERATIONS_NAMES", HOST);
  sent = [];
  answers = {};
  answers.platform_operator_session = () =>
    Response.json({ operator_id: OPERATOR });
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (url.pathname === "/auth/v1/user") {
        return Response.json({ id: OPERATOR });
      }

      const path = url.pathname.replace(/^\/rest\/v1\/(rpc\/)?/, "");
      const text = await request.text();
      sent.push({
        path,
        query: url.searchParams,
        tenant: request.headers.get("x-asym-tenant"),
        assignment: request.headers.get("x-asym-assignment"),
        body: text ? JSON.parse(text) : null,
      });

      const answer = answers[path];

      if (!answer) {
        throw new Error(`Unexpected query ${path}`);
      }

      return answer();
    },
  );
});

function call(
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return new NextRequest(`https://${HOST}/api/operator/support-access${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      host: HOST,
      authorization: "Bearer operator-fixture",
      "content-type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const params = (values: Record<string, string>) => ({
  params: Promise.resolve(values),
});

const read = (resource: string, tenantId = TENANT) =>
  operatorSupportReadGET(
    call(`/${GRANT}/${resource}?tenantId=${tenantId}`),
    params({ grantId: GRANT, resource }),
  );

const asked = (path: string) => sent.filter((s) => s.path === path);

describe("opening and ending support access", () => {
  it("leaves the length to the database unless the operator names one", async () => {
    answers.open_support_access = () => Response.json(opened);

    const answer = await operatorSupportPOST(
      call("", { tenantId: TENANT, reason: " Receipts are late " }),
    );

    expect(answer.status).toBe(201);
    expect(answer.headers.get("cache-control")).toContain("no-store");
    await expect(answer.json()).resolves.toEqual({
      grantId: GRANT,
      tenantId: TENANT,
      operatorId: OPERATOR,
      reason: opened.reason,
      openedAt: opened.opened_at,
      expiresAt: opened.expires_at,
    });
    expect(asked("open_support_access")[0]?.body).toEqual({
      p_tenant_id: TENANT,
      p_reason: "Receipts are late",
    });

    await operatorSupportPOST(
      call("", { tenantId: TENANT, reason: "Again", minutes: 30 }),
    );
    expect(asked("open_support_access")[1]?.body).toMatchObject({
      p_minutes: 30,
    });
  });

  it.each([
    { tenantId: TENANT, reason: " " },
    { tenantId: TENANT, reason: "x".repeat(501) },
    { tenantId: "nope", reason: "Why" },
    { tenantId: TENANT, reason: "Why", minutes: 61 },
    { tenantId: TENANT, reason: "Why", minutes: 1.5 },
    { tenantId: TENANT, reason: "Why", operatorId: OPERATOR },
  ])("refuses a bad request before it asks the database: %j", async (body) => {
    expect((await operatorSupportPOST(call("", body))).status).toBe(400);
    expect(asked("open_support_access")).toEqual([]);
  });

  it("refuses a request from another site", async () => {
    const answer = await operatorSupportPOST(
      call(
        "",
        { tenantId: TENANT, reason: "Why" },
        { origin: "https://evil.example" },
      ),
    );

    expect(answer.status).toBe(403);
    expect(asked("open_support_access")).toEqual([]);
  });

  it.each([
    ["42501", undefined, 403, "FORBIDDEN"],
    ["P0002", undefined, 404, "NOT_FOUND"],
    ["55000", "ALREADY_OPEN", 409, "ALREADY_OPEN"],
    ["55000", "ORGANIZATION_NOT_ACTIVE", 409, "ORGANIZATION_NOT_ACTIVE"],
    ["XX000", undefined, 500, "INTERNAL_ERROR"],
  ])("answers %s %s with %i", async (code, hint, status, said) => {
    answers.open_support_access = refusal(code, hint);

    const answer = await operatorSupportPOST(
      call("", { tenantId: TENANT, reason: "Why" }),
    );

    expect(answer.status).toBe(status);
    await expect(answer.json()).resolves.toMatchObject({ code: said });
  });

  it("does nothing without the second factor", async () => {
    answers.platform_operator_session = refusal("42501");

    for (const answer of [
      await operatorSupportPOST(call("", { tenantId: TENANT, reason: "Why" })),
      await operatorSupportGET(call("")),
      await operatorSupportEndPOST(
        call(`/${GRANT}/end`, {}),
        params({ grantId: GRANT }),
      ),
      await read("funds"),
    ]) {
      expect(answer.status).toBe(403);
    }

    expect(sent.every((s) => s.path === "platform_operator_session")).toBe(
      true,
    );
  });

  it("ends a grant and says whether it was already over", async () => {
    answers.end_support_access = () =>
      Response.json({
        ...opened,
        outcome: "already_over",
        ended_at: opened.expires_at,
      });

    const answer = await operatorSupportEndPOST(
      call(`/${GRANT}/end`, {}),
      params({ grantId: GRANT }),
    );

    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toMatchObject({
      outcome: "already_over",
      endedAt: opened.expires_at,
    });
  });

  it("lists the open grants", async () => {
    answers.open_support_grants = () =>
      Response.json([{ ...opened, tenant_name: "Harbor", own: true }]);
    await expect((await operatorSupportGET(call(""))).json()).resolves.toEqual({
      grants: [
        expect.objectContaining({
          grantId: GRANT,
          tenantName: "Harbor",
          own: true,
        }),
      ],
    });
  });
});

describe("reading under support access", () => {
  it("names the grant on the read itself and answers the reviewed columns", async () => {
    answers.current_support_access = () => Response.json(context);
    answers.funds = () => Response.json([{ id: "f1", name: "Wells" }]);
    const answer = await read("funds");

    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toEqual({
      tenantId: TENANT,
      expiresAt: context.expires_at,
      rows: [{ id: "f1", name: "Wells" }],
      more: false,
    });
    const [query] = asked("funds");
    expect(query).toMatchObject({ tenant: TENANT, assignment: GRANT });
    expect(query?.query.get("tenant_id")).toBe(`eq.${TENANT}`);
    expect(query?.query.get("select")).not.toMatch(/\*|missionary|donor/);
  });

  it("refuses, and shows no row, once the grant is over", async () => {
    answers.current_support_access = () => Response.json(null);
    answers.funds = () => Response.json([]);
    const answer = await read("funds");
    expect(answer.status).toBe(403);
    await expect(answer.json()).resolves.toMatchObject({
      code: "SUPPORT_ACCESS_OVER",
    });
  });

  it.each([
    "donors",
    "parties",
    "member-care",
    "imports",
    "__proto__",
    "constructor",
  ])("has no %s", async (resource) => {
    const answer = await read(resource);
    expect(answer.status).toBe(404);
    await expect(answer.json()).resolves.toMatchObject({ code: "NOT_FOUND" });
    expect(sent.every((s) => s.path === "platform_operator_session")).toBe(
      true,
    );
  });

  it("says when there is more than one page holds", async () => {
    answers.current_support_access = () => Response.json(context);
    answers.posted_gifts = () =>
      Response.json(Array.from({ length: 101 }, (_, i) => ({ id: String(i) })));
    const body = pageSchema.parse(await (await read("posted-gifts")).json());
    expect(body.more).toBe(true);
    expect(body.rows).toHaveLength(100);
  });

  it("keeps the list of what can be read closed", () => {
    expect(Object.keys(SUPPORT_RESOURCES).sort()).toEqual([
      "approval-settings",
      "funds",
      "giving-source-codes",
      "legal-entities",
      "posted-gifts",
      "receipt-deliveries",
      "receipt-settings",
    ]);
  });

  it.each([
    ["another grant", { ...context, grant_id: TENANT }],
    ["another organization", { ...context, tenant_id: GRANT }],
    ["another operator", { ...context, operator_id: GRANT }],
    [
      "more rights",
      { ...context, capabilities: [...context.capabilities, "care.access"] },
    ],
    ["another kind", { ...context, kind: "human" }],
  ])("trusts no context that answers for %s", async (_, data) => {
    answers.current_support_access = () => Response.json(data);
    answers.funds = () => Response.json([{ id: "f1", name: "Wells" }]);
    const answer = await read("funds");

    expect(answer.status).toBe(500);
    await expect(answer.text()).resolves.not.toContain("Wells");
  });

  it("shows no row when the grant can't be checked", async () => {
    answers.current_support_access = refusal("XX000");
    answers.funds = () => Response.json([{ id: "f1", name: "Wells" }]);
    const answer = await read("funds");

    expect(answer.status).toBe(500);
    await expect(answer.text()).resolves.not.toContain("Wells");
  });
});
