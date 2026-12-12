import typescript from "@typescript-eslint/eslint-plugin";
import parser from "@typescript-eslint/parser";
import next from "eslint-config-next/core-web-vitals";
import hooks from "eslint-plugin-react-hooks";

import {
  oraclesConfig,
  ORACLE_GAP_WORKING_COPIES,
} from "../eslint-config/oracles.mjs";

const react = next.find((block) => block.plugins?.react)?.plugins.react;
if (!react) throw new Error("Missing incumbent React lint plugin");

export default [
  {
    ignores: [
      "**/.next/**",
      "**/dist/**",
      "**/build/**",
      "**/.eve/**",
      "**/.vercel/output/**",
      "**/public/maplibre/**",
      "**/app/(payload)/web-studio/importMap.js",
      "**/*.config.mjs",
      ...ORACLE_GAP_WORKING_COPIES,
    ],
  },
  ...oraclesConfig.map((block) => ({ ...block, languageOptions: { parser } })),
  {
    files: ["{apps,packages,tooling}/**/*.{js,jsx,mjs,cjs}"],
    languageOptions: { parser },
    plugins: { "@typescript-eslint": typescript },
    rules: {
      "@typescript-eslint/ban-ts-comment": "error",
      "@typescript-eslint/no-this-alias": "error",
      "@typescript-eslint/triple-slash-reference": "error",
    },
  },
  {
    files: [
      "apps/{admin,donor,missionary}/**/*.{cts,js,jsx,mjs,mts,ts,tsx}",
      "apps/factory-console/{src,tests}/**/*.{cts,js,jsx,mjs,mts,ts,tsx}",
      "apps/factory-console/{next,playwright,vitest}.config.ts",
    ],
    languageOptions: { parser },
    plugins: { react, "react-hooks": hooks },
    settings: { react: { version: "detect" } },
    rules: {
      "react-hooks/config": "error",
      "react-hooks/gating": "error",
      "react/no-deprecated": "error",
    },
  },
];
