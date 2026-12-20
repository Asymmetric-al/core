import { Client } from "pg";
import { expect, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

test.skipIf(!ADMIN_URL)(
  "only authenticated callers and the owner can execute the donor history read",
  async () => {
    const db = new Client({ connectionString: ADMIN_URL });
    await db.connect();

    try {
      const { rows } = await db.query(
        `select r, has_function_privilege(r, 'public.caller_has_donor_history()', 'EXECUTE') as allowed
         from unnest(array['anon','authenticated','postgres','service_role','tenant_guard']) r order by r`,
      );

      expect(rows).toEqual([
        { r: "anon", allowed: false },
        { r: "authenticated", allowed: true },
        { r: "postgres", allowed: true },
        { r: "service_role", allowed: false },
        { r: "tenant_guard", allowed: false },
      ]);
    } finally {
      await db.end();
    }
  },
);
