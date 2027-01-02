import { Client } from "pg";
import { describe, expect, it, test } from "vitest";

import { read } from "../issue-1041/accounting-policy-harness";
import { listOf } from "../issue-1041/accounting-release-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { payoutBooks } from "./payouts-harness";

const FUNDS = 3000;

const LIMIT_MS = 2000;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the rules of an organization with many funds",
  () => {
    it.each(["purpose_restricted", "unrestricted"])(
      `opens in time with ${FUNDS} %s funds`,
      async (restriction) => {
        const db = new Client({ connectionString: ADMIN_URL });
        await db.connect();

        try {
          await inTx(db, async () => {
            const { org } = await payoutBooks(db);
            await role(db, null);
            await db.query(
              `INSERT INTO public.funds
                 (tenant_id, legal_entity_id, name, fund_kind, restriction_class,
                  public_visibility)
               SELECT $1, $2, 'Fund ' || i, 'organization', $3, 'direct_link_only'
                 FROM generate_series(1, ${FUNDS}) AS i`,
              [org.tenant, org.entity, restriction],
            );
            await db.query("ANALYZE public.funds");
            const times: number[] = [];
            let answer: unknown;

            for (let round = 0; round < 3; round += 1) {
              const started = performance.now();
              answer = (await read(db, org)).data;
              times.push(Math.round(performance.now() - started));
            }

            const offered = listOf(readRow(answer).cost_funds);
            process.stdout.write(
              `${restriction}: ${times.join(", ")} ms, ${offered.length} offered\n`,
            );
            expect(offered.length >= FUNDS).toBe(
              restriction === "unrestricted",
            );
            expect(Math.min(...times)).toBeLessThan(LIMIT_MS);
          });
        } finally {
          await db.end();
        }
      },
      120_000,
    );
  },
);
