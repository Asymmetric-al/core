import { createAuthRequests } from "../../../auth/next-auth-request";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAppHealthHandler } from "../../../../../packages/api/src/health/app";

import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { createClient } from "@asym/database/supabase/server";

const createClientMock = vi.fn<typeof createClient>();
const requests = createAuthRequests();
const probe = vi.fn<typeof fetch>();

const network = vi.fn<typeof fetch>(async () => {
  throw new Error("Unexpected health request");
});

type QueryResult = {
  data: { id: string }[] | null;
  error: { code?: string; message: string } | null;
};

function mockClientWithQuery(result: QueryResult) {
  probe.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (
      request.method !== "GET" ||
      url.origin !== FAKE_SUPABASE_URL ||
      url.pathname !== "/rest/v1/profiles" ||
      url.search !== "?select=id&limit=1"
    ) {
      throw new Error("Unexpected app health query");
    }

    return Response.json(result.error ?? result.data, {
      status: result.error ? 400 : 200,
    });
  });
  createClientMock.mockResolvedValue(createFakeSupabaseClient(probe));
}

describe("app health handler", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    createClientMock.mockReset();
    probe.mockReset();
    vi.stubGlobal("fetch", network);
    process.env = { ...originalEnv };
    delete process.env.SKIP_ENV_VALIDATION;
    process.env.VERCEL_GIT_COMMIT_SHA = "commit-1";
    process.env.VERCEL_GIT_COMMIT_REF = "production";
    process.env.VERCEL_ENV = "production";
    process.env.NEXT_RUNTIME = "nodejs";
  });

  afterEach(async () => {
    process.env = originalEnv;
    vi.unstubAllGlobals();
    await requests.settle();

    if (network.mock.calls.length !== 0) {
      throw new Error("Unexpected network request");
    }

    for (const result of probe.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected app health request", {
          cause: result.value,
        });
      }
    }
  });

  it("returns release metadata and keeps the legacy health shape", async () => {
    mockClientWithQuery({
      data: [{ id: "profile-1" }],
      error: null,
    });

    const GET = createAppHealthHandler("donor", createClientMock);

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
    expect(createClientMock).toHaveBeenCalledExactlyOnceWith(null);
    expect(probe).toHaveBeenCalledOnce();
  });

  it("uses the unscoped public client for the default probe", async () => {
    probe.mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      expect(request.url).toBe(
        "http://127.0.0.1:54321/rest/v1/profiles?select=id&limit=1",
      );
      expect(request.method).toBe("GET");
      expect(request.headers.get("authorization")).toBe("Bearer test-anon-key");
      expect(request.headers.has("x-asym-tenant")).toBe(false);
      expect(request.headers.has("x-asym-assignment")).toBe(false);

      return Response.json([]);
    });
    vi.stubGlobal("fetch", probe);

    const response = await requests.inRequest(
      new Request("https://example.test/api/health"),
      createAppHealthHandler("donor"),
    );

    expect(response.status).toBe(200);
    expect(probe).toHaveBeenCalledOnce();
  });

  it("counts the database's refusal of the anonymous read as connectivity", async () => {
    mockClientWithQuery({
      data: null,
      error: { code: "42501", message: "permission denied for table profiles" },
    });

    const response = await createAppHealthHandler("donor", createClientMock)();
    expect(createClientMock).toHaveBeenCalledWith(null);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: "ok",
      checks: { supabase: "ok" },
    });
  });

  it.each([{ code: "PGRST301" }, {}])(
    "does not infer connectivity from a permission message: %j",
    async (details) => {
      const message = "permission denied for table profiles";
      mockClientWithQuery({ data: null, error: { ...details, message } });

      const response = await createAppHealthHandler(
        "donor",
        createClientMock,
      )();

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        status: "degraded",
        checks: { supabase: `error: ${message}` },
      });
    },
  );

  it("stays degraded when the probe throws", async () => {
    createClientMock.mockRejectedValueOnce(new Error("connection failed"));

    const response = await createAppHealthHandler("donor", createClientMock)();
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
    const GET = createAppHealthHandler("admin", createClientMock);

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
    const GET = createAppHealthHandler("admin", createClientMock);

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
    const GET = createAppHealthHandler("missionary", createClientMock);

    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: "ok",
      observability: { supabaseLatencyMs: null },
    });
    expect(createClientMock).not.toHaveBeenCalled();
  });
});
