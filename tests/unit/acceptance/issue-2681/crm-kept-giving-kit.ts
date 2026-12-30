import { randomUUID } from "node:crypto";

import { expect } from "vitest";
import { z } from "zod";

import { crmListClient } from "./crm-list-client";
import { postingKit } from "./donor-giving-posting-harness";
import { asCaller, feeFund, role, uniqueEmail } from "./wp8a-rest2a-harness";
import {
  readPostedLines,
  readRow,
  readRowId,
  readText,
} from "./postgres-result";
import type { Line, Side, Staff } from "./wp8a-rest2a-harness";
import type { Client } from "pg";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const STAFF_ROLES = [
  "finance",
  "mobilizer",
  "development",
  "hr",
  "member_care",
] as const;

export const GIVING_SORTS = [
  { sort: "lifetimeGiving", dir: "desc" },
  { sort: "lifetimeGiving", dir: "asc" },
  { sort: "lastGiftAt", dir: "desc" },
  { sort: "lastGiftAt", dir: "asc" },
] as const;

const OLD_ORDER = {
  "lifetimeGiving desc": "total_given DESC NULLS LAST, id DESC",
  "lifetimeGiving asc": "total_given ASC NULLS LAST, id ASC",
  "lastGiftAt desc": "last_gift_date DESC NULLS LAST, id DESC",
  "lastGiftAt asc": "last_gift_date ASC NULLS FIRST, id ASC",
  "updatedAt desc": "updated_at DESC NULLS LAST, id DESC",
  "name asc": "name ASC NULLS LAST, id ASC",
} as const;

const HISTORY = new Set([
  "posted_gifts",
  "posted_gift_lines",
  "posted_gift_entries",
  "posted_gift_successors",
  "posted_gift_revision_state",
]);

export type Books = {
  entity: string;
  currency: string;
  fund: string;
  fee: string;
};

export type Listed = { id: string; given: number; last: string | null };

const planNode = z.looseObject({
  "Node Type": z.string(),
  "Relation Name": z.string().optional(),
  "Index Name": z.string().optional(),
  "Shared Hit Blocks": z.number(),
  "Shared Read Blocks": z.number(),
  "Actual Rows": z.number(),
  "Actual Loops": z.number(),
  "Rows Removed by Filter": z.number().optional(),
  "Rows Removed by Index Recheck": z.number().optional(),
  get Plans(): z.ZodOptional<z.ZodArray<typeof planNode>> {
    return z.array(planNode).optional();
  },
});

type PlanNode = z.infer<typeof planNode>;

const loggedPlan = z.object({ "Query Text": z.string(), Plan: planNode });

const nodes = (plan: PlanNode): PlanNode[] => [
  plan,
  ...(plan.Plans ?? []).flatMap(nodes),
];

const rowsRead = (node: PlanNode) =>
  Math.round(
    (node["Actual Rows"] +
      (node["Rows Removed by Filter"] ?? 0) +
      (node["Rows Removed by Index Recheck"] ?? 0)) *
      node["Actual Loops"],
  );

export const FIGURES = {
  none: [0, null],
  noneEither: [0, null],
  refunded: [0, null],
  feeCovered: [10_000, "2026-06-15T00:00:00.000Z"],
  feeKept: [2500, "2026-01-10T00:00:00.000Z"],
  feeKeptOnly: [0, null],
  twoCurrencies: [7500, "2026-04-04T00:00:00.000Z"],
  sameDate: [3750, "2026-05-05T00:00:00.000Z"],
  legacyNewer: [12_400, "2026-11-30T23:30:00.000Z"],
  legacyOlder: [1000, "2026-06-16T00:00:00.000Z"],
  legacyOnly: [10_000, "2025-05-05T00:00:00.000Z"],
  movedFrom: [0, null],
  movedTo: [7700, "2026-07-07T00:00:00.000Z"],
  merged: [410, "2026-04-20T00:00:00.000Z"],
  survivor: [420, "2026-04-21T00:00:00.000Z"],
} as const;

export const ANONYMOUS_SEEN = {
  anonymousLater: [91_100, "2026-09-09T00:00:00.000Z"],
  anonymousOnly: [80_000, "2026-10-10T00:00:00.000Z"],
} as const;

