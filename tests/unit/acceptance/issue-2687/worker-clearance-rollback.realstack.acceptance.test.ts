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
  IDENTITY,
  MIGRATION_SUFFIX,
  clearanceCalls,
  clearanceIds,
  migrationSql,
  seedClearance,
} from "./harness";
import { PHOTO_MIGRATION_SUFFIX } from "./photo-harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { readColumn } from "../../../fixtures/pg-results";

const down = () => [
  migrationSql(PHOTO_MIGRATION_SUFFIX, true),
  migrationSql(MIGRATION_SUFFIX, true),
];

const up = () => [
  migrationSql(MIGRATION_SUFFIX, false),
  migrationSql(PHOTO_MIGRATION_SUFFIX, false),
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-2687 WP14: the migration goes back", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const id = clearanceIds();
  const calls = clearanceCalls(db, id);
  const { admin, finance } = calls.people;

  const run = async (files: string[]) => {
    for (const sql of files) {
      await db.query(sql);
    }
  };

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    await db.query("begin");
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    await db.end();
  });

  it("and forward again to the same functions, tables and grants; in between the old reveal answers who restricts publication and nobody else", async () => {
    const before = await catalogOf(db);
    await run(down());
    await expect(catalogOf(db)).resolves.not.toEqual(before);

    await db.query("savepoint old_reveal");
    await seedClearance(db, id);
    const opened = await calls.reveal(admin, id.pK);
    expect(readColumn(opened.rows[0], "r")).toMatchObject(IDENTITY);
    await expect(calls.reveal(finance, id.pK)).resolves.toMatchObject({
      code: "42501",
    });
    await db.query("rollback to savepoint old_reveal");

    await run(up());
    await expect(catalogOf(db)).resolves.toEqual(before);
  });

  it.each([
    ["a role was switched", () => calls.setRole("tenant_admin", false)],
    ["somebody asked for access", () => calls.request(id.pK)],
    [
      "an identity was opened",
      () => `reveal_worker_identity('${id.TA}', '${id.pK}', 'Visa paperwork')`,
    ],
  ] as const)("but not once %s", async (what, call) => {
    await seedClearance(db, id);
    await calls.must(
      what === "somebody asked for access" ? finance : admin,
      call(),
    );
    await expect(run(down())).rejects.toMatchObject({
      code: "55000",
    });
  });
});
