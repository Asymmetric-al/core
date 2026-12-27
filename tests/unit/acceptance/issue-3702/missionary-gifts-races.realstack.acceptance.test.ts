import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  copyOfDatabase,
  enter,
} from "../issue-1041/accounting-effects-harness";
import {
  giftIn,
  included,
  release,
  releasing,
  reviewOf,
} from "../issue-1041/accounting-release-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
  entryLinesOf,
  missionBooks,
  settleTerms,
} from "./missionary-gifts-harness";
import type { Mission } from "./missionary-gifts-harness";
import { countsOf } from "./posted-gifts-harness";

const APPLIED = { outcome: "applied" };

const STALE = { outcome: "stale" };

async function manyMissionaries(
  db: Client,
  { tenant, entity }: Pick<Mission["org"], "tenant" | "entity">,
  count: number,
) {
  await role(db, null);

  const { rows } = await db.query<{ id: string }>(
    `WITH person AS (
       INSERT INTO public.parties (tenant_id, display_name, security_level, security_level_source)
       SELECT $1, 'Field worker ' || n, 'standard', 'manual' FROM generate_series(1, $3::int) AS n
       RETURNING id)
     INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
     SELECT $1, $2, id FROM person RETURNING id`,
    [tenant, entity, count],
  );

  return rows.map(({ id }) => id);
}

