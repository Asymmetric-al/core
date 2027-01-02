import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_URL } from "../issue-2681/wp8a-rest2a-harness";
import {
  accountingLocks,
  accountingObjects,
  booksTablesWithoutAnAccountingName,
  definitionsIn,
  dependingOnAccounting,
  plantTrigger,
  reachingAccounting,
  unusedName,
} from "./accounting-catalog";
import { WHAT_TO_DO } from "./accounting-names";

const enabled = Boolean(process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL);

const OUTSIDE_BOOKS =
  /accounting_(?:attempt|connection|destination_connections|grant_credentials|login|provider_grants)|outside_books|quickbooks|xero/u;

const OWN_BOOKS =
  /accounting_(?:account|board|books|chart|designations|entr|native|period|report)|(?:^|_)native_|board_designation/u;

const CLOSED_CYCLE_KEEPS =
  "A closed Support Cycle keeps which record of the payment provider showed the money of an item, so that record has to stay.";

const MAY_DEPEND = {
  "constraint field_account_close_items_component_fk on table private.field_account_close_items uses table private.settlement_components":
    CLOSED_CYCLE_KEEPS,
};

const MAY_NAME = {
  "constraint field_account_close_items_component_fk on private.field_account_close_items names settlement_components":
    CLOSED_CYCLE_KEEPS,
  "function private.field_account_settlement(uuid,uuid[],timestamp with time zone) names settlement_accounts, settlement_component_class, settlement_components":
    "Finance sees beside a Support Cycle what the payment provider showed of each item. Core keeps that for every entity with a payment account, whoever keeps its books. No gift and no balance asks for it, and a cycle closes without it.",
  "function private.fund_pays_processing_fees(uuid,uuid) names accounting_books, accounting_books_state, accounting_policy, accounting_policy_in_force":
    "The Fund that pays the payment processor can't be closed or get a donor purpose while an entity keeps its books in Asym. Only the two commands of the settings for Funds ask it. No gift does.",
};

const PLANTS = [
  [
    "a column with the type of an accounting table",
    (name: string) =>
      `CREATE TABLE private.${name} (kept public.accounting_roots)`,
    (name: string) =>
      `column kept of table private.${name} uses type accounting_roots`,
  ],
  [
    "a column with an accounting type",
    (name: string) => `
      CREATE TYPE private.accounting_planted_state AS ENUM ('open');
      CREATE TABLE private.${name} (kept private.accounting_planted_state[])`,
    (name: string) =>
      `column kept of table private.${name} uses type private.accounting_planted_state[]`,
  ],
  [
    "a check on a domain",
    (name: string) => `
      CREATE FUNCTION private.accounting_planted(integer) RETURNS boolean LANGUAGE sql AS 'SELECT true';
      CREATE DOMAIN private.${name} AS integer CONSTRAINT ${name} CHECK (private.accounting_planted(VALUE))`,
    (name: string) =>
      `constraint ${name} uses function private.accounting_planted(integer)`,
  ],
  [
    "a rule on a table",
    (name: string) =>
      `CREATE RULE ${name} AS ON INSERT TO public.posted_gifts DO ALSO SELECT 1 FROM public.accounting_roots`,
    (name: string) =>
      `rule ${name} on table posted_gifts uses table accounting_roots`,
  ],
  [
    "an event trigger",
    (name: string) => `
      CREATE FUNCTION private.accounting_planted() RETURNS event_trigger LANGUAGE plpgsql AS 'BEGIN END';
      CREATE EVENT TRIGGER ${name} ON ddl_command_start EXECUTE FUNCTION private.accounting_planted()`,
    (name: string) =>
      `event trigger ${name} uses function private.accounting_planted()`,
  ],
  [
    "an aggregate",
    (name: string) => `
      CREATE FUNCTION private.accounting_planted(integer, integer) RETURNS integer LANGUAGE sql AS 'SELECT 1';
      CREATE AGGREGATE private.${name}(integer) (SFUNC = private.accounting_planted, STYPE = integer)`,
    (name: string) =>
      `function private.${name}(integer) uses function private.accounting_planted(integer,integer)`,
  ],
  [
    "a table that inherits",
    (name: string) =>
      `CREATE TABLE private.${name} () INHERITS (public.accounting_roots)`,
    (name: string) => `table private.${name} uses table accounting_roots`,
  ],
  [
    "a default that takes the next number",
    (name: string) => `
      CREATE SEQUENCE private.accounting_planted_numbers;
      CREATE TABLE private.${name} (number bigint DEFAULT nextval('private.accounting_planted_numbers'))`,
    (name: string) =>
      `default value for column number of table private.${name} uses sequence private.accounting_planted_numbers`,
  ],
] as const;

