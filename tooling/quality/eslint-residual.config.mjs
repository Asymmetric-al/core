import typescript from "@typescript-eslint/eslint-plugin";
import parser from "@typescript-eslint/parser";
import react from "eslint-plugin-react";
import hooks from "eslint-plugin-react-hooks";
import { version } from "react";

import oxlint from "../../oxlint.config.mts";
import {
  oraclesConfig,
  ORACLE_GAP_WORKING_COPIES,
} from "../eslint-config/oracles.mjs";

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
    settings: { react: { version } },
    rules: {
      "react-hooks/config": "error",
      "react-hooks/gating": "error",
      "react/no-deprecated": "error",
    },
  },
];
