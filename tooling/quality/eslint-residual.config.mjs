import typescript from "@typescript-eslint/eslint-plugin";
import parser from "@typescript-eslint/parser";
import next from "eslint-config-next/core-web-vitals";
import hooks from "eslint-plugin-react-hooks";
import turbo from "ultracite/eslint/turborepo";

import oxlint from "../../oxlint.config.mts";
import {
  oraclesConfig,
  ORACLE_GAP_WORKING_COPIES,
} from "../eslint-config/oracles.mjs";

const react = next.find((block) => block.plugins?.react)?.plugins.react;

if (!react) {
  throw new Error("Missing incumbent React lint plugin");
}

const nestedOracleIgnores = oxlint.ignorePatterns.flatMap((pattern) =>
  pattern.startsWith("**/") && !pattern.endsWith("/**")
    ? [`**/tests/oracles/${pattern}/**`]
    : [],
);

export default [
  {
    ignores: [
      ...oxlint.ignorePatterns,
      ...nestedOracleIgnores,
      "!**/tests/oracles/**/",
      "!**/tests/oracles/**/*.oracle.ts",
      ...ORACLE_GAP_WORKING_COPIES,
    ],
  },
  ...oraclesConfig.map((block) => ({ ...block, languageOptions: { parser } })),
  ...turbo.map((block) => ({
    ...block,
    files: ["apps/*/next.config.{js,mjs,ts,mts}"],
    languageOptions: { parser },
  })),
  {
    files: ["**/*.{js,jsx,mjs,cjs}"],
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
    ignores: ["**/*.config.mjs"],
    plugins: { react, "react-hooks": hooks },
    settings: { react: { version: "detect" } },
    rules: {
      "react-hooks/config": "error",
      "react-hooks/gating": "error",
      "react/no-deprecated": "error",
    },
  },
];
