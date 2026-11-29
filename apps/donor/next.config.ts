import { withSentryConfig } from "@sentry/nextjs/config";

import { buildPublicCmsImageRemotePatterns } from "../../scripts/cms/public-media-remote-pattern.mjs";
import { copyMaplibreWorkerAssetsForApp } from "../../scripts/copy-maplibre-worker-assets.mjs";
import { loadWorkspaceEnvironment } from "../../scripts/load-workspace-env.mjs";
import { migrationHeadsBuildEnv } from "../../scripts/release/migration-heads.mjs";
import {
  serveUnderPathsDonorHeaders,
  serveUnderPathsDonorRewrites,
  serveUnderPathsNextConfig,
} from "../../scripts/release/serve-under-paths.mjs";
import { resolveMonorepoRoot } from "../../scripts/resolve-monorepo-root.mjs";
import { buildSentryNextConfigOptions } from "../../scripts/sentry/next-config.mjs";

import type { NextConfig } from "next";

/** Load the repo-root `.env.local`; app-local files should be symlinks only when needed by external tooling. */
const WORKSPACE_ROOT = resolveMonorepoRoot(import.meta.url);
loadWorkspaceEnvironment(WORKSPACE_ROOT);
copyMaplibreWorkerAssetsForApp({
  workspaceRoot: WORKSPACE_ROOT,
  fromConfigUrl: import.meta.url,
});

/**
 * Paths relative to `turbopack.root` (monorepo root). Absolute filesystem paths
 * are mis-resolved by Turbopack as `./workspace/...` and break the donor build.
 */
const BONEYARD_JS_ALIAS = "apps/donor/node_modules/boneyard-js";
const BONEYARD_JS_REACT_ALIAS = `${BONEYARD_JS_ALIAS}/dist/react.js`;

const NOT_API_OR_AUTH = "(?!(?:api|auth)(?:/|$))";

/**
 * The two flags Instant Navigation needs are pinned in the type, not just set
 * in the literal: dropping either one, or flipping it to false, then fails
 * this app's typecheck instead of silently un-instanting every route.
 */
const underPaths = serveUnderPathsNextConfig("donor");
const underPathsRewrites = serveUnderPathsDonorRewrites(process.env);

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
  reactCompiler: {
    compilationMode: "annotation",
  },
  turbopack: {
    root: WORKSPACE_ROOT,
    // Bun may hoist `boneyard-js` out of the repo-root `node_modules/` symlink; with
    // `turbopack.root` = monorepo root, bare `boneyard-js` imports from `apps/donor/bones`
    // otherwise fail to resolve. Pin to the workspace-linked copy under this app.
    resolveAlias: {
      "boneyard-js": BONEYARD_JS_ALIAS,
      "boneyard-js/react": BONEYARD_JS_REACT_ALIAS,
    },
  },
  transpilePackages: [
    "@asym/api",
    "@asym/ui",
    "@asym/database",
    "@asym/lib",
    "@asym/mock-data",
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
    remotePatterns: [
      // Public CMS media origins: CMS_BASE_URL (admin-relative uploads) plus
      // `**.public.blob.vercel-storage.com` for hosted Vercel Blob media
      // (Phase 5 ruling A12; issue #529).
      ...buildPublicCmsImageRemotePatterns(process.env.CMS_BASE_URL),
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
      {
        protocol: "https",
        hostname: "cdn.shadcnstudio.com",
      },
      {
        protocol: "https",
        hostname: "api.dicebear.com",
      },
      {
        protocol: "https",
        hostname: "www.transparenttextures.com",
      },
    ],
    qualities: [75, 85],
    formats: ["image/avif", "image/webp"],
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    minimumCacheTTL: 60 * 60 * 24 * 30, // 30 days
    contentDispositionType: "attachment",
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  compress: true,
  poweredByHeader: false,
  async headers() {
    return serveUnderPathsDonorHeaders(
      [
        {
          source: "/(.*)",
          headers: [
            {
              key: "X-DNS-Prefetch-Control",
              value: "on",
            },
            {
              key: "X-Content-Type-Options",
              value: "nosniff",
            },
            {
              key: "Referrer-Policy",
              value: "strict-origin-when-cross-origin",
            },
            {
              key: "X-Frame-Options",
              value: "SAMEORIGIN",
            },
            {
              key: "X-XSS-Protection",
              value: "1; mode=block",
            },
            {
              key: "Permissions-Policy",
              value:
                "camera=(), microphone=(), geolocation=(), interest-cohort=()",
            },
          ],
        },
        {
          source: `/(${NOT_API_OR_AUTH}.*(?:svg|jpg|jpeg|png|gif|ico|webp|avif))`,
          headers: [
            {
              key: "Cache-Control",
              value: "public, max-age=31536000, immutable",
            },
          ],
        },
        {
          source: `/(${NOT_API_OR_AUTH}.*(?:js|css))`,
          headers: [
            {
              key: "Cache-Control",
              value: "public, max-age=31536000, immutable",
            },
          ],
        },
        {
          source: `/(${NOT_API_OR_AUTH}.*(?:woff|woff2|ttf|otf|eot))`,
          headers: [
            {
              key: "Cache-Control",
              value: "public, max-age=31536000, immutable",
            },
          ],
        },
        {
          source: "/sitemap.xml",
          headers: [
            {
              key: "Cache-Control",
              value: "public, max-age=86400, stale-while-revalidate=43200",
            },
          ],
        },
        {
          source: "/robots.txt",
          headers: [
            {
              key: "Cache-Control",
              value: "public, max-age=86400, stale-while-revalidate=43200",
            },
          ],
        },
        {
          source: "/auth/link/:path*",
          headers: [
            {
              key: "Cache-Control",
              value: "private, no-store, no-transform, max-age=0",
            },
            { key: "CDN-Cache-Control", value: "no-store" },
            { key: "Vercel-CDN-Cache-Control", value: "no-store" },
            { key: "Referrer-Policy", value: "no-referrer" },
          ],
        },
      ],
      underPaths.env,
    );
  },
  async redirects() {
    return [
      {
        source: "/home",
        destination: "/",
        permanent: true,
      },
      {
        source: "/missionaries",
        destination: "/workers",
        permanent: true,
      },
      {
        source: "/donate",
        destination: "/workers",
        permanent: true,
      },
      {
        source: "/give",
        destination: "/workers",
        permanent: true,
      },
    ];
  },
  ...(underPathsRewrites
    ? {
        async rewrites() {
          return underPathsRewrites;
        },
      }
    : {}),
};

export default withSentryConfig(nextConfig, buildSentryNextConfigOptions());
