import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  GET,
  createMigrationHealthRoute,
} from "../../../../../packages/api/src/health/db";

const { getAdminClientMock } = vi.hoisted(() => ({
  getAdminClientMock: vi.fn(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

type QueryResult = {
  data: { id: string }[] | null;
  error: { message: string } | null;
};

function createThenableQuery(result: QueryResult) {
  const query: {
    select: ReturnType<typeof vi.fn>;
    limit: ReturnType<typeof vi.fn>;
    then?: PromiseLike<QueryResult>["then"];
  } = {
    select: vi.fn(() => query),
    limit: vi.fn(() => query),
  };

  query.then = (onFulfilled, onRejected) =>
    Promise.resolve(result).then(onFulfilled, onRejected);

  return query;
}

function createRequest(headers?: HeadersInit): NextRequest {
  return new NextRequest("https://example.com/api/health/db", {
    headers,
  });
}

function mockClientWithQuery(result: QueryResult) {
  const query = createThenableQuery(result);
  const from = vi.fn(() => query);

  getAdminClientMock.mockReturnValue({
    client: { from } as never,
    error: null,
  });

  return { from, query };
}

describe("api/health/db", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.CRON_SECRET;
  });

  it("returns healthy response when admin client and query succeed", async () => {
    const { from, query } = mockClientWithQuery({
      data: [{ id: "tenant-1" }],
      error: null,
    });

    const response = await GET(createRequest());
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(body).toMatchObject({
      status: "healthy",
      checks: { admin_client: { status: "ok" } },
    });

    const { checks } = z
      .object({
        checks: z.object({
          admin_client: z.object({ latency_ms: z.number() }),
        }),
      })
      .parse(body);

    expect(checks.admin_client.latency_ms).toBeTypeOf("number");
    expect(checks.admin_client.latency_ms).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(body)).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(from).toHaveBeenCalledWith("tenants");
    expect(query.select).toHaveBeenCalledWith("id");
    expect(query.limit).toHaveBeenCalledWith(1);
  });

  it("returns unhealthy when the admin client is unavailable", async () => {
    getAdminClientMock.mockReturnValue({
      client: null,
      error: "Admin client unavailable",
    });

    const response = await GET(createRequest());
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({
      status: "unhealthy",
      checks: {
        admin_client: { status: "error", error: "Admin client unavailable" },
      },
    });
  });

  it("returns unhealthy when the health query fails", async () => {
    mockClientWithQuery({
      data: null,
      error: {
        message:
          "query failed for sk_live_123456789 and https://secret.example.com",
      },
    });

    const response = await GET(createRequest());
    const body: unknown = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      status: "unhealthy",
      checks: {
        admin_client: {
          status: "error",
          error: "query failed for [redacted-token] and [redacted-url]",
        },
      },
    });
    expect(JSON.stringify(body)).not.toContain("sk_live_123456789");
    expect(JSON.stringify(body)).not.toContain("https://secret.example.com");
  });

  it("returns 401 when CRON_SECRET is set and token is missing", async () => {
    process.env.CRON_SECRET = "secret";

    const response = await GET(createRequest());

    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("returns 401 when CRON_SECRET is set and token is wrong", async () => {
    process.env.CRON_SECRET = "secret";

    const response = await GET(
      createRequest({
        authorization: "Bearer wrong",
      }),
    );

    expect(response.status).toBe(401);
  });

  it("skips auth guard when CRON_SECRET is unset", async () => {
    mockClientWithQuery({
      data: [{ id: "tenant-1" }],
      error: null,
    });

    const response = await GET(createRequest());

    expect(response.status).toBe(200);
  });

  it("always sets Cache-Control: no-store", async () => {
    mockClientWithQuery({
      data: [{ id: "tenant-1" }],
      error: null,
    });

    const healthyResponse = await GET(createRequest());
    expect(healthyResponse.headers.get("Cache-Control")).toBe("no-store");

    process.env.CRON_SECRET = "secret";
    const unauthorizedResponse = await GET(createRequest());
    expect(unauthorizedResponse.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("api/health/migrations", () => {
  it("reads the release health function through the health module's one service-key client, with no cron secret", async () => {
    process.env.CRON_SECRET = "secret";

    const rpc = vi.fn(async () => ({
      data: { environment: "shared", expected_heads: {} },
      error: null,
    }));

    getAdminClientMock.mockReturnValue({
      client: { rpc } as never,
      error: null,
    });

    // The detail goes only to the release job's bypass header (council
    // round 2, A6f).
    const response = await createMigrationHealthRoute("donor", {
      connection: async () => {},
      readBypassSecret: () => "bypass-fixture",
    })(
      new Request("https://donor-1.vercel.app/api/health/migrations", {
        headers: { "x-vercel-protection-bypass": "bypass-fixture" },
      }),
    );

    expect(getAdminClientMock).toHaveBeenCalledWith();
    expect(rpc).toHaveBeenCalledWith("platform_health");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ surface: "donor" });
  });
});
