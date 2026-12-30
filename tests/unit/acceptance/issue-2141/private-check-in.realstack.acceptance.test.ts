import assert from "node:assert/strict";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { guideOrg } from "../issue-2147/starting-guide-harness";
import { migrationBody } from "../issue-2674/harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { registerConcurrencyTests } from "./private-check-in-concurrency";
import {
  DAYS,
  OPERATIONS,
  TABLE,
  age,
  first,
  save,
  setPeriod,
} from "./private-check-in-harness";
import type { WithWriters } from "./private-check-in-harness";
import { registerPrivacyTests } from "./private-check-in-privacy";
import { registerRetentionTests } from "./private-check-in-retention";
import { registerWritingTests } from "./private-check-in-writing";

const ROLLBACK =
  "supabase/migrations/rollback_20270357366691_al2141_private_check_in.sql";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2141: a missionary writes a private check-in and finds it again",
  { concurrent: false },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const committed = {
      tenants: Array.of<string>(),
      users: Array.of<string>(),
    };

    beforeAll(() => db.connect());

    const withWriters: WithWriters = async (run) => {
      const one = new Client({ connectionString: ADMIN_URL });
      const two = new Client({ connectionString: ADMIN_URL });
      const org = await guideOrg(db);
      committed.tenants.push(org.tenant);
      committed.users.push(
        org.curator.user,
        org.colleague.user,
        org.missionary.user,
      );
      await setPeriod(db, DAYS);

      try {
        await one.connect();
        await two.connect();
        await run(one, two, org.missionary);
      } finally {
        await Promise.all([one.end(), two.end()]);
        await setPeriod(db, null);
        await db.query(`delete from ${OPERATIONS} where tenant_id = $1`, [
          org.tenant,
        ]);
        await db.query(`delete from ${TABLE} where tenant_id = $1`, [
          org.tenant,
        ]);
      }
    };

    afterAll(async () => {
      try {
        await setPeriod(db, null);
        await db.query(`delete from ${TABLE} where tenant_id = any($1)`, [
          committed.tenants,
        ]);
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
      } finally {
        await db.end();
      }
    });

    registerWritingTests(db, withWriters);
    registerPrivacyTests(db);
    registerRetentionTests(db, withWriters);
    registerConcurrencyTests(db, withWriters);

    it("refuses rollback with actual writing, even if expired, and allows empty markers alone", async () => {
      const down = migrationBody(ROLLBACK);
      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        await first(db, missionary, "Still private");
        await role(db, null);
        await db.query("savepoint before_down");
        await expect(db.query(down)).rejects.toMatchObject({ code: "55000" });
        await db.query("rollback to savepoint before_down");
        await age(db, missionary, "91 days");
        await expect(db.query(down)).rejects.toMatchObject({ code: "55000" });
      });

      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const saved = await first(db, missionary, "Gone");
        await save(db, missionary, "", saved.revision);
        await role(db, null);
        await db.query(down);

        const result = await db.query(
          `select to_regclass('private.check_in_drafts') as drafts,
                  to_regclass('private.check_in_draft_operations') as operations,
                  to_regclass('private.check_in_draft_period') as period,
                  to_regprocedure('private.share_lock_check_in_draft_period()') as helper,
                  to_regprocedure('public.save_check_in_draft(uuid,text,uuid,uuid)') as wrapper,
                  to_regprocedure('tenant_guard.save_check_in_draft(uuid,text,uuid,uuid)') as command`,
        );

        expect(result.rows).toEqual([
          {
            drafts: null,
            operations: null,
            period: null,
            helper: null,
            wrapper: null,
            command: null,
          },
        ]);
      });
    });
  },
);
