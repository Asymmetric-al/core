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

import { catalogOf } from "../issue-1133/support-assignment-harness";
import { migrationBody } from "../issue-2674/harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { readText } from "../issue-2681/postgres-result";
import type { readRow } from "../issue-2681/postgres-result";
import { ACCOUNTING_NAME_LOOKUPS } from "./accounting-names-harness";
import {
  runRemainingStaffReaders,
  runRetainedAuthorNames,
  runWithheldLogins,
} from "./retained-author-names-harness";

const DIRECTORY = "supabase/migrations";

const SUFFIX = "_al2687_accounting_names.sql";

const HELPER = "private.accounting_staff_name(uuid,uuid)";

const sqlOf = (rollback: boolean) => {
  const [name, ...others] = readdirSync(DIRECTORY).filter(
    (file) =>
      file.endsWith(SUFFIX) && file.startsWith("rollback_") === rollback,
  );

  if (!name || others.length > 0) {
    throw new Error(`Expected one file ending in ${SUFFIX}`);
  }

  return migrationBody(`${DIRECTORY}/${name}`);
};

const keyOf = ({ kind, name }: ReturnType<typeof readRow>) =>
  `${readText(kind)} ${readText(name)}`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-2687 FR-124: accounting names go back", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  beforeEach(async () => {
    await db.query("begin");
    await runRemainingStaffReaders(db, true);
    await runRetainedAuthorNames(db, true);
    await runWithheldLogins(db, true);
  });

  afterEach(() => db.query("rollback"));

  afterAll(() => db.end());

  const run = async (rollback: boolean) => {
    await db.query(sqlOf(rollback));
    await db.query("reset search_path");
  };

  it("and forward again to the same definitions, owners, grants and comments", async () => {
    const before = await catalogOf(db);
    await run(true);
    const old = await catalogOf(db);

    const kept = new Map(old.map((one) => [keyOf(one), one]));

    const changed = before
      .filter((one) => kept.get(keyOf(one))?.text !== one.text)
      .map(({ name }) => readText(name));

    expect(changed.toSorted()).toEqual(
      [HELPER, ...Object.keys(ACCOUNTING_NAME_LOOKUPS)].toSorted(),
    );

    for (const name of Object.keys(ACCOUNTING_NAME_LOOKUPS)) {
      const was = String(kept.get(`function ${name}`)?.text);
      const is = before.find((one) => one.name === name)?.text;
      expect(was).not.toContain("accounting_staff_name");
      expect(
        String(is).replaceAll(
          /private\.accounting_staff_name\((?:(?:v_ctx\.|p_)tenant_id|\(SELECT tenant_guard\.current_tenant_id\(\)\)), /gu,
          "private.profile_display_name(",
        ),
      ).toBe(was);
    }

    await run(false);
    await expect(catalogOf(db)).resolves.toEqual(before);
  });

  it("refuses a second run, and a reader that is not as expected, without a change", async () => {
    await db.query("savepoint again");
    await expect(db.query(sqlOf(false))).rejects.toThrow("already exists");
    await db.query("rollback to savepoint again");

    await run(true);
    await db.query(
      `do $$ begin execute replace(
         pg_get_functiondef('tenant_guard.read_accounting_chart(uuid,uuid)'::regprocedure),
         'private.profile_display_name(d.recorded_by)', 'd.recorded_by::text'); end $$`,
    );
    await expect(db.query(sqlOf(false))).rejects.toThrow(
      "Unexpected definition of tenant_guard.read_accounting_chart(uuid,uuid)",
    );
  });

  it.each([false, true])(
    "refuses a reader whose body changed anywhere else (rollback: %s)",
    async (rollback) => {
      if (!rollback) {
        await run(true);
      }

      await db.query(
        `do $$ begin execute replace(
           pg_get_functiondef('tenant_guard.read_accounting_book_changes(uuid,uuid)'::regprocedure),
           'BEGIN', 'BEGIN -- changed later'); end $$`,
      );
      await expect(db.query(sqlOf(rollback))).rejects.toThrow(
        "Unexpected definition of tenant_guard.read_accounting_book_changes(uuid,uuid)",
      );
    },
  );
});
