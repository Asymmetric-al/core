import { offlineRequests } from "./admin/staff-requests";
import type { AuthenticatedContext } from "@asym/auth/context";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { readCrmReport } from "../../../../packages/api/src/admin/crm/reports";
import { resolveCrmReportAudience } from "../../../../packages/api/src/admin/crm/reports/export-projection";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { jsonObjectSchema } from "../../../../packages/database/types/json";
import type { JsonObject } from "../../../../packages/database/types/json";
import type { RequestSessionClient } from "../../../../packages/api/src/shared/request-session-client";
import { staffReportDocument } from "./admin/staff-report-document";

offlineRequests(async () => {
  throw new Error("Unexpected external request");
});

async function readReport(
  sessionClient: RequestSessionClient,
  assignment: AuthenticatedContext["assignment"],
) {
  const auth: AuthenticatedContext = {
    isAuthenticated: true,
    tenantId: "tenant-1",
    userId: "user-1",
    profileId: "profile-1",
    email: null,
    role: assignment?.isTenantAdmin ? "admin" : "staff",
    memberships: [
      {
        tenantId: "tenant-1",
        role: "staff",
        isActive: true,
        staffRole: assignment ? assignment.staffRole : "development",
        isTenantAdmin: assignment?.isTenantAdmin ?? false,
      },
    ],
    assignment,
  };

  return await readCrmReport({
    request: new NextRequest(
      "http://localhost/api/admin/crm/reports?slice=donors",
    ),
    requestId: "req-1",
    auth,
    sessionClient,
  });
}

function reportClient(answer: () => Response) {
  const requests: { path: string; body: JsonObject }[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    requests.push({
      path: postgrestRequestUrl(input).pathname,
      body: await parsePostgrestJsonBody(init, jsonObjectSchema),
    });

    return answer();
  });

  return { client, requests };
}

const emptyReport = () =>
  Response.json(
    staffReportDocument(
      {},
      {
        p_slice: "donors",
        p_from: null,
        p_to_exclusive: null,
        p_filters: {
          purpose: "view",
          search: null,
          fundKind: null,
          fundId: null,
        },
        p_gift_limit: 50_000,
      },
      { seesGivers: true },
    ).document,
  );

describe("GET /api/admin/crm/reports audience", () => {
  it.each([
    [
      "development staff",
      {
        tenantId: "tenant-1",
        userId: "user-1",
        assignmentId: "a-1",
        revision: "1",
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: false,
      },
      "identity_restricted",
    ],
    [
      "finance staff",
      {
        tenantId: "tenant-1",
        userId: "user-1",
        assignmentId: "a-2",
        revision: "1",
        membershipRole: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
      },
      "finance",
    ],
    [
      "tenant administrator",
      {
        tenantId: "tenant-1",
        userId: "user-1",
        assignmentId: "a-3",
        revision: "1",
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: true,
      },
      "finance",
    ],
    ["missing assignment", null, "identity_restricted"],
  ] as const)(
    "K5(b): asks for one report without naming an audience or an organization for %s",
    async (_label, assignment, expectedAudience) => {
      const { client, requests } = reportClient(emptyReport);
      const response = await readReport(client, assignment);

      expect(response.status).toBe(200);
      expect(requests).toEqual([
        {
          path: "/rest/v1/rpc/staff_giving_report_snapshot",
          body: {
            p_slice: "donors",
            p_from: null,
            p_to_exclusive: null,
            p_filters: {
              purpose: "view",
              search: null,
              fundKind: null,
              fundId: null,
            },
            p_gift_limit: 50_000,
          },
        },
      ]);
      expect(resolveCrmReportAudience(assignment)).toBe(expectedAudience);
    },
  );
});

describe("GET /api/admin/crm/reports when the database refuses the report", () => {
  const refuse = (code: string, message: string) => () =>
    Response.json(
      { code, message, details: null, hint: null },
      { status: 400 },
    );

  it("says the period is too large, with no figures, when the statement runs out of time", async () => {
    const { client } = reportClient(
      refuse("57014", "canceling statement due to statement timeout"),
    );

    const response = await readReport(client, null);

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      error:
        "This period holds too much giving to add up at once. Choose a shorter period.",
      requestId: "req-1",
    });
  });

  it("answers 403 when the database refuses the caller", async () => {
    const { client } = reportClient(
      refuse("42501", "Staff report access is required."),
    );

    const response = await readReport(client, null);

    expect(response.status).toBe(403);
  });

  it.each([
    ["any other refusal", refuse("55000", "contribution_adjustment_invalid")],
    [
      "an answer of another shape",
      () => Response.json({ rows: [], totals: { amount: 0 } }),
    ],
    ["no answer", () => Response.json(null)],
  ])(
    "answers 500 without the database's words for %s",
    async (_name, answer) => {
      const response = await readReport(reportClient(answer).client, null);

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toEqual({
        error: "Internal error",
        requestId: "req-1",
      });
    },
  );
});
