import pg from "pg";
import { expect, it } from "vitest";

const database = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL;

it.skipIf(!database)(
  "only authenticated callers and the owner can execute the donor history read",
  async () => {
    const db = new pg.Client({ connectionString: database });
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
