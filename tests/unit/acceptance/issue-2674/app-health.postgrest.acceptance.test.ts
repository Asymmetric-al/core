import { withRequestStore } from "../../../../packages/api/tests/unit/next-request-store";
import { NextRequest } from "next/server";
import { createClient } from "@asym/database/supabase/server";
import { expect, test, vi } from "vitest";

import { createAppHealthHandler } from "../../../../packages/api/src/health/app";

const url = process.env.APP_HEALTH_IT_SUPABASE_URL;

test.skipIf(!url && process.env.GITHUB_JOB !== "local-supabase")(
  "anon cannot read profiles but the app health probe confirms connectivity",
  async () => {
    if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) {
      throw new Error("Requires a disposable loopback Supabase stack");
    }

    const key = process.env.APP_HEALTH_IT_ANON_KEY;

    if (!key) {
      throw new Error("Missing local public API key");
    }

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", key);
    vi.stubEnv("SKIP_ENV_VALIDATION", undefined);

    try {
      await withRequestStore(
        new NextRequest("http://localhost:3000/api/health", {
          headers: { host: "localhost:3000" },
        }),
        async () => {
          const anon = await createClient(null);
          const { error } = await anon.from("profiles").select("id").limit(1);
          expect(error?.code).toBe("42501");

          const response = await createAppHealthHandler("admin")();
          expect(response.status).toBe(200);
          const supabaseLatencyMs: unknown = expect.any(Number);
          await expect(response.json()).resolves.toMatchObject({
            status: "ok",
            checks: { supabase: "ok" },
            observability: { supabaseLatencyMs },
          });
        },
      );
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
