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
  LOCKED_READ_COLUMNS,
  STAFF_ONLY_READS,
  evaluateDirectReads,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";
import { CLOSE_DIRECT_READS, REOPEN_DIRECT_READS } from "./close-direct-reads";
import { checkSql } from "./harness";

const NARROWED = "20270323010000_al2671_narrow_unused_direct_table_reads.sql";

const FORWARD = [`supabase/migrations/${NARROWED}`, CLOSE_DIRECT_READS];

const ROLLBACK = [
  REOPEN_DIRECT_READS,
  `supabase/migrations/rollback_${NARROWED}`,
];

const LOCKED = LOCKED_READ_COLUMNS.map((name) => {
  const [table = "", column = ""] = name.split(".");

  return { table, column };
});

const LOCKED_TABLES = [...new Set(LOCKED.map(({ table }) => table))];

const ALREADY_LOCKED = new Set([
  "donor_pledges.stripe_payment_method_id",
  "gift_receipt_facts.donor_address",
  "gift_receipt_facts.donor_id",
  "gift_receipt_facts.donor_legal_name",
  "posted_gift_entries.entry_reason",
  "posted_gifts.donor_id",
]);

const RETIRED_FUNCTIONS = [
  "private.giving_report_population(uuid,date,date)",
  "private.giving_report_request(text,date,date,jsonb,integer)",
  "private.giving_report_rows(uuid,text,date,date,text,boolean,boolean,boolean)",
  "public.crm_missionary_labels(uuid,uuid[])",
  "public.staff_giving_report(text,date,date,jsonb,text,integer)",
  "public.staff_giving_report_members(text,text,text,date,date,jsonb,text,uuid,integer)",
];

