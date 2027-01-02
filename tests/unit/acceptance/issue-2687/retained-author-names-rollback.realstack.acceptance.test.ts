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
  adminOf,
  alsoStaffInB,
  erasePerson,
  erasureWorld,
} from "./erased-staff-names-harness";
import {
  leavesRecords,
  namesShown,
  runRemainingStaffReaders,
  runRetainedAuthorNames,
  runWithheldLogins,
} from "./retained-author-names-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687: the names of erased authors go back",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    beforeEach(async () => {
      await db.query("begin");
      await runRemainingStaffReaders(db, true);
    });

    afterEach(() => db.query("rollback"));

    afterAll(() => db.end());

    it("and forward again to the same definitions, grants and comments, before the withheld logins do", async () => {
      const before = await catalogOf(db);
      await runRetainedAuthorNames(db, true);
      const old = await catalogOf(db);
      expect(JSON.stringify(old)).not.toMatch(
        /private\.(withheld_login|person_parties)\(/,
      );
      await runWithheldLogins(db, true);
      expect(JSON.stringify(await catalogOf(db))).not.toContain(
        "withheld_login",
      );
      await runWithheldLogins(db, false);
      await expect(catalogOf(db)).resolves.toEqual(old);
      await runRetainedAuthorNames(db, false);
      await expect(catalogOf(db)).resolves.toEqual(before);
    });

    it("but not once a login is withheld", async () => {
      const f = await erasureWorld(db);
      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.restricted.party);
      await expect(runRetainedAuthorNames(db, true)).rejects.toThrow(
        "fix forward",
      );
    });

    it("and without it the erasure brings the login name back", async () => {
      await runRetainedAuthorNames(db, true);
      const f = await erasureWorld(db);
      const user = await alsoStaffInB(db, f, "restricted");
      await leavesRecords(db, f, "A", user);
      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.restricted.party);
      const { loginDisplay } = workerNames("A", "restricted");
      await expect(namesShown(db, f, "A", user)).resolves.toMatchObject({
        note: loginDisplay,
        importList: loginDisplay,
        comment: loginDisplay,
        support: loginDisplay,
        accounting: "Name withheld",
      });
      await runRetainedAuthorNames(db, false);
      await expect(namesShown(db, f, "A", user)).resolves.toMatchObject({
        note: "Name withheld",
        importList: null,
        comment: null,
        support: "Name withheld",
        accounting: "Name withheld",
      });
    });

    it("refuses a second run, and a reader that is not as expected, without a change", async () => {
      const before = await catalogOf(db);
      await db.query("savepoint again");
      await expect(runRetainedAuthorNames(db, false)).rejects.toThrow(
        "already exists",
      );
      await db.query("rollback to savepoint again");
      await expect(catalogOf(db)).resolves.toEqual(before);

      await runRetainedAuthorNames(db, true);
      await db.query("savepoint twice");
      await expect(runRetainedAuthorNames(db, true)).rejects.toThrow(
        "Unexpected definition",
      );
      await db.query("rollback to savepoint twice");

      await db.query(
        `do $$ begin execute replace(
           pg_get_functiondef('tenant_guard.import_person_name(uuid,uuid)'::regprocedure),
           'SELECT FROM public.account_links AS l', 'SELECT FROM public.account_links as l'); end $$`,
      );
      await expect(runRetainedAuthorNames(db, false)).rejects.toThrow(
        "Unexpected definition of tenant_guard.import_person_name(uuid,uuid)",
      );
    });

    it.each([false, true])(
      "refuses a function whose body changed anywhere else (rollback: %s)",
      async (rollback) => {
        if (!rollback) {
          await runRetainedAuthorNames(db, true);
        }

        await db.query(
          `do $$ begin execute replace(
             pg_get_functiondef('tenant_guard.read_reimbursements(uuid,text,uuid,uuid)'::regprocedure),
             'BEGIN', 'BEGIN -- changed later'); end $$`,
        );
        await expect(runRetainedAuthorNames(db, rollback)).rejects.toThrow(
          "Unexpected definition of tenant_guard.read_reimbursements(uuid,text,uuid,uuid)",
        );
      },
    );
  },
);