export const ANONYMOUS_HIDDEN = {
  anonymousLater: [1100, "2026-02-02T00:00:00.000Z"],
  anonymousOnly: [0, null],
} as const;

export function crmKeptGivingKit(db: Client) {
  const kit = postingKit(db);

  async function usd(side: Side): Promise<Books> {
    return {
      entity: side.entity,
      currency: "usd",
      fund: side.fund,
      fee: await feeFund(db, side),
    };
  }

  async function cad(side: Side): Promise<Books> {
    await role(db, null);
    await db.query(
      "ALTER TABLE public.legal_entities DROP CONSTRAINT IF EXISTS legal_entities_currency_check",
    );

    const entity = randomUUID();
    await db.query(
      `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
       VALUES ($1, $2, 'Canadian entity', 'US', 'cad', 'Canadian Legal Inc.')`,
      [entity, side.tenant],
    );

    const fund = async (name: string, columns: string, values: string) =>
      readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, currency, ${columns})
             VALUES ($1, $2, $3, 'cad', ${values}) RETURNING id`,
            [side.tenant, entity, name],
          )
        ).rows[0],
      );

    return {
      entity,
      currency: "cad",
      fund: await fund(
        "Canadian fund",
        "public_visibility",
        "'direct_link_only'",
      ),
      fee: await fund("Canadian fee cover", "system_purpose", "'fee_cover'"),
    };
  }

  async function donor(
    side: Side,
    name: string,
    values: {
      given?: number | null;
      last?: string | null;
      status?: string;
      tags?: string[];
      logins?: number;
    } = {},
  ) {
    await role(db, null);
    const id = randomUUID();
    const party = randomUUID();
    await db.query(
      "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
      [party, side.tenant, name],
    );
    await db.query(
      `INSERT INTO public.donors (id, tenant_id, party_id, name, total_given, last_gift_date, status, tags)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        side.tenant,
        party,
        name,
        values.given === undefined ? 0 : values.given,
        values.last ?? null,
        values.status ?? "active",
        values.tags ?? [],
      ],
    );

    for (let n = 0; n < (values.logins ?? 0); n += 1) {
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, uniqueEmail("linked")],
      );
      await db.query(
        "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
        [side.tenant, user, party],
      );
    }

    return id;
  }

  async function post(
    side: Side,
    books: Books,
    donorId: string,
    date: string,
    list: Line[],
    options: { anonymous?: boolean; imported?: boolean } = {},
  ) {
    await role(db, null);
    const id = randomUUID();
    const amount = list.reduce((sum, l) => sum + l.amount, 0);

    const fee = list.filter((l) => l.fee).reduce((sum, l) => sum + l.amount, 0);

    await db.query(
      `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
         amount,fee_cover_amount_cents,currency,gift_date,is_anonymous,recorded_outside_asym,import_batch_id,
         receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
       VALUES($1,$2,$1::uuid::text,$3,$4,$5,$6,$7,$8,$9::date,$10,$11,$12,$13,$13,$14)`,
      [
        id,
        side.tenant,
        options.imported ? "import" : "manual",
        donorId,
        books.entity,
        amount,
        fee,
        books.currency,
        date,
        options.anonymous ?? false,
        options.imported ?? false,
        options.imported ? randomUUID() : null,
        options.imported ? "recorded_outside_asym" : "issuer_tax_id_missing",
        options.imported ? "import" : "human",
      ],
    );

    const { rows } = await db.query(
      `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
         fund_id,amount,is_fee_cover)
       SELECT $1,$2,$3,$4,a.n,a.fund,a.amount,a.fee
         FROM jsonb_to_recordset($5::jsonb) AS a(n integer,fund uuid,amount bigint,fee boolean)
       RETURNING id,line_number`,
      [
        side.tenant,
        id,
        books.entity,
        books.currency,
        JSON.stringify(
          list.map((l, i) => ({
            n: i + 1,
            fund: l.fee ? books.fee : books.fund,
            amount: l.amount,
            fee: l.fee ?? false,
          })),
        ),
      ],
    );

    await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
    await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

    return {
      id,
      lines: readPostedLines(rows)
        .sort((a, b) => a.line_number - b.line_number)
        .map((row) => row.id),
    };
  }

  async function returned(
    side: Side,
    books: Books,
    gift: { id: string; lines: string[] },
    cents: number,
  ) {
    await role(db, null);
    await db.query(
      `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
         currency,entry_kind,amount_delta_cents,source_key)
       VALUES($1,$2,$3,$4,$5,'refund_reversal',$6,gen_random_uuid()::text)`,
      [
        side.tenant,
        gift.id,
        gift.lines[0],
        books.entity,
        books.currency,
        -cents,
      ],
    );
  }

  async function member(
    side: Side,
    membership: "staff" | "donor" | "missionary",
    staffRole: string | null,
    admin = false,
  ): Promise<Staff> {
    await role(db, null);
    const user = randomUUID();
    await db.query(
      "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
      [user, uniqueEmail("member")],
    );

    const assignment = readRowId(
      (
        await db.query(
          `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
           VALUES ($1, $2, $3, $4, true, $5) RETURNING id`,
          [user, side.tenant, membership, staffRole, admin],
        )
      ).rows[0],
    );

    return { user, assignment, tenant: side.tenant };
  }

  async function team(side: Side) {
    const staff: [string, Staff][] = [
      ["admin", await member(side, "staff", "development", true)],
    ];

    for (const staffRole of STAFF_ROLES) {
      staff.push([staffRole, await member(side, "staff", staffRole)]);
    }

    return staff;
  }

  async function walk(
    who: Staff,
    query: Record<string, string>,
    limit: number,
    reader = "crm_donors_by_giving",
  ) {
    const list = crmListClient(db, who);
    const rows: Listed[] = [];
    let after: string | null = null;

    do {
      const page = await list.page({ ...query, limit: String(limit) }, after);
      expect(page.rows.length).toBeLessThanOrEqual(limit);
      rows.push(
        ...page.rows.map((row) => ({
          id: row.id,
          given: row.lifetimeGiving,
          last: row.lastGiftAt,
        })),
      );
      after = page.nextCursor;
    } while (after);

    expect(new Set(list.calls.map((call) => call.target))).toContain(reader);

    return rows;
  }

  async function postedLineList(
    who: Staff,
    order: keyof typeof OLD_ORDER,
    where = "true",
    source = "public.crm_donors_list($1)",
    params: unknown[] = [],
  ): Promise<Listed[]> {
    const answer = await asCaller(
      db,
      who,
      `SELECT id, total_given::text AS given, to_json(last_gift_date) #>> '{}' AS last
         FROM ${source} WHERE ${where} ORDER BY ${OLD_ORDER[order]}`,
      [who.tenant, ...params],
    );

    expect(answer.ok, answer.message).toBe(true);

    return answer.rows.map((value) => {
      const row = readRow(value);

      return {
        id: readText(row.id),
        given: Number(readText(row.given)),
        last: row.last === null ? null : readText(row.last),
      };
    });
  }

  async function people() {
    const w = await kit.world();
    const A = w.A;
    const B = w.B;
    const books = await usd(A);
    const canadian = await cad(A);
    const booksB = await usd(B);

    const ids = {
      none: await donor(A, "No Gift"),
      noneEither: await donor(A, "No Gift Either", { given: null }),
      refunded: await donor(A, "Fully Refunded"),
      feeCovered: await donor(A, "Fee Covered", { logins: 1 }),
      feeKept: await donor(A, "Fee Kept"),
      feeKeptOnly: await donor(A, "Fee Kept Only"),
      twoCurrencies: await donor(A, "Two Currencies"),
      sameDate: await donor(A, "Same Date", { tags: ["partner"] }),
      anonymousLater: await donor(A, "Anonymous Later", { logins: 2 }),
      anonymousOnly: await donor(A, "Anonymous Only"),
      legacyNewer: await donor(A, "Legacy Newer", {
        given: 12_345,
        last: "2026-11-30T23:30:00Z",
      }),
      legacyOlder: await donor(A, "Legacy Older", {
        given: 700,
        last: "2024-02-03T04:05:06Z",
        status: "Lapsed",
      }),
      legacyOnly: await donor(A, "Legacy Only", {
        given: 10_000,
        last: "2025-05-05T00:00:00Z",
        status: "lapsed",
      }),
      movedFrom: await donor(A, "Moved From"),
      movedTo: await donor(A, "Moved To"),
      merged: await donor(A, "Merged Away"),
      survivor: await donor(A, "Merged Into"),
    };

    const refunded = await post(A, books, ids.refunded, "2026-07-01", [
      { amount: 4000 },
    ]);

    await returned(A, books, refunded, 4000);

    await post(A, books, ids.feeCovered, "2026-06-15", [
      { amount: 10_000 },
      { amount: 300, fee: true },
    ]);

    await post(A, books, ids.feeKept, "2026-01-10", [{ amount: 2500 }]);

    const feeKept = await post(A, books, ids.feeKept, "2026-08-08", [
      { amount: 6000 },
      { amount: 180, fee: true },
    ]);

    await returned(A, books, feeKept, 6000);

    const feeKeptOnly = await post(A, books, ids.feeKeptOnly, "2026-08-09", [
      { amount: 5000 },
      { amount: 150, fee: true },
    ]);

    await returned(A, books, feeKeptOnly, 5000);

    await post(A, books, ids.twoCurrencies, "2026-03-03", [{ amount: 3000 }]);
    await post(A, canadian, ids.twoCurrencies, "2026-04-04", [
      { amount: 4500 },
      { amount: 90, fee: true },
    ]);

    await post(A, books, ids.sameDate, "2026-05-05", [{ amount: 1500 }]);
    await post(A, books, ids.sameDate, "2026-05-05", [
      { amount: 2000 },
      { amount: 250 },
    ]);

    await post(A, books, ids.anonymousLater, "2026-02-02", [{ amount: 1100 }]);
    await post(
      A,
      books,
      ids.anonymousLater,
      "2026-09-09",
      [{ amount: 90_000 }],
      { anonymous: true },
    );
    await post(
      A,
      books,
      ids.anonymousOnly,
      "2026-10-10",
      [{ amount: 80_000 }],
      { anonymous: true },
    );

    await post(A, books, ids.legacyNewer, "2026-06-15", [{ amount: 55 }]);
    await post(A, books, ids.legacyOlder, "2026-06-16", [{ amount: 300 }]);

    const mistaken = await post(
      A,
      books,
      ids.movedFrom,
      "2026-07-07",
      [{ amount: 7700 }],
      { imported: true },
    );

    await kit.directCorrections(w.admin);
    await kit.correct(w.admin, mistaken.id, "imported_void", {});
    await post(A, books, ids.movedTo, "2026-07-07", [{ amount: 7700 }]);

    await post(A, books, ids.merged, "2026-04-20", [{ amount: 410 }]);
    await post(A, books, ids.survivor, "2026-04-21", [{ amount: 420 }]);
    await db.query(
      `update public.parties set party_kind = 'person', party_kind_source = 'staff'
        where tenant_id = $1 and id in (select party_id from donors where id in ($2, $3)) and party_kind is null`,
      [A.tenant, ids.merged, ids.survivor],
    );
    await db.query(
      "INSERT INTO public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id) VALUES ($1, $2, $3)",
      [A.tenant, ids.merged, ids.survivor],
    );

    const idsB = {
      same: await donor(B, "Fee Covered", { given: 999 }),
      none: await donor(B, "No Gift"),
    };

    await post(B, booksB, idsB.same, "2026-12-12", [{ amount: 123_456 }]);

    return { ...w, books, booksB, ids, idsB };
  }

  async function seedDonors(side: Side, count: number, name: string) {
    await role(db, null);
    await db.query(
      `WITH people AS (
         SELECT gen_random_uuid() AS id, gen_random_uuid() AS party, n FROM generate_series(1, $2::int) AS n
       ), parties AS (
         INSERT INTO public.parties (id, tenant_id, display_name)
         SELECT party, $1, $3 || ' ' || n FROM people RETURNING id
       )
       INSERT INTO public.donors (id, tenant_id, party_id, name)
       SELECT p.id, $1, p.party, $3 || ' ' || p.n FROM people AS p JOIN parties ON parties.id = p.party`,
      [side.tenant, count, name],
    );
  }

  async function analyze() {
    const { rows } = await db.query<{ tables: string }>(
      `SELECT string_agg(to_regclass(name)::text, ', ') AS tables
         FROM unnest(ARRAY['public.donors', 'public.posted_gifts', 'public.posted_gift_lines',
           'public.posted_gift_entries', 'private.donor_giving', 'private.crm_donor_giving']) AS name`,
    );

    await db.query(`ANALYZE ${rows[0]?.tables}`);
  }

  async function seedGifts(
    side: Side,
    books: Books,
    givers: number,
    giftsEach: number,
  ) {
    await role(db, null);
    await analyze();
    await db.query(
      `WITH people AS (
         SELECT d.id, row_number() OVER (ORDER BY d.id) - 1 AS n
           FROM public.donors AS d WHERE d.tenant_id = $1
       ), gifts AS (
         INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
           amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         SELECT $1,gen_random_uuid()::text,'manual',p.id,$2,1000 + n.n,'usd',DATE '2026-01-01' + (n.n % 300),
           'issuer_tax_id_missing','issuer_tax_id_missing','human'
           FROM generate_series(1,$4::int * $5::int) AS n(n) JOIN people AS p ON p.n = n.n % $4::int
         RETURNING id,amount
       )
       INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
       SELECT $1,id,$2,'usd',1,$3,amount FROM gifts`,
      [side.tenant, books.entity, books.fund, givers, giftsEach],
    );
    await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
    await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);
  }

  async function measured(who: Staff, query: Record<string, string>) {
    const list = crmListClient(db, who);
    const plans: z.infer<typeof loggedPlan>[] = [];

    const collect = ({ message }: { message?: string }) => {
      if (message?.includes('"Query Text"')) {
        plans.push(
          loggedPlan.parse(JSON.parse(message.slice(message.indexOf("{")))),
        );
      }
    };

    await role(db, null);
    await db.query(`LOAD 'auto_explain';
      SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_timing=off;
      SET LOCAL auto_explain.log_buffers=on; SET LOCAL auto_explain.log_nested_statements=on;
      SET LOCAL auto_explain.log_format='json'; SET LOCAL client_min_messages='log';
      SET LOCAL auto_explain.log_min_duration=0`);
    db.on("notice", collect);

    try {
      const page = await list.page(query);

      const buffers = plans
        .filter((p) => p["Query Text"].startsWith("SELECT COALESCE(json_agg"))
        .reduce(
          (sum, p) =>
            sum + p.Plan["Shared Hit Blocks"] + p.Plan["Shared Read Blocks"],
          0,
        );

      const scans = plans.flatMap((p) => nodes(p.Plan));

      const read = (relations: Set<string>) =>
        scans
          .filter((node) => relations.has(node["Relation Name"] ?? ""))
          .reduce((sum, node) => sum + rowsRead(node), 0);

      return {
        rows: page.rows.map((row) => ({
          id: row.id,
          given: row.lifetimeGiving,
          last: row.lastGiftAt,
        })),
        calls: list.calls.map((call) => call.target),
        buffers,
        history: read(HISTORY),
        totalled: Math.max(
          0,
          ...scans.flatMap((node) =>
            node["Relation Name"] === "posted_gifts"
              ? Math.round(node["Actual Rows"] * node["Actual Loops"])
              : [],
          ),
        ),
        indexes: scans.map((node) => node["Index Name"]),
        detail: `${buffers} buffers, ${read(HISTORY)} ledger rows, through ${list.calls.map((call) => call.target).join(", ")}, on ${[...new Set(scans.flatMap((node) => node["Index Name"] ?? node["Relation Name"] ?? []))].join(", ")}`,
      };
    } finally {
      db.off("notice", collect);
      await role(db, null);
      await db.query(
        "SET LOCAL auto_explain.log_min_duration=-1; SET LOCAL client_min_messages='notice'",
      );
    }
  }

  function figures(ids: Record<string, string>, rows: Listed[]) {
    const names = new Map(Object.entries(ids).map(([name, id]) => [id, name]));

    return Object.fromEntries(
      rows.map((row) => [
        names.get(row.id) ?? row.id,
        [
          row.given,
          row.last === null ? null : new Date(row.last).toISOString(),
        ],
      ]),
    );
  }

  return {
    ...kit,
    figures,
    usd,
    cad,
    donor,
    post,
    returned,
    member,
    team,
    walk,
    postedLineList,
    people,
    seedDonors,
    seedGifts,
    analyze,
    measured,
  };
}
