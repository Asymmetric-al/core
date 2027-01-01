import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { peopleOrg } from "../issue-1133/people-harness";
import { supportRoles } from "../issue-1139/support-roles-harness";
import { choosing, saveUpdates } from "../issue-1139/support-updates-harness";
import {
  setDirectly,
  settingArguments,
  source,
} from "../issue-1144/support-sources-harness";
import {
  cyclesFor,
  flush,
  monthStart,
  openedSince,
  startEntity,
} from "../issue-1148/support-cycle-harness";
import {
  approvedExpense,
  handedOver,
  longOpenOrg,
  paying,
  recorded,
} from "../issue-1212/claim-payment-harness";
import { posted as postedToday } from "../issue-1218/opening-harness";
import {
  begun,
  posted,
  prepared,
  shadowOrg,
  workedThrough,
} from "../issue-1219/opening-shadow-harness";
import type { Scope } from "../issue-1219/opening-shadow-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { behindTheGuards } from "../issue-1148/support-cycle-gifts";
import {
  entityOf,
  listOf,
  plantSchedule,
  recordedResults,
} from "./records-harness";

const own = (...columns: string[]) =>
  columns
    .map((column) => `'${column}', md5(t.${column}::text || n)::uuid`)
    .join(", ");

const MORE_ACCOUNTS = {
  "private.field_support_assignments": `${own("id", "command_id")}, 'label', t.label || ' ' || n`,
  "private.field_accounts": own("id", "support_assignment_id"),
  "private.field_account_close_lines": own("field_account_id"),
};

const MORE_CLOSES = {
  "private.field_account_close_lines": "'number', n",
  "private.field_account_closes": `'number', n, 'previous_sha256', t.content_sha256, ${own("command_id")}`,
};

const MORE_PAID_EXPENSES = {
  "private.expense_claims": own("id", "command_id"),
  "private.expense_claim_versions": own("claim_id", "command_id"),
  "private.expense_claim_items": own("claim_id"),
  "private.approved_expense_snapshots": own("id", "claim_id", "command_id"),
  "private.reimbursement_obligations": own("id", "approved_snapshot_id"),
  "private.external_payment_occurrences": own("id", "payment_id", "command_id"),
  "private.reimbursement_payment_coverage": own(
    "occurrence_id",
    "obligation_id",
  ),
  "private.reimbursement_packages": `'number', n, 'content', n::text,
    'content_sha256', encode(sha256(convert_to(n::text, 'UTF8')), 'hex'), ${own("id", "command_id")}`,
  "private.reimbursement_package_items": own("package_id", "obligation_id"),
  "private.reimbursement_execution_claims": own(
    "id",
    "package_id",
    "command_id",
  ),
};

const MORE_PEOPLE = {
  "authz.assignment_support_grants": own("id", "membership_id"),
  "private.field_support_update_choices": own("membership_id", "command_id"),
  "private.field_support_sources": own(
    "id",
    "fund_id",
    "missionary_id",
    "command_id",
  ),
  "public.funds": `'fund_code', n, ${own("id")}`,
  "authz.memberships": own("id", "user_id"),
  "public.account_links": own("id", "user_id", "party_id"),
  "public.missionaries": own("id", "party_id"),
  "public.parties": own("id"),
};

const MORE_LISTED_ACCOUNTS = {
  "private.field_support_assignments":
    MORE_ACCOUNTS["private.field_support_assignments"],
  "private.field_accounts": MORE_ACCOUNTS["private.field_accounts"],
  "private.field_account_opening_manifest_positions": own("field_account_id"),
};

const MORE_OPENINGS = {
  "private.field_account_opening_manifest_positions": own("manifest_id"),
  "private.field_account_opening_manifests": `'version', n, ${own("id", "command_id")}`,
  "private.field_account_opening_shadow_results": own("shadow_id"),
  "private.field_account_opening_shadows": `'version', n, ${own("id", "manifest_id", "command_id")}`,
};

async function addFunds(db: Client, { tenant, entity }: Scope, count: number) {
  await role(db, null);

  const { rows } = await db.query(
    `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
     SELECT $1, $2, 'Fund ' || n, 'direct_link_only' FROM generate_series(1, $3::int) AS n
     RETURNING id`,
    [tenant, entity, count],
  );

  return readRows(rows).map(({ id }) => readText(id));
}

