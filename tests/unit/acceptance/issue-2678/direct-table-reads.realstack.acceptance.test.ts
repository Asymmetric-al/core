import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  readCommand,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  giftIntake,
  giftOf,
  pay,
  paymentIntent,
  person,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest1-harness";
import {
  DIRECT_READS_SQL,
  evaluateDirectReads,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";
import { checkSql } from "./harness";

const FORWARD =
  "supabase/migrations/20270323010000_al2671_narrow_unused_direct_table_reads.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270323010000_al2671_narrow_unused_direct_table_reads.sql";

const LOCKED = {
  posted_gifts: ["donor_id"],
  donor_pledges: ["stripe_payment_method_id"],
  gift_receipt_facts: ["donor_id", "donor_legal_name", "donor_address"],
} as const;

const NEVER_GRANTED = [
  "issuer_tax_id",
  "lines_snapshot",
  "disclosure",
  "dating_fact_id",
  "dating_fact_revision",
  "dating_fact_source_digest",
];

const LOCKED_TABLES = ["posted_gifts", "donor_pledges", "gift_receipt_facts"];

const FIGURES = {
  A: { legacy: 4100, posted: 10_300, pledge: 1100 },
  B: { legacy: 5200, posted: 20_600, pledge: 2700 },
} as const;

const PAID_AT = Date.UTC(2026, 5, 15, 12) / 1000;

const TENANT = "tenant_id = (SELECT authz.current_tenant_id())";

const DONOR_BRANCH = `((SELECT authz.assignment_is('donor'::authz.membership_role)) AND donor_id IN (
  SELECT d.id FROM public.donors d WHERE d.${TENANT}))`;

const MISSIONARY_BRANCH =
  "((SELECT authz.assignment_is('missionary'::authz.membership_role)) AND missionary_id IN (SELECT authz.caller_missionary_ids()))";

const withBranches = (table: string, policy: string, ...branches: string[]) =>
  `ALTER POLICY "${policy}" ON public.${table} USING (${TENANT} AND (${["(SELECT authz.staff_read())", ...branches].join(" OR ")}))`;

const WIDENED: [string, string, string[]][] = [
  ...Object.entries(LOCKED).flatMap(([table, names]) =>
    names.map((column): [string, string, string[]] => [
      `a grant of ${table} ${column}`,
      `GRANT SELECT (${column}) ON public.${table} TO authenticated`,
      [`LOCKED_READ_COLUMN_GRANTED ${table}`],
    ]),
  ),
  ...(["posted_gifts", "donor_pledges"] as const).map(
    (table): [string, string, string[]] => [
      `a table grant of ${table}`,
      `GRANT SELECT ON public.${table} TO authenticated`,
      [`LOCKED_READ_COLUMN_GRANTED ${table}`],
    ],
  ),
  [
    "a grant to PUBLIC",
    "GRANT SELECT (donor_id) ON public.posted_gifts TO PUBLIC",
    ["LOCKED_READ_COLUMN_GRANTED posted_gifts"],
  ],
  [
    "a donor branch on donations",
    withBranches("donations", "donations owner or staff select", DONOR_BRANCH),
    ["DIRECT_READ_WIDENED donations"],
  ],
  [
    "a missionary branch on donations",
    withBranches(
      "donations",
      "donations owner or staff select",
      MISSIONARY_BRANCH,
    ),
    ["DIRECT_READ_WIDENED donations"],
  ],
  [
    "a donor branch on donor_activities",
    withBranches(
      "donor_activities",
      "donor activities owner or staff select",
      DONOR_BRANCH,
    ),
    ["DIRECT_READ_WIDENED donor_activities"],
  ],
  [
    "a donor branch on donor_pledges",
    withBranches(
      "donor_pledges",
      "donor pledges owner or staff select",
      DONOR_BRANCH,
      MISSIONARY_BRANCH,
    ),
    ["DIRECT_READ_WIDENED donor_pledges"],
  ],
];

type Label = keyof typeof FIGURES;

type Member = Staff & { record: string };

type Organization = {
  side: Side;
  donor: Member;
  missionary: Member;
  mobilizer: Staff;
  finance: Staff;
  admin: Staff;
  legacyGift: string;
  onlineGift: string;
  postedGift: string;
  pledge: string;
  activity: string;
};

function body(file: string) {
  const text = readFileSync(file, "utf-8");
  const start = text.indexOf("\nBEGIN;\n");
  const end = text.lastIndexOf("\nCOMMIT;");

  if (start === -1 || end < start) {
    throw new Error(`${file} does not run its own transaction`);
  }

  return text.slice(start + "\nBEGIN;\n".length, end);
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: donations, activity, pledges, posted gifts and receipt facts are read directly by staff, and by everyone else through the gated readers",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let organizations: Record<Label, Organization>;

    const each = () => [organizations.A, organizations.B];

    async function id(sql: string, params: unknown[]) {
      return readRowId((await db.query(sql, params)).rows[0]);
    }

    async function member(
      side: Side,
      kind: "donor" | "missionary",
      email: string,
    ): Promise<Member> {
      const actor = await person(db, side, {
        link: true,
        donor: kind === "donor",
        worker: kind === "missionary",
        partyName: `Fixture ${kind}`,
        donorName: "Ada Fixture",
        donorEmail: email,
      });

      const assignment = await id(
        "insert into authz.memberships (tenant_id, user_id, role) values ($1, $2, $3) returning id",
        [side.tenant, actor.user, kind],
      );

      return {
        user: actor.user,
        tenant: side.tenant,
        assignment,
        record: readText(kind === "donor" ? actor.donor : actor.worker),
      };
    }

    async function organization(
      side: Side,
      figures: (typeof FIGURES)[Label],
    ): Promise<Organization> {
      await db.query(
        "update public.legal_entities set tax_id = '99-0011223' where id = $1",
        [side.entity],
      );

      const email = uniqueEmail("direct");
      const donor = await member(side, "donor", email);

      const missionary = await member(
        side,
        "missionary",
        uniqueEmail("worker"),
      );

      await db.query(
        `update public.donors
            set ministry_assignment_id = $2,
                giving_preferences = coalesce(giving_preferences, '{}') || '{"defaultAnonymousToRecipient": false}'
          where id = $1`,
        [donor.record, missionary.record],
      );

      const finance = await staff(db, side, "finance");

      const legacyGift = await id(
        `insert into public.donations (tenant_id, donor_id, missionary_id, amount, currency, status, gift_date, notes)
         values ($1, $2, $3, $4, 'usd', 'completed', '2026-05-10', 'Fixture note') returning id`,
        [side.tenant, donor.record, missionary.record, figures.legacy],
      );

      const pledge = await id(
        `insert into public.donor_pledges
           (tenant_id, donor_id, missionary_id, amount, frequency, status, stripe_payment_method_id)
         values ($1, $2, $3, $4, 'monthly', 'active', $5) returning id`,
        [
          side.tenant,
          donor.record,
          missionary.record,
          figures.pledge,
          `pm_${randomUUID()}`,
        ],
      );

      const activity = await id(
        `insert into public.donor_activities (tenant_id, donor_id, type, title, description, note)
         values ($1, $2, 'note', 'Fixture activity', 'Fixture description', 'Fixture note') returning id`,
        [side.tenant, donor.record],
      );

      const intake = await giftIntake(db, side, {
        lines: [{ amount: figures.posted, missionary: missionary.record }],
        contact: {
          email,
          first: "Ada",
          last: "Fixture",
          address: {
            line1: "1 Fixture Street",
            city: "Springfield",
            region: "IL",
            postal_code: "62701",
            country: "US",
          },
        },
      });

      await pay(db, intake, paymentIntent(), PAID_AT);
      const staged = readStagedGift(await giftOf(db, intake.donationId));
      expect(staged.donor_id).toBe(donor.record);

      const revision = await db.query(
        "select updated_at::text as revision from public.staged_gifts where id = $1",
        [staged.id],
      );

      const posted = await asCaller(
        db,
        finance,
        "select public.approve_and_post_staged_gift($1, $2, $3, $4, 'Direct reads fixture') as r",
        [
          side.tenant,
          staged.id,
          readText(readRow(revision.rows[0]).revision),
          randomUUID(),
        ],
      );

      expect(posted.ok, posted.message).toBe(true);

      return {
        side,
        donor,
        missionary,
        mobilizer: await staff(db, side, "mobilizer"),
        finance,
        admin: await staff(db, side, "admin"),
        legacyGift,
        onlineGift: intake.donationId,
        postedGift: readText(readCommand(posted.rows[0]).posted_gift_id),
        pledge,
        activity,
      };
    }

    async function rows(who: Staff, sql: string, params: unknown[] = []) {
      const answer = await asCaller(db, who, sql, params);
      expect(answer.ok, `${sql}: ${answer.code} ${answer.message}`).toBe(true);

      return answer.rows;
    }

    async function outcome(who: Staff, sql: string) {
      const { ok, code, rows: found } = await asCaller(db, who, sql);

      return { ok, code, rows: found };
    }

    const REFUSED = { ok: false, code: "42501", rows: [] };

    const ids = async (who: Staff, table: string) =>
      (await rows(who, `select id from public.${table}`)).map(readRowId).sort();

    async function columns(table: string) {
      const { rows: found } = await db.query(
        `select attname::text as name from pg_catalog.pg_attribute
          where attrelid = $1::regclass and attnum > 0 and not attisdropped order by attnum`,
        [`public.${table}`],
      );

      return readRows(found).map((row) => readText(row.name));
    }

    async function readerAnswers() {
      const answers = new Map<string, unknown[]>();

      for (const [label, org] of Object.entries(organizations)) {
        const calls = {
          donor: [
            org.donor,
            [
              "select * from public.donor_own_lifetime()",
              "select * from public.donor_own_giving_years()",
              "select * from public.donor_own_gift_page()",
              "select public.donor_own_donations() as donations",
              "select public.donor_own_pledges() as pledges",
            ],
          ],
          missionary: [
            org.missionary,
            [
              "select * from public.missionary_own_legacy_gifts()",
              `select * from public.missionary_own_donor_activities(array['${org.donor.record}']::uuid[])`,
              "select id, donor_id, amount, status from public.donor_pledges",
            ],
          ],
          ...Object.fromEntries(
            (["mobilizer", "finance", "admin"] as const).map((kind) => [
              kind,
              [
                org[kind],
                [
                  "select * from public.staff_contributions_summary()",
                  "select * from public.staff_posted_lines_page()",
                  "select id, amount, missionary_id, status from public.donations order by id",
                  "select id, type, title, description from public.donor_activities order by id",
                  "select id, donor_id, amount, status from public.donor_pledges order by id",
                  "select id, donation_id, amount, posted_at from public.posted_gifts order by id",
                ],
              ],
            ]),
          ),
        } satisfies Record<string, [Staff, string[]]>;

        for (const [caller, [who, statements]] of Object.entries(calls)) {
          for (const sql of statements) {
            answers.set(`${label} ${caller}: ${sql}`, await rows(who, sql));
          }
        }
      }

      return answers;
    }

    async function catalog() {
      await role(db, null);

      const { rows: found } = await db.query(
        `with tables as (
           select unnest(array['donations', 'donor_activities', 'donor_pledges', 'posted_gifts', 'gift_receipt_facts']) as name
         )
         select 'policy ' || p.tablename || ' ' || p.policyname as key,
                concat_ws(' | ', p.permissive, p.roles::text, p.cmd, p.qual, p.with_check) as value
           from pg_catalog.pg_policies p join tables t on t.name = p.tablename
          where p.schemaname = 'public'
         union all
         select 'table ' || c.relname || ' ' || a.grantee::regrole::text || ' ' || a.privilege_type,
                a.grantor::regrole::text || ' ' || a.is_grantable::text
           from tables t join pg_catalog.pg_class c on c.oid = ('public.' || t.name)::regclass
          cross join lateral aclexplode(c.relacl) a
         union all
         select 'column ' || c.relname || '.' || att.attname || ' ' || a.grantee::regrole::text || ' ' || a.privilege_type,
                a.grantor::regrole::text || ' ' || a.is_grantable::text
           from tables t join pg_catalog.pg_class c on c.oid = ('public.' || t.name)::regclass
           join pg_catalog.pg_attribute att on att.attrelid = c.oid and att.attnum > 0 and not att.attisdropped
          cross join lateral aclexplode(att.attacl) a`,
      );

      return Object.fromEntries(
        readRows(found).map((row) => [readText(row.key), row.value]),
      );
    }

    async function committed() {
      await role(db, null);

      return readRow((await db.query(checkSql(FORWARD))).rows[0]).committed;
    }

    async function after<T>(sql: string, run: () => Promise<T>) {
      await role(db, null);
      await db.query("savepoint changed_reads");

      try {
        await db.query(sql);

        return await run();
      } finally {
        await db.query("rollback to savepoint changed_reads");
      }
    }

    const withEarlierReads = <T>(run: () => Promise<T>) =>
      after(body(ROLLBACK), run);

    async function gateFindings() {
      const { rows: found } = await db.query(DIRECT_READS_SQL);

      return z
        .array(z.looseObject({ code: z.string(), table: z.string() }))
        .parse(evaluateDirectReads(readRow(found[0]).snapshot))
        .map((failure) => `${failure.code} ${failure.table}`);
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      const fx = await seedTwoTenants(db);
      organizations = {
        A: await organization(fx.A, FIGURES.A),
        B: await organization(fx.B, FIGURES.B),
      };
    }, 240_000);

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    it.each(["donations", "donor_activities", "donor_pledges"])(
      "%s: a donor's direct read answers no row, and staff of the same organization read the donor's rows",
      async (table) => {
        for (const org of each()) {
          const own = {
            donations: [org.legacyGift, org.onlineGift].sort(),
            donor_activities: [org.activity],
            donor_pledges: [org.pledge],
          }[table];

          await expect(ids(org.donor, table)).resolves.toEqual([]);

          for (const reader of [org.mobilizer, org.finance, org.admin]) {
            await expect(ids(reader, table)).resolves.toEqual(own);
          }
        }
      },
    );

    it("a missionary's direct read of donations and donor_activities answers no row, and of donor_pledges answers the pledges to them in this organization", async () => {
      for (const org of each()) {
        await expect(ids(org.missionary, "donations")).resolves.toEqual([]);
        await expect(ids(org.missionary, "donor_activities")).resolves.toEqual(
          [],
        );
        await expect(ids(org.missionary, "donor_pledges")).resolves.toEqual([
          org.pledge,
        ]);
      }
    });

    it.each(
      Object.entries(LOCKED).flatMap(([table, names]) =>
        names.map((column) => ({ table, column })),
      ),
    )(
      "$table $column is not granted: no signed-in caller selects it, filters on it or sorts by it",
      async ({ table, column }) => {
        for (const org of each()) {
          for (const reader of [
            org.mobilizer,
            org.finance,
            org.admin,
            org.donor,
            org.missionary,
          ]) {
            for (const sql of [
              `select ${column} from public.${table}`,
              `select id from public.${table} where ${column} is not null`,
              `select id from public.${table} order by ${column}`,
            ]) {
              await expect(outcome(reader, sql), sql).resolves.toEqual(REFUSED);
            }
          }
        }
      },
    );

    it.each(LOCKED_TABLES)(
      "%s: every other granted column still reads the stored value for staff, and a whole-row read is refused",
      async (table) => {
        const withheld = new Set<string>([
          ...NEVER_GRANTED,
          ...Object.entries(LOCKED).flatMap(([name, names]) =>
            name === table ? names : [],
          ),
        ]);

        const readable = (await columns(table)).filter(
          (name) => !withheld.has(name),
        );

        for (const org of each()) {
          const read = `select ${readable.join(", ")} from public.${table} where tenant_id = $1 order by id`;
          await role(db, null);
          const stored = await db.query(read, [org.side.tenant]);
          expect(stored.rows).toHaveLength(1);

          for (const reader of [org.mobilizer, org.finance, org.admin]) {
            await expect(
              rows(reader, read, [org.side.tenant]),
            ).resolves.toEqual(stored.rows);
            await expect(
              outcome(reader, `select * from public.${table}`),
            ).resolves.toEqual(REFUSED);
          }
        }
      },
    );

    it("the gated readers answer each donor and missionary their own giving, and staff the organization's totals", async () => {
      for (const label of ["A", "B"] as const) {
        const org = organizations[label];
        const { legacy, posted, pledge } = FIGURES[label];

        await expect(
          rows(
            org.donor,
            "select given_cents::int as given, gift_count::int as gifts from public.donor_own_lifetime()",
          ),
        ).resolves.toEqual([{ given: legacy + posted, gifts: 2 }]);

        const [own] = await rows(
          org.donor,
          "select jsonb_path_query_array(public.donor_own_pledges(), '$[*].amount') as amounts",
        );

        expect(own).toEqual({ amounts: [pledge] });

        await expect(
          rows(
            org.missionary,
            "select id, amount::int as amount from public.missionary_own_legacy_gifts()",
          ),
        ).resolves.toEqual([{ id: org.legacyGift, amount: legacy }]);

        for (const reader of [org.mobilizer, org.finance, org.admin]) {
          await expect(
            rows(
              reader,
              "select total_received::int as received, successful_count::int as gifts from public.staff_contributions_summary()",
            ),
          ).resolves.toEqual([{ received: legacy + posted, gifts: 2 }]);

          await expect(
            rows(
              reader,
              "select posted_gift_id, donor_id, effective_amount_cents::int as cents from public.staff_posted_lines_page()",
            ),
          ).resolves.toEqual([
            {
              posted_gift_id: org.postedGift,
              donor_id: org.donor.record,
              cents: posted,
            },
          ]);
        }
      }
    });

    it("every reader and every staff total answers exactly what it answered under the earlier policies and grants", async () => {
      const now = await readerAnswers();
      const before = await withEarlierReads(readerAnswers);

      expect(now.size).toBe(52);
      expect([...now].filter(([, answer]) => answer.length === 0)).toEqual([]);
      expect(now).toEqual(before);
    });

    it("the catalog gate finds nothing here, and every column and policy under the earlier reads", async () => {
      await expect(after("select 1", gateFindings)).resolves.toEqual([]);
      await expect(withEarlierReads(gateFindings)).resolves.toEqual([
        "LOCKED_READ_COLUMN_GRANTED donor_pledges",
        ...LOCKED.gift_receipt_facts.map(
          () => "LOCKED_READ_COLUMN_GRANTED gift_receipt_facts",
        ),
        "LOCKED_READ_COLUMN_GRANTED posted_gifts",
        "DIRECT_READ_WIDENED donations",
        "DIRECT_READ_WIDENED donor_activities",
        "DIRECT_READ_WIDENED donor_pledges",
      ]);
    });

    it.each(WIDENED)(
      "the catalog gate names %s",
      async (_title, sql, found) => {
        await expect(after(sql, gateFindings)).resolves.toEqual(found);
      },
    );

    it("the rollback restores the earlier reads and the forward file, run once more and again, returns to this catalog; the recovery check follows both", async () => {
      const current = await catalog();
      await expect(committed()).resolves.toBe(true);

      await withEarlierReads(async () => {
        await expect(committed()).resolves.toBe(false);
        const earlier = await catalog();

        for (const table of [
          "donations",
          "donor_activities",
          "donor_pledges",
        ]) {
          const policy = Object.entries(earlier).find(
            ([key]) =>
              key.startsWith(`policy ${table} `) &&
              key.endsWith("owner or staff select"),
          );

          expect(policy?.[1], table).toContain("'donor'");
        }

        for (const table of ["posted_gifts", "donor_pledges"]) {
          expect(earlier).toHaveProperty(
            [`table ${table} authenticated SELECT`],
            "postgres false",
          );
          expect(
            Object.keys(earlier).filter((key) =>
              key.startsWith(`column ${table}.`),
            ),
          ).toEqual([]);
        }

        for (const org of each()) {
          await expect(ids(org.donor, "donor_pledges")).resolves.toEqual([
            org.pledge,
          ]);
        }

        for (const _run of ["once more", "again"]) {
          await role(db, null);
          await db.query(body(FORWARD));
          await expect(committed()).resolves.toBe(true);
          await expect(catalog()).resolves.toEqual(current);
        }
      });
    });
  },
);
