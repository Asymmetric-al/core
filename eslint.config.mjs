import { defineConfig } from "eslint/config";
import reactHooksPlugin from "eslint-plugin-react-hooks";

import { baseConfig } from "@asym/eslint-config/base.mjs";
import { designSystemConfig } from "@asym/eslint-config/design-system.mjs";
import {
  ownApiConfig,
  ownApiWorkspaces,
} from "@asym/eslint-config/own-api.mjs";
import { appRestrictedImports } from "@asym/eslint-config/restricted-imports.mjs";
import { reuiDataGridFiles } from "@asym/eslint-config/reui-data-grid-exceptions.mjs";
import { tenantNavigationConfig } from "@asym/eslint-config/tenant-navigation.mjs";

const sourceCodeFiles = "**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}";

const tableEngineImportRestriction = [
  {
    name: "@tanstack/react-table",
    message:
      "Import table values/types from the boundary module @asym/ui/components/shadcn/data-table/tanstack (relative ./tanstack within shared UI), not @tanstack/react-table directly (ADR-3). @tanstack/react-table-devtools is allowed.",
  },
];

const eslintConfig = defineConfig([
  ...designSystemConfig(),
  // One way to build an address across both apps and the shared packages
  // (AL-2675; council round 1, A10).
  ...tenantNavigationConfig(),
  // Root fallback/orchestrator config.
  // Individual apps/packages should define local eslint.config.mjs files.
  ...baseConfig,
  {
    plugins: {
      "react-hooks": reactHooksPlugin,
    },
  },
  {
    files: [sourceCodeFiles],
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },
  {
    files: ["apps/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    rules: {
      "no-restricted-imports": appRestrictedImports({
        extraPaths: tableEngineImportRestriction,
      }),
    },
  },
  {
    files: [
      "apps/admin/src/cms/publish-endpoints.ts",
      "tests/**",
      "**/*.test.ts",
      "**/*.test.tsx",
    ],
    rules: {
      "no-restricted-imports": appRestrictedImports({
        exclude: ["fulfilPublish"],
        extraPaths: tableEngineImportRestriction,
      }),
    },
  },
  // Page code calls the app's own API only through ownApiFetch (plan 5.2).
  // `bun run lint` runs it from each linted workspace's own config; this
  // block gives editors that use the root config the same answer, over the
  // same workspaces (`ownApiWorkspaces.linted`).
  ...ownApiConfig.map((block) => ({
    ...block,
    files: ownApiWorkspaces.linted.map(
      (workspace) => `${workspace}/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}`,
    ),
  })),
  {
    files: [
      "apps/*/components/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}",
      "apps/*/features/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}",
      "packages/ui/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}",
    ],
    rules: {
      "no-restricted-imports": appRestrictedImports({
        extraPatterns: [
          {
            group: ["@supabase/*"],
            message:
              "Client-side surfaces must not import @supabase/*: page code reaches data through its own app's API (@asym/database/hooks).",
          },
        ],
        extraPaths: [
          ...tableEngineImportRestriction,
          {
            name: "@asym/database/supabase/admin",
            message:
              "UI layers must not import the admin database client directly.",
          },
          {
            name: "@asym/database/supabase/server",
            message:
              "UI layers must not import the server database client directly.",
          },
        ],
      }),
    },
  },
  {
    // cms-ui exception (mirrors @asym/eslint-config/base.mjs): the Payload
    // admin tree has no MotionProvider/LazyMotion, so direct motion/react
    // imports are allowed there — but app boundaries still apply.
    files: ["**/src/cms-ui/**"],
    rules: {
      "no-restricted-imports": appRestrictedImports({
        exclude: ["motion"],
        extraPaths: tableEngineImportRestriction,
      }),
    },
  },
  {
    // ADR-3 sanctioned exceptions: the boundary modules are the only places
    // allowed to import the engine (the shared data-table's tanstack.ts and,
    // for grids on the vendored ReUI data-grid, data-grid-engine.ts), types.ts
    // augments the engine's module, and the vendored registry files keep
    // their upstream imports so they can be re-synced (see
    // tooling/eslint-config/reui-data-grid-exceptions.mjs).
    files: [
      "packages/ui/components/shadcn/data-table/tanstack.ts",
      "packages/ui/components/shadcn/data-table/types.ts",
      "packages/ui/components/data-grid-panel/data-grid-engine.ts",
      ...reuiDataGridFiles.map((file) => `packages/ui/${file}`),
    ],
    rules: {
      "no-restricted-imports": appRestrictedImports(),
    },
  },
  {
    // The vendored ReUI registry files keep upstream hook dependency lists so
    // they re-sync cleanly from the registry; Core's own grid code (the
    // data-grid-panel composition) stays under the rule.
    files: reuiDataGridFiles.map((file) => `packages/ui/${file}`),
    rules: {
      "react-hooks/exhaustive-deps": "off",
    },
  },
  {
    // Phase 5 public-content contract package (ADR-0027): dependencies point
    // inward — the package never imports Payload or an app. The single
    // Payload-touching reader implementation lives in apps/admin. CI lints
    // packages with cwd=packages/api, so the ENFORCING copy of this block
    // lives in packages/api/eslint.config.mjs; this one covers root-cwd runs
    // and editors.
    files: ["packages/api/src/cms/public/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    rules: {
      "no-restricted-imports": appRestrictedImports({
        extraPatterns: [
          {
            group: ["payload", "payload/*", "@payloadcms/*", "@payloadcms/**"],
            message:
              "The public-content contract package must not import Payload; the single Payload-touching reader implementation is co-located in apps/admin (ADR-0027).",
          },
        ],
      }),
    },
  },
  {
    files: ["apps/*/app/api/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    rules: {
      "no-restricted-imports": appRestrictedImports({
        extraPatterns: [
          {
            group: [
              "@asym/database/supabase",
              "@asym/database/supabase/*",
              "@asym/database/supabase/**",
            ],
            message:
              "Route handlers must not import Supabase clients directly; re-export handlers from @asym/api instead.",
          },
          {
            group: ["@supabase/*"],
            message:
              "Route handlers must not import @supabase/* directly; use @asym/api boundaries.",
          },
        ],
        extraPaths: [
          ...tableEngineImportRestriction,
          {
            name: "@asym/database/supabase",
            message:
              "Route handlers must not import @asym/database/supabase directly; re-export handlers from @asym/api instead.",
          },
          {
            name: "@asym/database/supabase/client",
            message:
              "Route handlers must not import @asym/database/supabase/client directly; re-export handlers from @asym/api instead.",
          },
          {
            name: "@asym/database/supabase/server",
            message:
              "Route handlers must not import @asym/database/supabase/server directly; re-export handlers from @asym/api instead.",
          },
          {
            name: "@asym/database/supabase/admin",
            message:
              "Route handlers must not import @asym/database/supabase/admin directly; re-export handlers from @asym/api instead.",
          },
          {
            name: "@supabase/ssr",
            message:
              "Route handlers must not import @supabase/ssr directly; use @asym/api boundaries.",
          },
          {
            name: "@supabase/supabase-js",
            message:
              "Route handlers must not import @supabase/supabase-js directly; use @asym/api boundaries.",
          },
        ],
      }),
    },
  },
  {
    // Approved exception: health routes are minimal probes; see data-access-boundary.md
    files: ["apps/*/app/api/health/route.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    rules: {
      "no-restricted-imports": "off",
    },
  },
  {
    ignores: [
      ".next/**",
      "**/.next/**",
      // SDK-generated admin service bundles; authored Eve/app code stays linted.
      "apps/admin/.eve/vercel-services/**",
      "apps/admin/.vercel/output/**",
      "out/**",
      "**/out/**",
      "build/**",
      "**/build/**",
      "playwright-report/**",
      "test-results/**",
      "scripts/**",
      "next-env.d.ts",
      "eslint.config.mjs",
      "**/public/maplibre/**",
    ],
  },
]);

export default eslintConfig;
