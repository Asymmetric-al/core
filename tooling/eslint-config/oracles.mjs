import oraclesPlugin from "@tanstack/eslint-plugin-oracles";

export const ORACLE_LINT_FILES = ["**/tests/oracles/**/*.oracle.ts"];

export const ORACLE_GAP_WORKING_COPIES = [
  ".oracle-gaps-*/**",
  "**/.oracle-gaps-*/**",
];

export const oraclesConfig = [
  {
    ...oraclesPlugin.configs.recommended,
    name: "core/oracles",
    files: ORACLE_LINT_FILES,
    rules: {
      ...oraclesPlugin.configs.recommended.rules,
      "oracle/law-block": "off",
    },
  },
];

export default oraclesConfig;
