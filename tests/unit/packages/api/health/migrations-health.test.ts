import { readFileSync } from "node:fs";

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import { describe, expect, it, vi } from "vitest";

import {
  CMS_POOL_CHECK_TIMEOUT_MS,
  createMigrationHealthHandler,
  supabaseProjectRefOf,
} from "../../../../../packages/api/src/health/migrations";
import {
  BUILD_MIGRATION_HEADS_ENV,
  CMS_POOL_VERDICTS,
} from "../../../../../packages/api/src/health/release-contract.mjs";

const build = { supabase: "20261111164500", payload: "20261022_002412_x" };
const BYPASS = "bypass-secret-fixture";

/** A request as the release job sends it, with the deployment-protection bypass header. */
const fromReleaseJob = () =>
  new Request("https://admin-1.vercel.app/api/health/migrations", {
    headers: { "x-vercel-protection-bypass": BYPASS },
  });

function deps(
  result: { data?: unknown; error?: { code?: string; message: string } | null },
  over = {},
) {
  const rpc = vi.fn(async () => ({
    data: result.data ?? null,
    error: result.error ?? null,
  }));

  return {
    rpc,
    deps: {
      connection: vi.fn(async () => {}),
      getClient: () => ({ client: { rpc }, error: null }),
      readBuildHeads: () => JSON.stringify(build),
      readSupabaseUrl: () => "https://abcdefghijklmnopqrst.supabase.co",
      readRelease: () => ({
        commit: "a".repeat(40),
        environment: "production",
      }),
      readBypassSecret: () => BYPASS,
      ...over,
    },
  };
}

async function call(
  handler: (request?: Request) => Promise<Response>,
  request: Request | "none" = fromReleaseJob(),
) {
  const response = await handler(request === "none" ? undefined : request);
  const body: unknown = await response.json();

  return {
    status: response.status,
    body,
    headers: response.headers,
  };
}

