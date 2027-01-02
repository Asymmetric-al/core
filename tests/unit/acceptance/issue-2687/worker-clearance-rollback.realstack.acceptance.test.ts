import { readdirSync } from "node:fs";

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
  seedClearance,
} from "./harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { migrationBody } from "../issue-2674/harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { readColumn } from "../../../fixtures/pg-results";

const DIRECTORY = "supabase/migrations";

const files = readdirSync(DIRECTORY).filter((name) =>
  name.endsWith(MIGRATION_SUFFIX),
);

const LATER = [
  "20270357366944_al2687_sealed_care_read_audit.sql",
  "20270357366945_al2687_care_readers.sql",
];

const sqlOf = (rollback: boolean) => {
  const [name, ...others] = files.filter(
    (file) => file.startsWith("rollback_") === rollback,
  );

  if (!name || others.length > 0) {
    throw new Error(`Expected one file ending in ${MIGRATION_SUFFIX}`);
  }

  return migrationBody(`${DIRECTORY}/${name}`);
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-2687 WP14: the migration goes back", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  const undoLater = async () => {
    for (const file of LATER.toReversed()) {
      await db.query(migrationBody(`${DIRECTORY}/rollback_${file}`));
    }
  };

  const id = clearanceIds();
  const calls = clearanceCalls(db, id);
  const { admin, finance } = calls.people;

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
    await undoLater();
    await db.query(sqlOf(true));
    await expect(catalogOf(db)).resolves.not.toEqual(before);

    await db.query("savepoint old_reveal");
    await seedClearance(db, id);
    const opened = await calls.reveal(admin, id.pK);
    expect(readColumn(opened.rows[0], "r")).toMatchObject(IDENTITY);
    await expect(calls.reveal(finance, id.pK)).resolves.toMatchObject({
      code: "42501",
    });
    await db.query("rollback to savepoint old_reveal");

    await db.query(sqlOf(false));

    for (const file of LATER) {
      await db.query(migrationBody(`${DIRECTORY}/${file}`));
    }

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
    await undoLater();
    await expect(db.query(sqlOf(true))).rejects.toMatchObject({
      code: "55000",
    });
  });
});
