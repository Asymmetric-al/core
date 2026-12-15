import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAppHealthHandler } from "../../../../../packages/api/src/health/app";

const { createClientMock } = vi.hoisted(() => ({
  createClientMock: vi.fn(),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: createClientMock,
}));

type QueryResult = {
  data: { id: string }[] | null;
  error: { code?: string; message: string } | null;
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

function mockClientWithQuery(result: QueryResult) {
  const query = createThenableQuery(result);
  const from = vi.fn(() => query);

  createClientMock.mockResolvedValue({
    from,
  });

  return { from, query };
}

describe("app health handler", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.SKIP_ENV_VALIDATION;
    process.env.VERCEL_GIT_COMMIT_SHA = "commit-1";
    process.env.VERCEL_GIT_COMMIT_REF = "production";
    process.env.VERCEL_ENV = "production";
    process.env.NEXT_RUNTIME = "nodejs";
  });

  it("returns release metadata and keeps the legacy health shape", async () => {
    const { from, query } = mockClientWithQuery({
      data: [{ id: "profile-1" }],
      error: null,
    });

    const GET = createAppHealthHandler("donor");

    const response = await GET();
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(body).toMatchObject({
      status: "ok",
      checks: { supabase: "ok" },
      observability: {
        surface: "donor",
        release: {
          commit: "commit-1",
          ref: "production",
          environment: "production",
          runtime: "nodejs",
        },
      },
    });

    const { observability } = z
      .object({
        observability: z.object({ supabaseLatencyMs: z.number() }),
      })
      .parse(body);

    expect(observability.supabaseLatencyMs).toBeTypeOf("number");
    expect(from).toHaveBeenCalledWith("profiles");
    expect(query.select).toHaveBeenCalledWith("id");
    expect(query.limit).toHaveBeenCalledWith(1);
  });

  it("counts the database's refusal of the anonymous read as connectivity", async () => {
    mockClientWithQuery({
      data: null,
      error: { code: "42501", message: "permission denied for table profiles" },
    });

    const response = await createAppHealthHandler("donor")();
    expect(createClientMock).toHaveBeenCalledWith(null);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: "ok",
      checks: { supabase: "ok" },
    });
  });

  it.each([{ code: "PGRST301" }, {}])(
    "does not infer connectivity from a permission message: %j",
    async (error) => {
      const message = "permission denied for table profiles";
      mockClientWithQuery({ data: null, error: { ...error, message } });

      const response = await createAppHealthHandler("donor")();
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        status: "degraded",
        checks: { supabase: `error: ${message}` },
      });
    },
  );

  it("stays degraded when the probe throws", async () => {
    createClientMock.mockRejectedValueOnce(new Error("connection failed"));

    const response = await createAppHealthHandler("donor")();
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      status: "degraded",
      checks: { supabase: "error: connection failed" },
    });
  });

  it("normalizes custom target release metadata", async () => {
    process.env.SKIP_ENV_VALIDATION = "1";
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_TARGET_ENV = " Core-Development ";
    const GET = createAppHealthHandler("admin");

    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      observability: { release: { environment: "core-development" } },
    });
    expect(createClientMock).not.toHaveBeenCalled();
  });

  it("returns degraded with sanitized provider errors", async () => {
    mockClientWithQuery({
      data: null,
      error: {
        message:
          "failed against postgresql://secret@example/db with sk_live_123",
      },
    });
    const GET = createAppHealthHandler("admin");

    const response = await GET();
    const body: unknown = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      status: "degraded",
      checks: {
        supabase:
          "error: failed against [redacted-connection] with [redacted-token]",
      },
    });
    expect(JSON.stringify(body)).not.toContain("postgresql://");
    expect(JSON.stringify(body)).not.toContain("sk_live_123");
  });

  it("skips database access for CI env validation bypass", async () => {
    process.env.SKIP_ENV_VALIDATION = "1";
    const GET = createAppHealthHandler("missionary");

    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: "ok",
      observability: { supabaseLatencyMs: null },
    });
    expect(createClientMock).not.toHaveBeenCalled();
  });
});
