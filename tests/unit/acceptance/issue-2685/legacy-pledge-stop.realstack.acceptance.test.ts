import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readColumn, readInteger } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  endClean,
  existingDonor,
  inTx,
  role,
  seedTwoTenants,
  uniqueEmail,
} from "../issue-2681/wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const RUNTIME_ROLES = [
  "anon",
  "authenticated",
  "tenant_guard",
  "service_role",
] as const;

const PLEDGE = `INSERT INTO public.donor_pledges (tenant_id, donor_id, fund_id, amount, frequency)
  VALUES ($1, $2, $3, 2500, 'monthly')`;

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-63: a new legacy pledge is refused twice over, by privilege and by trigger",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    async function pledge() {
      const { A } = await seedTwoTenants(db);

      const donor = await existingDonor(db, A, {
        name: "Legacy Pledger",
        email: uniqueEmail("pledge"),
      });

      const insertAs = async (name: string | null) => {
        await role(db, name);
        const answer = await attempt(db, PLEDGE, [A.tenant, donor, A.fund]);
        await role(db, null);

        return answer;
      };

      const stored = async () => {
        const { rows } = await db.query(
          "SELECT count(*)::int AS n FROM public.donor_pledges WHERE tenant_id = $1",
          [A.tenant],
        );

        return readInteger(readColumn(rows[0], "n"));
      };

      return { insertAs, stored };
    }

    it.each(RUNTIME_ROLES)(
      "%s holds no INSERT privilege on the table or any column, and is refused for that alone once the trigger is gone",
      (name) =>
        inTx(db, async () => {
          const { rows } = await db.query(
            `SELECT pg_catalog.has_table_privilege($1, 'public.donor_pledges', 'INSERT') AS whole,
                    pg_catalog.has_any_column_privilege($1, 'public.donor_pledges', 'INSERT') AS part`,
            [name],
          );

          expect(rows).toEqual([{ whole: false, part: false }]);

          const { insertAs, stored } = await pledge();
          await db.query(
            "DROP TRIGGER IF EXISTS donor_pledges_stop_new_rows ON public.donor_pledges",
          );
          await expect(insertAs(name)).resolves.toMatchObject({
            ok: false,
            code: "42501",
            message: "permission denied for table donor_pledges",
          });
          await expect(stored()).resolves.toBe(0);
        }),
    );

    it.each(RUNTIME_ROLES)(
      "%s is refused by the trigger even when it is granted INSERT",
      (name) =>
        inTx(db, async () => {
          const { insertAs, stored } = await pledge();
          await db.query(`GRANT INSERT ON public.donor_pledges TO ${name}`);
          await db.query(
            `GRANT EXECUTE ON FUNCTION public.normalize_currency_code(text) TO ${name}`,
          );
          await expect(insertAs(name)).resolves.toMatchObject({
            ok: false,
            code: "55000",
            message: "legacy_pledge_creation_stopped",
          });
          await expect(stored()).resolves.toBe(0);
        }),
    );

    it("takes the same row from the migrating role, so the refusals above are about who writes it and not about the row", () =>
      inTx(db, async () => {
        const { insertAs, stored } = await pledge();
        await expect(insertAs(null)).resolves.toMatchObject({ ok: true });
        await expect(stored()).resolves.toBe(1);
      }));
  },
);
