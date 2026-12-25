import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_URL } from "../issue-2681/wp8a-rest2a-harness";
import {
  accountingObjects,
  booksTablesWithoutAnAccountingName,
  definitionsIn,
  plantTrigger,
  reachingAccounting,
} from "./accounting-catalog";
import { WHAT_TO_DO } from "./accounting-names";

const enabled = Boolean(process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL);

const OUTSIDE_BOOKS =
  /accounting_(?:attempt|connection|destination_connections|grant_credentials|login|provider_grants)|outside_books|quickbooks|xero/u;

const OWN_BOOKS =
  /accounting_(?:account|board|books|chart|designations|entr|native|period|report)|(?:^|_)native_|board_designation/u;

const OUTSIDE_BOOKS_MAY_NAME = {
  "function private.outside_books_refusal(uuid,uuid)":
    "Books at QuickBooks or Xero can't start beside books that this entity keeps or prepares in Asym, so it reads that state and nothing in the books.",
};

describe.runIf(enabled)(
  "AL-3702: nothing outside accounting names accounting in the database",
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

    it("finds no function, trigger, view, policy, constraint, default or index outside accounting that names one of them", async () => {
      await expect(reachingAccounting(db), WHAT_TO_DO).resolves.toStrictEqual(
        [],
      );
    });

    it("finds a planted trigger on a posted gift that reads the accounting root", async () => {
      await db.query("BEGIN");

      try {
        const name = await plantTrigger(db, "public.posted_gifts");

        await expect(reachingAccounting(db)).resolves.toStrictEqual([
          `function private.${name}() names accounting_roots`,
        ]);
      } finally {
        await db.query("ROLLBACK");
      }
    });

    it("lets what connects QuickBooks and Xero name no entry, period, chart or books of Asym's own, besides the one listed with its reason", async () => {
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
      expect(naming).toStrictEqual(Object.keys(OUTSIDE_BOOKS_MAY_NAME));
    });
  },
);
