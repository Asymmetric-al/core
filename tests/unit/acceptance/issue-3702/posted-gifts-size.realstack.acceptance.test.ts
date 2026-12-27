import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  giftIn,
  included,
  keptBooks,
  release,
  releasing,
  reviewOf,
  settle,
} from "../issue-1041/accounting-release-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { addFund } from "./chart-of-accounts-harness";
import { countsOf } from "./posted-gifts-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const TOO_MANY = { outcome: "invalid", reason: "too_many_gifts" };

describe.skipIf(!ADMIN_URL)(
  "AL-3702: how much one release posts at once",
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

    const linesOf = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        amount: 100 + index,
      }));

    const ask = async (org: Books, ids: string[]) => {
      const review = await reviewOf(db, org);

      return await release(db, org, {
        ...releasing(org, review),
        p_posted_gift_ids: ids,
      });
    };

    it("stops before the gift that would bring it past 200 lines, says so, and takes the rest after it", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);

        const gifts = [
          await giftIn(db, org, -1, linesOf(100), 2),
          await giftIn(db, org, -1, linesOf(100), 3),
          await giftIn(db, org, -1, linesOf(1), 4),
        ];

        const first = await reviewOf(db, org);
        expect(included(first)).toStrictEqual(gifts.slice(0, 2));
        expect(first).toMatchObject({
          limit: 100,
          line_limit: 200,
          stopped_by: "lines",
          next_after: gifts[1],
          totals: [{ elsewhere: { gifts: 1, amount: 100 } }],
        });
        await expect(ask(org, gifts)).resolves.toStrictEqual(TOO_MANY);
        await expect(
          release(db, org, releasing(org, first)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await settle(db);

        const rest = await reviewOf(db, org, month(-1));
        expect(included(rest)).toStrictEqual(gifts.slice(2));
        expect(rest).toMatchObject({ stopped_by: null, next_after: null });
        await expect(
          release(db, org, releasing(org, rest)),
        ).resolves.toMatchObject({ outcome: "applied" });
      }));

    it("lets a gift with more lines go alone", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);

        const gifts = [
          await giftIn(db, org, -1, linesOf(100), 2),
          await giftIn(db, org, -1, linesOf(1), 3),
        ];

        await role(db, null);
        await db.query("SET LOCAL session_replication_role = 'replica'");
        await db.query(
          `INSERT INTO public.posted_gift_lines
           SELECT (jsonb_populate_record(l, jsonb_build_object(
                    'id', gen_random_uuid(), 'line_number', l.line_number + 100 * n))).*
             FROM public.posted_gift_lines AS l, generate_series(1, 2) AS n
            WHERE l.posted_gift_id = $1`,
          [gifts[0]],
        );
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const { rows } = await db.query(
          `SELECT together.gift_count AS together, together.stopped_by, alone.gift_count AS alone,
                  alone.stopped_by AS alone_stopped_by
             FROM private.accounting_release_part($1, $2::uuid[]) AS together,
                  private.accounting_release_part($1, $3::uuid[]) AS alone`,
          [org.tenant, gifts, gifts.slice(0, 1)],
        );

        expect(rows).toStrictEqual([
          {
            together: 1,
            stopped_by: "lines",
            alone: 1,
            alone_stopped_by: null,
          },
        ]);
      }));

    it(
      "stops at 100 gifts and says that it is the gifts",
      () =>
        inTx(db, async () => {
          const org = await keptBooks(db);

          for (let index = 0; index < 101; index += 1) {
            await giftIn(db, org, -1, linesOf(1), 1 + (index % 28));
          }

          const review = await reviewOf(db, org);
          expect(included(review)).toHaveLength(100);
          expect(review).toMatchObject({ limit: 100, stopped_by: "gifts" });
          expect(review.next_after).not.toBeNull();
        }),
      60_000,
    );

    it("reads the donor's terms of a gift once at commit, however many lines it has", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1, linesOf(6), 2);
        await giftIn(db, org, -1, linesOf(5), 3);
        const review = await reviewOf(db, org);
        await role(db, null);
        await db.query("SET LOCAL track_functions = 'all'");

        const callsOf = async () => {
          await role(db, null);

          const { rows } = await db.query(
            `SELECT COALESCE(sum(calls), 0)::int AS calls FROM pg_stat_xact_user_functions
              WHERE schemaname = 'private' AND funcname = 'accounting_gift_line_terms'`,
          );

          return Number(readRow(rows[0]).calls);
        };

        await expect(
          release(db, org, releasing(org, review)),
        ).resolves.toMatchObject({ outcome: "applied" });
        const before = await callsOf();
        await settle(db);
        await expect(callsOf()).resolves.toBe(before + 2);
      }));

    it.each([
      [100, 1],
      [100, 2],
      [66, 3],
      [20, 10],
    ])(
      "posts %i gifts of %i lines within the time a statement of a signed-in person gets",
      (count, lines) =>
        inTx(db, async () => {
          const org = await keptBooks(db);
          const funds = [readText(org.fund)];

          while (funds.length < lines) {
            funds.push(await addFund(db, org));
          }

          for (let index = 0; index < count; index += 1) {
            await giftIn(
              db,
              org,
              -1,
              funds.map((fund, place) => ({
                amount: 500 + index + place,
                fund,
              })),
              1 + (index % 28),
            );
          }

          await settle(db);
          const review = await reviewOf(db, org);
          expect(included(review)).toHaveLength(count);
          await db.query("SET LOCAL statement_timeout = '8s'");
          const started = performance.now();
          await expect(
            release(db, org, releasing(org, review)),
          ).resolves.toMatchObject({ outcome: "applied" });
          const called = performance.now();
          await settle(db);
          const settled = performance.now();
          process.stdout.write(
            `${count} gifts of ${lines}: ${Math.round(called - started)} ms, commit checks ${Math.round(settled - called)} ms\n`,
          );
          await expect(countsOf(db, org.tenant)).resolves.toStrictEqual({
            releases: 1,
            intents: count,
            entries: count,
          });
        }),
      180_000,
    );
  },
);
