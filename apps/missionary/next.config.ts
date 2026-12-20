import { withSentryConfig } from "@sentry/nextjs/config";

import { legacyRedirects } from "./lib/legacy-redirects";
import { loadWorkspaceEnvironment } from "../../scripts/load-workspace-env.mjs";
import { migrationHeadsBuildEnv } from "../../scripts/release/migration-heads.mjs";
import { serveUnderPathsNextConfig } from "../../scripts/release/serve-under-paths.mjs";
import { resolveMonorepoRoot } from "../../scripts/resolve-monorepo-root.mjs";
import { securityHeaderRules } from "../../scripts/security/headers.mjs";
import { buildSentryNextConfigOptions } from "../../scripts/sentry/next-config.mjs";

import type { NextConfig } from "next";

const WORKSPACE_ROOT = resolveMonorepoRoot(import.meta.url);

loadWorkspaceEnvironment(WORKSPACE_ROOT);

interface UnderPathsConfig {
  basePath?: string;
  env: Record<string, string>;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value).every(isString)
  );
}

function isUnderPathsConfig(value: unknown): value is UnderPathsConfig {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const candidate = value as { basePath?: unknown; env?: unknown };

  return (
    (candidate.basePath === undefined ||
      typeof candidate.basePath === "string") &&
    isStringRecord(candidate.env)
  );
}

/**
 * The two flags Instant Navigation needs are pinned in the type, not just set
 * in the literal: dropping either one, or flipping it to false, then fails
 * this app's typecheck instead of silently un-instanting every route.
 */
const rawUnderPaths: unknown = serveUnderPathsNextConfig("missionary");

if (!isUnderPathsConfig(rawUnderPaths)) {
  throw new Error("Invalid serveUnderPathsNextConfig result for missionary");
}

const underPaths = rawUnderPaths;
const basePath = underPaths.basePath ?? "";

const nextConfig: NextConfig & {
  cacheComponents: true;
  partialPrefetching: true;
} = {
  reactStrictMode: true,
  // Each build carries the migration heads it was built against, for
  // /api/health/migrations (scripts/release/migration-heads.mjs).
  env: {
    ...migrationHeadsBuildEnv(WORKSPACE_ROOT),
    ...underPaths.env,
  },
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  async headers() {
    const protectedActionHeaders = [
      {
        key: "Cache-Control",
        value: "private, no-store, no-transform, max-age=0",
      },
      { key: "CDN-Cache-Control", value: "no-store" },
      { key: "Vercel-CDN-Cache-Control", value: "no-store" },
      { key: "Referrer-Policy", value: "no-referrer" },
    ];

    return [
      ...securityHeaderRules("missionary", {
        basePath: underPaths.basePath,
      }),
      { source: "/invite", headers: protectedActionHeaders },
      { source: "/invite/:path*", headers: protectedActionHeaders },
      { source: "/auth/link/:path*", headers: protectedActionHeaders },
    ];
  },
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: "/invite/:selector([A-Za-z0-9_-]{43})",
          destination: "/auth/link/:selector",
        },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  async redirects() {
    return basePath
      ? []
      : legacyRedirects.map((rule) => ({
          ...rule,
          missing: [{ type: "header" as const, key: "service-worker" }],
        }));
  },
  reactCompiler: {
    compilationMode: "annotation",
  },
  turbopack: {
    root: WORKSPACE_ROOT,
  },
  transpilePackages: [
    "@asym/api",
    "@asym/ui",
    "@asym/database",
    "@asym/lib",
    "@asym/config",
    "@asym/auth",
    "@asym/email",
  ],
  experimental: {
    agentUpgrade: "latest",
    globalNotFound: true,
    optimizePackageImports: ["@asym/ui", "lucide-react"],
    /** Instant-navigation e2e rig only (see instant-nav.rig.md); preview deploys only. */
    exposeTestingApiInProductionBuild:
      process.env.EXPOSE_TESTING_API === "1" &&
      process.env.VERCEL_ENV === "preview",
  },
  images: {
    localPatterns: [],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
      },
      {
        protocol: "https",
        hostname: "**.supabase.co",
      },
    ],
  },
};

if (basePath) {
  nextConfig.basePath = basePath;
  nextConfig.skipTrailingSlashRedirect = true;
}

export default withSentryConfig(nextConfig, buildSentryNextConfigOptions());