describe("migration health route", () => {
  it.each(["0", "1"])(
    "reports the built switch %s only in authenticated release detail",
    async (value) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);

      try {
        const {
          getClient,
          connection,
          readBuildHeads,
          readSupabaseUrl,
          readBypassSecret,
        } = deps({
          data: { environment: "shared", expected_heads: build },
        }).deps;

        const get = createMigrationHealthHandler("donor", {
          getClient,
          connection,
          readBuildHeads,
          readSupabaseUrl,
          readBypassSecret,
        });

        expect((await call(get)).body).toMatchObject({
          release: { serveUnderPaths: value === "1" },
        });
        expect((await call(get, "none")).body).toEqual({ status: "ok" });
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("calls the release health function with the service key and passes an equal database", async () => {
    const { rpc, deps: d } = deps({
      data: { environment: "shared", expected_heads: build },
    });

    const { status, body, headers } = await call(
      createMigrationHealthHandler("admin", d),
    );

    expect(rpc).toHaveBeenCalledWith("platform_health");
    expect(d.connection).toHaveBeenCalledWith();
    expect(status).toBe(200);
    expect(headers.get("cache-control")).toBe("no-store");
    expect(body).toMatchObject({
      status: "ok",
      surface: "admin",
      database: {
        supabaseProjectRef: "abcdefghijklmnopqrst",
        environment: "shared",
      },
      release: { commit: "a".repeat(40) },
      migrations: {
        supabase: {
          build: build.supabase,
          database: build.supabase,
          state: "equal",
        },
      },
    });
  });

  it("blocks promotion when the database is behind the build", async () => {
    const { deps: d } = deps({
      data: {
        environment: "shared",
        expected_heads: { supabase: "20261110120000", payload: build.payload },
      },
    });

    const { status, body } = await call(
      createMigrationHealthHandler("donor", d),
    );

    expect(status).toBe(503);
    expect(body).toMatchObject({
      status: "behind",
      migrations: { supabase: { state: "behind" } },
    });
  });

  it("stays healthy when the application is rolled back behind a later migration", async () => {
    const { deps: d } = deps({
      data: {
        environment: "shared",
        expected_heads: {
          supabase: "20271231000000",
          payload: "20271231_000000_later",
        },
      },
    });

    const { status, body } = await call(
      createMigrationHealthHandler("missionary", d),
    );

    expect(status).toBe(200);
    expect(body).toMatchObject({
      migrations: { supabase: { state: "ahead" } },
    });
  });

  it("reports unknown, not ok, for a build that carries no heads", async () => {
    const { deps: d } = deps(
      { data: { environment: "shared", expected_heads: build } },
      { readBuildHeads: () => undefined },
    );

    const { status, body } = await call(
      createMigrationHealthHandler("admin", d),
    );

    expect(status).toBe(503);
    expect(body).toMatchObject({ status: "unknown" });
  });

  it("fails closed without leaking provider detail when the function or client is missing", async () => {
    const { deps: missing } = deps({
      error: {
        code: "PGRST202",
        message:
          "Could not find the function public.platform_health postgres://u:p@h/db",
      },
    });

    const missingResult = await call(
      createMigrationHealthHandler("admin", missing),
    );

    expect(missingResult.status).toBe(503);
    expect(missingResult.body).toMatchObject({
      status: "error",
      error: { code: "PGRST202" },
    });
    expect(JSON.stringify(missingResult.body)).not.toContain("postgres://");

    const { deps: noClient } = deps(
      {},
      { getClient: () => ({ client: null, error: "missing key" }) },
    );

    const noClientResult = await call(
      createMigrationHealthHandler("admin", noClient),
    );

    expect(noClientResult.status).toBe(503);
    expect(noClientResult.body).toHaveProperty("error", {
      code: "admin_client_unavailable",
    });

    const { deps: malformed } = deps({
      data: { environment: "staging", expected_heads: {} },
    });

    const malformedResult = await call(
      createMigrationHealthHandler("admin", malformed),
    );

    expect(malformedResult.body).toHaveProperty("error", {
      code: "malformed_release_health",
    });
  });

  // Council round 2, A6f: the route is public and uncached. A caller without
  // the release job's bypass header learns the status alone.
  it.each<[string, Request | "none", string | undefined]>([
    ["no request", "none", BYPASS],
    ["no bypass header", new Request("https://admin.asymmetric.al/x"), BYPASS],
    [
      "a wrong bypass header",
      new Request("https://admin.asymmetric.al/x", {
        headers: { "x-vercel-protection-bypass": `${BYPASS}x` },
      }),
      BYPASS,
    ],
    [
      "the header, on a deployment with no bypass secret",
      fromReleaseJob(),
      undefined,
    ],
  ])(
    "answers %s with the status alone, keeping 200 and 503",
    async (_name, request, secret) => {
      const equal = deps(
        { data: { environment: "shared", expected_heads: build } },
        { readBypassSecret: () => secret },
      ).deps;

      const ok = await call(
        createMigrationHealthHandler("admin", equal),
        request,
      );

      expect([ok.status, ok.body]).toEqual([200, { status: "ok" }]);
      expect(ok.headers.get("cache-control")).toBe("no-store");

      const behind = deps(
        {
          data: {
            environment: "shared",
            expected_heads: {
              supabase: "20261110120000",
              payload: build.payload,
            },
          },
        },
        { readBypassSecret: () => secret },
      ).deps;

      const late = await call(
        createMigrationHealthHandler("admin", behind),
        request,
      );

      expect([late.status, late.body]).toEqual([503, { status: "behind" }]);

      const broken = deps(
        { error: { code: "PGRST202", message: "missing" } },
        { readBypassSecret: () => secret },
      ).deps;

      const failed = await call(
        createMigrationHealthHandler("admin", broken),
        request,
      );

      expect([failed.status, failed.body]).toEqual([503, { status: "error" }]);
    },
  );

  it("reads the build heads through the literal variable Next.js inlines", () => {
    const source = readFileSync(
      "packages/api/src/health/migrations.ts",
      "utf-8",
    );

    expect(source).toContain(`process.env.${BUILD_MIGRATION_HEADS_ENV}`);
  });

  it("includes VERCEL_DEPLOYMENT_ID in the bypass-authenticated release detail only", async () => {
    const prevId = process.env.VERCEL_DEPLOYMENT_ID;
    const prevSha = process.env.VERCEL_GIT_COMMIT_SHA;
    const prevEnv = process.env.VERCEL_ENV;

    try {
      process.env.VERCEL_DEPLOYMENT_ID = "dpl_runtime123";
      process.env.VERCEL_GIT_COMMIT_SHA = "a".repeat(40);
      process.env.VERCEL_ENV = "production";

      const rpc = vi.fn(async () => ({
        data: { environment: "shared", expected_heads: build },
        error: null,
      }));

      const handler = createMigrationHealthHandler("admin", {
        connection: vi.fn(async () => {}),
        getClient: () => ({ client: { rpc }, error: null }),
        readBuildHeads: () => JSON.stringify(build),
        readSupabaseUrl: () => "https://abcdefghijklmnopqrst.supabase.co",
        readBypassSecret: () => BYPASS,
      });

      const authed = await call(handler, fromReleaseJob());
      expect(authed.status).toBe(200);
      expect(authed.body).toMatchObject({
        release: {
          capacityProfile: CAPACITY_PROFILE.version,
          commit: "a".repeat(40),
          deploymentId: "dpl_runtime123",
          environment: "production",
        },
      });

      const unauthed = await call(
        handler,
        new Request("https://admin.asymmetric.al/api/health/migrations"),
      );

      expect(unauthed.status).toBe(200);
      expect(unauthed.body).toEqual({ status: "ok" });

      delete process.env.VERCEL_DEPLOYMENT_ID;
      const withoutId = await call(handler, fromReleaseJob());
      expect(withoutId.status).toBe(200);
      expect(withoutId.body).toMatchObject({ release: { deploymentId: null } });
    } finally {
      if (prevId === undefined) {
        delete process.env.VERCEL_DEPLOYMENT_ID;
      } else {
        process.env.VERCEL_DEPLOYMENT_ID = prevId;
      }

      if (prevSha === undefined) {
        delete process.env.VERCEL_GIT_COMMIT_SHA;
      } else {
        process.env.VERCEL_GIT_COMMIT_SHA = prevSha;
      }

      if (prevEnv === undefined) {
        delete process.env.VERCEL_ENV;
      } else {
        process.env.VERCEL_ENV = prevEnv;
      }
    }
  });

  describe("the verdict on Payload's database pool (832)", () => {
    const healthyData = { environment: "shared", expected_heads: build };

    const anonymous = () =>
      new Request("https://admin.asymmetric.al/api/health/migrations");

    it("carries the admin's verdict only in the bypass-authenticated detail, and never runs the check for an anonymous request", async () => {
      const readCmsPool = vi.fn(async () => "runtime" as const);
      const { deps: d } = deps({ data: healthyData }, { readCmsPool });
      const handler = createMigrationHealthHandler("admin", d);

      const unauthed = await call(handler, anonymous());
      expect(unauthed.body).toEqual({ status: "ok" });
      expect(readCmsPool).not.toHaveBeenCalled();

      const authed = await call(handler);
      expect(authed.status).toBe(200);
      expect(authed.body).toMatchObject({ cmsPool: "runtime" });
      expect(readCmsPool).toHaveBeenCalledOnce();
    });

    it.each(["runtime", "refused", "unchecked", "unavailable"] as const)(
      "passes the closed verdict %s through unchanged",
      async (verdict) => {
        const { deps: d } = deps(
          { data: healthyData },
          { readCmsPool: async () => verdict },
        );

        const { body } = await call(createMigrationHealthHandler("admin", d));
        expect(body).toMatchObject({ cmsPool: verdict });
      },
    );

    it("answers unavailable, and no text, for a verdict outside the closed list or a check that throws", async () => {
      for (const readCmsPool of [
        async () => "cms_owner@db.internal.example",
        async () => {
          throw new Error(
            "connect ECONNREFUSED postgresql://cms_runtime:hunter2@db.internal.example",
          );
        },
      ]) {
        const { deps: d } = deps({ data: healthyData }, { readCmsPool });

        const { body } = await call(createMigrationHealthHandler("admin", d));
        expect(body).toMatchObject({ cmsPool: "unavailable" });
        expect(JSON.stringify(body)).not.toMatch(
          /db\.internal\.example|hunter2|ECONNREFUSED/,
        );
      }
    });

    it(`answers unavailable when the check has not answered after ${CMS_POOL_CHECK_TIMEOUT_MS} ms`, async () => {
      vi.useFakeTimers();

      try {
        const { deps: d } = deps(
          { data: healthyData },
          { readCmsPool: () => new Promise<never>(() => {}) },
        );

        const answered = call(createMigrationHealthHandler("admin", d));
        await vi.advanceTimersByTimeAsync(CMS_POOL_CHECK_TIMEOUT_MS);
        expect((await answered).body).toMatchObject({ cmsPool: "unavailable" });
      } finally {
        vi.useRealTimers();
      }
    });

    it("gives no verdict on a surface that has no Payload pool", async () => {
      const { deps: d } = deps({ data: healthyData });
      const { body } = await call(createMigrationHealthHandler("donor", d));
      expect(body).not.toHaveProperty("cmsPool");
    });

    it("closes the verdict list the release reads", () => {
      expect(CMS_POOL_VERDICTS).toEqual([
        "runtime",
        "refused",
        "unchecked",
        "unavailable",
      ]);
    });
  });

  it("derives the Supabase project ref from the public URL", () => {
    expect(
      supabaseProjectRefOf("https://abcdefghijklmnopqrst.supabase.co"),
    ).toBe("abcdefghijklmnopqrst");
    expect(supabaseProjectRefOf("http://127.0.0.1:54321")).toBe("local");
    expect(supabaseProjectRefOf("https://example.com")).toBeNull();
    expect(supabaseProjectRefOf(undefined)).toBeNull();
  });
});
