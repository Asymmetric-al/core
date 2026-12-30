import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  caller,
  checkSql,
  fixtureIds,
  fixtureSql,
} from "./harness";
import { CLOSE_DIRECT_READS, REOPEN_DIRECT_READS } from "./close-direct-reads";
import { migrationBody } from "../issue-2674/harness";
import {
  readBoolean,
  readColumn,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const UP =
  "supabase/migrations/20270324010000_al2671_donor_and_missionary_gated_readers.sql";

const DOWN =
  "supabase/migrations/rollback_20270324010000_al2671_donor_and_missionary_gated_readers.sql";

const LATER_UP =
  "supabase/migrations/20270357366576_al3534_givers_read_partner_updates.sql";

const LATER_DOWN =
  "supabase/migrations/rollback_20270357366576_al3534_givers_read_partner_updates.sql";

const PLEDGE_COLUMNS = [
  "amount",
  "created_at",
  "currency",
  "donor_id",
  "end_date",
  "frequency",
  "id",
  "is_current_commitment",
  "missionary_id",
  "next_payment_date",
  "payments_completed",
  "payments_remaining",
  "start_date",
  "status",
  "total_expected",
  "total_paid",
];

const DONOR_FIELDS = [
  "id",
  "tenant_id",
  "name",
  "email",
  "phone",
  "mobile",
  "preferred_contact",
  "avatar_url",
  "location",
  "status",
  "giving_preferences",
  "total_given",
  "first_gift_date",
  "last_gift_date",
  "last_gift_amount",
  "gift_count",
  "frequency",
  "joined_date",
  "receipt_email_frequency",
  "default_update_frequency",
  "preferred_language",
  "do_not_contact",
  "do_not_email",
  "has_active_pledge",
  "address",
];

const NAMED = `'{"defaultAnonymousToRecipient": false}'::jsonb`;

const PLEDGE_KEYS = [
  "namedOld",
  "namedNew",
  "quietOld",
  "quietNew",
  "quietEnded",
  "secondQuiet",
  "unlinkedOld",
  "unlinkedNew",
  "namedInB",
] as const;

const byText = (a: string | null, b: string | null) =>
  Number((a ?? "") > (b ?? "")) - Number((a ?? "") < (b ?? ""));

const DENIED: unknown = expect.stringMatching(/permission denied/);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 the signed-in donor's own record, the own-donor policies and the worker's own pledges",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
    const queryAs = asRole(db, id);

    const pledge = {
      namedOld: randomUUID(),
      namedNew: randomUUID(),
      quietOld: randomUUID(),
      quietNew: randomUUID(),
      quietEnded: randomUUID(),
      secondQuiet: randomUUID(),
      unlinkedOld: randomUUID(),
      unlinkedNew: randomUUID(),
      namedInB: randomUUID(),
    } satisfies Record<(typeof PLEDGE_KEYS)[number], string>;

    const post = {
      partners: randomUUID(),
      partnersOfOther: randomUUID(),
      partnersInB: randomUUID(),
      everyone: randomUUID(),
    };

    const label = new Map(
      [
        ...Object.entries(id),
        ...Object.entries(pledge),
        ...Object.entries(post),
      ].map(([key, value]) => [value, key]),
    );

    const who = {
      donorA: caller(id, "UDA", "mDA", "TA"),
      donorAinB: caller(id, "UDA", "mDAB", "TB"),
      donorAforged: caller(id, "UDA", "mDAB", "TA"),
      donorC: caller(id, "UDC", "mDC", "TA"),
      donor2: caller(id, "UD2", "mD2", "TA"),
      worker: caller(id, "UM", "mM", "TA"),
      workerInB: caller(id, "UM", "mMB", "TB"),
      workerForged: caller(id, "UM", "mMB", "TA"),
      worker2: caller(id, "UM2", "mM2", "TA"),
      staff: caller(id, "US", "mS", "TA"),
      staffInB: caller(id, "UBS", "mBS", "TB"),
      noScope: { sub: "UDA" },
      nobody: {},
    };

    const everyone = Object.values(who);

    const named = (value: unknown) =>
      value === null ? null : (label.get(readText(value)) ?? readText(value));

    const labels = (rows: unknown[], column = "id") =>
      rows.map((row) => named(readColumn(row, column))).sort(byText);

    async function read(
      person: (typeof everyone)[number],
      sql: string,
      role = "authenticated",
    ) {
      const result = await queryAs(role, person, sql);

      expect(result.code, result.message).toBeNull();

      return result.rows;
    }

    async function pledgeRows(
      person: (typeof everyone)[number],
      args = "p_active_only => false",
    ) {
      return await read(
        person,
        `select * from public.missionary_own_pledge_rows(${args})`,
      );
    }

    async function inSavepoint<T>(run: () => Promise<T>) {
      await db.query("savepoint own_readers");

      try {
        return await run();
      } finally {
        await db.query("rollback to savepoint own_readers");
        await db.query("release savepoint own_readers");
      }
    }

    async function prepare() {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(`
        update public.donors
           set ministry_assignment_id = '${id.mA}',
               giving_preferences = ${NAMED},
               phone = '555-0100',
               mobile = '555-0101',
               location = 'Lisbon',
               address = '{"city": "Lisbon"}'::jsonb,
               notes = 'staff note', tags = array['staff tag'], score = 7,
               stripe_customer_id = 'cus_own_reader'
         where id = '${id.dA}';
        update public.donors set stripe_customer_id = '' where id = '${id.dC}';
        update public.donors set stripe_customer_id = null where id = '${id.d2}';
        update public.donors
           set ministry_assignment_id = '${id.mB}', giving_preferences = ${NAMED},
               stripe_customer_id = 'cus_own_reader_b'
         where id = '${id.dAB}';
        delete from public.donor_pledges where tenant_id in ('${id.TA}', '${id.TB}');
        insert into public.donor_pledges
          (id, tenant_id, donor_id, missionary_id, amount, frequency, status, created_at, start_date, stripe_subscription_id, stripe_payment_method_id)
        select p.id, p.tenant_id, p.donor_id, p.missionary_id, p.amount, p.frequency, p.status, p.created_at, p.created_at::date,
               'sub_' || p.id, 'pm_' || p.id
          from (values
            ('${pledge.namedOld}'::uuid, '${id.TA}'::uuid, '${id.dA}'::uuid, '${id.mA}'::uuid, 1000, 'monthly', 'active', '2026-01-01T00:00:00Z'::timestamptz),
            ('${pledge.namedNew}', '${id.TA}', '${id.dA}', '${id.mA}', 1500, 'monthly', 'active', '2026-02-01T00:00:00Z'),
            ('${pledge.quietOld}', '${id.TA}', '${id.dC}', '${id.mA}', 2000, 'Monthly', 'active', '2026-01-01T00:00:00Z'),
            ('${pledge.quietNew}', '${id.TA}', '${id.dC}', '${id.mA}', 2500, 'quarterly', 'active', '2026-02-01T00:00:00Z'),
            ('${pledge.quietEnded}', '${id.TA}', '${id.dC}', '${id.mA}', 900, 'monthly', 'cancelled', '2026-03-01T00:00:00Z'),
            ('${pledge.secondQuiet}', '${id.TA}', '${id.d2}', '${id.mA}', 3000, 'monthly', 'active', '2026-01-01T00:00:00Z'),
            ('${pledge.unlinkedOld}', '${id.TA}', null, '${id.mA}', 700, 'monthly', 'active', '2026-01-01T00:00:00Z'),
            ('${pledge.unlinkedNew}', '${id.TA}', null, '${id.mA}', 800, 'monthly', 'active', '2026-02-01T00:00:00Z'),
            ('${id.pl2}', '${id.TA}', '${id.dA}', '${id.m2}', 4000, 'monthly', 'active', '2026-01-01T00:00:00Z'),
            ('${pledge.namedInB}', '${id.TB}', '${id.dAB}', '${id.mB}', 5000, 'monthly', 'active', '2026-01-01T00:00:00Z')
          ) as p(id, tenant_id, donor_id, missionary_id, amount, frequency, status, created_at);
        update public.follows set status = 'pending' where id = '${id.fC}';
        update public.follows set ministry_assignment_id = '${id.m2}' where id = '${id.f2}';
        insert into public.posts (id, tenant_id, ministry_assignment_id, title, visibility, status) values
          ('${post.partners}', '${id.TA}', '${id.mA}', 'For partners', 'partners_only', 'published'),
          ('${post.partnersOfOther}', '${id.TA}', '${id.m2}', 'For other partners', 'partners_only', 'published'),
          ('${post.partnersInB}', '${id.TB}', '${id.mB}', 'For partners in B', 'partners_only', 'published'),
          ('${post.everyone}', '${id.TA}', '${id.mA}', 'For everyone', 'public', 'published');
        update public.posts set review_state = 'approved' where tenant_id in ('${id.TA}', '${id.TB}');
      `);
    }

    beforeAll(prepare);

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const OWN_PLEDGES = {
      namedNew: "dA",
      namedOld: "dA",
      quietEnded: null,
      quietNew: null,
      quietOld: null,
      secondQuiet: null,
      unlinkedNew: null,
      unlinkedOld: null,
    };

    const fixtureRows = {
      follows: ["fA", "fC", "f2", "fB"],
      donor_feed_preferences: ["pfA", "pfC", "pf2", "pfB"],
    } as const;

    async function visible(person: (typeof everyone)[number]) {
      const seen: Record<string, (string | null)[]> = {};

      for (const [table, keys] of Object.entries(fixtureRows)) {
        seen[table] = labels(
          await read(
            person,
            `select id from public.${table} where id in (${keys.map((key) => `'${id[key]}'`).join(", ")})`,
          ),
        );
      }

      seen.posts = labels(
        await read(
          person,
          `select id from public.posts where id in (${Object.values(post)
            .map((one) => `'${one}'`)
            .join(", ")})`,
        ),
      );

      return seen;
    }

    const expected = {
      donorA: {
        follows: ["fA"],
        donor_feed_preferences: ["pfA"],
        posts: ["everyone", "partners"],
      },
      donorC: {
        follows: ["fC"],
        donor_feed_preferences: ["pfC"],
        posts: ["everyone"],
      },
      donor2: {
        follows: ["f2"],
        donor_feed_preferences: ["pf2"],
        posts: ["everyone", "partnersOfOther"],
      },
      donorAinB: {
        follows: ["fB"],
        donor_feed_preferences: ["pfB"],
        posts: ["partnersInB"],
      },
      donorAforged: { follows: [], donor_feed_preferences: [], posts: [] },
      worker: {
        follows: [],
        donor_feed_preferences: [],
        posts: ["everyone"],
      },
      staff: {
        follows: ["f2", "fA", "fC"],
        donor_feed_preferences: [],
        posts: ["everyone", "partners", "partnersOfOther"],
      },
      staffInB: {
        follows: ["fB"],
        donor_feed_preferences: [],
        posts: ["partnersInB"],
      },
      noScope: { follows: [], donor_feed_preferences: [], posts: [] },
    } as const;

    const people = [
      "donorA",
      "donorC",
      "donor2",
      "donorAinB",
      "donorAforged",
      "worker",
      "staff",
      "staffInB",
      "noScope",
    ] as const;

    describe("missionary_own_pledge_rows", () => {
      it("returns every pledge to the worker's own ministry with its amount, and the giver only where the giver is named to that worker", async () => {
        const rows = await pledgeRows(who.worker);

        expect(
          Object.fromEntries(
            rows.map((row) => [
              named(readColumn(row, "id")),
              named(readColumn(row, "donor_id")),
            ]),
          ),
        ).toEqual(OWN_PLEDGES);

        const stored = await db.query(
          "select id, amount, currency, frequency, status, start_date, created_at, missionary_id from public.donor_pledges where missionary_id = $1 order by id",
          [id.mA],
        );

        expect(
          rows.map((row) => ({
            id: row.id,
            amount: row.amount,
            currency: row.currency,
            frequency: row.frequency,
            status: row.status,
            start_date: row.start_date,
            created_at: row.created_at,
            missionary_id: row.missionary_id,
          })),
        ).toEqual(stored.rows);
      });

      it("returns the agreed columns and no payment processor reference", async () => {
        const rows = await pledgeRows(who.worker);

        for (const row of rows) {
          expect(Object.keys(row).sort()).toEqual(PLEDGE_COLUMNS);
        }

        expect(JSON.stringify(rows)).not.toMatch(/sub_|pm_|cus_/);
      });

      it("answers no payment method to the worker, for a named giver or any other, while the donor still reads it, and nobody selects it from the table", async () => {
        await inSavepoint(async () => {
          await db.query(
            "update public.donor_pledges set payment_method = 'Visa ending in 4242' where tenant_id = $1",
            [id.TA],
          );

          for (const args of [
            undefined,
            "p_active_only => true",
            `p_donor_ids => array['${id.dA}']::uuid[]`,
          ]) {
            const rows = await pledgeRows(who.worker, args);

            expect(rows).not.toEqual([]);
            expect(
              rows.filter((row) => Object.hasOwn(row, "payment_method")),
            ).toEqual([]);
            expect(JSON.stringify(rows)).not.toMatch(/visa|ending in/i);
          }

          await expect(
            read(
              who.donorA,
              `select row ->> 'payment_method' as payment_method
                 from jsonb_array_elements(public.donor_own_pledges(100)) as row
                where row ->> 'id' = '${pledge.namedNew}'`,
            ),
          ).resolves.toEqual([{ payment_method: "Visa ending in 4242" }]);

          for (const person of [who.staff, who.worker, who.donorA]) {
            await expect(
              queryAs(
                "authenticated",
                person,
                "select payment_method from public.donor_pledges",
              ),
            ).resolves.toMatchObject({ rows: [], code: "42501" });
          }
        });
      });

      it.each([
        [
          "the giver chooses to stay anonymous",
          `giving_preferences = '{"defaultAnonymousToRecipient": true}'::jsonb`,
        ],
        ["the giver has made no choice", "giving_preferences = null"],
        [
          "the giver belongs to another ministry",
          "ministry_assignment_id = 'OTHER'",
        ],
        ["the giver belongs to no ministry", "ministry_assignment_id = null"],
      ])(
        "keeps the row and its amount but not the giver once %s",
        async (_, change) => {
          await inSavepoint(async () => {
            await db.query(
              `update public.donors set ${change.replace("OTHER", id.m2)} where id = $1`,
              [id.dA],
            );
            const rows = await pledgeRows(who.worker);

            expect(labels(rows)).toEqual(Object.keys(OWN_PLEDGES));
            expect(rows.map((row) => row.donor_id)).toEqual(
              rows.map(() => null),
            );
          });
        },
      );

      it.each(["restricted", "high_risk"])(
        "keeps the row but not the giver whose own record is %s",
        async (level) => {
          await inSavepoint(async () => {
            await db.query(
              "update public.parties set security_level = $2, security_level_source = 'manual', public_alias = 'Alder' where id = $1",
              [id.pDA, level],
            );
            const rows = await pledgeRows(who.worker);

            expect(labels(rows)).toEqual(Object.keys(OWN_PLEDGES));
            expect(rows.map((row) => row.donor_id)).toEqual(
              rows.map(() => null),
            );
          });
        },
      );

      it("marks one current commitment for each giver: the newest active recurring pledge, unlinked pledges together as one giver", async () => {
        const current = (rows: unknown[]) =>
          labels(
            rows.filter((row) =>
              readBoolean(readColumn(row, "is_current_commitment")),
            ),
          );

        expect(current(await pledgeRows(who.worker))).toEqual([
          "namedNew",
          "quietNew",
          "secondQuiet",
          "unlinkedNew",
        ]);

        await inSavepoint(async () => {
          await db.query(
            "update public.donor_pledges set frequency = 'one_time' where id = $1",
            [pledge.quietNew],
          );
          await db.query(
            "update public.donor_pledges set status = 'cancelled' where id = $1",
            [pledge.namedNew],
          );
          expect(current(await pledgeRows(who.worker))).toEqual([
            "namedOld",
            "quietOld",
            "secondQuiet",
            "unlinkedNew",
          ]);
        });

        await inSavepoint(async () => {
          await db.query(
            "update public.donor_pledges set created_at = null where id = $1",
            [pledge.quietOld],
          );
          await db.query(
            "update public.donor_pledges set created_at = '2026-02-01T00:00:00Z' where id = $1",
            [pledge.namedOld],
          );
          const tied = [pledge.namedOld, pledge.namedNew].sort(byText).at(-1);

          expect(current(await pledgeRows(who.worker))).toEqual(
            [named(tied), "quietOld", "secondQuiet", "unlinkedNew"].sort(
              byText,
            ),
          );
        });
      });

      it("p_donor_ids selects the pledges of named givers only, and says nothing about anyone else", async () => {
        const asked = async (ids: string[]) =>
          labels(
            await pledgeRows(
              who.worker,
              `p_donor_ids => array[${ids.map((one) => `'${one}'`).join(", ")}]::uuid[]`,
            ),
          );

        await expect(asked([id.dA])).resolves.toEqual(["namedNew", "namedOld"]);
        await expect(asked([id.dC])).resolves.toEqual([]);
        await expect(asked([id.dA, id.dC, id.d2, id.dAB])).resolves.toEqual([
          "namedNew",
          "namedOld",
        ]);
        await expect(asked([id.dAB])).resolves.toEqual([]);
        await expect(asked([])).resolves.toEqual([]);
      });

      it("pages by id without repeating or losing a row, active pledges only when asked", async () => {
        const seen: string[] = [];
        let after = "null";

        for (let page = 0; page < 10; page += 1) {
          const rows = await pledgeRows(
            who.worker,
            `p_active_only => true, p_after_id => ${after}, p_limit => 3`,
          );

          expect(rows.length).toBeLessThanOrEqual(3);

          if (rows.length === 0) {
            break;
          }

          const ids = rows.map((row) => readRowId(row));
          expect(ids).toEqual([...ids].sort());
          seen.push(...ids);
          after = `'${ids.at(-1)}'`;
        }

        expect(seen).toEqual([...seen].sort());
        expect(seen.map(named).sort(byText)).toEqual(
          Object.keys(OWN_PLEDGES).filter((key) => key !== "quietEnded"),
        );
      });

      it("returns at least one and at most 1000 rows a page, whatever limit is asked for", async () => {
        await inSavepoint(async () => {
          await db.query(
            "insert into public.donor_pledges (tenant_id, donor_id, missionary_id, amount, frequency) select $1, $2, $3, 100, 'monthly' from generate_series(1, 1000)",
            [id.TA, id.dC, id.mA],
          );

          for (const [limit, count] of [
            ["null", 1000],
            ["5000", 1000],
            ["0", 1],
            ["-4", 1],
          ] as const) {
            await expect(
              pledgeRows(who.worker, `p_limit => ${limit}`),
            ).resolves.toHaveLength(count);
          }

          const first = await pledgeRows(who.worker);

          await expect(
            pledgeRows(
              who.worker,
              `p_after_id => '${readRowId(first.at(-1))}'`,
            ),
          ).resolves.toHaveLength(8);
        });
      });

      it("keeps the same login's ministries in two organizations apart, and another worker's pledges out", async () => {
        const inB = await pledgeRows(who.workerInB);

        expect(labels(inB)).toEqual(["namedInB"]);
        expect(labels(inB, "donor_id")).toEqual(["dAB"]);

        const other = await pledgeRows(who.worker2);

        expect(labels(other)).toEqual(["pl2"]);
        expect(labels(other, "donor_id")).toEqual([null]);
      });

      it("refuses everyone who is not an active worker of the request's organization", async () => {
        const call = "select * from public.missionary_own_pledge_rows()";

        for (const person of [
          who.donorA,
          who.staff,
          who.staffInB,
          who.workerForged,
          who.noScope,
          who.nobody,
        ]) {
          await expect(
            queryAs("authenticated", person, call),
          ).resolves.toMatchObject({ rows: [], code: "42501" });
        }

        for (const role of ["anon", "service_role", "tenant_guard"]) {
          await expect(queryAs(role, who.worker, call)).resolves.toMatchObject({
            rows: [],
            code: "42501",
            message: DENIED,
          });
        }

        await inSavepoint(async () => {
          await db.query(
            "update public.tenants set status = 'suspended' where id = $1",
            [id.TA],
          );
          await expect(
            queryAs("authenticated", who.worker, call),
          ).resolves.toMatchObject({ rows: [], code: "42501" });
        });
      });
    });

    describe("donor_own_record", () => {
      const call = "select * from public.donor_own_record()";

      it("returns the signed-in donor's own profile fields, with the payment customer as a yes or no", async () => {
        for (const [person, donor, configured] of [
          [who.donorA, id.dA, true],
          [who.donorC, id.dC, false],
          [who.donor2, id.d2, false],
          [who.donorAinB, id.dAB, true],
        ] as const) {
          const stored = await db.query(
            `select ${DONOR_FIELDS.join(", ")} from public.donors where id = $1`,
            [donor],
          );

          const rows = await read(person, call);

          expect(rows).toEqual([
            {
              ...readRow(stored.rows[0]),
              stripe_customer_configured: configured,
            },
          ]);
          expect(Object.keys(readRow(rows[0]))).toEqual([
            ...DONOR_FIELDS,
            "stripe_customer_configured",
          ]);
          expect(JSON.stringify(rows)).not.toMatch(/cus_|staff note|staff tag/);
        }
      });

      it("returns no row for a donor login without a donor record", async () => {
        await inSavepoint(async () => {
          await db.query(
            "delete from public.account_links where user_id = $1 and tenant_id = $2",
            [id.UDA, id.TA],
          );
          await expect(read(who.donorA, call)).resolves.toEqual([]);
          expect(labels(await read(who.donorAinB, call))).toEqual(["dAB"]);
        });
      });

      it("refuses a login with more than one donor record, by name", async () => {
        await inSavepoint(async () => {
          await db.query(
            "alter table public.donors drop constraint donors_tenant_id_party_id_key cascade",
          );
          await db.query(
            "insert into public.donors (tenant_id, party_id, name, email) values ($1, $2, 'Twin', $3)",
            [id.TA, id.pDA, `acc2671-twin-${id.dA}@example.test`],
          );
          await expect(
            queryAs("authenticated", who.donorA, call),
          ).resolves.toMatchObject({ rows: [], code: "21000" });
        });
      });

      it("refuses everyone who is not an active donor of the request's organization", async () => {
        for (const person of [
          who.worker,
          who.staff,
          who.staffInB,
          who.donorAforged,
          who.noScope,
          who.nobody,
        ]) {
          await expect(
            queryAs("authenticated", person, call),
          ).resolves.toMatchObject({ rows: [], code: "42501" });
        }

        for (const role of ["anon", "service_role", "tenant_guard"]) {
          await expect(queryAs(role, who.donorA, call)).resolves.toMatchObject({
            rows: [],
            code: "42501",
            message: DENIED,
          });
        }

        await inSavepoint(async () => {
          await db.query(
            "update public.tenants set status = 'suspended' where id = $1",
            [id.TA],
          );
          await expect(
            queryAs("authenticated", who.donorA, call),
          ).resolves.toMatchObject({ rows: [], code: "42501" });
          expect(labels(await read(who.donorAinB, call))).toEqual(["dAB"]);
        });
      });
    });

    describe("the own-donor policies", () => {
      const STAFF_ONLY = `alter policy "donors owner or staff select" on public.donors
        using (tenant_id = (select authz.current_tenant_id()) and (select authz.staff_read()))`;

      async function writes() {
        const insertFor = (tenant: string, donor: string) =>
          `insert into public.donor_feed_preferences (tenant_id, donor_id, follow_org) values ('${tenant}', '${donor}', false) returning donor_id`;

        const updateOf = (row: string) =>
          `update public.donor_feed_preferences set follow_org = false where id = '${row}' returning id`;

        await inSavepoint(async () => {
          await expect(read(who.donorA, updateOf(id.pfA))).resolves.toEqual([
            { id: id.pfA },
          ]);

          for (const row of [id.pfC, id.pf2, id.pfB]) {
            await expect(read(who.donorA, updateOf(row))).resolves.toEqual([]);
          }

          await expect(
            queryAs(
              "authenticated",
              who.donorA,
              `update public.donor_feed_preferences set donor_id = '${id.dC}' where id = '${id.pfA}'`,
            ),
          ).resolves.toMatchObject({ code: "42501" });

          await db.query(
            "delete from public.donor_feed_preferences where tenant_id in ($1, $2)",
            [id.TA, id.TB],
          );
          await expect(
            read(who.donorA, insertFor(id.TA, id.dA)),
          ).resolves.toEqual([{ donor_id: id.dA }]);

          for (const [person, tenant, donor] of [
            [who.donorA, id.TA, id.dC],
            [who.donorA, id.TA, id.dAB],
            [who.donorA, id.TB, id.dAB],
            [who.donorAinB, id.TB, id.dA],
            [who.worker, id.TA, id.dA],
            [who.staff, id.TA, id.dA],
          ] as const) {
            await expect(
              queryAs("authenticated", person, insertFor(tenant, donor)),
            ).resolves.toMatchObject({ code: "42501" });
          }
        });
      }

      it("each caller reads and writes only their own rows, and these policies do not depend on the policy on donors", async () => {
        for (const person of people) {
          await expect(visible(who[person]), person).resolves.toEqual(
            expected[person],
          );
        }

        await writes();

        await inSavepoint(async () => {
          await db.query(STAFF_ONLY);
          await expect(
            read(who.donorA, "select id from public.donors"),
          ).resolves.toEqual([]);

          for (const person of people) {
            await expect(visible(who[person]), person).resolves.toEqual(
              expected[person],
            );
          }

          await writes();
        });
      });

      it("caller_donor_ids answers for the request's organization only, so a row that names the login's donor from another one stays hidden", async () => {
        const call = "select authz.caller_donor_ids() as id";

        expect(labels(await read(who.donorA, call))).toEqual(["dA"]);
        expect(labels(await read(who.donorAinB, call))).toEqual(["dAB"]);
        await expect(read(who.donorAforged, call)).resolves.toEqual([]);
        await expect(read(who.noScope, call)).resolves.toEqual([]);
        await expect(read(who.nobody, call)).resolves.toEqual([]);
        await expect(read(who.staff, call)).resolves.toEqual([]);

        for (const role of ["anon", "service_role", "tenant_guard"]) {
          await expect(queryAs(role, who.donorA, call)).resolves.toMatchObject({
            rows: [],
            code: "42501",
          });
        }

        await inSavepoint(async () => {
          await db.query(
            "insert into public.follows (tenant_id, donor_id, ministry_assignment_id) values ($1, $2, $3)",
            [id.TA, id.dAB, id.m2],
          );
          await db.query("delete from public.follows where id = $1", [id.f2]);
          await expect(visible(who.donorA)).resolves.toEqual(expected.donorA);
          expect(
            labels(
              await read(who.donorA, "select donor_id from public.follows"),
              "donor_id",
            ),
          ).toEqual(["dA"]);
        });
      });
    });

    describe("the catalog", () => {
      const PLEDGE_READER =
        "public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer)";

      const FUNCTIONS = [
        "authz.caller_donor_ids()",
        "public.donor_own_record()",
        PLEDGE_READER,
      ];

      const POLICIES = `select tablename, policyname, roles::text, cmd, permissive, qual, with_check
        from pg_policies
       where schemaname = 'public'
         and tablename in ('donor_feed_preferences', 'follows', 'posts', 'donors', 'donor_pledges')
       order by tablename, policyname`;

      async function committed() {
        const { rows } = await db.query(checkSql(UP));

        return readBoolean(readColumn(rows[0], "committed"));
      }

      it("gives each function to signed-in callers only, owned by postgres with a fixed search path", async () => {
        const { rows } = await db.query(
          `select f as name, p.prosecdef, pg_get_userbyid(p.proowner)::text as owner, p.proconfig, p.provolatile::text as volatility,
                  (select array_agg(pg_get_userbyid(a.grantee)::text || ':' || a.privilege_type order by pg_get_userbyid(a.grantee)::text collate "C")
                     from aclexplode(p.proacl) as a) as acl
             from unnest($1::text[]) with ordinality as u(f, o)
             join pg_proc as p on p.oid = f::regprocedure
            order by o`,
          [FUNCTIONS],
        );

        expect(rows).toEqual(
          FUNCTIONS.map((name) => ({
            name,
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
            volatility: "s",
            acl: ["authenticated:EXECUTE", "postgres:EXECUTE"],
          })),
        );
      });

      it("a second run changes nothing, the rollback removes only this change, and the recovery check follows each step", async () => {
        await inSavepoint(async () => {
          const current = readRows((await db.query(POLICIES)).rows);
          await db.query(migrationBody(REOPEN_DIRECT_READS));
          await db.query(migrationBody(LATER_DOWN));
          const before = readRows((await db.query(POLICIES)).rows);

          const partnerPanel = await db.query(
            "select pg_get_functiondef($1::regprocedure) as definition",
            [PLEDGE_READER],
          );

          await expect(committed()).resolves.toBe(true);
          await db.query(migrationBody(UP));
          await expect(committed()).resolves.toBe(true);
          expect((await db.query(POLICIES)).rows).toEqual(before);

          await db.query(migrationBody(DOWN));
          await expect(committed()).resolves.toBe(false);

          const gone = await db.query(
            "select to_regprocedure(f) is null as gone from unnest($1::text[]) as f",
            [FUNCTIONS],
          );

          expect(gone.rows).toEqual(FUNCTIONS.map(() => ({ gone: true })));

          const after = readRows((await db.query(POLICIES)).rows);

          expect(JSON.stringify(after)).not.toContain("caller_donor_ids");
          expect(
            after
              .filter(
                (row, at) =>
                  row.qual !== before[at]?.qual ||
                  row.with_check !== before[at]?.with_check,
              )
              .map(
                (row) =>
                  `${readText(row.tablename)}: ${readText(row.policyname)}`,
              ),
          ).toEqual([
            "donor_feed_preferences: donor_feed_preferences_own_insert",
            "donor_feed_preferences: donor_feed_preferences_own_select",
            "donor_feed_preferences: donor_feed_preferences_own_update",
            "follows: tenant scoped own or staff read",
            "posts: posts tenant read",
          ]);
          expect(
            after.map(({ qual: _qual, with_check: _check, ...rest }) => rest),
          ).toEqual(
            before.map(({ qual: _qual, with_check: _check, ...rest }) => rest),
          );

          for (const person of people) {
            await expect(visible(who[person]), person).resolves.toEqual(
              expected[person],
            );
          }

          await db.query(migrationBody(UP));
          await expect(committed()).resolves.toBe(true);
          expect((await db.query(POLICIES)).rows).toEqual(before);

          await db.query(
            readText(readColumn(partnerPanel.rows[0], "definition")),
          );
          await db.query(migrationBody(LATER_UP));
          await db.query(migrationBody(CLOSE_DIRECT_READS));
          expect((await db.query(POLICIES)).rows).toEqual(current);
        });
      });
    });
  },
);
