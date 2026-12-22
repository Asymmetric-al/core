import { spawnSync } from "node:child_process";

import { describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  isLoopbackDatabaseUrl,
  psqlConnection,
} from "../../../../scripts/lib/psql.mjs";

const RLS_PROOF = ".oss-scanner/verify-rls.sql";

const RLS_PROOF_COMPLETE =
  "PASS: real local PostgreSQL CRM note RLS checks complete; every fixture rolled back";

const GRANT_INSERT = "grant insert on public.crm_notes to authenticated";

function runSql(file: string, before: string[] = []) {
  expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);

  const { connection, env } = psqlConnection(ADMIN_URL);

  return spawnSync(
    "psql",
    [
      connection,
      "-Xq",
      "-v",
      "ON_ERROR_STOP=1",
      ...before.flatMap((sql) => ["-c", sql]),
      "-f",
      file,
    ],
    { encoding: "utf-8", env },
  );
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "FR-125: the SQL proofs only the OSS scanner's offline run used to execute",
  () => {
    it("passes the CRM note RLS proof on the migrated database", () => {
      const result = runSql(RLS_PROOF);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(RLS_PROOF_COMPLETE);
    });

    it("passes the Eve launch proof on the migrated database", () => {
      const result = runSql(
        "tests/integration/supabase/eve-final-launch-verification.sql",
      );

      expect(result.status, result.stderr).toBe(0);
    });

    it.each([
      {
        rule: "the read policy loses its tenant condition",
        change: [
          "alter policy crm_notes_tenant_select on public.crm_notes using ((select authz.assignment_is('staff')) and (visibility <> 'restricted' or (select authz.assignment_is_tenant_admin())))",
        ],
        failure:
          'Tenant A staff read their own standard note, no restricted note and nothing of tenant B: expected {"A standard"}, read {"A standard","B standard"}',
      },
      {
        rule: "the read policy loses its restricted-note condition",
        change: [
          "alter policy crm_notes_tenant_select on public.crm_notes using (tenant_id = (select authz.current_tenant_id()) and (select authz.assignment_is('staff')))",
        ],
        failure:
          'Tenant A staff read their own standard note, no restricted note and nothing of tenant B: expected {"A standard"}, read {"A restricted","A standard"}',
      },
      {
        rule: "signed-in users hold INSERT again and no policy admits a row",
        change: [GRANT_INSERT],
        failure: "Signed-in users hold no INSERT on crm_notes",
      },
      {
        rule: "the insert policy that 20270134010000 removed returns with its grant",
        change: [
          GRANT_INSERT,
          "create policy crm_notes_tenant_insert on public.crm_notes for insert to authenticated with check (tenant_id = (select authz.current_tenant_id()) and (select authz.assignment_is('staff')) and (visibility <> 'restricted' or (select authz.assignment_is_tenant_admin())) and author_profile_id in (select authz.caller_profile_ids()))",
        ],
        failure:
          "Tenant A staff cannot insert past the command in their own tenant",
      },
      {
        rule: "an insert policy checks the author and nothing else",
        change: [
          GRANT_INSERT,
          "create policy crm_notes_author_insert on public.crm_notes for insert to authenticated with check (author_profile_id in (select authz.caller_profile_ids()))",
        ],
        failure: "Tenant A staff cannot insert a tenant B note",
      },
    ])("fails the CRM note RLS proof when $rule", ({ change, failure }) => {
      const result = runSql(RLS_PROOF, ["begin", ...change]);

      expect(result.status, result.stderr).toBe(3);
      expect(result.stderr).toContain(`ERROR:  Failed: ${failure}\n`);
      expect(result.stdout).not.toContain(RLS_PROOF_COMPLETE);
    });
  },
);
