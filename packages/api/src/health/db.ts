import { hasServiceBearer } from "@asym/auth/bearer";
import { getAdminClient } from "@asym/database/supabase/admin";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { createMigrationHealthHandler } from "./migrations";
import type { MigrationHealthDeps } from "./migrations";

/**
 * The health probes' one service-key client: the database probe below and
 * each app's migration-head check (/api/health/migrations, plan 7.4) share
 * this single allowlisted site. Neither reads tenant data.
 */
function healthAdminClient() {
  return getAdminClient();
}

/**
 * GET handler of an app's /api/health/migrations route. Tests may replace
 * anything but the client.
 */
export function createMigrationHealthRoute(
  surface: "admin" | "donor" | "missionary",
  overrides: Partial<Omit<MigrationHealthDeps, "getClient">> = {},
) {
  return createMigrationHealthHandler(surface, {
    ...overrides,
    getClient: () => healthAdminClient(),
  });
}

interface HealthStatus {
  status: "healthy" | "degraded" | "unhealthy";
  timestamp: string;
  checks: {
    admin_client: {
      status: "ok" | "error";
      latency_ms?: number;
      error?: string;
    };
  };
}

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

function sanitizeErrorMessage(
  message: string | null | undefined,
  fallback: string,
): string {
  if (!message) {
    return fallback;
  }

  return message
    .replaceAll(
      /\b(?:postgres(?:ql)?|mysql):\/\/\S+/gi,
      "[redacted-connection]",
    )
    .replaceAll(/https?:\/\/\S+/gi, "[redacted-url]")
    .replaceAll(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [redacted]")
    .replaceAll(
      /\b(?:sk_live_|rk_live_|ghp_|github_pat_)[A-Za-z0-9_]+/gi,
      "[redacted-token]",
    );
}

function jsonNoStore(body: HealthStatus | null, status: number) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

export async function databaseHealth(
  request: NextRequest,
  getClient: typeof healthAdminClient,
) {
  const cronSecret = process.env.CRON_SECRET;

  if (cronSecret && !hasServiceBearer(request, cronSecret)) {
    return jsonNoStore(null, 401);
  }

  const { client, error } = getClient();

  if (!client) {
    const payload: HealthStatus = {
      status: "unhealthy",
      timestamp: new Date().toISOString(),
      checks: {
        admin_client: {
          status: "error",
          error: sanitizeErrorMessage(
            error,
            "Admin client is unavailable for health checks.",
          ),
        },
      },
    };

    return jsonNoStore(payload, 503);
  }

  const startedAtMs = Date.now();

  const { error: queryError } = await client
    .from("tenants")
    .select("id")
    .limit(1);

  const latencyMs = Date.now() - startedAtMs;

  if (queryError) {
    const payload: HealthStatus = {
      status: "unhealthy",
      timestamp: new Date().toISOString(),
      checks: {
        admin_client: {
          status: "error",
          latency_ms: latencyMs,
          error: sanitizeErrorMessage(
            queryError.message,
            "Database health check query failed.",
          ),
        },
      },
    };

    return jsonNoStore(payload, 503);
  }

  const payload: HealthStatus = {
    status: "healthy",
    timestamp: new Date().toISOString(),
    checks: {
      admin_client: {
        status: "ok",
        latency_ms: latencyMs,
      },
    },
  };

  return jsonNoStore(payload, 200);
}

export async function GET(request: NextRequest) {
  return await databaseHealth(request, healthAdminClient);
}