const PLEDGE_READER =
  "public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer)";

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
  ...LOCKED.map(({ table, column }): [string, string, string[]] => [
    `a grant of ${table} ${column}`,
    `GRANT SELECT (${column}) ON public.${table} TO authenticated`,
    [`LOCKED_READ_COLUMN_GRANTED ${table}`],
  ]),
  ...LOCKED_TABLES.map((name): [string, string, string[]] => [
    `a table grant of ${name}`,
    `GRANT SELECT ON public.${name} TO authenticated`,
    LOCKED.filter(({ table }) => table === name).map(
      ({ table }) => `LOCKED_READ_COLUMN_GRANTED ${table}`,
    ),
  ]),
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
    ),
    ["DIRECT_READ_WIDENED donor_pledges"],
  ],
  [
    "a missionary branch on donor_pledges",
    withBranches(
      "donor_pledges",
      "donor pledges owner or staff select",
      MISSIONARY_BRANCH,
    ),
    ["DIRECT_READ_WIDENED donor_pledges"],
  ],
  [
    "a donor branch on donors",
    withBranches(
      "donors",
      "donors owner or staff select",
      "((SELECT authz.assignment_is('donor'::authz.membership_role)) AND id IN (SELECT authz.caller_donor_ids()))",
    ),
    ["DIRECT_READ_WIDENED donors"],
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
  "AL-2671: donors, gifts, activity, pledges, receipt facts and mail records are read directly by staff, and by everyone else through the gated readers",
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
      const postedGift = readText(readCommand(posted.rows[0]).posted_gift_id);
      await role(db, null);

      for (const [kind, sign] of [
        ["refund_reversal", -1],
        ["refund_reinstatement", 1],
      ] as const) {
        await db.query(
          `insert into public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
           select l.tenant_id, l.posted_gift_id, l.id, l.legal_entity_id, l.currency, $2, $3, $2
             from public.posted_gift_lines l where l.posted_gift_id = $1`,
          [postedGift, kind, sign * 100],
        );
      }

      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.email_send_logs
           (tenant_id, idempotency_key, correlation_id, status, purpose, source_kind, source_id,
            staged_gift_id, recipient_kind, recipient_id, consent, request_digest)
         values ($1, $2::text, $2::text, 'sent', 'receipt', 'staged_gift', $3, $3, 'donor', $4, '{}', repeat('a', 64))`,
        [side.tenant, randomUUID(), staged.id, donor.record],
      );
      await db.query("set local session_replication_role = origin");

      return {
        side,
        donor,
        missionary,
        mobilizer: await staff(db, side, "mobilizer"),
        finance,
        admin: await staff(db, side, "admin"),
        legacyGift,
        onlineGift: intake.donationId,
        postedGift,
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

    async function granted(table: string) {
      await role(db, null);

      const { rows: found } = await db.query(
        `select attname::text as name from pg_catalog.pg_attribute
          where attrelid = $1::regclass and attnum > 0 and not attisdropped
            and has_column_privilege('authenticated', attrelid, attnum, 'SELECT')
          order by attnum`,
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
              "select * from public.donor_own_record()",
            ],
          ],
          missionary: [
            org.missionary,
            [
              "select * from public.missionary_own_legacy_gifts()",
              `select * from public.missionary_own_donor_activities(array['${org.donor.record}']::uuid[])`,
              "select id, donor_id, missionary_id, amount, currency, frequency, status, is_current_commitment from public.missionary_own_pledge_rows()",
              "select * from public.missionary_own_partners()",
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
                  "select id, amount, status, missionary_id from public.donor_pledges order by id",
                  "select id, donation_id, amount, posted_at from public.posted_gifts order by id",
                  "select id, amount_delta_cents, entry_number from public.posted_gift_entries order by id",
                  "select id, name, email from public.donors order by id",
                  `select * from public.crm_donor_rows('${org.side.tenant}', 'a') order by id`,
                  `select * from public.crm_donors_list('${org.side.tenant}') order by id`,
                  `select * from public.search_crm_donors('${org.side.tenant}', 'a') order by id`,
                  `select * from public.crm_relationships_page('${org.side.tenant}', null, null, 'displayName', false, 0, 100, now())`,
                  `select public.staff_home_counts('${org.side.tenant}') as counts`,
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
           select unnest($1::text[]) as name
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
          cross join lateral aclexplode(att.attacl) a
         union all
         select 'function ' || p.oid::regprocedure::text,
                concat_ws(' | ', p.proowner::regrole::text, p.proacl::text, pg_get_functiondef(p.oid))
           from pg_catalog.pg_proc p
          where p.oid = any (array(select to_regprocedure(f) from unnest($2::text[]) f))`,
        [LOCKED_TABLES, [...RETIRED_FUNCTIONS, PLEDGE_READER]],
      );

      return Object.fromEntries(
        readRows(found).map((row) => [readText(row.key), row.value]),
      );
    }

    async function committed() {
      await role(db, null);

      const answers: unknown[] = [];

      for (const file of FORWARD) {
        answers.push(
          readRow((await db.query(checkSql(file))).rows[0]).committed,
        );
      }

      return answers;
    }

    async function after<T>(sql: string, run: () => Promise<T>) {
      await role(db, null);
      await db.query("savepoint changed_reads");

      try {
        await db.query(sql);

        return await run();
      } finally {
        await db.query("rollback to savepoint changed_reads");
        await db.query("release savepoint changed_reads");
      }
    }

    const withEarlierReads = <T>(run: () => Promise<T>) =>
      after(ROLLBACK.map(body).join("\n"), run);

    const beforeTheClosing = <T>(run: () => Promise<T>) =>
      after(body(ROLLBACK[0] ?? ""), run);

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
      await db.query(
        `lock table ${LOCKED_TABLES.map((table) => `public.${table}`).join(", ")} in share update exclusive mode`,
      );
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

    it.each(STAFF_ONLY_READS)(
      "%s: a donor's and a missionary's direct read answers no row, and staff of the same organization read the rows",
      async (table) => {
        for (const org of each()) {
          const own = {
            donations: [org.legacyGift, org.onlineGift].sort(),
            donor_activities: [org.activity],
            donor_pledges: [org.pledge],
            donors: [org.donor.record],
          }[table];

          await expect(ids(org.donor, table)).resolves.toEqual([]);
          await expect(ids(org.missionary, table)).resolves.toEqual([]);

          for (const reader of [org.mobilizer, org.finance, org.admin]) {
            await expect(ids(reader, table)).resolves.toEqual(own);
          }
        }
      },
    );

    it("before the closing, the same donor read their own record and the same missionary the pledges to them, so the reads above can see", async () => {
      await beforeTheClosing(async () => {
        for (const org of each()) {
          await expect(ids(org.donor, "donors")).resolves.toEqual([
            org.donor.record,
          ]);
          await expect(ids(org.missionary, "donor_pledges")).resolves.toEqual([
            org.pledge,
          ]);
        }
      });
    });

    it.each(LOCKED)(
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
      "%s: the closing took the locked columns and no other, staff read every remaining one as before, and a whole-row read is refused",
      async (table) => {
        const now = await granted(table);
        const before = await beforeTheClosing(() => granted(table));

        const taken = LOCKED_READ_COLUMNS.filter(
          (name) => name.startsWith(`${table}.`) && !ALREADY_LOCKED.has(name),
        ).map((name) => name.slice(table.length + 1));

        expect(before.filter((column) => !now.includes(column)).sort()).toEqual(
          taken.sort(),
        );
        expect(now.filter((column) => !before.includes(column))).toEqual([]);

        for (const org of each()) {
          const read = `select ${now.join(", ")} from public.${table} order by id`;

          for (const reader of [org.mobilizer, org.finance, org.admin]) {
            const remaining = await rows(reader, read);
            expect(remaining).not.toEqual([]);
            await expect(
              beforeTheClosing(() => rows(reader, read)),
            ).resolves.toEqual(remaining);
            await expect(
              outcome(reader, `select * from public.${table}`),
            ).resolves.toEqual(REFUSED);
          }
        }
      },
    );

    it("the functions no release calls are gone, and the partner pledge reader has no payment method", async () => {
      await role(db, null);

      const exist = (names: string[]) =>
        db
          .query(
            "select f as name from unnest($1::text[]) f where to_regprocedure(f) is not null",
            [names],
          )
          .then(({ rows: found }) =>
            readRows(found).map((row) => readText(row.name)),
          );

      await expect(exist(RETIRED_FUNCTIONS)).resolves.toEqual([]);
      await expect(
        beforeTheClosing(() => exist(RETIRED_FUNCTIONS)),
      ).resolves.toEqual(RETIRED_FUNCTIONS);

      const { rows: named } = await db.query(
        `select p.oid::regprocedure::text as name from pg_catalog.pg_proc p
          where p.prosrc ~ $1 and p.pronamespace::regnamespace::text !~ '^pg_'`,
        [
          `\\m(${RETIRED_FUNCTIONS.map((name) => /\.(\w+)\(/.exec(name)?.[1]).join("|")})\\M`,
        ],
      );

      expect(named).toEqual([]);

      for (const org of each()) {
        const [row] = await rows(
          org.missionary,
          "select * from public.missionary_own_pledge_rows()",
        );

        expect(row).toMatchObject({ id: org.pledge });
        expect(row).not.toHaveProperty("payment_method");
      }
    });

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

      expect(now.size).toBe(98);
      expect([...now].filter(([, answer]) => answer.length === 0)).toEqual([]);
      expect(now).toEqual(before);
    });

    it("the catalog gate finds nothing here, and every column and policy under the earlier reads", async () => {
      await expect(after("select 1", gateFindings)).resolves.toEqual([]);
      await expect(beforeTheClosing(gateFindings)).resolves.toEqual([
        ...LOCKED.filter(
          ({ table, column }) => !ALREADY_LOCKED.has(`${table}.${column}`),
        ).map(({ table }) => `LOCKED_READ_COLUMN_GRANTED ${table}`),
        "DIRECT_READ_WIDENED donor_pledges",
        "DIRECT_READ_WIDENED donors",
      ]);
      await expect(withEarlierReads(gateFindings)).resolves.toEqual([
        ...LOCKED.filter(({ column }) => column !== "entry_reason").map(
          ({ table }) => `LOCKED_READ_COLUMN_GRANTED ${table}`,
        ),
        ...["donations", "donor_activities", "donor_pledges", "donors"].map(
          (table) => `DIRECT_READ_WIDENED ${table}`,
        ),
      ]);
    });

    it.each(WIDENED)(
      "the catalog gate names %s",
      async (_title, sql, found) => {
        await expect(after(sql, gateFindings)).resolves.toEqual(found);
      },
    );

    it("refuses to replace a changed pledge reader in either direction", async () => {
      const changeReader = async (file: string) => {
        const result = await db.query(
          "select pg_get_functiondef($1::regprocedure) as definition",
          [PLEDGE_READER],
        );

        const definition = readText(readRow(result.rows[0]).definition);
        await expect(
          after(definition.replace("DECLARE", "DECLARE  "), () =>
            db.query(body(file)),
          ),
        ).rejects.toThrow(`Unexpected definition of ${PLEDGE_READER}`);
      };

      await role(db, null);
      await changeReader(REOPEN_DIRECT_READS);
      await beforeTheClosing(() => changeReader(CLOSE_DIRECT_READS));
    });

    it.each([
      [
        `REVOKE EXECUTE ON FUNCTION ${PLEDGE_READER} FROM authenticated`,
        "Unexpected definition",
      ],
      [
        `GRANT EXECUTE ON FUNCTION ${PLEDGE_READER} TO anon`,
        "Unexpected definition",
      ],
      [
        `ALTER FUNCTION ${PLEDGE_READER} SECURITY INVOKER`,
        "Unexpected definition",
      ],
      [
        `ALTER FUNCTION ${PLEDGE_READER} SET search_path TO public`,
        "Unexpected definition",
      ],
      [
        'ALTER POLICY "donors owner or staff select" ON public.donors USING (false)',
        "Unexpected policy",
      ],
      [
        'ALTER POLICY "donor pledges owner or staff select" ON public.donor_pledges USING (false)',
        "Unexpected policy",
      ],
      [
        'ALTER POLICY "donors owner or staff select" ON public.donors TO service_role',
        "Unexpected policy",
      ],
    ])("preserves the catalog after %s", async (change, message) => {
      const refuses = (file: string) =>
        after(change, async () => {
          const changed = await catalog();
          await expect(after(body(file), catalog)).rejects.toThrow(message);
          await expect(catalog()).resolves.toEqual(changed);
        });

      await refuses(REOPEN_DIRECT_READS);
      await refuses(CLOSE_DIRECT_READS);
      await beforeTheClosing(() => refuses(CLOSE_DIRECT_READS));
    });

    it.each(["donors", "donor_activities"])(
      "preserves narrower SELECT grants on %s",
      async (table) => {
        const error = `Unexpected SELECT grants on public.${table}`;
        await expect(
          after(
            `REVOKE SELECT (id) ON public.${table} FROM authenticated`,
            () => db.query(body(REOPEN_DIRECT_READS)),
          ),
        ).rejects.toThrow(error);
        await beforeTheClosing(async () => {
          await expect(
            after(`REVOKE SELECT ON public.${table} FROM authenticated`, () =>
              db.query(body(CLOSE_DIRECT_READS)),
            ),
          ).rejects.toThrow(error);
        });
      },
    );

    it("accepts the same pledge grants in a different order", async () => {
      const reorder = `REVOKE EXECUTE ON FUNCTION ${PLEDGE_READER} FROM postgres;
        GRANT EXECUTE ON FUNCTION ${PLEDGE_READER} TO postgres`;

      await after(reorder, async () => {
        await db.query(body(REOPEN_DIRECT_READS));
        await db.query(reorder);
        await db.query(body(CLOSE_DIRECT_READS));
        await expect(committed()).resolves.toEqual([true, true]);
      });
    });

    it("can reapply the closing after a missing ledger entry", async () => {
      const current = await catalog();
      await after(body(CLOSE_DIRECT_READS), async () => {
        await expect(committed()).resolves.toEqual([true, true]);
        await expect(catalog()).resolves.toEqual(current);
      });
    });

    it("each rollback restores the reads before its file, and the forward files, run once more, return to this catalog; the recovery checks follow", async () => {
      const current = await catalog();
      await expect(committed()).resolves.toEqual([true, true]);

      const beforeLast = await beforeTheClosing(async () => {
        await expect(committed()).resolves.toEqual([true, false]);

        return await catalog();
      });

      expect(
        Object.keys(beforeLast).filter((key) => key.startsWith("function ")),
      ).toHaveLength(RETIRED_FUNCTIONS.length + 1);

      await withEarlierReads(async () => {
        await expect(committed()).resolves.toEqual([false, false]);
        const earlier = await catalog();

        for (const table of STAFF_ONLY_READS) {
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

        await role(db, null);
        await db.query(body(FORWARD[0] ?? ""));
        await expect(committed()).resolves.toEqual([true, false]);
        await expect(catalog()).resolves.toEqual(beforeLast);
        await db.query(body(FORWARD[1] ?? ""));
        await expect(committed()).resolves.toEqual([true, true]);
        await expect(catalog()).resolves.toEqual(current);
      });
    });
  },
);
