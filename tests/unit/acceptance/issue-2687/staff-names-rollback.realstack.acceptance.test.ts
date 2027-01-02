import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  runRemainingStaffReaders,
  runRetainedAuthorNames,
  runWithheldLogins,
} from "./retained-author-names-harness";
import { q, seedStaffNames, staffNamesSql } from "./staff-names-harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { workerNames } from "../issue-2678/worker-name-sweep.fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 WP14 (FR-124): the staff names migration goes back",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      await db.query("begin");
      await runRemainingStaffReaders(db, true);
      await runRetainedAuthorNames(db, true);
      await runWithheldLogins(db, true);
    });

    afterEach(async () => {
      await db.query("rollback");
    });

    afterAll(async () => {
      await db.end();
    });

    it("and forward again to the same functions and grants; in between the readers show the login name as before", async () => {
      const before = await catalogOf(db);
      await db.query(staffNamesSql(true));
      await expect(catalogOf(db)).resolves.not.toEqual(before);

      await db.query("savepoint old_names");
      const f = await seedStaffNames(db);

      const old = await f.ask(
        f.staff("A", "admin"),
        `select * from public.tenant_member_directory(${q(f.ids.A.tenant)})`,
      );

      expect(JSON.stringify(old.rows)).toContain(
        workerNames("A", "restricted").loginDisplay,
      );
      await db.query("rollback to savepoint old_names");

      await db.query(staffNamesSql(false));
      await expect(catalogOf(db)).resolves.toEqual(before);
    });

    it.each([false, true])(
      "and stops, changing nothing, when it has already run (rollback: %s)",
      async (rollback) => {
        if (rollback) {
          await db.query(staffNamesSql(true));
        }

        const before = await catalogOf(db);
        await db.query("savepoint again");
        await expect(db.query(staffNamesSql(rollback))).rejects.toThrow(
          /Unexpected definition|already exists|does not exist/,
        );
        await db.query("rollback to savepoint again");
        await expect(catalogOf(db)).resolves.toEqual(before);
      },
    );

    it.each([false, true])(
      "refuses a reader whose body changed anywhere else (rollback: %s)",
      async (rollback) => {
        if (!rollback) {
          await db.query(staffNamesSql(true));
        }

        await db.query(
          `do $$ begin execute replace(
           pg_get_functiondef('tenant_guard.list_agents(uuid,boolean,timestamp with time zone,uuid)'::regprocedure),
           'BEGIN', 'BEGIN -- changed later'); end $$`,
        );
        await expect(db.query(staffNamesSql(rollback))).rejects.toThrow(
          "Unexpected definition of tenant_guard.list_agents(uuid,boolean,timestamp with time zone,uuid)",
        );
      },
    );
  },
);