async function giveWorkers(
  db: Client,
  { tenant, entity }: Scope,
  funds: readonly string[],
) {
  await role(db, null);
  await db.query(
    `WITH people AS (
       INSERT INTO public.parties (tenant_id, display_name, security_level, security_level_source)
       SELECT $1, 'Worker ' || n, 'standard', 'manual'
         FROM generate_series(1, cardinality($3::uuid[])) AS n
       RETURNING id
     ), workers AS (
       INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
       SELECT $1, $2, p.id FROM people AS p RETURNING id
     )
     UPDATE public.funds AS f SET missionary_id = w.id, fund_kind = 'missionary'
       FROM (SELECT id, row_number() OVER () AS n FROM workers) AS w
       JOIN unnest($3::uuid[]) WITH ORDINALITY AS o (fund_id, n) USING (n)
      WHERE f.id = o.fund_id`,
    [tenant, entity, funds],
  );
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1217 with many records", () => {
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

  const times = async (
    count: number,
    tenant: string,
    tables: Readonly<Record<string, string>>,
  ) => {
    for (const [table, changes] of Object.entries(tables)) {
      const { rows } = await db.query(
        `SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) AS columns
           FROM pg_attribute
          WHERE attrelid = $1::regclass AND attnum > 0 AND attgenerated = '' AND NOT attisdropped`,
        [table],
      );

      const columns = readText(readRow(rows[0]).columns);

      await behindTheGuards(
        db,
        [table],
        `INSERT INTO ${table} (${columns})
         SELECT ${columns}
           FROM (SELECT made.*
                   FROM ${table} AS t
                  CROSS JOIN generate_series(2, ${count}) AS n
                  CROSS JOIN LATERAL jsonb_populate_record(t, jsonb_build_object(${changes})) AS made
                  WHERE t.tenant_id = $1) AS made`,
        [tenant],
      );
    }
  };

  const rowsRead = async (...tables: string[]) => {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT sum(seq_tup_read + idx_tup_fetch)::int AS read
         FROM pg_stat_xact_all_tables WHERE relid = ANY ($1::text[]::regclass[])`,
      [tables],
    );

    return Number(readRow(rows[0]).read);
  };

  it("goes through the records of a kind once for each question, however much it says about them", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);

      const reads = async () => {
        await role(db, null);

        const { rows } = await db.query(
          "SELECT coalesce(pg_stat_get_xact_function_calls('private.field_records(uuid,uuid,text)'::regprocedure), 0)::int AS reads",
        );

        return readRow(rows[0]).reads;
      };

      await role(db, null);
      await db.query("SET LOCAL track_functions = 'pl'");
      const { kinds } = await entityOf(db, org.finance);

      await expect(reads()).resolves.toBe(kinds.length);

      await listOf(db, org.finance, org.entity, "support_assignment");

      await expect(reads()).resolves.toBe(kinds.length + 1);
    }));

  it(
    "answers in time for ten years of closed cycles of three hundred Field Accounts and ten thousand paid expenses, before any table has statistics",
    () =>
      inTx(db, async () => {
        const org = await longOpenOrg(db);
        const from = monthStart(3);
        await openedSince(db, org.tenant, from);
        await startEntity(db, org, { from });
        const { amountId } = await approvedExpense(db, org);
        await handedOver(db, org, [amountId]);
        await recorded(db, org.finance, paying(org, { [amountId]: 13_742 }));
        await cyclesFor(db, org).closeNext();
        await flush(db);

        await times(300, org.tenant, MORE_ACCOUNTS);
        await times(120, org.tenant, MORE_CLOSES);
        await times(10_000, org.tenant, MORE_PAID_EXPENSES);
        await plantSchedule(db, "support_cycle");
        await db.query("SET LOCAL statement_timeout = '8s'");

        const { kinds } = await entityOf(db, org.finance);
        const closed = 120 * (1 + 300);

        expect(
          kinds.flatMap((kind) =>
            kind.readable && kind.total > 1000
              ? [[kind.purpose, kind.total, kind.due]]
              : [],
          ),
        ).toEqual([
          ["expense_claim", 10_000, 0],
          ["reimbursement_package", 10_000, 0],
          ["reimbursement_payment", 10_000, 0],
          ["support_cycle", closed + 1 + 300, closed],
        ]);

        await expect(
          listOf(db, org.finance, org.entity, "support_cycle"),
        ).resolves.toMatchObject({ hasMore: true });

        await expect(
          recordedResults(db, org, "support_cycle"),
        ).resolves.toMatchObject({ recorded: 5000, remaining: closed - 5000 });
      }),
    120_000,
  );

  it(
    "answers in time for the access and the update choices of two thousand people and for the support sources of as many missionaries and funds, before any table has statistics",
    () =>
      inTx(db, async () => {
        const org = await supportRoles(db);
        const { entity, finance, reader, tenant, x } = org;
        await saveUpdates(db, finance, choosing(x, reader.assignment));
        await setDirectly(
          db,
          finance,
          settingArguments(org, x, [
            source("missionary", reader.worker),
            ...(await addFunds(db, org, 1)).map((id) => source("fund", id)),
          ]),
        );
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await times(2000, tenant, MORE_PEOPLE);
        await db.query("SET LOCAL statement_timeout = '8s'");

        const { kinds } = await entityOf(db, finance);

        expect(
          kinds.flatMap((kind) =>
            kind.readable && kind.total > 1000
              ? [[kind.purpose, kind.total, kind.withheld]]
              : [],
          ),
        ).toEqual([
          ["support_access", 3 * 2000, {}],
          ["support_notice_choice", 2000, {}],
          ["support_source", 2 * 2000, {}],
        ]);

        const before = await rowsRead("public.funds");

        for (const purpose of [
          "support_access",
          "support_notice_choice",
          "support_source",
        ]) {
          await expect(
            listOf(db, finance, entity, purpose),
            purpose,
          ).resolves.toMatchObject({ hasMore: true });
        }

        expect((await rowsRead("public.funds")) - before).toBeLessThan(
          2 * 2000,
        );
      }),
    120_000,
  );

  it(
    "answers in time for a hundred openings and comparisons, and looks up each of their three hundred Field Accounts and of the three hundred workers whose amounts a comparison leaves out only once",
    () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);

        const funds = await addFunds(db, org, 300);
        const lines = funds.map((fund) => ({ amount: 100, fund }));
        await postedToday(db, org, lines);
        await posted(db, org, lines);
        const shadow = await begun(db, org, await prepared(db, org));
        await workedThrough(db, org, shadow);
        await giveWorkers(db, org, funds);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await times(150, org.tenant, MORE_LISTED_ACCOUNTS);
        await times(100, org.tenant, MORE_OPENINGS);
        await role(db, null);
        await db.query(
          `UPDATE public.parties SET security_level_source = 'unreviewed_default'
            WHERE tenant_id = $1 AND display_name = 'Worker 300'`,
          [org.tenant],
        );
        await db.query("SET LOCAL statement_timeout = '8s'");

        const { kinds } = await entityOf(db, org.finance);

        expect(
          kinds.flatMap((kind) =>
            kind.readable && kind.purpose.startsWith("opening_")
              ? [[kind.purpose, kind.total, kind.withheld]]
              : [],
          ),
        ).toEqual([
          ["opening_correction", 0, {}],
          ["opening_manifest", 100, {}],
          ["opening_shadow", 100, { protection_level_not_reviewed: 100 }],
          ["opening_shadow_work", 1, {}],
        ]);

        const read = async () =>
          await rowsRead("private.field_accounts", "public.missionaries");

        for (const [purpose, withheld] of [
          ["opening_manifest", null],
          ["opening_shadow", "protection_level_not_reviewed"],
        ] as const) {
          const before = await read();

          const { hasMore, records } = await listOf(
            db,
            org.finance,
            org.entity,
            purpose,
          );

          expect((await read()) - before, purpose).toBeLessThan(10 * 100 * 300);
          expect(hasMore, purpose).toBe(true);
          expect(records, purpose).toHaveLength(50);
          expect(records[0], purpose).toMatchObject({
            withheld,
            labels: [],
            supportAssignments: 300,
          });
        }
      }),
    120_000,
  );

  it("gives the four calls that go through every record more time than a request has", async () => {
    const { rows } = await db.query(
      `SELECT p.proname AS name FROM pg_proc AS p
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ 'field_record'
          AND 'statement_timeout=60s' = ANY (p.proconfig)
        ORDER BY 1`,
    );

    expect(readRows(rows).map(({ name }) => name)).toEqual([
      "read_field_record_list",
      "read_field_records",
      "record_field_record_results",
      "save_field_records_period",
    ]);
  });
});
