import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { discoverSuites } from "../../../../scripts/github/run-local-stack-suites.mjs";
import { expectRealstackStep } from "../shared/realstack-step";

const FOLDER = "tests/unit/acceptance/issue-3013";
const REALSTACK = `${FOLDER}/dispatch-outcome-command.realstack.acceptance.test.ts`;
const POSTGREST = `${FOLDER}/dispatch-outcome-command.postgrest.acceptance.test.ts`;
const MIGRATIONS = "supabase/migrations";

const migration = () => {
  const names = readdirSync(MIGRATIONS).filter((name) =>
    name.endsWith("_al2973_dispatch_outcome_command.sql"),
  );

  return {
    names,
    text: readFileSync(path.join(MIGRATIONS, names[0] ?? ""), "utf-8"),
  };
};

describe("#3013: the dispatch outcome command is proved where it runs", () => {
  it("runs its real-database suite in the tenant isolation step of the required migrate job", () => {
    const step = expectRealstackStep(
      "Verify tenant isolation (real stack)",
      [REALSTACK],
      {
        TENANT_GUARD_IT_ADMIN_DATABASE_URL: `\${{ env.DATABASE_URL }}`,
      },
    );

    expect(step.run).toContain("--no-file-parallelism");
  });

  it("runs its Data API suite on the local Supabase stack with a service key and an anon key", () => {
    expect(discoverSuites().get(POSTGREST)).toBe("contributions");
  });

  it("ships one migration, whose header names its own version and whose end reloads the Data API schema cache", () => {
    const { names, text } = migration();

    expect(names).toHaveLength(1);
    expect(text).toContain(
      `this file's version,\n-- ${names[0]?.slice(0, 14)}.`,
    );
    expect(text.trimEnd()).toMatch(
      /COMMIT;\s*SELECT pg_notify\('pgrst', 'reload schema'\);$/,
    );
  });
});
