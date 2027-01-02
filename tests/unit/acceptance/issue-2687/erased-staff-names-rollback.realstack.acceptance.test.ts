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

import { catalogOf } from "../issue-1133/support-assignment-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { workerNames } from "../issue-2678/worker-name-sweep.fixture";
import {
  accountingName,
  adminOf,
  alsoStaffInB,
  erasePerson,
  erasureWorld,
  runErasedStaffNames,
} from "./erased-staff-names-harness";
import {
  runRemainingStaffReaders,
  runRetainedAuthorNames,
} from "./retained-author-names-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 and AL-2683: the withheld logins of erased workers go back",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    beforeEach(async () => {
      await db.query("begin");
      await runRemainingStaffReaders(db, true);
      await runRetainedAuthorNames(db, true);
    });

    afterEach(() => db.query("rollback"));

    afterAll(() => db.end());

    it("and forward again to the same definitions, table, policy, grants and comments", async () => {
      const before = await catalogOf(db);
      await runErasedStaffNames(db, true);
      const old = JSON.stringify(await catalogOf(db));
      expect(old).not.toContain("withheld_logins");
      expect(old).not.toContain("withhold_logins");
      await runErasedStaffNames(db, false);
      await expect(catalogOf(db)).resolves.toEqual(before);
    });

    it("but not once a login is withheld", async () => {
      const f = await erasureWorld(db);
      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.restricted.party);
      await expect(runErasedStaffNames(db, true)).rejects.toThrow(
        "fix forward",
      );
    });

    it("and without it the erasure brings the login name back, which stops the way forward", async () => {
      await runErasedStaffNames(db, true);
      const f = await erasureWorld(db);
      const user = await alsoStaffInB(db, f, "restricted");
      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.restricted.party);
      await expect(accountingName(db, f.ids.A.tenant, user)).resolves.toBe(
        workerNames("A", "restricted").loginDisplay,
      );
      await expect(runErasedStaffNames(db, false)).rejects.toThrow(
        "before their logins were withheld",
      );
    });

    it("refuses a second run, and an erase command that is not as expected", async () => {
      await db.query("savepoint again");
      await expect(runErasedStaffNames(db, false)).rejects.toThrow(
        "already exists",
      );
      await db.query("rollback to savepoint again");

      await runErasedStaffNames(db, true);
      await db.query("savepoint twice");
      await expect(runErasedStaffNames(db, true)).rejects.toThrow(
        "does not exist",
      );
      await db.query("rollback to savepoint twice");

      await db.query(
        `do $$ begin execute replace(
           pg_get_functiondef('private.erase_person(uuid,uuid,uuid,uuid,uuid,text)'::regprocedure),
           'DELETE FROM public.account_links AS a', 'DELETE FROM public.account_links as a'); end $$`,
      );
      await expect(runErasedStaffNames(db, false)).rejects.toThrow(
        "Unexpected definition of private.erase_person(uuid,uuid,uuid,uuid,uuid,text)",
      );
    });

    it.each([false, true])(
      "refuses a function whose body changed anywhere else (rollback: %s)",
      async (rollback) => {
        if (!rollback) {
          await runErasedStaffNames(db, true);
        }

        await db.query(
          `do $$ begin execute replace(
             pg_get_functiondef('private.erase_person(uuid,uuid,uuid,uuid,uuid,text)'::regprocedure),
             'BEGIN', 'BEGIN -- changed later'); end $$`,
        );
        await expect(runErasedStaffNames(db, rollback)).rejects.toThrow(
          "Unexpected definition of private.erase_person(uuid,uuid,uuid,uuid,uuid,text)",
        );
      },
    );
  },
);
