import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import {
  EVIDENCE,
  RELEASES,
  RELEASE_GIFTS,
  giftIn,
  keptBooks,
} from "../issue-1041/accounting-release-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import { released } from "../issue-3702/posted-gifts-harness";
import {
  EITHER,
  FIRST_OPEN,
  ask,
  confirmCorrections,
} from "./correction-policy-harness";

const STORED = [
  RELEASES,
  RELEASE_GIFTS,
  EVIDENCE,
  "private.accounting_posting_intents",
  "private.accounting_entries",
  "private.accounting_entry_lines",
  "private.accounting_period_changes",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1090: the correction policy changes nothing that is released",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function bytesOf(tenant: string) {
      await role(db, null);
      const bytes = [];

      for (const table of STORED) {
        const { rows } = await db.query(
          `SELECT t.xmin::text || ' ' || t::text AS row FROM ${table} AS t WHERE t.tenant_id = $1 ORDER BY 1`,
          [tenant],
        );

        bytes.push([table, readRows(rows).map(({ row }) => row)] as const);
      }

      return bytes;
    }

    it("leaves a release and its entry byte for byte as they were, through two versions and an evaluation", async () => {
      await inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1);
        await released(db, org);
        const before = await bytesOf(org.tenant);

        for (const table of [RELEASES, "private.accounting_entries"]) {
          expect(
            before.find(([name]) => name === table)?.[1].length,
          ).toBeGreaterThan(0);
        }

        await confirmCorrections(db, org, FIRST_OPEN);
        const first = await ask(db, org, { happened: month(-1) });
        await confirmCorrections(db, org, EITHER);
        await ask(db, org, { happened: month(-1) });
        await expect(
          ask(db, org, { happened: month(-1), version: 1 }),
        ).resolves.toEqual(first);
        await expect(bytesOf(org.tenant)).resolves.toEqual(before);
      });
    });
  },
);
