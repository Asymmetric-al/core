import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  GET,
  databaseHealth,
  createMigrationHealthRoute,
} from "../../../../../packages/api/src/health/db";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "health-db-fixture");
});

const transport = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", undefined);
  transport
    .mockReset()
    .mockRejectedValue(new Error("Unexpected health request"));
  vi.stubGlobal("fetch", transport);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  if (transport.mock.calls.length > 1) {
    throw new Error("Duplicate health probe");
  }

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected db health request", { cause: result.value });
    }
  }
});

function healthRequest(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  expect(request.headers.get("authorization")).toBe("Bearer health-db-fixture");
  expect(request.headers.get("apikey")).toBe("health-db-fixture");

  return request;
}

type QueryResult = {
  data: { id: string }[] | null;
  error: { message: string } | null;
};

function createRequest(headers?: HeadersInit): NextRequest {
  return new NextRequest("https://example.com/api/health/db", {
    headers,
  });
}

function mockClientWithQuery(result: QueryResult) {
  transport.mockImplementationOnce(async (input, init) => {
    const request = healthRequest(input, init);
    expect(request.method).toBe("GET");
    expect(request.url).toBe(
      "http://127.0.0.1:54321/rest/v1/tenants?select=id&limit=1",
    );

    return Response.json(result.error ?? result.data, {
      status: result.error ? 400 : 200,
    });
  });
}

describe("api/health/db", () => {
  it("returns healthy response when admin client and query succeed", async () => {
    mockClientWithQuery({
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
    expect(transport).toHaveBeenCalledOnce();
  });

  it("returns unhealthy when the admin client is unavailable", async () => {
    const unavailable = vi.fn(() => ({
      client: null,
      error: "Admin client unavailable",
    }));

    const response = await databaseHealth(createRequest(), unavailable);
    expect(unavailable).toHaveBeenCalledExactlyOnceWith();
    expect(transport).not.toHaveBeenCalled();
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

    transport.mockImplementationOnce(async (input, init) => {
      const request = healthRequest(input, init);
      expect(request.method).toBe("POST");
      expect(request.url).toBe(
        "http://127.0.0.1:54321/rest/v1/rpc/platform_health",
      );
      await expect(request.text()).resolves.toBe("{}");

      return Response.json({ environment: "shared", expected_heads: {} });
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

    expect(transport).toHaveBeenCalledOnce();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ surface: "donor" });
  });
});
