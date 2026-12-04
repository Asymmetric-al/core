import tsEslintPlugin from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import importXPlugin from "eslint-plugin-import-x";
import unusedImportsPlugin from "eslint-plugin-unused-imports";

import { noCommentsConfig } from "./no-comments.mjs";
import { ORACLE_GAP_WORKING_COPIES, oraclesConfig } from "./oracles.mjs";
import { restrictedImports } from "./restricted-imports.mjs";

const tsRecommendedConfig = tsEslintPlugin.configs["flat/recommended"] ?? [];

export const baseConfig = [
  {
    ignores: [
      ".next/**",
      "**/.next/**",
      "dist/**",
      "**/dist/**",
      "build/**",
      "**/build/**",
      "**/app/(payload)/web-studio/importMap.js",
      "*.config.mjs",
      "**/*.config.mjs",
      // MapLibre 6 worker + shared ESM copied from node_modules at Next config load
      "public/maplibre/**",
      "**/public/maplibre/**",
      ...ORACLE_GAP_WORKING_COPIES,
    ],
  },
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    plugins: {
      "@typescript-eslint": tsEslintPlugin,
      "import-x": importXPlugin,
      "unused-imports": unusedImportsPlugin,
    },
  },
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    languageOptions: {
      parser: tsParser,
    },
  },
  ...tsRecommendedConfig,
  ...noCommentsConfig,
  ...oraclesConfig,
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    rules: {
      "no-restricted-imports": restrictedImports(),
      "import-x/no-duplicates": "error",
      "import-x/order": [
        "warn",
        {
          "newlines-between": "always",
          alphabetize: {
            order: "asc",
            caseInsensitive: true,
          },
          groups: [
            "builtin",
            "external",
            "internal",
            ["parent", "sibling", "index"],
            "object",
            "type",
          ],
        },
      ],
      "unused-imports/no-unused-imports": "warn",
      "unused-imports/no-unused-vars": [
        "warn",
        {
          vars: "all",
          varsIgnorePattern: "^_",
          args: "after-used",
          argsIgnorePattern: "^_",
          caughtErrors: "all",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    files: [
      "src/cms/publish-endpoints.ts",
      "**/apps/admin/src/cms/publish-endpoints.ts",
      "tests/**",
      "**/*.test.ts",
      "**/*.test.tsx",
    ],
    rules: {
      "no-restricted-imports": restrictedImports({
        exclude: ["fulfilPublish"],
      }),
    },
  },
  {
    // Exception zones for the motion/react import restriction:
    // - packages/lib/motion.ts IS the re-export module, and
    //   packages/lib/motion-provider.tsx mounts LazyMotion/MotionConfig.
    // - apps/admin/src/cms-ui renders inside the Payload admin React tree,
    //   which does not mount MotionProvider/LazyMotion, so the `m`-based
    //   re-export would silently break its animations.
    // Patterns cover both repo-root and per-package eslint working dirs.
    files: [
      "motion.ts",
      "motion-provider.tsx",
      "**/packages/lib/motion.ts",
      "**/packages/lib/motion-provider.tsx",
    ],
    rules: {
      "no-restricted-imports": "off",
    },
  },
  {
    // cms-ui relaxes ONLY the motion/react restriction; the cross-app import
    // boundaries must keep applying, so re-compose the rule without the
    // motion group instead of turning it off.
    files: ["**/src/cms-ui/**"],
    rules: {
      "no-restricted-imports": restrictedImports({ exclude: ["motion"] }),
    },
  },
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/consistent-type-imports": [
        "warn",
        {
          prefer: "type-imports",
          fixStyle: "inline-type-imports",
        },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
];

export default baseConfig;
