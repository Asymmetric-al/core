import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import { fixtureSessionId } from "../shared/provider-session";
import { postingKit } from "./donor-giving-posting-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claim,
  claimEvent,
  explainPlan,
  feeFund,
  giftIntake,
  inTx,
  role,
  storeEvent,
  worker,
} from "./wp8a-rest2a-harness";
import type { Line, Side } from "./wp8a-rest2a-harness";
import { findLockHazards } from "../../../../scripts/lib/migration-locks.mjs";
import { restoreMonthLayers, unwindMonthLayers } from "./giving-month-layers";
import {
  readCommand,
  readDeferredOutcome,
  readInteger,
  readPostedLines,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

const MIGRATION =
  "supabase/migrations/20270270010000_al2671_kept_giving_readers.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270270010000_al2671_kept_giving_readers.sql";

const COUNT_MIGRATION =
  "supabase/migrations/20270270008000_al2671_giving_month_designated_count.sql";

const COUNT_ROLLBACK =
  "supabase/migrations/rollback_20270270008000_al2671_giving_month_designated_count.sql";

const INDEX_FILES = [
  [
    "supabase/migrations/20270270005000_al2671_donations_legacy_processing_index.sql",
    "supabase/migrations/rollback_20270270005000_al2671_donations_legacy_processing_index.sql",
    "donations_tenant_legacy_processing_idx",
    "CREATE INDEX CONCURRENTLY donations_tenant_legacy_processing_idx ON public.donations (tenant_id) WHERE intake_format <> 'line_based' OR status = 'processing'",
  ],
  [
    "supabase/migrations/20270270006000_al2671_donations_recurring_index.sql",
    "supabase/migrations/rollback_20270270006000_al2671_donations_recurring_index.sql",
    "donations_tenant_recurring_status_idx",
    "CREATE INDEX CONCURRENTLY donations_tenant_recurring_status_idx ON public.donations (tenant_id, status) WHERE intake_format = 'line_based' AND (COALESCE(is_recurring, false) OR donation_type = 'recurring')",
  ],
] as const;

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const TREND_BUFFERS = 256;

const TREND_GROWTH_BUFFERS = 128;

const SUMMARY_BUFFERS = 640;

const SUMMARY_GROWTH_BUFFERS = 256;

const INTAKE_ROWS = 40;

const monthRows = (months: number) => months * 2 * 16;

const DIRECT_INTAKE_RELATIONS = ["donations", "posted_gifts"];

const INTAKE_RELATIONS = [...DIRECT_INTAKE_RELATIONS, "staged_gifts"];

const HISTORY_RELATIONS = new Set([...INTAKE_RELATIONS, "giving_month"]);

const POSTED_LINE_RELATIONS = new Set([
  "posted_gift_lines",
  "posted_gift_entries",
  "posted_gift_successors",
  "posted_gift_revision_state",
]);

const GROWN_TABLES =
  "public.donations, public.donation_intake_lines, public.posted_gifts, public.posted_gift_lines";

const STAFF_ROLES = [
  "finance",
  "mobilizer",
  "development",
  "hr",
  "member_care",
] as const;

const SUMMARY =
  "SELECT total_received::text, successful_count::text, pending_amount::text, pending_count::text, average_gift::text, recurring_count::text FROM";

const OLD_TREND = `
  SELECT g.month, g.currency, sum(g.cents)::text AS designated, count(*)::text AS gifts
    FROM (
      SELECT to_char(v.gift_date, 'YYYY-MM') || '-01' AS month, upper(v.currency) AS currency,
             v.posted_gift_id, sum(GREATEST(0, v.effective_amount_cents)) AS cents
        FROM public.posted_gift_effective_lines_for_staff(p_date_from => $1::date) AS v
       GROUP BY 1, 2, 3
    ) AS g
   WHERE g.cents > 0 AND g.month <= $2
   GROUP BY 1, 2`;

const NEW_TREND = `
  SELECT ready, to_char(month_start, 'YYYY-MM-DD') AS month, upper(currency) AS currency,
         designated_cents::text AS designated, designated_gift_count::text AS gifts
    FROM public.staff_giving_months($1::date, $2::date)`;

const NOT_READY = {
  ready: false,
  rows: [
    {
      ready: "false",
      month: null,
      currency: null,
      designated: null,
      gifts: null,
    },
  ],
};

const statements = (sql: string) =>
  sql
    .split(/\r?\n/)
    .filter((line) => !/^\s*--/.test(line))
    .join("\n")
    .split(";")
    .map((statement) => statement.replaceAll(/\s+/g, " ").trim())
    .filter(Boolean);

const byText = (a: string, b: string) => Number(a > b) - Number(a < b);

const lineFund = (line: Line, fund: string) =>
  line.missionary ? null : (line.fund ?? fund);

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

const cell = z.union([z.string(), z.boolean()]).nullable();

function asText(key: string, value: unknown) {
  const parsed = cell.safeParse(value);

  if (!parsed.success) {
    throw new TypeError(`Unexpected value in column ${key}`);
  }

  return parsed.data === null ? null : String(parsed.data);
}

function rowsOf<T>(value: T[] | { refused: string } | { ready: boolean }): T[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`Expected rows, got ${JSON.stringify(value)}`);
  }

  return value;
}

function month(offset: number, day: "first" | "last" | number = "first") {
  const now = new Date();

  const first = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1),
  );

  if (day === "first") {
    return first.toISOString().slice(0, 10);
  }

  if (day === "last") {
    return new Date(
      Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
    )
      .toISOString()
      .slice(0, 10);
  }

  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), day))
    .toISOString()
    .slice(0, 10);
}

const WINDOW = { from: month(-12), to: month(0) };

const epochSeconds = (at: string) => Date.parse(at) / 1000;

let eventClock = epochSeconds(`${month(0, 2)}T12:00:00Z`);

const thisMonth = () => (eventClock += 10);

type Books = { entity: string; currency: string; fund: string; fee: string };

const bufferNode = z.looseObject({
  "Node Type": z.string(),
  "Relation Name": z.string().optional(),
  "Index Name": z.string().optional(),
  "Shared Hit Blocks": z.number(),
  "Shared Read Blocks": z.number(),
  get Plans(): z.ZodOptional<z.ZodArray<typeof bufferNode>> {
    return z.array(bufferNode).optional();
  },
});

type BufferNode = z.infer<typeof bufferNode>;

const loggedPlan = z.object({ "Query Text": z.string(), Plan: bufferNode });

const blocks = (node: BufferNode) =>
  node["Shared Hit Blocks"] + node["Shared Read Blocks"];

