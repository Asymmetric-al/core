import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  giftIntake,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Side } from "./wp8a-rest1-harness";
import { fewestBlocks } from "../shared/steady-blocks";
import { readRow, readRowId, readRows, readText } from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const NAME = "20270357366407_al2671_missionary_older_gifts.sql";
const READER = "public.missionary_own_legacy_gifts()";
const NAMING = "private.donor_named_to_worker(public.donors,uuid)";
const ASK = `SELECT * FROM ${READER} ORDER BY id`;

const ONE_BY_ONE = `
  SELECT g.id, $1::uuid AS tenant_id,
         CASE WHEN g.missionary_id = $2 AND g.is_anonymous IS NOT TRUE
                   AND private.donor_named_to_worker(d, $2) THEN g.donor_id END AS donor_id,
         own.amount, own.refund_amount, own.fund_id,
         CASE WHEN g.missionary_id = $2 THEN g.missionary_id END AS missionary_id,
         own.currency, own.status, g.donation_type, g.is_recurring, g.gift_date, g.created_at
    FROM public.donations AS g
    CROSS JOIN LATERAL private.legacy_gift_worker_view($1, g.id, $2) AS own
    LEFT JOIN public.donors AS d ON d.tenant_id = g.tenant_id AND d.id = g.donor_id
   WHERE g.tenant_id = ANY ($3) AND own.holds
   ORDER BY g.id`;

type Worker = {
  user: string;
  tenant: string;
  assignment: string;
  worker: string;
};

type Columns = Record<string, string | number | boolean | null | undefined>;

type Change = {
  values: unknown;
  status?: string;
  day?: number;
  place?: number;
  tenant?: string;
};

const buffers = z.object({
  "Shared Hit Blocks": z.number(),
  "Shared Read Blocks": z.number(),
});

const migrationText = (file: string) =>
  readFileSync(`supabase/migrations/${file}`, "utf-8");

