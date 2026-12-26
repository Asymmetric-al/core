import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import {
  addAccount,
  bankRow,
  confirming,
  importing,
  send,
} from "../issue-1086/bank-evidence-harness";
import { readRow } from "../issue-2681/postgres-result";
import { ADMIN_URL, inTx, role } from "../issue-2681/wp8a-rest2a-harness";

const enabled = Boolean(process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL);

const OWN_BOOKS = `
SELECT (SELECT count(*)::int FROM public.accounting_roots WHERE tenant_id = $1) AS roots,
       (SELECT count(*)::int FROM private.accounting_destinations WHERE tenant_id = $1) AS books,
       (SELECT count(*)::int FROM private.accounting_period_changes WHERE tenant_id = $1) AS periods,
       (SELECT count(*)::int FROM private.accounting_releases WHERE tenant_id = $1) AS releases,
       (SELECT count(*)::int FROM private.accounting_entries WHERE tenant_id = $1) AS entries`;

describe.runIf(enabled)(
  "AL-3702: an entity that keeps no books in Asym still keeps its bank evidence",
  () => {
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("adds an account, imports a statement and confirms a payment, and no books, period, release or entry follow", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const account = await addAccount(db, org);

        const statement = await send(
          db,
          org,
          "import_bank_statement",
          await importing(db, org, {
            account,
            rows: [bankRow("2026-03-02", 12_500, "Payout")],
          }),
        );

        const evidence = await send(
          db,
          org,
          "confirm_bank_evidence",
          confirming(org, account),
        );

        expect(statement).toMatchObject({ outcome: "applied" });
        expect(evidence).toMatchObject({ outcome: "applied" });
        await role(db, null);

        expect(
          readRow((await db.query(OWN_BOOKS, [org.tenant])).rows[0]),
        ).toStrictEqual({
          roots: 0,
          books: 0,
          periods: 0,
          releases: 0,
          entries: 0,
        });
      });
    });
  },
);
