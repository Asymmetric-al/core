import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readColumn, readInteger } from "../../../fixtures/pg-results";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import { leftovers } from "./money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  endClean,
  existingDonor,
  inTx,
  removeTwoTenants,
  seedTwoTenants,
  uniqueEmail,
} from "./wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const DONOR_PROVENANCE = `SELECT pg_catalog.count(*)::int AS n FROM private.donor_email_provenance
  WHERE tenant_id = ANY($1::uuid[])`;

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-29: fixture cleanup runs with foreign keys off, so it must leave no row without its parent",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    it("removes a committed donor's email provenance with the donor and leaves every validated foreign key whole", async () => {
      await db.query("BEGIN");
      const fx = await seedTwoTenants(db);

      for (const side of [fx.A, fx.B]) {
        await existingDonor(db, side, {
          name: "Provenance Donor",
          email: uniqueEmail("provenance"),
        });
      }

      await db.query("COMMIT");

      const tenants = [fx.A.tenant, fx.B.tenant];
      const before = await db.query(DONOR_PROVENANCE, [tenants]);
      expect(readInteger(readColumn(before.rows[0], "n"))).toBe(2);

      await removeTwoTenants(db, fx);

      const after = await db.query(DONOR_PROVENANCE, [tenants]);
      expect(readInteger(readColumn(after.rows[0], "n"))).toBe(0);
      await expect(leftovers(db, { tenants, users: [] })).resolves.toEqual({});

      const { checked, orphans } = await foreignKeyOrphans(db);
      expect(orphans).toEqual([]);
      expect(checked).toBeGreaterThan(700);
    });

    it("names the foreign key when a cleanup deletes a donor and forgets its provenance", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const donor = await existingDonor(db, A, {
          name: "Forgotten Provenance",
          email: uniqueEmail("forgotten"),
        });

        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          "DELETE FROM public.donors WHERE tenant_id = $1 AND id = $2",
          [A.tenant, donor],
        );
        await db.query(
          "UPDATE public.legal_entities SET tenant_id = $2 WHERE id = $1",
          [A.otherEntity, randomUUID()],
        );

        const { orphans } = await foreignKeyOrphans(db);
        const keys = orphans.map(({ key }) => key);
        expect(keys.join("\n")).toMatch(/private\.donor_email_provenance\./);
        expect(keys.join("\n")).toMatch(/legal_entities\.\S*tenant_id\S*fkey/);
      }));
  },
);
