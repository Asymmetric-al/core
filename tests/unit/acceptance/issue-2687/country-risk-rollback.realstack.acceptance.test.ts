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
  COUNTRY_RISK_LOWERING_SUFFIX,
  COUNTRY_RISK_SUFFIX,
  countryRiskCalls,
  countryRiskIds,
  seedCountryRisk,
  seedDefaults,
  workerState,
} from "./country-risk-harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { migrationBody } from "../issue-2674/harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";

const DIRECTORY = "supabase/migrations";

const sqlOf = (suffix: string, rollback: boolean) => {
  const [name, ...others] = readdirSync(DIRECTORY).filter(
    (file) =>
      file.endsWith(suffix) && file.startsWith("rollback_") === rollback,
  );

  if (!name || others.length > 0) {
    throw new Error(`Expected one file ending in ${suffix}`);
  }

  return migrationBody(`${DIRECTORY}/${name}`);
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-2687 WP14: country risk goes back", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const id = countryRiskIds();
  const calls = countryRiskCalls(db, id);
  const { admin } = calls.people;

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

  it("both files, in order, and forward again to the same functions, tables and grants; without the second, staff lower as before", async () => {
    const before = await catalogOf(db);
    await db.query(sqlOf(COUNTRY_RISK_LOWERING_SUFFIX, true));

    await db.query("savepoint old_lift");
    await seedCountryRisk(db, id);
    await calls.must(admin, calls.restrict(id.pMA, "restricted"));
    await calls.must(admin, calls.lift(id.pMA, "standard"));
    await expect(workerState(db, id.pMA)).resolves.toMatchObject({
      level: "standard",
    });
    await db.query("rollback to savepoint old_lift");

    await db.query(sqlOf(COUNTRY_RISK_SUFFIX, true));
    await expect(catalogOf(db)).resolves.not.toEqual(before);

    await db.query(sqlOf(COUNTRY_RISK_SUFFIX, false));
    await db.query(sqlOf(COUNTRY_RISK_LOWERING_SUFFIX, false));
    await expect(catalogOf(db)).resolves.toEqual(before);
  });

  it("but the tables only after the rule that reads them", async () => {
    await expect(
      db.query(sqlOf(COUNTRY_RISK_SUFFIX, true)),
    ).rejects.toMatchObject({ code: "55000" });
  });

  it.each([
    ["a list is offered", () => seedDefaults(db, { QM: "restricted" })],
    [
      "a policy was adopted",
      () =>
        calls.must(
          admin,
          calls.setPolicy([{ country_code: "QM", level: "restricted" }]),
        ),
    ],
    [
      "a worker has a country",
      () => calls.must(admin, calls.setCountry(id.pMA, "QM")),
    ],
  ] as const)("and not once %s", async (_, change) => {
    await seedCountryRisk(db, id);
    await change();
    await db.query(sqlOf(COUNTRY_RISK_LOWERING_SUFFIX, true));
    await expect(
      db.query(sqlOf(COUNTRY_RISK_SUFFIX, true)),
    ).rejects.toMatchObject({
      code: "55000",
      message:
        "Country risk is on record: this migration cannot be rolled back",
    });
  });
});
