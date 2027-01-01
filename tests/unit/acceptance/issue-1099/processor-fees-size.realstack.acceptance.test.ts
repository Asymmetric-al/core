import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  INTENTS,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import {
  listOf,
  release,
  settle,
} from "../issue-1041/accounting-release-harness";
import { dayIn } from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { readText } from "../issue-2681/postgres-result";
import { month } from "../issue-3702/accounting-periods-harness";
import { behindTheGuards } from "../issue-3702/restore-check-harness";
import {
  chargeOn,
  costReview,
  feeBooks,
  readFees,
  releaseCosts,
  releasingCosts,
} from "./fees-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const COMPONENTS = "private.settlement_components";

const MOVEMENTS = 100_000;

const WAITING = 1000;

const REVIEW_MS = 2000;

describe.skipIf(!ADMIN_URL)(
  "#1099: the costs of an organization with a hundred thousand payments",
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

    it(
      "reviews and releases a page of them within the time a signed-in person gets",
      () =>
        inTx(db, async () => {
          const org = await feeBooks(db);
          const model = chargeOn(dayIn(-1, 2), 10_000, 320);
          await readFees(db, org, [model]);
          await releaseCosts(db, org);

          await behindTheGuards(
            db,
            [COMPONENTS, INTENTS],
            `INSERT INTO ${COMPONENTS}
             SELECT made.*
               FROM ${COMPONENTS} AS c
              CROSS JOIN generate_series(1, ${MOVEMENTS}) AS n
              CROSS JOIN LATERAL jsonb_populate_record(c, jsonb_build_object(
                'component_id', 'txn_size' || lpad(n::text, 6, '0'),
                'provider_created_at', c.provider_created_at + n * interval '10 seconds')) AS made
              WHERE c.component_id = '${model.id}';

             INSERT INTO ${INTENTS}
             SELECT made.*
               FROM ${INTENTS} AS i
              CROSS JOIN generate_series(1, ${MOVEMENTS - WAITING}) AS n
              CROSS JOIN LATERAL (SELECT 'txn_size' || lpad(n::text, 6, '0') AS id) AS c
              CROSS JOIN LATERAL jsonb_populate_record(i, jsonb_build_object(
                'id', gen_random_uuid(), 'command_id', gen_random_uuid(),
                'component_id', c.id,
                'source_fact_id', private.accounting_cost_fact_id(
                  i.settlement_account_id, c.id, 1))) AS made
              WHERE i.component_id = '${model.id}';

             ANALYZE ${COMPONENTS};
             ANALYZE ${INTENTS}`,
          );
          await db.query("SET LOCAL statement_timeout = '8s'");

          const started = performance.now();
          const review = await costReview(db, org);
          const reviewed = performance.now();

          expect(review).toMatchObject({
            stopped_by: "costs",
            months: [{ month_start: month(-1), costs: WAITING }],
          });
          expect(listOf(review.costs)).toHaveLength(100);

          const turned = performance.now();

          const next = await costReview(db, org, {
            p_month_start: month(-1),
            p_after_cost_id: readText(review.next_after),
          });

          const read = performance.now();
          expect(listOf(next.costs)).toHaveLength(100);
          expect(read - turned).toBeLessThan(REVIEW_MS);

          const asked = performance.now();
          await expect(
            release(db, org, releasingCosts(org, review)),
          ).resolves.toMatchObject({ outcome: "applied" });
          const called = performance.now();
          await settle(db);
          const settled = performance.now();

          process.stdout.write(
            `${MOVEMENTS} movements: review ${Math.round(reviewed - started)} ms, next page ${Math.round(read - turned)} ms, release ${Math.round(called - asked)} ms, commit checks ${Math.round(settled - called)} ms\n`,
          );
          expect(reviewed - started).toBeLessThan(REVIEW_MS);
          await expect(costReview(db, org)).resolves.toMatchObject({
            stopped_by: "costs",
            months: [{ month_start: month(-1), costs: WAITING - 100 }],
          });
        }),
      120_000,
    );
  },
);