const NONE = { releases: 0, intents: 0, entries: 0 };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a gift toward a missionary, released while something else changes",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const commit = async (session: Client) => {
      await role(session, null);
      await session.query("COMMIT");
    };

    interface Sessions {
      mission: Mission;
      other: string;
      gift: string;
      s1: Client;
      s2: Client;
      pid2: number;
    }

    async function withTwoSessions(run: (all: Sessions) => Promise<void>) {
      const s1 = new Client({ connectionString: copy.url });
      const s2 = new Client({ connectionString: copy.url });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        await db.query("BEGIN");
        const mission = await missionBooks(db);
        const { org, ada } = mission;
        const other = await addFund(db, org, "Field work in Africa");
        await giftIn(db, org, -1, [{ amount: 5000 }], 3);

        const gift = await giftIn(
          db,
          org,
          -1,
          [{ amount: 7500, missionary: ada }],
          4,
        );

        await settleTerms(db, mission);
        await commit(db);
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        await run({ mission, other, gift, s1, s2, pid2: await pidOf(s2) });
      } finally {
        await Promise.all([s1.end(), s2.end()]);
      }
    }

    const CHANGES: [
      string,
      (session: Client, mission: Mission, other: string) => Promise<void>,
    ][] = [
      [
        "another program Fund for the missionary",
        async (session, { org, ada }, other) =>
          await assigned(session, org, { [ada]: other }),
      ],
      [
        "another decision on the terms",
        async (session, { org, program }) =>
          await decided(session, org, program, NO_WORDS_TO_MISSIONARIES, {
            p_expected_version: 1,
            p_support_condition: "conditional",
          }),
      ],
    ];

    it.each(CHANGES)(
      "makes the release wait for %s, and then books nothing",
      (_, act) =>
        withTwoSessions(async ({ mission, other, s1, s2, pid2 }) => {
          const { org } = mission;
          const review = await reviewOf(s2, org);
          expect(included(review)).toHaveLength(2);
          await commit(s2);
          await s2.query("BEGIN");
          await act(s1, mission, other);
          const waiting = release(s2, org, releasing(org, review));
          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await commit(s1);
          await expect(waiting).resolves.toStrictEqual(STALE);
          await commit(s2);
          await expect(countsOf(db, org.tenant)).resolves.toStrictEqual(NONE);
        }),
    );

    it.each(CHANGES)(
      "makes %s wait for the release, which keeps the Fund and the terms that were reviewed",
      (_, act) =>
        withTwoSessions(async ({ mission, other, gift, s1, s2, pid2 }) => {
          const { org, program, ada } = mission;
          const args = releasing(org, await reviewOf(s1, org));
          await commit(s1);
          await s1.query("BEGIN");
          await expect(release(s1, org, args)).resolves.toMatchObject(APPLIED);
          const waiting = act(s2, mission, other);
          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await commit(s1);
          await waiting;
          await commit(s2);
          await expect(entryLinesOf(db, gift)).resolves.toStrictEqual([
            [
              "processor_clearing",
              program,
              "debit",
              7500,
              "not_applicable",
              null,
            ],
            [
              "contribution_income",
              program,
              "credit",
              7500,
              "with_donor_restrictions",
              ada,
            ],
          ]);
        }),
    );

    it("keeps the mapping as it is while one gift is admitted by itself", () =>
      withTwoSessions(async ({ mission: { org }, gift, s1 }) => {
        await enter(s1, org.tenant);

        const { rows } = await s1.query(
          "SELECT outcome FROM private.accounting_gift_admission($1, $2, $3)",
          [org.tenant, org.entity, gift],
        );

        expect(rows).toStrictEqual([{ outcome: "ready" }]);

        const { rows: free } = await db.query(
          "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS free",
          [`accounting_mapping:${org.tenant}`],
        );

        expect(free).toStrictEqual([{ free: false }]);
        await commit(s1);
      }));

    it("never makes a gift toward the same missionary, or a change to the missionary, wait for the release", () =>
      withTwoSessions(async ({ mission: { org, ada }, s1, s2 }) => {
        const args = releasing(org, await reviewOf(s1, org));
        await expect(release(s1, org, args)).resolves.toMatchObject(APPLIED);
        await role(s2, null);
        await s2.query("SET LOCAL lock_timeout = '2s'");
        await s2.query(
          "SELECT id FROM public.missionaries WHERE id = $1 FOR UPDATE",
          [ada],
        );
        await giftIn(s2, org, -1, [{ amount: 900, missionary: ada }], 8);
        await commit(s2);
        await commit(s1);
        await expect(countsOf(db, org.tenant)).resolves.toStrictEqual({
          releases: 1,
          intents: 2,
          entries: 2,
        });
      }));

    it.each([
      [100, 1, 2],
      [66, 3, 2],
      [100, 2, 20],
      [100, 2, 400],
      [100, 2, 1500],
    ])(
      "posts %i gifts toward %i missionaries each, with %i more in the mapping, within the time a statement of a signed-in person gets",
      (count, lines, more) =>
        inTx(db, async () => {
          const mission = await missionBooks(db);
          const { org, program } = mission;
          const missionaries: string[] = [];

          while (missionaries.length < lines) {
            missionaries.push(
              await addMissionary(db, org, `Worker ${missionaries.length}`),
            );
          }

          await assigned(
            db,
            org,
            Object.fromEntries(
              [...missionaries, ...(await manyMissionaries(db, org, more))].map(
                (one) => [one, program],
              ),
            ),
          );
          await role(db, null);
          await db.query(
            "ANALYZE public.parties, public.missionaries, private.accounting_mapping_assignments",
          );
          await giftIn(db, org, -2, [{ amount: 100 }]);

          for (let index = 0; index < count; index += 1) {
            await giftIn(
              db,
              org,
              -1,
              missionaries.map((missionary, place) => ({
                amount: 500 + index + place,
                missionary,
              })),
              1 + (index % 28),
            );
          }

          await settleTerms(db, mission);
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          await db.query("SET CONSTRAINTS ALL DEFERRED");

          const { rows } = await db.query<{ start: string }>(
            "SELECT date_trunc('month', now() - interval '1 month')::date::text AS start",
          );

          const review = await reviewOf(db, org, rows[0]?.start ?? null);
          expect(included(review)).toHaveLength(count);
          await db.query("SET LOCAL statement_timeout = '8s'");
          const started = performance.now();
          await expect(
            release(db, org, releasing(org, review)),
          ).resolves.toMatchObject(APPLIED);
          const called = performance.now();
          await role(db, null);
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          const settled = performance.now();
          process.stdout.write(
            `${count} gifts of ${lines}, ${more} more in the mapping: ${Math.round(called - started)} ms, commit checks ${Math.round(settled - called)} ms\n`,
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
