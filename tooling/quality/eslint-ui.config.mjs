import parser from "@typescript-eslint/parser";

import oxlint from "../../oxlint.config.mts";
import { designSystemConfig } from "../eslint-config/design-system.mjs";
import { reuiDataGridFiles } from "../eslint-config/reui-data-grid-exceptions.mjs";

export function createUiBridgeConfig({ workspace, rootDir } = {}) {
  return [
    {
      ignores: [
        ...oxlint.ignorePatterns,
        ".next/**",
        "**/.next/**",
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
        "**/app/(payload)/**/importMap.js",
        "**/public/maplibre/**",
      ],
    },
    {
      files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
      languageOptions: {
        parser,
        parserOptions: {
          ecmaFeatures: { jsx: true },
          sourceType: "module",
        },
      },
      linterOptions: {
        reportUnusedDisableDirectives: "error",
      },
    },
    {
      files: reuiDataGridFiles.map((file) => `packages/ui/${file}`),
      plugins: {
        "@typescript-eslint": {
          rules: {
            "no-explicit-any": { create: () => ({}) },
          },
        },
      },
      linterOptions: {
        reportUnusedDisableDirectives: "off",
      },
    },
    ...designSystemConfig({ workspace, rootDir }),
  ];
}

export default createUiBridgeConfig();