function scanBuffers(node: BufferNode): [string, number][] {
  const own =
    blocks(node) - (node.Plans ?? []).reduce((sum, c) => sum + blocks(c), 0);

  const name = node["Relation Name"] ?? node["Index Name"];

  return [
    ...(name ? [[name, own] as [string, number]] : []),
    ...(node.Plans ?? []).flatMap(scanBuffers),
  ];
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe("AL-2671 FR-41 kept giving reader migration files", () => {
  it("builds each donations index alone, concurrently, after the drop that clears an interrupted build, and each rollback only drops it", () => {
    for (const [forward, rollback, name, create] of INDEX_FILES) {
      const sql = readFileSync(forward, "utf-8");

      expect(statements(sql)).toEqual([
        `DROP INDEX CONCURRENTLY IF EXISTS public.${name}`,
        create,
      ]);
      expect(statements(sql).join(";")).not.toMatch(/\b(BEGIN|COMMIT|SET)\b/i);
      expect(findLockHazards(sql)).toEqual([]);
      expect(statements(readFileSync(rollback, "utf-8"))).toEqual([
        `DROP INDEX CONCURRENTLY IF EXISTS public.${name}`,
      ]);
    }
  });

  it("runs the reader switch in one transaction under lock and statement timeouts, with its recovery check and version, and its rollback restores the summary as it was", () => {
    const sql = readFileSync(MIGRATION, "utf-8");

    expect(sql).toContain(
      "-- Check begins\n--   SELECT pg_catalog.to_regprocedure('public.staff_giving_months(date,date)') IS NOT NULL AS committed;\n-- Check ends\n-- Version: 20270270010000.",
    );
    expect(statements(sql).slice(0, 3)).toEqual([
      "BEGIN",
      "SET LOCAL lock_timeout = '5s'",
      "SET LOCAL statement_timeout = '30s'",
    ]);
    expect(statements(sql).at(-1)).toBe("COMMIT");
    expect(readFileSync(ROLLBACK, "utf-8")).toContain(
      "public.posted_gift_effective_lines_for_staff(NULL, NULL, NULL, NULL, NULL)",
    );
  });

  it("adds the designated gift count in one transaction under the ledger locks and timeouts, with its recovery check and version, adds no default and reads no row, and its rollback restores the four functions before dropping the reducer, the check and the column", () => {
    const sql = readFileSync(COUNT_MIGRATION, "utf-8");

    expect(sql).toContain(
      "-- Check begins\n--   SELECT pg_catalog.to_regprocedure('private.compute_giving_month_figures(uuid,text,date,smallint)') IS NOT NULL AS committed;\n-- Check ends\n-- Version: 20270270008000.",
    );
    expect(statements(sql).slice(0, 9)).toEqual([
      "BEGIN",
      "SET LOCAL lock_timeout = '2s'",
      "SET LOCAL statement_timeout = '30s'",
      "LOCK TABLE public.posted_gifts IN SHARE ROW EXCLUSIVE MODE",
      "LOCK TABLE public.posted_gift_lines IN SHARE ROW EXCLUSIVE MODE",
      "LOCK TABLE public.posted_gift_successors IN SHARE ROW EXCLUSIVE MODE",
      "LOCK TABLE public.posted_gift_entries IN SHARE ROW EXCLUSIVE MODE",
      "ALTER TABLE private.giving_month ADD COLUMN designated_gift_count bigint",
      "ALTER TABLE private.giving_month ADD CONSTRAINT giving_month_designated_gift_count_check CHECK (designated_gift_count IS NULL OR designated_gift_count BETWEEN 0 AND gift_count) NOT VALID",
    ]);
    expect(statements(sql).at(-1)).toBe("COMMIT");

    const rollback = statements(readFileSync(COUNT_ROLLBACK, "utf-8"));

    const restored = [
      "private.compute_giving_month_bucket(",
      "private.maintain_giving_month(",
      "private.rebuild_giving_month_bucket(",
      "private.check_giving_month_coverage(",
    ].map((name) =>
      rollback.findIndex((s) =>
        s.startsWith(`CREATE OR REPLACE FUNCTION ${name}`),
      ),
    );

    const dropped = [
      "DROP FUNCTION private.compute_giving_month_figures(uuid,text,date,smallint)",
      "ALTER TABLE private.giving_month DROP CONSTRAINT giving_month_designated_gift_count_check",
      "ALTER TABLE private.giving_month DROP COLUMN designated_gift_count",
    ].map((s) => rollback.indexOf(s));

    expect(restored.every((at) => at > 0)).toBe(true);
    expect(dropped.every((at) => at > Math.max(...restored))).toBe(true);
    expect(rollback.at(-1)).toBe("COMMIT");
  });
});

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-41: the Mission Control home trend and the Contributions summary read the kept monthly totals, with the same figures, and fall back to the posted lines until an organization's months are recorded complete",
  { timeout: 600_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await db.query(`VACUUM (FULL) ${GROWN_TABLES}`);
      } finally {
        await db.end();
      }
    });

    const kit = postingKit(db, thisMonth);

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

      const fund = readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility, currency)
             VALUES ($1, $2, 'Canadian fund', 'direct_link_only', 'cad') RETURNING id`,
            [side.tenant, entity],
          )
        ).rows[0],
      );

      const fee = readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, system_purpose, currency)
             VALUES ($1, $2, 'Canadian fee cover', 'fee_cover', 'cad') RETURNING id`,
            [side.tenant, entity],
          )
        ).rows[0],
      );

      return { entity, currency: "cad", fund, fee };
    }

    async function secondFund(side: Side) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            "INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility) VALUES ($1, $2, 'Second designation', 'direct_link_only') RETURNING id",
            [side.tenant, side.entity],
          )
        ).rows[0],
      );
    }

    async function donor(side: Side) {
      await role(db, null);
      const id = randomUUID();
      const party = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Kept reader fixture')",
        [party, side.tenant],
      );
      await db.query(
        "INSERT INTO public.donors (id, tenant_id, party_id, name) VALUES ($1, $2, $3, 'Kept reader fixture')",
        [id, side.tenant, party],
      );

      return id;
    }

    async function post(
      side: Side,
      books: Books,
      donorId: string,
      date: string,
      list: Line[],
      imported = false,
    ) {
      await role(db, null);
      const id = randomUUID();
      const amount = list.reduce((sum, l) => sum + l.amount, 0);

      const fee = list
        .filter((l) => l.fee)
        .reduce((sum, l) => sum + l.amount, 0);

      await db.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
           amount,fee_cover_amount_cents,currency,gift_date,is_anonymous,recorded_outside_asym,import_batch_id,
           receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         VALUES($1,$2,$1::uuid::text,$3,$4,$5,$6,$7,$8,$9::date,false,$10,$11,$12,$12,$13)`,
        [
          id,
          side.tenant,
          imported ? "import" : "manual",
          donorId,
          books.entity,
          amount,
          fee,
          books.currency,
          date,
          imported,
          imported ? randomUUID() : null,
          imported ? "recorded_outside_asym" : "issuer_tax_id_missing",
          imported ? "import" : "human",
        ],
      );

      const { rows } = await db.query(
        `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
           fund_id,missionary_id,amount,is_fee_cover)
         SELECT $1,$2,$3,$4,a.n,a.fund,a.missionary,a.amount,a.fee
           FROM jsonb_to_recordset($5::jsonb) AS a(n integer,fund uuid,missionary uuid,amount bigint,fee boolean)
         RETURNING id,line_number`,
        [
          side.tenant,
          id,
          books.entity,
          books.currency,
          JSON.stringify(
            list.map((l, i) => ({
              n: i + 1,
              fund: l.fee ? books.fee : lineFund(l, books.fund),
              missionary: l.fee ? null : (l.missionary ?? null),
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

    async function entry(
      side: Side,
      books: Books,
      gift: string,
      line: string | undefined,
      cents: number,
      kind: string,
      at: string,
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,gen_random_uuid()::text,$8::timestamptz,$8::timestamptz)`,
        [
          side.tenant,
          gift,
          must(line),
          books.entity,
          books.currency,
          kind,
          cents,
          `${at}T12:00:00Z`,
        ],
      );
    }

    async function member(
      side: Side,
      membership: "staff" | "donor" | "missionary",
      staffRole: string | null,
      admin = false,
    ) {
      await role(db, null);
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, `kept-${randomUUID().slice(0, 8)}@example.test`],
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

    type Who = Awaited<ReturnType<typeof member>>;

    async function rowsAs(who: Who, sql: string, params: unknown[] = []) {
      const r = await asCaller(db, who, sql, params);

      if (!r.ok) {
        return { refused: r.code ?? "error" };
      }

      return readRows(r.rows).map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [key, asText(key, value)]),
        ),
      );
    }

    async function record(tenant: string) {
      await role(db, null);

      return readRow(
        (
          await db.query(
            "SELECT * FROM private.record_giving_month_coverage($1)",
            [tenant],
          )
        ).rows[0],
      );
    }

    async function forget(tenant: string) {
      await role(db, null);
      await db.query(
        "DELETE FROM private.giving_month_coverage WHERE tenant_id = $1",
        [tenant],
      );
    }

    async function installOldSummary() {
      await role(db, null);

      const text = readFileSync(ROLLBACK, "utf-8");

      const start = text.indexOf(
        "CREATE OR REPLACE FUNCTION public.staff_contributions_summary()",
      );

      const body =
        text.indexOf("AS $function$", start) + "AS $function$".length;

      const end = text.indexOf("$function$", body) + "$function$".length;

      await db.query("CREATE SCHEMA kept_reader_old");
      await db.query(
        text
          .slice(start, end)
          .replace(
            "public.staff_contributions_summary()",
            "kept_reader_old.staff_contributions_summary()",
          ),
      );
      await db.query("GRANT USAGE ON SCHEMA kept_reader_old TO authenticated");
      await db.query(
        "GRANT EXECUTE ON FUNCTION kept_reader_old.staff_contributions_summary() TO authenticated",
      );
    }

    const oldSummary = (who: Who) =>
      rowsAs(who, `${SUMMARY} kept_reader_old.staff_contributions_summary()`);

    const newSummary = (who: Who) =>
      rowsAs(who, `${SUMMARY} public.staff_contributions_summary()`);

    async function oldTrend(who: Who) {
      const rows = await rowsAs(who, OLD_TREND, [WINDOW.from, WINDOW.to]);

      return Array.isArray(rows)
        ? rows.sort(
            (a, b) =>
              byText(must(a.month), must(b.month)) ||
              byText(must(a.currency), must(b.currency)),
          )
        : rows;
    }

    async function newTrend(who: Who) {
      const rows = await rowsAs(who, NEW_TREND, [WINDOW.from, WINDOW.to]);

      if (!Array.isArray(rows)) {
        return rows;
      }

      if (rows.some((row) => row.ready !== "true")) {
        return { ready: false, rows };
      }

      return rows
        .filter((row) => row.designated !== "0" || row.gifts !== "0")
        .map(({ month: m, currency, designated, gifts }) => ({
          month: must(m),
          currency: must(currency),
          designated: must(designated),
          gifts: must(gifts),
        }))
        .sort(
          (a, b) => byText(a.month, b.month) || byText(a.currency, b.currency),
        );
    }

    async function signedRefund(
      side: Side,
      pi: string,
      donationId: string,
      operation: string,
      amount: number,
    ) {
      const e = await storeEvent(db, side, {
        type: "refund.updated",
        created: thisMonth(),
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "refund",
              id: `re_${randomUUID().replaceAll("-", "")}`,
              status: "succeeded",
              amount,
              currency: "usd",
              livemode: false,
              payment_intent: pi,
              metadata: { asym_operation: operation, asym_intake: donationId },
            },
          },
        }),
      });

      const c = await claimEvent(db, e.id);
      await kit.machine("select public.defer_payment_event($1,$2) r", [
        e.id,
        c.attempt,
      ]);

      const job = await kit.machine(
        "select public.claim_deferred_refund($1) r",
        [e.id],
      );

      return readDeferredOutcome(
        await kit.machine("select public.reduce_deferred_refund($1,$2) r", [
          e.id,
          job.attempt,
        ]),
      );
    }

    type Admin = Awaited<ReturnType<typeof kit.world>>["admin"];

    async function keptFeeRefund(side: Side, admin: Admin) {
      const s = await kit.stage(side, admin, {
        lines: [
          { amount: 10_000 },
          { amount: 300, fund: await feeFund(db, side), fee: true },
        ],
      });

      const gift = (await kit.approve(s)).posted_gift_id;

      const designated = readRowId(
        (
          await db.query(
            "select id from public.posted_gift_lines where posted_gift_id=$1 and not is_fee_cover",
            [gift],
          )
        ).rows[0],
      );

      await role(db, null);
      await db.query(
        "insert into private.staff_refund_activation(tenant_id) values($1)",
        [side.tenant],
      );

      const requested = await asCaller(
        db,
        admin,
        "select public.request_gift_refund($1,$2,$3,$4,$5,true) r",
        [
          gift,
          10_000,
          JSON.stringify({ [designated]: 10_000 }),
          randomUUID(),
          "Return the gift, keep the fee",
        ],
      );

      expect(requested.ok, requested.message).toBe(true);
      const operation = readText(readCommand(must(requested.rows[0])).id);
      expect((await claim(db, operation, 900)).outcome).toBe("claimed");
      expect(
        (await signedRefund(side, s.pi, s.donation, operation, 10_000)).outcome,
      ).toBe("applied");

      await role(db, null);
      expect(
        (
          await db.query(
            `select l.is_fee_cover, (l.amount + COALESCE((select sum(e.amount_delta_cents) from public.posted_gift_entries e
                      where e.tenant_id = l.tenant_id and e.posted_gift_line_id = l.id), 0))::int as cents
               from public.posted_gift_lines l where l.posted_gift_id = $1 order by 1`,
            [gift],
          )
        ).rows,
        "the designated line is returned and the covered fee is kept",
      ).toEqual([
        { is_fee_cover: false, cents: 0 },
        { is_fee_cover: true, cents: 300 },
      ]);

      return gift;
    }

    async function build() {
      const w = await kit.world();
      const A = w.A;
      const B = w.B;
      const books = await usd(A);
      const canadian = await cad(A);
      const booksB = await usd(B);
      const d = await donor(A);
      const dB = await donor(B);
      const other = await secondFund(A);

      await post(A, books, d, month(-14, 10), [{ amount: 1000 }]);
      await post(A, books, d, month(-13), [{ amount: 1100 }]);
      await post(A, books, d, month(-13, "last"), [{ amount: 1200 }]);
      await post(A, books, d, month(-12), [{ amount: 1300 }]);
      await post(A, books, d, month(-12, "last"), [{ amount: 1400 }]);
      await post(A, books, d, month(-10, 3), [
        { amount: 2000 },
        { amount: 3000, fund: other },
        { amount: 150, fee: true },
      ]);
      await post(A, books, d, month(-9, 14), [
        { amount: 5000 },
        { amount: 300, fee: true },
      ]);
      const partial = await post(A, books, d, month(-8, 8), [{ amount: 4000 }]);
      await entry(
        A,
        books,
        partial.id,
        partial.lines[0],
        -1500,
        "refund_reversal",
        month(-3, 4),
      );

      const full = await post(A, books, d, month(-7, 9), [
        { amount: 2500 },
        { amount: 100, fee: true },
      ]);

      await entry(
        A,
        books,
        full.id,
        full.lines[0],
        -2500,
        "refund_reversal",
        month(-2, 2),
      );
      await entry(
        A,
        books,
        full.id,
        full.lines[1],
        -100,
        "refund_reversal",
        month(-2, 2),
      );
      const lost = await post(A, books, d, month(-6, 5), [{ amount: 3000 }]);
      await entry(
        A,
        books,
        lost.id,
        lost.lines[0],
        -3000,
        "dispute_reversal",
        month(-5, 1),
      );
      const won = await post(A, books, d, month(-6, 20), [{ amount: 1800 }]);
      await entry(
        A,
        books,
        won.id,
        won.lines[0],
        -1800,
        "dispute_reversal",
        month(-5, 2),
      );
      await entry(
        A,
        books,
        won.id,
        won.lines[0],
        1800,
        "dispute_reinstatement",
        month(-4, 2),
      );
      await post(A, canadian, d, month(-4, 11), [{ amount: 6000 }]);
      await post(A, canadian, d, month(-12), [{ amount: 700 }]);
      await post(A, canadian, d, month(-13, 15), [{ amount: 800 }]);

      await kit.directCorrections(w.admin);

      const imported = await post(
        A,
        books,
        d,
        month(-5, 6),
        [{ amount: 4200 }],
        true,
      );

      await kit.correct(w.admin, imported.id, "imported_void", {});

      const amended = (await kit.approve(await kit.stage(A, w.admin)))
        .posted_gift_id;

      await kit.correct(w.admin, amended, "amount_correction", {
        amountCents: 6000,
      });

      const moved = (await kit.approve(await kit.stage(A, w.admin)))
        .posted_gift_id;

      const movedLine = readRowId(
        (
          await db.query(
            "select id from public.posted_gift_lines where posted_gift_id=$1 order by line_number limit 1",
            [moved],
          )
        ).rows[0],
      );

      await kit.correct(w.admin, moved, "fund_correction", {
        lineId: movedLine,
        fundId: other,
      });

      await kit.approve(await kit.stage(A, w.admin, { anonymous: true }));

      const restricted = await worker(db, A, "restricted");
      await post(A, books, d, month(-3, 9), [
        { amount: 2600, missionary: restricted },
        { amount: 80, fee: true },
      ]);

      const disputedLost = await kit.stage(A, w.admin);
      await kit.approve(disputedLost);
      await kit.event(disputedLost, "dispute", "lost", 10_000);

      const disputedWon = await kit.stage(A, w.admin);
      await kit.approve(disputedWon);
      const dispute = `dp_${randomUUID().replaceAll("-", "")}`;
      await kit.event(disputedWon, "dispute", "lost", 10_000, dispute);
      await kit.event(disputedWon, "dispute", "won", 10_000, dispute);

      const refunded = await kit.stage(A, w.admin);
      await kit.approve(refunded);
      await kit.event(refunded, "refund", "succeeded", 2500);

      await keptFeeRefund(A, w.admin);

      await giftIntake(db, A, { lines: [{ amount: 900 }] });
      await giftIntake(db, A, {
        lines: [{ amount: 1700 }],
        status: "processing",
      });
      await giftIntake(db, A, { lines: [{ amount: 1900 }], status: "failed" });
      await kit.stage(A, w.admin);

      const monthly = await giftIntake(db, A, {
        lines: [{ amount: 2100 }],
        status: "processing",
      });

      const yearly = await giftIntake(db, A, {
        lines: [{ amount: 2200 }],
        status: "failed",
      });

      await role(db, null);
      await db.query(
        "UPDATE public.donations SET is_recurring = true WHERE id = $1",
        [monthly.donationId],
      );
      await db.query(
        "UPDATE public.donations SET donation_type = 'recurring' WHERE id = $1",
        [yearly.donationId],
      );
      const recurringPosted = await kit.stage(A, w.admin);
      await role(db, null);
      await db.query(
        "UPDATE public.donations SET is_recurring = true WHERE id = $1",
        [recurringPosted.donation],
      );
      await kit.approve(recurringPosted);

      await db.query(
        `INSERT INTO public.donations (tenant_id, fund_id, amount, currency, status, intake_format, is_recurring, donation_type, gift_date)
         VALUES ($1, $2, 2500, 'usd', 'completed', 'legacy_header', true, NULL, $3::date),
                ($1, $2, 3500, 'usd', 'succeeded', 'legacy_header', false, 'recurring', $4::date),
                ($1, $2, 700, 'usd', 'pending', 'legacy_header', false, NULL, $3::date),
                ($1, $2, 650, 'usd', 'processing', 'legacy_header', false, NULL, $3::date),
                ($1, $2, 400, 'usd', 'refunded', 'legacy_header', false, NULL, $3::date),
                ($1, $2, 300, 'usd', NULL, 'legacy_header', true, NULL, $3::date)`,
        [A.tenant, A.fund, month(-2, 5), month(-20, 5)],
      );

      await post(B, booksB, dB, month(-6, 7), [
        { amount: 7700 },
        { amount: 70, fee: true },
      ]);
      await post(B, booksB, dB, month(-14, 7), [{ amount: 7100 }]);
      await kit.approve(await kit.stage(B, w.adminB));
      await giftIntake(db, B, {
        lines: [{ amount: 7300 }],
        status: "processing",
      });
      await role(db, null);
      await db.query(
        `INSERT INTO public.donations (tenant_id, fund_id, amount, currency, status, intake_format, is_recurring)
         VALUES ($1, $2, 7900, 'usd', 'completed', 'legacy_header', true)`,
        [B.tenant, B.fund],
      );

      const roles = [
        ...(await Promise.all(STAFF_ROLES.map((r) => member(A, "staff", r)))),
        await member(A, "staff", "finance", true),
      ];

      return {
        w,
        A,
        B,
        books,
        d,
        roles,
        financeB: await member(B, "staff", "finance"),
      };
    }

    it("answers every figure of the trend and the summary as the posted-line readers did, for every staff role, in both organizations, with the kept months recorded or not", () =>
      inTx(db, async () => {
        const f = await build();
        await forget(f.A.tenant);
        await forget(f.B.tenant);
        await installOldSummary();

        async function compare(label: string, readyA: boolean) {
          for (const who of [...f.roles, f.financeB]) {
            const old = await oldSummary(who);

            await expect(newSummary(who), `${label}: summary`).resolves.toEqual(
              old,
            );

            const months =
              readyA || who === f.financeB ? await oldTrend(who) : NOT_READY;

            await expect(
              newTrend(who),
              `${label}: the trend's months, or that they are not ready`,
            ).resolves.toEqual(months);
          }
        }

        await expect(
          newTrend(must(f.roles[0])),
          "no month is read before it is recorded",
        ).resolves.toEqual(NOT_READY);

        for (const who of f.roles) {
          const old = await oldSummary(who);

          await expect(newSummary(who), "not ready: summary").resolves.toEqual(
            old,
          );
        }

        await expect(record(f.A.tenant)).resolves.toMatchObject({
          complete: true,
        });
        await expect(record(f.B.tenant)).resolves.toMatchObject({
          complete: true,
        });
        await compare("recorded", true);

        const trendA = rowsOf(await oldTrend(must(f.roles[0])));

        expect(trendA).toEqual([
          { month: month(-12), currency: "CAD", designated: "700", gifts: "1" },
          {
            month: month(-12),
            currency: "USD",
            designated: "2700",
            gifts: "2",
          },
          {
            month: month(-10),
            currency: "USD",
            designated: "5000",
            gifts: "1",
          },
          { month: month(-9), currency: "USD", designated: "5000", gifts: "1" },
          { month: month(-8), currency: "USD", designated: "2500", gifts: "1" },
          { month: month(-6), currency: "USD", designated: "1800", gifts: "1" },
          { month: month(-4), currency: "CAD", designated: "6000", gifts: "1" },
          { month: month(-3), currency: "USD", designated: "2600", gifts: "1" },
          ...trendA.filter((row) => row.month === month(0)),
        ]);
        const trendB = rowsOf(await oldTrend(f.financeB));

        expect(trendB).toEqual([
          { month: month(-6), currency: "USD", designated: "7700", gifts: "1" },
          ...trendB.filter((row) => row.month === month(0)),
        ]);

        await forget(f.A.tenant);
        await compare("forgotten", false);
        await expect(newTrend(must(f.roles[0]))).resolves.toEqual(NOT_READY);

        await record(f.A.tenant);
        await role(db, null);
        await db.query(
          "UPDATE private.giving_month SET ready = false WHERE tenant_id = $1 AND month_start = $2",
          [f.A.tenant, month(-9)],
        );
        await compare("one bucket not ready", false);
        await expect(newTrend(must(f.roles[0]))).resolves.toEqual(NOT_READY);

        await role(db, null);
        await db.query(
          "ALTER TABLE private.giving_month RENAME TO giving_month_aside",
        );

        for (const who of [...f.roles, f.financeB]) {
          const old = await oldSummary(who);

          await expect(
            newSummary(who),
            "no month table: summary",
          ).resolves.toEqual(old);
          await expect(
            newTrend(who),
            "no month table: the trend's months are not ready",
          ).resolves.toEqual(NOT_READY);
        }

        await role(db, null);
        await db.query(
          "ALTER TABLE private.giving_month_aside RENAME TO giving_month",
        );

        for (const [membership, staffRole] of [
          ["donor", null],
          ["missionary", null],
        ] as const) {
          const outsider = await member(f.A, membership, staffRole);
          await expect(newSummary(outsider)).resolves.toEqual({
            refused: "42501",
          });
          await expect(oldSummary(outsider)).resolves.toEqual({
            refused: "42501",
          });
          await expect(
            rowsAs(outsider, NEW_TREND, [WINDOW.from, WINDOW.to]),
          ).resolves.toEqual([]);
          await expect(oldTrend(outsider)).resolves.toEqual([]);
        }
      }));

    it("keeps one gift, 5,000 designated cents and a 5,000 cent average on both readers, recorded or not, when a staff refund returned a gift's 10,000 designated cents and kept its 300 cent covered fee beside a separate 5,000 cent gift, and counts no gift where only the kept fee remains, while the month and donor gross counts still count the fee-only gift (G1 decision A)", () =>
      inTx(db, async () => {
        const w = await kit.world();
        await installOldSummary();
        const financeA = await member(w.A, "staff", "finance");
        const financeB = await member(w.B, "staff", "finance");
        await kit.directCorrections(w.admin);
        await kit.directCorrections(w.adminB);

        await keptFeeRefund(w.A, w.admin);
        await kit.approve(
          await kit.stage(w.A, w.admin, { lines: [{ amount: 5000 }] }),
        );
        const onlyFee = await keptFeeRefund(w.B, w.adminB);

        const cases = [
          {
            who: financeA,
            summary: { total_received: "5000", successful_count: "1" },
            average: 5000,
            trend: [
              {
                month: month(0),
                currency: "USD",
                designated: "5000",
                gifts: "1",
              },
            ],
          },
          {
            who: financeB,
            summary: { total_received: "0", successful_count: "0" },
            average: 0,
            trend: [],
          },
        ];

        const recordBoth = async () => {
          await expect(record(w.A.tenant)).resolves.toMatchObject({
            complete: true,
          });
          await expect(record(w.B.tenant)).resolves.toMatchObject({
            complete: true,
          });
        };

        for (const recorded of [false, true]) {
          if (recorded) {
            await recordBoth();
          } else {
            await forget(w.A.tenant);
            await forget(w.B.tenant);
          }

          for (const c of cases) {
            const label = `${recorded ? "recorded" : "not recorded"}, ${c.who === financeA ? "kept fee beside a gift" : "only the kept fee"}`;
            const old = await oldSummary(c.who);
            const oldRow = must(rowsOf(old)[0]);

            expect(oldRow, `${label}: the posted-line summary`).toMatchObject(
              c.summary,
            );
            expect(Number(oldRow.average_gift), `${label}: average`).toBe(
              c.average,
            );
            await expect
              .soft(newSummary(c.who), `${label}: the summary`)
              .resolves.toEqual(old);
            await expect(
              oldTrend(c.who),
              `${label}: the posted-line trend`,
            ).resolves.toEqual(c.trend);
            await expect
              .soft(newTrend(c.who), `${label}: the trend`)
              .resolves.toEqual(recorded ? c.trend : NOT_READY);
          }
        }

        await role(db, null);

        const gross = async (tenant: string) =>
          readRow(
            (
              await db.query(
                `SELECT sum(gift_count)::text AS gifts, sum(designated_cents)::text AS designated,
                        sum(fee_cover_cents)::text AS fee
                   FROM private.giving_month WHERE tenant_id = $1`,
                [tenant],
              )
            ).rows[0],
          );

        await expect(
          gross(w.A.tenant),
          "the month's gross count counts the fee-only gift and the separate gift",
        ).resolves.toEqual({ gifts: "2", designated: "5000", fee: "300" });
        await expect(
          gross(w.B.tenant),
          "the month's gross count counts the fee-only gift",
        ).resolves.toEqual({ gifts: "1", designated: "0", fee: "300" });
        await expect(
          db
            .query(
              `SELECT dg.gift_count::text AS gifts, dg.designated_cents::text AS designated,
                      dg.fee_cover_cents::text AS fee
                 FROM private.donor_giving AS dg
                 JOIN public.posted_gifts AS g ON g.tenant_id = dg.tenant_id AND g.donor_id = dg.donor_id
                WHERE g.id = $1 AND dg.currency = g.currency`,
              [onlyFee],
            )
            .then((r) => readRows(r.rows)),
          "the donor's gross giving counts the fee-only gift",
        ).resolves.toEqual([{ gifts: "1", designated: "0", fee: "300" }]);
      }));

    it("keeps an online gift in the month it was paid in its issuer's tax time zone, not the UTC month of the payment or the month it was posted, on both readers", () =>
      inTx(db, async () => {
        const w = await kit.world();
        const finance = await member(w.A, "staff", "finance");

        const lateEvening = postingKit(db, () =>
          epochSeconds(`${month(-2)}T02:00:00Z`),
        );

        const gift = await lateEvening.approve(
          await lateEvening.stage(w.A, w.admin, { lines: [{ amount: 5000 }] }),
        );

        await role(db, null);
        await expect(
          db
            .query(
              "SELECT gift_date::text AS date, gift_date_time_zone AS zone FROM public.posted_gifts WHERE id = $1",
              [gift.posted_gift_id],
            )
            .then((r) => readRows(r.rows)),
        ).resolves.toEqual([
          { date: month(-3, "last"), zone: "America/New_York" },
        ]);
        await expect(record(w.A.tenant)).resolves.toMatchObject({
          complete: true,
        });

        const trend = [
          { month: month(-3), currency: "USD", designated: "5000", gifts: "1" },
        ];

        await expect(oldTrend(finance)).resolves.toEqual(trend);
        await expect(newTrend(finance)).resolves.toEqual(trend);
      }));

    async function monthCatalog() {
      await role(db, null);

      const functions = await db.query(
        `SELECT p.oid::regprocedure::text AS signature, pg_get_userbyid(p.proowner) AS owner,
                p.proacl::text AS acl, pg_get_functiondef(p.oid) AS def
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE (n.nspname = 'private' AND p.proname IN ('compute_giving_month_bucket', 'compute_giving_month_figures',
                   'maintain_giving_month', 'rebuild_giving_month_bucket', 'rebuild_giving_month',
                   'check_giving_month_coverage', 'record_giving_month_coverage',
                   'giving_month_coverage_after_tenants', 'giving_month_coverage_before_tenant_delete'))
             OR (n.nspname = 'public' AND p.proname IN ('staff_giving_months', 'staff_contributions_summary'))
          ORDER BY p.oid::regprocedure::text COLLATE "C"`,
      );

      const columns = await db.query(
        `SELECT a.attname AS name FROM pg_attribute a
          WHERE a.attrelid = 'private.giving_month'::regclass AND a.attnum > 0 AND NOT a.attisdropped
          ORDER BY a.attnum`,
      );

      const checks = await db.query(
        `SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS def, c.convalidated AS valid
           FROM pg_constraint c WHERE c.conrelid = 'private.giving_month'::regclass
          ORDER BY c.conname::text COLLATE "C"`,
      );

      return {
        functions: readRows(functions.rows),
        columns: readRows(columns.rows).map((row) => readText(row.name)),
        checks: readRows(checks.rows),
      };
    }

    async function monthCounts(tenant: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT month_start::text AS month, gift_count::text AS gifts,
                  designated_gift_count::text AS designated_gifts, ready
             FROM private.giving_month WHERE tenant_id = $1 ORDER BY month_start, shard`,
            [tenant],
          )
        ).rows,
      );
    }

    async function rebuildMonths(tenant: string) {
      await role(db, null);
      let after: (string | number | null)[] = [null, null, null];

      for (;;) {
        const { rows } = await db.query(
          `SELECT currency, month_start::text AS month, shard::int AS shard
             FROM private.rebuild_giving_month($1, $2, $3::date, $4::smallint, 16)`,
          [tenant, ...after],
        );

        const last = readRows(rows).at(-1);

        if (last === undefined) {
          return;
        }

        after = [
          readText(last.currency),
          readText(last.month),
          readInteger(last.shard),
        ];
      }
    }

    it("upgrades from the previous release and rolls back: buckets kept before the designated gift count existed have none, both readers keep the posted lines until the months rebuild fills every count and records the organization, a write in the break leaves an unknown count unknown and fills a new bucket, and the rollback of both files restores the previous release's catalog and grants", () =>
      inTx(db, async () => {
        const w = await kit.world();
        await installOldSummary();
        const finance = await member(w.A, "staff", "finance");
        const books = await usd(w.A);
        const d = await donor(w.A);

        const layered = await monthCatalog();
        await role(db, null);
        await unwindMonthLayers(db);
        const previous = await monthCatalog();

        expect(previous.columns).not.toContain("designated_gift_count");
        expect(
          previous.functions.map((f) => readText(f.signature)),
        ).not.toContain(
          "private.compute_giving_month_figures(uuid,text,date,smallint)",
        );
        expect(previous.checks.map((c) => readText(c.name))).not.toContain(
          "giving_month_designated_gift_count_check",
        );

        await post(w.A, books, d, month(0, 2), [{ amount: 5000 }]);

        const kept = await post(w.A, books, d, month(0, 3), [
          { amount: 10_000 },
          { amount: 300, fee: true },
        ]);

        await entry(
          w.A,
          books,
          kept.id,
          kept.lines[0],
          -10_000,
          "refund_reversal",
          month(0, 4),
        );

        await restoreMonthLayers(db);
        await expect(monthCatalog()).resolves.toEqual(layered);
        await expect(monthCounts(w.A.tenant)).resolves.toEqual([
          {
            month: month(0),
            gifts: "2",
            designated_gifts: null,
            ready: true,
          },
        ]);
        await expect(record(w.A.tenant)).resolves.toMatchObject({
          complete: false,
          unready_buckets: "1",
          mismatched_buckets: "0",
        });
        await expect(newTrend(finance)).resolves.toEqual(NOT_READY);

        const before = await oldSummary(finance);
        expect(before).toEqual([
          expect.objectContaining({
            total_received: "5000",
            successful_count: "1",
          }),
        ]);
        await expect(newSummary(finance)).resolves.toEqual(before);

        await post(w.A, books, d, month(0, 5), [{ amount: 2000 }]);
        await post(w.A, books, d, month(-2, 5), [{ amount: 700 }]);

        await expect(
          monthCounts(w.A.tenant),
          "a write in the break keeps the unknown count unknown and fills a new bucket",
        ).resolves.toEqual([
          {
            month: month(-2),
            gifts: "1",
            designated_gifts: "1",
            ready: true,
          },
          {
            month: month(0),
            gifts: "3",
            designated_gifts: null,
            ready: true,
          },
        ]);
        await expect(record(w.A.tenant)).resolves.toMatchObject({
          complete: false,
          unready_buckets: "1",
        });
        await expect(newTrend(finance)).resolves.toEqual(NOT_READY);

        await rebuildMonths(w.A.tenant);
        await expect(monthCounts(w.A.tenant)).resolves.toEqual([
          {
            month: month(-2),
            gifts: "1",
            designated_gifts: "1",
            ready: true,
          },
          {
            month: month(0),
            gifts: "3",
            designated_gifts: "2",
            ready: true,
          },
        ]);
        await expect(record(w.A.tenant)).resolves.toMatchObject({
          complete: true,
        });

        const trend = [
          { month: month(-2), currency: "USD", designated: "700", gifts: "1" },
          { month: month(0), currency: "USD", designated: "7000", gifts: "2" },
        ];

        await expect(oldTrend(finance)).resolves.toEqual(trend);
        await expect(newTrend(finance)).resolves.toEqual(trend);

        const after = await oldSummary(finance);
        expect(after).toEqual([
          expect.objectContaining({
            total_received: "7700",
            successful_count: "3",
          }),
        ]);
        await expect(newSummary(finance)).resolves.toEqual(after);

        await role(db, null);
        await unwindMonthLayers(db);
        await expect(
          monthCatalog(),
          "the rollback restores the previous release",
        ).resolves.toEqual(previous);

        await restoreMonthLayers(db);
        await expect(monthCounts(w.A.tenant)).resolves.toEqual([
          {
            month: month(-2),
            gifts: "1",
            designated_gifts: null,
            ready: true,
          },
          {
            month: month(0),
            gifts: "3",
            designated_gifts: null,
            ready: true,
          },
        ]);
        await expect(newTrend(finance)).resolves.toEqual(NOT_READY);
        await expect(newSummary(finance)).resolves.toEqual(after);
      }));

    it("reads the trend and the summary as a signed-in staff member without one posted line, within a buffer bound that does not move when both organizations' histories grow tenfold", () =>
      inTx(db, async () => {
        await db.query(
          "REINDEX INDEX public.donations_tenant_legacy_processing_idx",
        );

        const f = await build();
        const finance = must(f.roles.at(-1));
        const booksB = await usd(f.B);
        const dB = await donor(f.B);

        async function grow(count: number) {
          for (const [side, books, giver] of [
            [f.A, f.books, f.d],
            [f.B, booksB, dB],
          ] as const) {
            await role(db, null);

            const grown = await db.query<{ id: string }>(
              `INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
                 amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
               SELECT $1,gen_random_uuid()::text,'manual',$2,$3,1050,'usd',($4::date + (n % 720)),
                 'issuer_tax_id_missing','issuer_tax_id_missing','human'
                 FROM generate_series(1,$5::int) AS n RETURNING id`,
              [side.tenant, giver, books.entity, month(-24), count],
            );

            await db.query(
              `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
               SELECT $1,g.id,$2,'usd',1,$3,1050 FROM unnest($4::uuid[]) AS g(id)`,
              [
                side.tenant,
                books.entity,
                books.fund,
                grown.rows.map((row) => row.id),
              ],
            );
            await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
            await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

            const intakes = Array.from({ length: count }, () => randomUUID());
            await db.query(
              "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
            );
            await role(db, "tenant_guard");
            await db.query("SELECT tenant_guard.enter($1::uuid)", [
              side.tenant,
            ]);
            await db.query(
              `INSERT INTO public.donations
                 (id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode,
                  amount, currency, is_anonymous)
               SELECT i.id, $2, $3, $4, $5, false, 1050, 'usd', false FROM unnest($1::uuid[]) AS i(id)`,
              [intakes, side.tenant, side.entity, side.binding, side.account],
            );
            await db.query(
              `INSERT INTO public.donation_intake_lines
                 (tenant_id, donation_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount)
               SELECT $2, i.id, $3, 1, $4, NULL, false, 1050 FROM unnest($1::uuid[]) AS i(id)`,
              [intakes, side.tenant, side.entity, side.fund],
            );
            await role(db, null);
            await db.query(
              "UPDATE public.donations SET status = 'completed' WHERE tenant_id = $1 AND id = ANY($2::uuid[])",
              [side.tenant, intakes],
            );
          }

          await role(db, null);
          await db.query(
            "ANALYZE public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries, public.donations, public.staged_gifts, private.giving_month",
          );
        }

        async function measure(sql: string, params: unknown[]) {
          const plans: ReturnType<typeof explainPlan>[] = [];
          const scans: [string, number][] = [];

          const collect = ({ message }: { message?: string }) => {
            if (!message?.includes('"Query Text"')) {
              return;
            }

            plans.push(explainPlan(message));
            scans.push(
              ...scanBuffers(
                loggedPlan.parse(
                  JSON.parse(message.slice(message.indexOf("{"))),
                ).Plan,
              ),
            );
          };

          await role(db, null);
          await db.query(`LOAD 'auto_explain';
            SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_timing=off;
            SET LOCAL auto_explain.log_buffers=on; SET LOCAL auto_explain.log_verbose=on;
            SET LOCAL auto_explain.log_nested_statements=on; SET LOCAL auto_explain.log_format='json';
            SET LOCAL client_min_messages='log'; SET LOCAL auto_explain.log_min_duration=0`);

          const sessionId = await fixtureSessionId(
            db,
            "authenticated",
            finance.user,
            finance.tenant,
          );

          await db.query(
            `SELECT set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true)`,
            [
              JSON.stringify({
                session_id: sessionId,
                sub: finance.user,
                role: "authenticated",
              }),
              JSON.stringify({
                "x-asym-tenant": finance.tenant,
                "x-asym-assignment": finance.assignment,
              }),
            ],
          );

          db.on("notice", collect);

          try {
            await role(db, "authenticated");
            const answer = await attempt(db, sql, params);
            expect
              .soft(answer.ok, `${sql}: ${answer.message ?? ""}`)
              .toBe(true);
          } finally {
            db.off("notice", collect);
            await role(db, null);
            await db.query(
              "SET LOCAL auto_explain.log_min_duration=-1; SET LOCAL client_min_messages='notice'",
            );
            await db.query(
              "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true)",
            );
          }

          const relations = [
            ...new Set(
              plans.flatMap(function walk(node): string[] {
                return [
                  ...(node["Relation Name"] ? [node["Relation Name"]] : []),
                  ...(node.Plans ?? []).flatMap(walk),
                ];
              }),
            ),
          ].sort(byText);

          const byScan = new Map<string, number>();

          for (const [name, count] of scans) {
            byScan.set(name, (byScan.get(name) ?? 0) + count);
          }

          const examined = new Map<string, number>();

          for (const node of plans.flatMap(function all(n): typeof plans {
            return [n, ...(n.Plans ?? []).flatMap(all)];
          })) {
            const name = node["Relation Name"];

            if (name && HISTORY_RELATIONS.has(name)) {
              examined.set(
                name,
                (examined.get(name) ?? 0) +
                  (node["Actual Rows"] +
                    (node["Rows Removed by Filter"] ?? 0) +
                    (node["Rows Removed by Index Recheck"] ?? 0)) *
                    node["Actual Loops"],
              );
            }
          }

          return {
            relations,
            buffers: scans.reduce((sum, [, count]) => sum + count, 0),
            donations: DIRECT_INTAKE_RELATIONS.reduce(
              (sum, name) => sum + (examined.get(name) ?? 0),
              0,
            ),
            intake: INTAKE_RELATIONS.reduce(
              (sum, name) => sum + (examined.get(name) ?? 0),
              0,
            ),
            months: examined.get("giving_month") ?? 0,
            detail: `${[...byScan].map(([name, count]) => `${name} ${count}`).join(", ")}; rows examined: ${[
              ...examined,
            ]
              .map(([name, count]) => `${name} ${count}`)
              .join(", ")}`,
          };
        }

        const TREND =
          "SELECT * FROM public.staff_giving_months($1::date, $2::date)";

        const SUMMARY_CALL =
          "SELECT * FROM public.staff_contributions_summary()";

        async function recordMonths() {
          await role(db, null);

          const recorded = await attempt(
            db,
            "SELECT * FROM private.record_giving_month_coverage($1)",
            [f.A.tenant],
          );

          expect
            .soft(
              recorded,
              `the organization's months are recorded complete: ${JSON.stringify(recorded.rows)}`,
            )
            .toMatchObject({ ok: true, rows: [{ complete: true }] });
        }

        await role(db, null);

        const otherStagedRows = Number(
          must(
            readRows(
              (
                await db.query(
                  "SELECT count(*)::text AS n FROM public.staged_gifts WHERE tenant_id NOT IN ($1, $2)",
                  [f.A.tenant, f.B.tenant],
                )
              ).rows,
            )[0],
          ).n,
        );

        await grow(1000);
        await recordMonths();

        const small = {
          summary: await measure(SUMMARY_CALL, []),
          trend: await measure(TREND, [WINDOW.from, WINDOW.to]),
        };

        await grow(9000);
        await recordMonths();

        const large = {
          summary: await measure(SUMMARY_CALL, []),
          trend: await measure(TREND, [WINDOW.from, WINDOW.to]),
        };

        for (const [name, reading] of Object.entries({
          "small trend": small.trend,
          "small summary": small.summary,
          "large trend": large.trend,
          "large summary": large.summary,
        })) {
          expect
            .soft(
              reading.relations.filter((r) => POSTED_LINE_RELATIONS.has(r)),
              `${name} reads no posted line: ${reading.relations.join(", ")}`,
            )
            .toEqual([]);
        }

        for (const [name, reading, bound, direct, intake, months] of [
          ["small trend", small.trend, TREND_BUFFERS, 0, 0, monthRows(13)],
          ["large trend", large.trend, TREND_BUFFERS, 0, 0, monthRows(13)],
          [
            "small summary",
            small.summary,
            SUMMARY_BUFFERS,
            INTAKE_ROWS,
            INTAKE_ROWS + otherStagedRows,
            monthRows(26),
          ],
          [
            "large summary",
            large.summary,
            SUMMARY_BUFFERS,
            INTAKE_ROWS,
            INTAKE_ROWS + otherStagedRows,
            monthRows(26),
          ],
        ] as const) {
          expect
            .soft(
              reading.buffers,
              `${name} buffers read by scans: ${reading.detail}`,
            )
            .toBeLessThanOrEqual(bound);
          expect
            .soft(
              reading.donations,
              `${name} donation and posted-gift rows examined: ${reading.detail}`,
            )
            .toBeLessThanOrEqual(direct);
          expect
            .soft(
              reading.intake,
              `${name} intake and gift rows examined: ${reading.detail}`,
            )
            .toBeLessThanOrEqual(intake);
          expect
            .soft(
              reading.months,
              `${name} kept month rows examined: ${reading.detail}`,
            )
            .toBeLessThanOrEqual(months);
        }

        expect
          .soft(
            large.trend.months,
            `trend kept month rows stay flat after tenfold growth: ${small.trend.detail} -> ${large.trend.detail}`,
          )
          .toBeLessThanOrEqual(small.trend.months);
        expect
          .soft(
            large.summary.months,
            `summary kept month rows stay flat after tenfold growth: ${small.summary.detail} -> ${large.summary.detail}`,
          )
          .toBeLessThanOrEqual(small.summary.months);
        expect
          .soft(
            large.trend.buffers - small.trend.buffers,
            `trend buffer growth stays bounded after tenfold growth: ${small.trend.detail} -> ${large.trend.detail}`,
          )
          .toBeLessThanOrEqual(TREND_GROWTH_BUFFERS);
        expect
          .soft(
            large.summary.buffers - small.summary.buffers,
            `summary buffer growth stays bounded after tenfold growth: ${small.summary.detail} -> ${large.summary.detail}`,
          )
          .toBeLessThanOrEqual(SUMMARY_GROWTH_BUFFERS);
        expect
          .soft(
            large.summary.intake - small.summary.intake,
            `summary intake rows examined stay flat after tenfold growth: ${small.summary.detail} -> ${large.summary.detail}`,
          )
          .toBeLessThanOrEqual(INTAKE_ROWS);
      }));

    it("creates the coverage table owner only, the readers with their marks and grants, and refuses the recorder to every request role", () =>
      inTx(db, async () => {
        await role(db, null);
        await db.query("SET LOCAL search_path = ''");

        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS signature, pg_get_userbyid(p.proowner) AS owner,
                  p.prosecdef AS definer, p.provolatile AS volatility, p.proconfig AS config,
                  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
                  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                  has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
                  has_function_privilege('tenant_guard', p.oid, 'EXECUTE') AS tenant_guard
             FROM pg_proc p
            WHERE p.oid IN ('private.giving_month_coverage_after_tenants()'::regprocedure,
                            'private.giving_month_coverage_before_tenant_delete()'::regprocedure,
                            'private.record_giving_month_coverage(uuid)'::regprocedure,
                            'public.staff_giving_months(date,date)'::regprocedure,
                            'public.staff_home_counts(uuid)'::regprocedure,
                            'public.staff_contributions_summary()'::regprocedure)
            ORDER BY p.oid::regprocedure::text COLLATE "C"`,
        );

        expect(rows).toEqual([
          {
            signature: "private.giving_month_coverage_after_tenants()",
            owner: "postgres",
            definer: true,
            volatility: "v",
            config: ['search_path=""'],
            authenticated: false,
            anon: false,
            service_role: false,
            tenant_guard: false,
          },
          {
            signature: "private.giving_month_coverage_before_tenant_delete()",
            owner: "postgres",
            definer: true,
            volatility: "v",
            config: ['search_path=""'],
            authenticated: false,
            anon: false,
            service_role: false,
            tenant_guard: false,
          },
          {
            signature: "private.record_giving_month_coverage(uuid)",
            owner: "postgres",
            definer: false,
            volatility: "v",
            config: ['search_path=""'],
            authenticated: false,
            anon: false,
            service_role: false,
            tenant_guard: false,
          },
          {
            signature: "public.staff_contributions_summary()",
            owner: "postgres",
            definer: false,
            volatility: "s",
            config: ['search_path=""'],
            authenticated: true,
            anon: false,
            service_role: false,
            tenant_guard: false,
          },
          {
            signature: "public.staff_giving_months(date,date)",
            owner: "postgres",
            definer: true,
            volatility: "s",
            config: ['search_path=""'],
            authenticated: true,
            anon: false,
            service_role: false,
            tenant_guard: false,
          },
          {
            signature: "public.staff_home_counts(uuid)",
            owner: "postgres",
            definer: false,
            volatility: "s",
            config: ['search_path=""'],
            authenticated: true,
            anon: false,
            service_role: false,
            tenant_guard: false,
          },
        ]);

        const table = await db.query(
          `SELECT pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
                  c.relacl::text AS acl, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
             FROM pg_class c WHERE c.oid = 'private.giving_month_coverage'::regclass`,
        );

        expect(table.rows).toEqual([
          {
            owner: "postgres",
            rls: true,
            force: true,
            acl: "{postgres=arwdDxtm/postgres}",
            policies: 0,
          },
        ]);

        for (const name of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ]) {
          await role(db, name);
          await expect(
            attempt(db, "SELECT count(*) FROM private.giving_month_coverage"),
            `${name} cannot read the coverage table`,
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await role(db, null);
        }
      }));

    it("records an organization's months only when the bucket law is complete, and the reader refuses months that are not first days", () =>
      inTx(db, async () => {
        const f = await build();
        const finance = must(f.roles.at(-1));

        await expect(record(f.A.tenant)).resolves.toMatchObject({
          complete: true,
          missing_buckets: "0",
        });

        await role(db, null);
        await db.query(
          "DELETE FROM private.giving_month WHERE tenant_id = $1 AND month_start = $2",
          [f.A.tenant, month(-9)],
        );

        await expect(record(f.A.tenant)).resolves.toMatchObject({
          complete: false,
        });
        await role(db, null);
        expect(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM private.giving_month_coverage WHERE tenant_id = $1",
              [f.A.tenant],
            )
          ).rows,
        ).toEqual([{ n: 0 }]);
        await expect(newTrend(finance)).resolves.toEqual(NOT_READY);

        await expect(
          asCaller(
            db,
            finance,
            "SELECT * FROM public.staff_giving_months($1::date, NULL)",
            [month(-1, 2)],
          ),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
        await expect(
          asCaller(
            db,
            finance,
            "SELECT * FROM public.staff_giving_months($1::date, $2::date)",
            [month(0), month(-1)],
          ),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
      }));

    it("counts the home's donors, workers and active funds under the caller's row security as the three head requests did", () =>
      inTx(db, async () => {
        const f = await build();
        const finance = must(f.roles.at(-1));
        const outsider = await member(f.A, "donor", null);

        await role(db, null);
        await db.query(
          `INSERT INTO public.funds (tenant_id, legal_entity_id, name, currency, is_active, system_purpose)
           VALUES ($1, $2, 'Closed Ministry Fund', 'usd', false, NULL)`,
          [f.A.tenant, f.A.entity],
        );

        const fundTotals = readRow(
          (
            await db.query(
              `SELECT count(*)::text AS total,
                      count(*) FILTER (WHERE system_purpose IS NOT NULL AND is_active)::text AS active_system,
                      count(*) FILTER (WHERE system_purpose IS NULL AND NOT is_active)::text AS inactive_ordinary
                 FROM public.funds
                WHERE tenant_id = $1`,
              [f.A.tenant],
            )
          ).rows[0],
        );

        const activeSystemFunds = Number(fundTotals.active_system);
        const inactiveOrdinaryFunds = Number(fundTotals.inactive_ordinary);
        expect(activeSystemFunds).toBeGreaterThan(0);
        expect(inactiveOrdinaryFunds).toBeGreaterThan(0);

        const counts = await rowsAs(
          finance,
          "SELECT * FROM public.staff_home_counts($1)",
          [f.A.tenant],
        );

        const heads = await rowsAs(
          finance,
          `SELECT (SELECT count(*) FROM public.donors WHERE tenant_id = $1)::text AS crm_record_count,
                  (SELECT count(*) FROM public.missionaries WHERE tenant_id = $1)::text AS missionary_count,
                  (SELECT count(*) FROM public.funds WHERE tenant_id = $1 AND system_purpose IS NULL AND is_active)::text AS active_fund_count`,
          [f.A.tenant],
        );

        expect(counts).toEqual(heads);
        expect(
          Number(must(rowsOf(counts)[0]).crm_record_count),
        ).toBeGreaterThan(0);
        expect(Number(must(rowsOf(counts)[0]).active_fund_count)).toBe(
          Number(fundTotals.total) - activeSystemFunds - inactiveOrdinaryFunds,
        );

        await role(db, null);

        const ownerCounts = readRow(
          (
            await db.query(
              "SELECT active_fund_count::text AS active_fund_count FROM public.staff_home_counts($1)",
              [f.A.tenant],
            )
          ).rows[0],
        );

        expect(Number(ownerCounts.active_fund_count)).toBe(
          Number(fundTotals.total) - activeSystemFunds - inactiveOrdinaryFunds,
        );

        const outsiderHeads = await rowsAs(
          outsider,
          `SELECT (SELECT count(*) FROM public.donors WHERE tenant_id = $1)::text AS crm_record_count,
                  (SELECT count(*) FROM public.missionaries WHERE tenant_id = $1)::text AS missionary_count,
                  (SELECT count(*) FROM public.funds WHERE tenant_id = $1 AND system_purpose IS NULL AND is_active)::text AS active_fund_count`,
          [f.A.tenant],
        );

        await expect(
          rowsAs(outsider, "SELECT * FROM public.staff_home_counts($1)", [
            f.A.tenant,
          ]),
        ).resolves.toEqual(outsiderHeads);
      }));

    it("records coverage automatically for an organization provisioned after the backfill and allows empty tenant deletion", () =>
      inTx(db, async () => {
        await role(db, null);

        const operator = randomUUID();
        await db.query("INSERT INTO auth.users (id) VALUES ($1)", [operator]);
        await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
          operator,
        ]);
        await db.query(
          "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'fr41a acceptance', 'FR-41a new org coverage operator')",
          [operator],
        );

        const slug = `fr41a-new-${randomUUID().slice(0, 8)}`;

        await db.query("SET LOCAL ROLE authenticated");
        await db.query(
          "SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', '', true)",
          [
            JSON.stringify({
              sub: operator,
              role: "authenticated",
              aal: "aal2",
            }),
          ],
        );

        const provisioned = readRow(
          (
            await db.query(
              "SELECT public.provision_tenant($1, $2, $3, $4, 'development', 'FR-41a new org coverage') AS r",
              [
                `key-${slug}`,
                "Fresh Kept Totals Ministry",
                slug,
                `admin@${slug}.test`,
              ],
            )
          ).rows[0],
        );

        await role(db, null);

        const payload = z
          .looseObject({ tenant_id: z.string() })
          .parse(provisioned.r);

        const tenantId = payload.tenant_id;

        expect(
          readRows(
            (
              await db.query(
                `SELECT count(*)::text AS n
                   FROM private.giving_month_coverage
                  WHERE tenant_id = $1
                    AND month_table = pg_catalog.to_regclass('private.giving_month')`,
                [tenantId],
              )
            ).rows,
          ),
        ).toEqual([{ n: "1" }]);

        const entityId = String(
          must(
            readRows(
              (
                await db.query(
                  "SELECT id::text AS id FROM public.legal_entities WHERE tenant_id = $1 LIMIT 1",
                  [tenantId],
                )
              ).rows,
            )[0],
          ).id,
        );

        const fundId = String(
          must(
            readRows(
              (
                await db.query(
                  "SELECT id::text AS id FROM public.funds WHERE tenant_id = $1 AND system_purpose IS NULL LIMIT 1",
                  [tenantId],
                )
              ).rows,
            )[0],
          ).id,
        );

        const feeFundId = String(
          must(
            readRows(
              (
                await db.query(
                  "SELECT id::text AS id FROM public.funds WHERE tenant_id = $1 AND system_purpose = 'fee_cover' LIMIT 1",
                  [tenantId],
                )
              ).rows,
            )[0],
          ).id,
        );

        const newSide = {
          tenant: tenantId,
          entity: entityId,
          otherEntity: entityId,
          fund: fundId,
          binding: randomUUID(),
          account: "acct_unused",
        } satisfies Side;

        const finance = await member(newSide, "staff", "finance");
        const donorId = await donor(newSide);

        await post(
          newSide,
          { entity: entityId, currency: "usd", fund: fundId, fee: feeFundId },
          donorId,
          month(0, 5),
          [{ amount: 4200 }, { amount: 150, fee: true }],
        );

        await expect(newTrend(finance)).resolves.toEqual([
          {
            month: month(0),
            currency: "USD",
            designated: "4200",
            gifts: "1",
          },
        ]);

        await role(db, null);

        const emptyTenantId = String(
          must(
            readRows(
              (
                await db.query(
                  "INSERT INTO public.tenants (name, slug) VALUES ($1, $2) RETURNING id::text AS id",
                  ["Disposable Org", `fr41a-del-${randomUUID().slice(0, 8)}`],
                )
              ).rows,
            )[0],
          ).id,
        );

        expect(
          readRows(
            (
              await db.query(
                "SELECT count(*)::text AS n FROM private.giving_month_coverage WHERE tenant_id = $1",
                [emptyTenantId],
              )
            ).rows,
          ),
        ).toEqual([{ n: "1" }]);

        await db.query("DELETE FROM public.tenants WHERE id = $1", [
          emptyTenantId,
        ]);

        expect(
          readRows(
            (
              await db.query(
                "SELECT count(*)::text AS n FROM private.giving_month_coverage WHERE tenant_id = $1",
                [emptyTenantId],
              )
            ).rows,
          ),
        ).toEqual([{ n: "0" }]);
      }));

    it("removes an organization's coverage row when the organization is deleted in replica mode, where foreign keys do not hold, so no foreign key loses its parent, and records none for an organization copied in that mode", () =>
      inTx(db, async () => {
        await role(db, null);

        const [created, copied] = [randomUUID(), randomUUID()];

        const covered = async () =>
          (
            await db.query<{ tenant_id: string }>(
              "SELECT tenant_id::text FROM private.giving_month_coverage WHERE tenant_id = ANY($1::uuid[])",
              [[created, copied]],
            )
          ).rows.map((row) => row.tenant_id);

        const addOrganization = (id: string) =>
          db.query(
            "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'Replica Mode Org', 'fr41a-' || $1::uuid::text)",
            [id],
          );

        const before = await foreignKeyOrphans(db);

        await addOrganization(created);
        await expect(covered()).resolves.toEqual([created]);

        await db.query("SET LOCAL session_replication_role = replica");
        await addOrganization(copied);
        await expect(covered()).resolves.toEqual([created]);

        await db.query(
          "DELETE FROM public.tenants WHERE id = ANY($1::uuid[])",
          [[created, copied]],
        );
        await db.query("SET LOCAL session_replication_role = origin");

        await expect(covered()).resolves.toEqual([]);
        await expect(foreignKeyOrphans(db)).resolves.toEqual(before);
      }));
  },
);
