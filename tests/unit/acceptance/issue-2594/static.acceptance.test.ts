import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { discoverProgramSuites } from "../../../../scripts/github/run-realstack-shard.mjs";
import { phase30Files, repositorySources } from "../shared/phase-30-sources";

const MIGRATION =
  "supabase/migrations/20270357470500_al2594_correct_people.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270357470500_al2594_correct_people.sql";

const FUNCTIONS = [
  "lock_people_corrections",
  "correct_people_record",
  "earlier_value",
  "reversal_changes",
  "waiting_households",
  "household_is_emptied",
  "correct_reversal_item",
  "correct_reversal_page",
] as const;

const read = (path: string) => readFileSync(path, "utf-8");

const sql = read(MIGRATION);
const rollback = read(ROLLBACK);

describe("#2594 people correction step stays guarded and disconnected", () => {
  it("defines all eight functions in tenant_guard and opens none to client roles", () => {
    const created = [
      ...sql.matchAll(/^CREATE FUNCTION tenant_guard\.([a-z_]+)\(/gmu),
    ].map(([, name]) => name);

    expect(created).toEqual([...FUNCTIONS]);

    for (const name of FUNCTIONS) {
      expect(sql).toMatch(
        new RegExp(
          `REVOKE ALL ON FUNCTION tenant_guard\\.${name}\\([^)]*\\)\\s+FROM PUBLIC, anon, authenticated, service_role;`,
          "u",
        ),
      );
      expect(sql).toMatch(
        new RegExp(
          `GRANT EXECUTE ON FUNCTION tenant_guard\\.${name}\\([^)]*\\)\\s+TO tenant_guard;`,
          "u",
        ),
      );
    }

    const dropped = [
      ...rollback.matchAll(/^DROP FUNCTION tenant_guard\.([a-z_]+)\(/gmu),
    ].map(([, name]) => name);

    expect(dropped).toEqual([...FUNCTIONS].toReversed());
  });

  it("leaves both People owner hooks disconnected and returning paused", () => {
    expect(sql).toMatch(
      /CREATE FUNCTION tenant_guard\.lock_people_corrections[\s\S]*?SELECT 'paused'::text;\s*\$function\$;/u,
    );
    expect(sql).toMatch(
      /CREATE FUNCTION tenant_guard\.correct_people_record[\s\S]*?SELECT pg_catalog\.jsonb_build_object\('answer', 'paused'\);\s*\$function\$;/u,
    );
  });

  it("never deletes any person, detail, restriction or history record", () => {
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/iu);
  });

  it("is called nowhere in application code yet and adds no supabaseAdmin access", () => {
    const sources = repositorySources();
    const { modules } = phase30Files(sources);

    for (const file of modules) {
      const text = sources.get(file) ?? "";

      expect(text, file).not.toMatch(/\bsupabaseAdmin\b/u);

      for (const name of FUNCTIONS) {
        expect(text, `${file} names ${name}`).not.toContain(name);
      }
    }
  });

  it("registers every real-database suite of #2594 with the CI shard runner", () => {
    const realstack = readdirSync("tests/unit/acceptance/issue-2594")
      .filter((name) => name.endsWith(".realstack.acceptance.test.ts"))
      .map((name) => `tests/unit/acceptance/issue-2594/${name}`)
      .toSorted();

    expect(realstack.length).toBeGreaterThanOrEqual(3);

    const discovered = discoverProgramSuites();

    for (const suite of realstack) {
      expect(discovered).toContain(suite);
    }
  });
});