describe.skipIf(!ADMIN_URL)(
  "a missionary's older gifts (real stack)",
  { timeout: 180_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      await db.query("SELECT pg_stat_force_next_flush()");
    });

    afterAll(async () => {
      await db.end();
    });

    async function insert(table: string, row: Columns) {
      const columns = Object.keys(row);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.${table} (${columns.join(", ")})
             VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")}) RETURNING id`,
            Object.values(row),
          )
        ).rows[0],
      );
    }

    async function missionaryIn(side: Side): Promise<Worker> {
      const someone = await person(db, side, { link: true, worker: true });
      await role(db, null);

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
             VALUES ($1, $2, 'missionary', true) RETURNING id`,
            [someone.user, side.tenant],
          )
        ).rows[0],
      );

      return {
        user: someone.user,
        tenant: side.tenant,
        assignment,
        worker: readText(someone.worker),
      };
    }

    async function partnerOf(
      tenant: string,
      worker: string | null,
      preferences: unknown,
      restricted = false,
    ) {
      const name = `Partner ${randomUUID()}`;

      const id = readRowId(
        (
          await db.query(
            `INSERT INTO public.donors
               (tenant_id, party_id, name, ministry_assignment_id, giving_preferences)
             VALUES ($1, public.donor_party_for_insert($1, NULL, $2, NULL), $2, $3, $4)
             RETURNING id`,
            [tenant, name, worker, JSON.stringify(preferences)],
          )
        ).rows[0],
      );

      if (restricted) {
        await db.query(
          `UPDATE public.parties SET security_level = 'restricted', public_alias = 'A partner'
            WHERE id = (SELECT party_id FROM public.donors WHERE id = $1)`,
          [id],
        );
      }

      return id;
    }

    const fundOf = (side: Side, worker: string | null) =>
      insert("funds", {
        tenant_id: side.tenant,
        legal_entity_id: side.entity,
        name: `Fund ${randomUUID()}`,
        missionary_id: worker,
        public_visibility: "direct_link_only",
      });

    async function correct(tenant: string, gift: string, changes: Change[]) {
      const ids = changes.map(() => randomUUID()).toSorted();

      for (const [turn, change] of changes.entries()) {
        const { values, status = "applied", day = 1, place = turn } = change;
        await insert("contribution_adjustments", {
          id: ids[place],
          tenant_id: change.tenant ?? tenant,
          donation_id: gift,
          adjustment_type: "correction",
          effective_values: JSON.stringify(values),
          reason: "Older gifts test fixture",
          source_surface: "api",
          status,
          created_at: `2026-02-${String(day).padStart(2, "0")}T00:00:00Z`,
        });
      }
    }

    async function give(
      gift: Columns & { tenant_id: string },
      changes: Change[] = [],
    ) {
      const id = await insert("donations", {
        intake_format: "legacy_header",
        currency: "usd",
        status: "completed",
        ...gift,
      });

      await correct(gift.tenant_id, id, changes);

      return id;
    }

    async function takeInNewer(
      side: Side,
      worker: string | null,
      changes: Change[],
    ) {
      const { donationId } = await giftIntake(db, side, { contact: null });
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        "UPDATE public.donations SET missionary_id = $2 WHERE id = $1",
        [donationId, worker],
      );
      await db.query("SET LOCAL session_replication_role = origin");
      await correct(side.tenant, donationId, changes);
    }

    async function answers(who: Worker, sql: string) {
      const answer = await asCaller(db, who, sql);
      expect(answer.ok, answer.message).toBe(true);

      return answer.rows;
    }

    async function rulesOneByOne(who: Worker, tenants: string[]) {
      await role(db, null);

      return readRows(
        (await db.query(ONE_BY_ONE, [who.tenant, who.worker, tenants])).rows,
      );
    }

    async function history(side: Side, foreign: Worker) {
      const owner = await missionaryIn(side);
      const other = await missionaryIn(side);
      const named = { defaultAnonymousToRecipient: false };

      const givers = [
        await partnerOf(side.tenant, owner.worker, named),
        await partnerOf(side.tenant, owner.worker, {
          defaultAnonymousToRecipient: true,
        }),
        await partnerOf(side.tenant, other.worker, named),
        await partnerOf(side.tenant, owner.worker, named, true),
        await partnerOf(side.tenant, owner.worker, []),
        await partnerOf(side.tenant, owner.worker, {
          defaultAnonymousToRecipient: "false",
        }),
        null,
      ];

      const own = await fundOf(side, owner.worker);
      const secondOwn = await fundOf(side, owner.worker);
      const others = await fundOf(side, other.worker);
      const general = await fundOf(side, null);
      const funds = [own, general, others, null];

      const line = (
        missionaryId: unknown,
        amountCents: unknown,
        fundId: unknown = own,
      ) => ({ missionaryId, amountCents, fundId });

      const lines = (...designationLines: unknown[]) => ({
        values: { designationLines },
      });

      const last = {
        amountCents: 71,
        fundId: own,
        missionaryId: owner.worker,
        paymentStatus: "completed",
        currency: "eur",
      };

      const first = {
        amountCents: 72,
        fundId: general,
        missionaryId: other.worker,
        paymentStatus: "pending",
        currency: "usd",
      };

      const lastSplit = lines(line(owner.worker, 300), line(other.worker, 100));

      const firstSplit = lines(
        line(owner.worker, 100),
        line(other.worker, 300),
      );

      const recipes: Change[][] = [
        [],
        [{ values: last, day: 2 }, { values: first }],
        [
          { values: last, place: 1 },
          { values: first, place: 0 },
        ],
        [{ ...lastSplit, day: 2 }, firstSplit],
        [
          { ...lastSplit, place: 1 },
          { ...firstSplit, place: 0 },
        ],
        [{ values: { amountCents: 73 }, tenant: foreign.tenant }],
        [{ values: { missionaryId: foreign.worker }, tenant: foreign.tenant }],
        [{ values: { amountCents: 777 } }],
        [{ values: { amountCents: 99.5 } }],
        [{ values: { amountCents: "777" } }],
        [{ values: { amountCents: null, currency: " EUR " } }],
        [{ values: { currency: "zzz", paymentStatus: "Success" } }],
        [{ values: { currency: 4, paymentStatus: null } }],
        [{ values: { paymentStatus: "refunded", fundId: "general" } }],
        [{ values: { missionaryId: other.worker, fundId: others } }],
        [{ values: { missionaryId: owner.worker, fundId: own } }],
        [{ values: { missionaryId: null } }],
        [{ values: { missionaryId: owner.worker.toUpperCase() } }],
        [{ values: { missionaryId: foreign.worker } }],
        [{ values: ["missionaryId"] }],
        [{ values: { missionaryId: owner.worker }, status: "reversed" }],
        [
          { values: { missionaryId: other.worker, amountCents: 40 } },
          { values: { missionaryId: owner.worker }, day: 2 },
        ],
        [
          { values: { amountCents: 50 } },
          {
            values: { missionaryId: foreign.worker, amountCents: 9 },
            status: "reversed",
            day: 2,
          },
        ],
        [
          { values: { missionaryId: owner.worker, fundId: general } },
          { values: { missionaryId: other.worker }, day: 2 },
          { values: { amountCents: 60 }, day: 3 },
        ],
        [lines(line(owner.worker, 1))],
        [lines(line(owner.worker, 500), line(other.worker, 500, others))],
        [
          lines(
            line(other.worker, 1, others),
            line(owner.worker, 1),
            line(owner.worker, 1),
          ),
        ],
        [
          lines(
            line(owner.worker, 300),
            line(other.worker, 200, others),
            line(owner.worker, 100, secondOwn),
          ),
        ],
        [
          lines(
            line(owner.worker, 300, null),
            line(owner.worker, 100, general),
            line(other.worker, 700),
          ),
        ],
        [lines(line(other.worker, 0), line(owner.worker, 0))],
        [lines(line(owner.worker, 0), line(other.worker, 0))],
        [lines(line(owner.worker, -5), line(other.worker, "9"))],
        [lines(line(owner.worker, 1), line(other.worker, 100_000))],
        [lines(line(other.worker, 100), line(null, 100))],
        [lines(null, 5, [], line(owner.worker, 10))],
        [lines()],
        [{ values: { designationLines: { missionaryId: owner.worker } } }],
        [
          lines(line(owner.worker, 100)),
          { values: { missionaryId: other.worker }, day: 2 },
        ],
        [
          lines(line(owner.worker, 100), line(other.worker, 100)),
          { values: { designationLines: null }, day: 2 },
        ],
        [
          lines(line(owner.worker, 100), line(other.worker, 100)),
          { values: { amountCents: 33, currency: "eur" }, day: 2 },
        ],
      ];

      const amounts = [2500, 3, 10_001, 0];
      const refunds = [0, 0, 1000, 2, 99_999];

      const states = [
        "completed",
        "succeeded",
        " Success ",
        "pending",
        "failed",
        "refunded",
        null,
      ];

      const workers = [owner.worker, other.worker, owner.worker, null];

      for (const [recipe, changes] of recipes.entries()) {
        for (const [turn, worker] of workers.entries()) {
          const n = recipe * 11 + turn;
          await give(
            {
              tenant_id: side.tenant,
              donor_id: givers[n % givers.length],
              missionary_id: worker,
              fund_id: funds[n % funds.length],
              amount: amounts[n % amounts.length],
              refund_amount: refunds[n % refunds.length],
              currency: n % 5 ? "usd" : "eur",
              status: states[n % states.length],
              gift_date: `2025-03-${String((n % 28) + 1).padStart(2, "0")}`,
              is_recurring: [true, false, null][n % 3],
              donation_type: n % 2 ? "one_time" : null,
            },
            changes,
          );
        }
      }

      return { owner, other };
    }

    it("answers every gift as the rules answer it one by one: states, refunds, splits, moves, unnamed partners, currencies, workers and organizations", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        await db.query(
          "ALTER TABLE public.donations DROP CONSTRAINT donations_line_based_check",
        );
        const abroad = await missionaryIn(B);
        const home = await history(A, abroad);
        const away = await history(B, home.owner);
        await takeInNewer(A, null, [
          { values: { missionaryId: home.owner.worker } },
        ]);
        await takeInNewer(A, home.owner.worker, []);

        for (const who of [home.owner, home.other, away.owner, away.other]) {
          const rows = await answers(who, ASK);
          expect(rows).toEqual(await rulesOneByOne(who, [A.tenant, B.tenant]));
          expect(rows.length).toBeGreaterThan(40);
          expect(rows.every((row) => row.tenant_id === who.tenant)).toBe(true);

          for (const column of ["fund_id", "missionary_id", "currency"]) {
            expect(
              new Set(rows.map((row) => row[column])).size,
            ).toBeGreaterThan(1);
          }
        }

        const seen = await answers(home.owner, ASK);
        const names = new Set(seen.map((row) => row.donor_id));
        expect(names.size).toBe(2);
        expect(names).toContain(null);
        await expect(answers(abroad, ASK)).resolves.toEqual([]);
      }));

    it.each([
      ["as the last count left them", false],
      ["that counted no live row", true],
    ])(
      "reads a long history in one pass, with statistics %s: the rules run once for each partner and fund, and a gift costs a few pages",
      (_name, noLiveRow) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const owner = await missionaryIn(A);
          const other = await missionaryIn(A);
          const fund = await fundOf(A, owner.worker);

          for (let n = 0; n < 5; n += 1) {
            await partnerOf(A.tenant, owner.worker, {
              defaultAnonymousToRecipient: false,
            });
          }

          const grow = async (gifts: number) => {
            await role(db, null);
            await db.query(
              `WITH partner AS (
               SELECT id, row_number() OVER (ORDER BY id) - 1 AS k
                 FROM public.donors WHERE tenant_id = $1 AND ministry_assignment_id = $2
             ), gift AS (
               INSERT INTO public.donations
                 (tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, intake_format, gift_date)
               SELECT $1, partner.id, $2, $3, 1000 + n, 'usd', 'completed', 'legacy_header', DATE '2025-01-01' + n % 300
                 FROM generate_series(1, $5::int) AS n JOIN partner ON partner.k = n % 5
               RETURNING id, tenant_id, amount
             )
             INSERT INTO public.contribution_adjustments
               (tenant_id, donation_id, adjustment_type, effective_values, reason, source_surface, status)
             SELECT tenant_id, id, 'correction',
                    jsonb_build_object('designationLines', jsonb_build_array(
                      jsonb_build_object('missionaryId', $2::text, 'amountCents', 500),
                      jsonb_build_object('missionaryId', $4::text, 'amountCents', 500))),
                    'Older gifts test fixture', 'api', 'applied'
               FROM gift WHERE amount % 4 = 0`,
              [A.tenant, owner.worker, fund, other.worker, gifts],
            );
          };

          const calls = async () =>
            Object.fromEntries(
              readRows(
                (
                  await db.query(
                    `SELECT funcname, calls::int AS calls FROM pg_stat_xact_user_functions
                    WHERE funcname = ANY ($1)`,
                    [
                      [
                        "legacy_gift_worker_view",
                        "donor_named_to_worker",
                        "legacy_visible_fund_id",
                        "legacy_split_share",
                      ],
                    ],
                  )
                ).rows,
              ).map((row) => [readText(row.funcname), Number(row.calls)]),
            );

          const pages = async (who: Worker) => {
            const explained = await answers(
              who,
              `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ${ASK}`,
            );

            const [plan] = z
              .array(z.object({ Plan: buffers }))
              .parse(readRow(explained[0])["QUERY PLAN"]);

            return (
              (plan?.Plan["Shared Hit Blocks"] ?? Number.NaN) +
              (plan?.Plan["Shared Read Blocks"] ?? Number.NaN)
            );
          };

          await role(db, null);
          await db.query(
            "ANALYZE public.donations, public.donors, public.contribution_adjustments",
          );

          if (noLiveRow) {
            await db.query(
              `UPDATE pg_class SET reltuples = 0, relpages = GREATEST(relpages, 2)
              WHERE oid IN (SELECT unnest(ARRAY[i.indrelid, i.indexrelid]) FROM pg_index AS i
                             WHERE i.indrelid = ANY (ARRAY['public.donations', 'public.donors',
                                                           'public.contribution_adjustments']::regclass[]))`,
            );
          }

          const steady = async () => ({
            own: await fewestBlocks(() => pages(owner)),
            moved: await fewestBlocks(() => pages(other)),
          });

          await grow(100);
          const few = await steady();
          await grow(900);
          const many = await steady();
          expect((many.own - few.own) / 900).toBeLessThan(12);
          expect((many.moved - few.moved) / 225).toBeLessThan(12);

          await db.query("SET LOCAL track_functions = 'all'");
          await expect(answers(owner, ASK)).resolves.toHaveLength(1000);
          await expect(calls()).resolves.toEqual({
            donor_named_to_worker: 5,
            legacy_visible_fund_id: 1,
            legacy_split_share: 250,
          });
        }),
    );

    it("refuses anyone but a missionary", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        await expect(
          asCaller(db, await staff(db, A, "finance"), ASK),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
      }));

    it("replaces the two functions once, keeps who may call them, and its down file restores them exactly", () =>
      inTx(db, async () => {
        const run = (file: string) =>
          db.query(
            migrationText(file)
              .replace("\nBEGIN;\n", "\n")
              .replace("\nCOMMIT;\n", "\n"),
          );

        const check = (
          /-- Check begins\n(?<sql>[\s\S]+?)-- Check ends/.exec(
            migrationText(NAME),
          )?.groups?.sql ?? ""
        ).replaceAll(/^-- ?/gm, "");

        const catalog = async () =>
          readRows(
            (
              await db.query(
                `SELECT md5(p.prosrc) AS text, l.lanname AS language, pg_get_userbyid(p.proowner) AS owner,
                        p.prosecdef AS definer, p.provolatile AS volatility, p.proparallel AS parallel,
                        p.proconfig AS config, p.proacl::text AS acl
                   FROM unnest($1::text[]) WITH ORDINALITY AS f(name, place)
                   JOIN pg_proc AS p ON p.oid = to_regprocedure(f.name)
                   JOIN pg_language AS l ON l.oid = p.prolang
                  ORDER BY f.place`,
                [[NAMING, READER]],
              )
            ).rows,
          );

        const naming = {
          language: "plpgsql",
          owner: "postgres",
          definer: false,
          volatility: "s",
          parallel: "s",
          config: ['search_path=""'],
          acl: "{postgres=X/postgres}",
        };

        const reader = {
          language: "plpgsql",
          owner: "postgres",
          definer: true,
          volatility: "s",
          parallel: "u",
          config: ['search_path=""', "jit=off"],
          acl: "{postgres=X/postgres,authenticated=X/postgres}",
        };

        await role(db, null);
        const now = await catalog();
        expect(now).toMatchObject([naming, reader]);
        expect((await db.query(check)).rows).toEqual([{ committed: true }]);

        await db.query("SAVEPOINT second_run");
        await expect(run(NAME)).rejects.toMatchObject({
          message: `Unexpected definition of ${NAMING}`,
        });
        await db.query("ROLLBACK TO SAVEPOINT second_run");

        await run(`rollback_${NAME}`);
        await expect(catalog()).resolves.toEqual([
          {
            ...naming,
            language: "sql",
            text: "f4d625162f41d7de0097e5b0d73cea89",
          },
          {
            ...reader,
            config: naming.config,
            text: "0c90f6fc1044c7ad7322ec7257f895d5",
          },
        ]);
        expect((await db.query(check)).rows).toEqual([{ committed: false }]);

        await run(NAME);
        await expect(catalog()).resolves.toEqual(now);
      }));
  },
);
