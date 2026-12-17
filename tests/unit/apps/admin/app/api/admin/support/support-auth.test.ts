import { NextRequest } from "next/server";
import {
  afterEach,
  onTestFinished,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { membershipsForRole } from "../../../../../../../fixtures/auth-memberships";
import { GET as getSupportSummary } from "../../../../../../../../packages/api/src/admin/support/index";
import { GET as getSupportTicket } from "../../../../../../../../packages/api/src/admin/support/ticket";
import { GET as getSupportTickets } from "../../../../../../../../packages/api/src/admin/support/tickets";

const getAuthContextMock = vi.hoisted(() => vi.fn());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The support route opens its session from Next cookies. Supply the request cookie offline so PostgREST must send the caller token and tenant scope.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [{ name: "__Host-sb-127-auth-token", value: sessionCookie }],
  }),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: getAuthContextMock,
}));

const sessionCookie = `base64-${Buffer.from(
  JSON.stringify({
    access_token: "support-test-access",
    refresh_token: "support-test-refresh",
    expires_at: 4_102_444_800,
    user: { id: "user-1" },
  }),
).toString("base64url")}`;

const baseAuth = {
  userId: "user-1",
  tenantId: "tenant-1",
  role: "staff",
  profileId: "profile-1",
  isAuthenticated: true,
  assignment: {
    assignmentId: "00000000-0000-4000-8000-000000000001",
    tenantId: "tenant-1",
    userId: "user-1",
    membershipRole: "staff" as const,
    staffRole: "operations" as const,
    isTenantAdmin: false,
    revision: "1",
  },
  // AL-2675: authority is the membership the request acts under.
  memberships: membershipsForRole("staff", "tenant-1"),
};

function request(path: string) {
  return new NextRequest(`https://admin.example.test${path}`, {
    headers: { cookie: `__Host-sb-127-auth-token=${sessionCookie}` },
  });
}

const ticketRow = {
  id: "ticket-db-id",
  public_id: "SUP-1040",
  tenant_id: "tenant-1",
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
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      let req: Request;

      try {
        req = new Request(input, init);
      } catch (error) {
        unexpected.push("Malformed request");
        throw error;
      }

      const url = new URL(req.url);
      const read = `${req.method} ${url.pathname}?${url.searchParams}`;

      if (
        url.origin === "http://127.0.0.1:54321" &&
        req.headers.get("authorization") === "Bearer support-test-access" &&
        req.headers.get("x-asym-tenant") === "tenant-1" &&
        req.headers.get("x-asym-assignment") ===
          "00000000-0000-4000-8000-000000000001" &&
        req.method === "GET" &&
        url.searchParams.get("tenant_id") === "eq.tenant-1"
      ) {
        if (url.pathname === "/rest/v1/support_contacts") {
          reads.push(read);

          return Response.json([]);
        }

        if (url.pathname === "/rest/v1/support_tickets") {
          reads.push(read);

          return Response.json([ticketRow]);
        }
      }

      unexpected.push(read);
      throw new Error(`Unexpected request: ${read}`);
    },
  );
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
    ["summary", () => getSupportSummary(request("/api/admin/support"))],
    ["tickets", () => getSupportTickets(request("/api/admin/support/tickets"))],
    [
      "ticket detail",
      () =>
        getSupportTicket(request("/api/admin/support/tickets/SUP-1042"), {
          params: Promise.resolve({ id: "SUP-1042" }),
        }),
    ],
  ])("returns 401 for unauthenticated %s requests", async (_name, call) => {
    getAuthContextMock.mockResolvedValue({
      userId: null,
      tenantId: null,
      role: null,
      profileId: null,
      isAuthenticated: false,
      memberships: [],
    });

    const response = await call();

    expect(reads).toEqual([]);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: "Unauthorized",
    });
  });

  it("authenticates before validating ticket query filters", async () => {
    getAuthContextMock.mockResolvedValue({
      userId: null,
      tenantId: null,
      role: null,
      profileId: null,
      isAuthenticated: false,
      memberships: [],
    });

    const response = await getSupportTickets(
      request("/api/admin/support/tickets?queueId=invalid"),
    );

    expect(reads).toEqual([]);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: "Unauthorized",
    });
  });

  it.each([
    ["summary", () => getSupportSummary(request("/api/admin/support"))],
    ["tickets", () => getSupportTickets(request("/api/admin/support/tickets"))],
    [
      "ticket detail",
      () =>
        getSupportTicket(request("/api/admin/support/tickets/SUP-1042"), {
          params: Promise.resolve({ id: "SUP-1042" }),
        }),
    ],
  ])("returns 403 for non-staff %s requests", async (_name, call) => {
    getAuthContextMock.mockResolvedValue({
      ...baseAuth,
      role: "donor",
      memberships: membershipsForRole("donor", "tenant-1"),
    });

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
      getAuthContextMock.mockResolvedValue({
        ...baseAuth,
        role,
        memberships: membershipsForRole(role, "tenant-1"),
      });

      const response = await getSupportSummary(request("/api/admin/support"));

      expect(response.status).toBe(200);
      expect(reads.toSorted()).toEqual([
        "GET /rest/v1/support_contacts?select=*&tenant_id=eq.tenant-1&order=last_seen_at.desc",
        "GET /rest/v1/support_tickets?select=*&tenant_id=eq.tenant-1&order=updated_at.desc",
      ]);
      const summary: unknown = await response.json();
      expect(summary).toHaveProperty("tickets", expect.any(Array));
      expect(summary).toHaveProperty("contacts", expect.any(Array));
      expect(summary).toHaveProperty("queues", expect.any(Array));
    },
  );

  it("returns 400 for an invalid ticket queue filter", async () => {
    getAuthContextMock.mockResolvedValue(baseAuth);

    const response = await getSupportTickets(
      request("/api/admin/support/tickets?queueId=invalid"),
    );

    expect(reads).toEqual([]);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "Invalid support ticket query.",
    });
  });

  it("returns 400 for an invalid ticket status filter", async () => {
    getAuthContextMock.mockResolvedValue(baseAuth);

    const response = await getSupportTickets(
      request("/api/admin/support/tickets?status=invalid"),
    );

    expect(reads).toEqual([]);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "Invalid support ticket query.",
    });
  });

  it("filters tickets by valid queue and status", async () => {
    getAuthContextMock.mockResolvedValue(baseAuth);

    const response = await getSupportTickets(
      request("/api/admin/support/tickets?queueId=donor_care&status=escalated"),
    );

    expect(response.status).toBe(200);
    expect(reads).toEqual([
      "GET /rest/v1/support_tickets?select=*&tenant_id=eq.tenant-1&queue_id=eq.donor_care&status=eq.escalated&order=updated_at.desc",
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
