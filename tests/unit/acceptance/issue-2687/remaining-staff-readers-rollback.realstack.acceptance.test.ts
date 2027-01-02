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
import {
  adminOf,
  erasePerson,
  erasureWorld,
} from "./erased-staff-names-harness";
import {
  runRemainingStaffReaders,
  runRetainedAuthorNames,
} from "./retained-author-names-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-2687: the last staff readers go back", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  beforeEach(() => db.query("begin"));

  afterEach(() => db.query("rollback"));

  afterAll(() => db.end());

  it("and forward again to the same definitions, grants and comments", async () => {
    const before = await catalogOf(db);
    await runRemainingStaffReaders(db, true);
    const old = await catalogOf(db);
    expect(JSON.stringify(old)).not.toMatch(
      /shown_staff_name|unpublished_login/,
    );
    await runRemainingStaffReaders(db, false);
    await expect(catalogOf(db)).resolves.toEqual(before);
    await runRemainingStaffReaders(db, true);
    await expect(catalogOf(db)).resolves.toEqual(old);
  });

  it("before the readers of 20270357366957, which refuse to go first", async () => {
    await expect(runRetainedAuthorNames(db, true)).rejects.toThrow(
      "Unexpected definition of private.support_person_name(uuid,uuid)",
    );
  });

  it("but not once a login is withheld", async () => {
    const f = await erasureWorld(db);
    await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.restricted.party);
    await expect(runRemainingStaffReaders(db, true)).rejects.toThrow(
      "fix forward",
    );
  });

  it("refuses a second run without a change", async () => {
    const before = await catalogOf(db);
    await db.query("savepoint again");
    await expect(runRemainingStaffReaders(db, false)).rejects.toThrow(
      "already exists",
    );
    await db.query("rollback to savepoint again");
    await expect(catalogOf(db)).resolves.toEqual(before);

    await runRemainingStaffReaders(db, true);
    await expect(runRemainingStaffReaders(db, true)).rejects.toThrow(
      "Unexpected definition",
    );
  });

  it.each([false, true])(
    "refuses a function whose body changed anywhere else (rollback: %s)",
    async (rollback) => {
      if (!rollback) {
        await runRemainingStaffReaders(db, true);
      }

      await db.query(
        `do $$ begin execute replace(
           pg_get_functiondef('tenant_guard.sealed_care_intake(uuid,uuid,integer)'::regprocedure),
           'v_answer JSONB;', 'v_answer JSONB; -- changed later'); end $$`,
      );
      await expect(runRemainingStaffReaders(db, rollback)).rejects.toThrow(
        "Unexpected definition of tenant_guard.sealed_care_intake(uuid,uuid,integer)",
      );
    },
  );
});
