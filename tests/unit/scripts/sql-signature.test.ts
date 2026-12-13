import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const GATES = [
  "scripts/verify/migration-expand-only.mjs",
  "scripts/verify/down-sql-ownership.mjs",
];

describe("AL-2671 lane A3, item 12: one signature normalizer for both migration gates", () => {
  it.each(GATES)(
    "%s imports the shared normalizer and keeps no copy of it",
    (gate) => {
      const text = readFileSync(gate, "utf-8");
      expect(text).toMatch(/from "\.\.\/lib\/sql-signature\.mjs";/);

      for (const copy of [
        "function normalizeSqlType",
        "function normalizeParameterType",
        "function normalizeArgList",
        "function stripTopLevelDefault",
        "function splitTopLevelCommas",
        "function extractBalancedParens",
        "const SQL_TYPE_ALIASES",
        "const MULTI_WORD_SQL_TYPES",
      ]) {
        expect(text, copy).not.toContain(copy);
      }
    },
  );
});
