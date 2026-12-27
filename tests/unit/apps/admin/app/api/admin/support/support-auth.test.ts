import "next/dist/server/node-environment-baseline";
import {
  afterEach,
  onTestFinished,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { supportSession, supportTenant } from "../../../../support-session";
import { GET as getSupportSummary } from "../../../../../../../../packages/api/src/admin/support/index";
import { GET as getSupportTicket } from "../../../../../../../../packages/api/src/admin/support/ticket";
import { GET as getSupportTickets } from "../../../../../../../../packages/api/src/admin/support/tickets";

let session: ReturnType<typeof supportSession>;

function read(
  path: string,
  handler: (request: ReturnType<typeof session.request>) => Promise<Response>,
) {
  const input = session.request(path);

  return session.inRequest(input, () => handler(input));
}

const ticketRow = {
  id: "ticket-db-id",
  public_id: "SUP-1040",
  tenant_id: supportTenant,
  subject: "Escalate pledge allocation for partner church",
  summary: "Church pledge was allocated to the general fund.",
  queue_id: "donor_care",
  status: "escalated",
  priority: "high",
  channel: "email",
  contact_id: null,
  contact_name_snapshot: "Grace Community Church",
  contact_email_snapshot: "ops@grace.example.org",
  tags: ["pledge"],
  created_by: "user-1",
  assigned_to_profile_id: null,
  follow_up_at: null,
  created_at: "2026-05-01T00:00:00.000Z",
  updated_at: "2026-05-01T00:00:00.000Z",
};

const reads: string[] = [];
const unexpected: string[] = [];

function mockSessionClient() {
  session = supportSession((req) => {
    const url = new URL(req.url);
    url.searchParams.sort();
    const operation = `${req.method} ${url.pathname}?${url.searchParams}`;

    if (
      url.origin === "http://127.0.0.1:54321" &&
      req.headers.get("authorization") === "Bearer support-test-access" &&
      req.headers.get("x-asym-tenant") === supportTenant &&
      req.headers.get("x-asym-assignment") ===
        "00000000-0000-4000-8000-000000000001" &&
      req.method === "GET" &&
      url.searchParams.get("tenant_id") === `eq.${supportTenant}`
    ) {
      if (url.pathname === "/rest/v1/support_contacts") {
        reads.push(operation);

        return Response.json([]);
      }

      if (url.pathname === "/rest/v1/support_tickets") {
        reads.push(operation);

        return Response.json(
          [ticketRow].filter(
            (row) => `gt.${row.id}` > (url.searchParams.get("id") ?? "gt."),
          ),
        );
      }
    }

    unexpected.push(operation);
    throw new Error(`Unexpected request: ${operation}`);
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("admin support API auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    onTestFinished(() => {
      if (unexpected.length > 0) {
        throw new Error(
          `Unexpected network requests: ${unexpected.splice(0).join(", ")}`,
        );
      }
    });
    reads.length = 0;
    mockSessionClient();
  });

  it.each([
    ["summary", () => read("/api/admin/support", getSupportSummary)],
    ["tickets", () => read("/api/admin/support/tickets", getSupportTickets)],
    [
      "ticket detail",
      () =>
        read("/api/admin/support/tickets/SUP-1042", (request) =>
          getSupportTicket(request, {
            params: Promise.resolve({ id: "SUP-1042" }),
          }),
        ),
    ],
  ])("returns 401 for unauthenticated %s requests", async (_name, call) => {
    session.as(null);

    const response = await call();

    expect(reads).toEqual([]);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: "Unauthorized",
    });
  });

  it("authenticates before validating ticket query filters", async () => {
    session.as(null);

    const response = await read(
      "/api/admin/support/tickets?queueId=invalid",
      getSupportTickets,
    );

    expect(reads).toEqual([]);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: "Unauthorized",
    });
  });

  it.each([
    ["summary", () => read("/api/admin/support", getSupportSummary)],
    ["tickets", () => read("/api/admin/support/tickets", getSupportTickets)],
    [
      "ticket detail",
      () =>
        read("/api/admin/support/tickets/SUP-1042", (request) =>
          getSupportTicket(request, {
            params: Promise.resolve({ id: "SUP-1042" }),
          }),
        ),
    ],
  ])("returns 403 for non-staff %s requests", async (_name, call) => {
    session.as("donor");

    const response = await call();

    expect(reads).toEqual([]);
    expect(response.status).toBe(403);
    // AL-2675: the support routes ask for the registry capability every
    // staff bundle holds.
    await expect(response.json()).resolves.toMatchObject({
      error: "Forbidden: requires admin.dashboard.access",
    });
  });

  it.each(["staff", "admin", "super_admin"] as const)(
    "allows %s to read support summary",
    async (role) => {
      session.as(role);

      const response = await read("/api/admin/support", getSupportSummary);

      expect(response.status).toBe(200);
      expect(reads.toSorted()).toEqual([
        `GET /rest/v1/support_contacts?limit=500&order=id.asc&select=*&tenant_id=eq.${supportTenant}`,
        `GET /rest/v1/support_tickets?id=gt.ticket-db-id&limit=500&order=id.asc&select=*&tenant_id=eq.${supportTenant}`,
        `GET /rest/v1/support_tickets?limit=500&order=id.asc&select=*&tenant_id=eq.${supportTenant}`,
      ]);
      const summary: unknown = await response.json();
      expect(summary).toHaveProperty("tickets", expect.any(Array));
      expect(summary).toHaveProperty("contacts", expect.any(Array));
      expect(summary).toHaveProperty("queues", expect.any(Array));
    },
  );

  it("returns 400 for an invalid ticket queue filter", async () => {
    session.as("staff");

    const response = await read(
      "/api/admin/support/tickets?queueId=invalid",
      getSupportTickets,
    );

    expect(reads).toEqual([]);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "Invalid support ticket query.",
    });
  });

  it("returns 400 for an invalid ticket status filter", async () => {
    session.as("staff");

    const response = await read(
      "/api/admin/support/tickets?status=invalid",
      getSupportTickets,
    );

    expect(reads).toEqual([]);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "Invalid support ticket query.",
    });
  });

  it("filters tickets by valid queue and status", async () => {
    session.as("staff");

    const response = await read(
      "/api/admin/support/tickets?queueId=donor_care&status=escalated",
      getSupportTickets,
    );

    expect(response.status).toBe(200);
    expect(reads).toEqual([
      `GET /rest/v1/support_tickets?limit=500&order=id.asc&queue_id=eq.donor_care&select=*&status=eq.escalated&tenant_id=eq.${supportTenant}`,
      `GET /rest/v1/support_tickets?id=gt.ticket-db-id&limit=500&order=id.asc&queue_id=eq.donor_care&select=*&status=eq.escalated&tenant_id=eq.${supportTenant}`,
    ]);
    await expect(response.json()).resolves.toEqual([
      expect.objectContaining({
        id: "SUP-1040",
        queueId: "donor_care",
        status: "escalated",
      }),
    ]);
  });
});