const OUTSIDE_BOOKS_MAY_NAME = {
  "function private.outside_books_refusal(uuid,uuid,bigint)":
    "Books at QuickBooks or Xero can't start beside books that this entity keeps or prepares in Asym, so it reads that state and nothing in the books.",
  "function private.outside_books_current(uuid,uuid)":
    "Another company takes over from the books that are in force, so it reads which ones those are and since when, and nothing in the books.",
};

describe.runIf(enabled)(
  "AL-3702: nothing outside accounting names accounting in the database (a name put together at run time is not seen here; the journeys without accounting find it)",
  () => {
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("finds the accounting tables, functions and types by a rule for their names, every table that hangs from the accounting root among them", async () => {
      const found = (await accountingObjects(db)).map(({ label }) => label);

      expect(found).toContain("public.accounting_roots");
      expect(found).toContain("private.tenant_bank_accounts");
      expect(found).toContain("private.accounting_entries");
      expect(found.length).toBeGreaterThan(150);
      await expect(
        booksTablesWithoutAnAccountingName(db),
        WHAT_TO_DO,
      ).resolves.toStrictEqual([]);
    });

    it("finds no function, trigger, view, policy, constraint, default or index outside accounting that names one of them, besides what is listed with its reason", async () => {
      await expect(reachingAccounting(db), WHAT_TO_DO).resolves.toStrictEqual(
        Object.keys(MAY_NAME).toSorted(),
      );
    });

    it("finds a planted trigger on a posted gift that reads the accounting root", async () => {
      await db.query("BEGIN");

      try {
        const name = await plantTrigger(db, "public.posted_gifts");

        const found = await reachingAccounting(db);

        expect(found.toSorted()).toStrictEqual(
          [
            ...Object.keys(MAY_NAME),
            `function private.${name}() names accounting_roots`,
          ].toSorted(),
        );
      } finally {
        await db.query("ROLLBACK");
      }
    });

    it("finds a planted Field Accounts function that reads the accounting root", async () => {
      const name = "field_account_cycle_planted";

      await db.query("BEGIN");

      try {
        await db.query(`
          CREATE FUNCTION private.${name}() RETURNS bigint LANGUAGE sql AS
            'SELECT count(*) FROM public.accounting_roots'`);

        await expect(reachingAccounting(db)).resolves.toStrictEqual(
          [
            ...Object.keys(MAY_NAME),
            `function private.${name}() names accounting_roots`,
          ].toSorted(),
        );
      } finally {
        await db.query("ROLLBACK");
      }
    });

    it("finds nothing outside accounting that the database itself ties to accounting, besides what is listed with its reason", async () => {
      await expect(
        dependingOnAccounting(db),
        WHAT_TO_DO,
      ).resolves.toStrictEqual(Object.keys(MAY_DEPEND));
    });

    it.each(PLANTS)("finds a planted tie: %s", async (_title, plant, found) => {
      await db.query("BEGIN");

      try {
        const name = unusedName();
        await db.query(plant(name));

        await expect(dependingOnAccounting(db)).resolves.toContain(found(name));
      } finally {
        await db.query("ROLLBACK");
      }
    });

    it("finds a planted function that waits for a lock of accounting", async () => {
      expect([...(await accountingLocks(db))].toSorted()).toStrictEqual([
        "accounting_bank_evidence",
        "accounting_books",
        "accounting_intent",
        "accounting_mapping",
        "accounting_policy",
        "accounting_setup",
        "accounting_source",
      ]);
      await db.query("BEGIN");

      try {
        const name = unusedName();
        await db.query(`
          CREATE FUNCTION private.${name}(p_tenant uuid) RETURNS void LANGUAGE sql AS $planted$
            SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('accounting_books:' || p_tenant::text, 0))
          $planted$`);

        const found = await reachingAccounting(db);

        expect(found.toSorted()).toStrictEqual(
          [
            ...Object.keys(MAY_NAME),
            `function private.${name}(uuid) names accounting_books`,
          ].toSorted(),
        );
      } finally {
        await db.query("ROLLBACK");
      }
    });

    it("lets what connects QuickBooks and Xero name no entry, period, chart or books of Asym's own, besides what is listed with its reason", async () => {
      const names = new Set(
        (await accountingObjects(db))
          .map(({ name }) => name)
          .filter((name) => OWN_BOOKS.test(name) && !OUTSIDE_BOOKS.test(name)),
      );

      const naming = (await definitionsIn(db))
        .filter(({ owner }) => OUTSIDE_BOOKS.test(owner))
        .filter(({ words }) => [...words].some((word) => names.has(word)))
        .map(({ label }) => label);

      expect(names.size).toBeGreaterThan(50);
      expect(naming.toSorted()).toStrictEqual(
        Object.keys(OUTSIDE_BOOKS_MAY_NAME).toSorted(),
      );
    });
  },
);
