import { Client } from "pg";
import { describe, expect, it } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./cms-harness";
import { BasePayload } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { availableStarterFamilies } from "../../../../apps/admin/src/cms/starters";

describe("AL-1353 starter contracts", () => {
  it.skipIf(!IN_MIGRATE_JOB)("migrate supplies its database", () => {
    expect(ADMIN_URL).not.toBe("");
  });

  describe.skipIf(!ADMIN_URL)("the deployed subject readers", () => {
    it.each([
      {
        subject: "missionary",
        other: "project",
        columns:
          "id uuid, public_name text, security_level integer, security_level_source text",
      },
      {
        subject: "fund",
        other: "missionary",
        columns:
          "id uuid, public_name text, public_description text, is_active text, missionary_id uuid, worker_security_level text, worker_security_level_source text",
      },
    ])(
      "loses only the affected start when the $subject reader disappears or changes type",
      async ({ subject, other, columns }) => {
        const db = new Client({ connectionString: ADMIN_URL });
        const payload = Object.assign(new BasePayload(), { db: { pool: db } });
        const reader = `public.web_studio_${subject}_subject`;
        const available = () => availableStarterFamilies(payload);
        const all = ["standard", "article", "missionary", "project"];
        const remaining = ["standard", "article", other];
        await db.connect();

        try {
          await db.query("begin");
          await expect(available()).resolves.toEqual(all);
          await db.query(
            `alter function ${reader}(uuid, uuid) rename to original_${subject}_reader`,
          );
          await expect(available()).resolves.toEqual(remaining);

          await db.query(
            `create function ${reader}(p_tenant_id uuid, p_${subject}_id uuid)
             returns table (${columns}) language plpgsql as $$ begin return; end $$`,
          );

          await db.query(
            `grant execute on function ${reader}(uuid, uuid) to authenticated`,
          );
          await expect(available()).resolves.toEqual(remaining);
          await db.query("rollback");
          await expect(available()).resolves.toEqual(all);
        } finally {
          await db.end();
        }
      },
    );
  });
});
