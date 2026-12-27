import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  removeRetentionOrgs,
  retentionOrg,
} from "./eve-retention-lane-harness";
import { leftovers } from "./money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  laneOrg,
  removeLaneOrgs,
} from "./notification-lane-harness";
import { mailSide, removeMailSides } from "./wp8b-3-p3-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const FIXTURES = [
  {
    fixture: "a mail fixture",
    build: async (db: Client) => {
      const side = await mailSide(db, "Cleanup");

      return {
        tenant: side.tenant,
        users: [],
        remove: () => removeMailSides(db, [side]),
      };
    },
  },
  {
    fixture: "a notification fixture with a platform operator",
    build: async (db: Client) => {
      const org = await laneOrg(db, "cleanup");
      await db.query(
        "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'acceptance', 'Fixture cleanup')",
        [org.profile],
      );

      return {
        tenant: org.tenant,
        users: [org.profile],
        remove: () => removeLaneOrgs(db, [org]),
      };
    },
  },
  {
    fixture: "a retention fixture",
    build: async (db: Client) => {
      const org = await retentionOrg(db, "cleanup");

      return {
        tenant: org.tenant,
        users: [org.profile],
        remove: () => removeRetentionOrgs(db, [org]),
      };
    },
  },
];

describe.skipIf(!ADMIN_URL)(
  "AL-3450: a fixture's cleanup runs with foreign keys off, so it must find every tenant table itself",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
      await db.query(
        "CREATE TABLE private.fixture_cleanup_probe (tenant_id uuid NOT NULL REFERENCES public.tenants (id))",
      );
    });

    afterAll(async () => {
      try {
        await db.query("DROP TABLE IF EXISTS private.fixture_cleanup_probe");
      } finally {
        await db.end();
      }
    });

    it.each(FIXTURES)(
      "removing $fixture also clears a table added after the cleanup was written",
      async ({ build }) => {
        const { tenant, users, remove } = await build(db);
        await db.query(
          "INSERT INTO private.fixture_cleanup_probe (tenant_id) VALUES ($1)",
          [tenant],
        );

        await remove();

        await expect(
          leftovers(db, { tenants: [tenant], users }),
        ).resolves.toEqual({});
        expect((await foreignKeyOrphans(db)).orphans).toEqual([]);
      },
    );
  },
);
