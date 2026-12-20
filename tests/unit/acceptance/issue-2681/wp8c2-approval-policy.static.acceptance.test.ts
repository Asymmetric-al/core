import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const migration = readFileSync(
  "supabase/migrations/20261231010000_wp8c2_approval_policy.sql",
  "utf-8",
);

const ownerBlock =
  migration
    .split(/^SET LOCAL ROLE tenant_guard;$/m)[1]
    ?.split(/^RESET ROLE;$/m)[0] ?? "";

test.each([
  "set_contribution_approval_policy",
  "request_contribution_change",
  "decide_contribution_change_request",
  "read_contribution_change_approvals",
])("sets %s privileges as its owner", (name) => {
  const signature = new RegExp(
    `FUNCTION tenant_guard\\.${name}\\([^)]*\\)`,
    "i",
  );

  const statements = ownerBlock.split(";").map((s) => s.trim());
  expect(
    statements.some(
      (s) =>
        s.startsWith("REVOKE ALL ON") &&
        signature.test(s) &&
        /FROM PUBLIC,\s*anon,\s*authenticated,\s*service_role$/i.test(s),
    ),
  ).toBe(true);
  expect(
    statements.some(
      (s) =>
        s.startsWith("GRANT EXECUTE ON") &&
        signature.test(s) &&
        /TO authenticated$/i.test(s),
    ),
  ).toBe(true);
});

test("qualifies catalog functions in the four guarded commands", () => {
  expect(ownerBlock).not.toMatch(
    /(?<![.\w])(?:now|btrim|char_length|cardinality|array_ndims|encode|sha256|convert_to|jsonb_build_object|jsonb_typeof|jsonb_agg|substr|regexp_replace)\s*\(/i,
  );
});
