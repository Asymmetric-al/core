import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import { readRow, readText } from "./postgres-result";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { buildAdminCrmReport } from "../../../../packages/api/src/admin/crm/reports/service";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const SERVER_MAX_ROWS = 1000;

const POSTED_READERS = new Set([
  "posted_gift_effective_lines_for_staff",
  "staff_posted_lines_page",
]);

const TABLES = new Set(["donations", "contribution_adjustments", "funds"]);

const IDENT = /^[a-z_][a-z0-9_]*$/;

function ident(name: string) {
  if (!IDENT.test(name)) {
    throw new Error(`Unexpected identifier ${name}`);
  }

  return name;
}

const rpcArgs = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

function windowOf(searchParams: URLSearchParams) {
  const limit = Math.min(
    Number(searchParams.get("limit") ?? SERVER_MAX_ROWS),
    SERVER_MAX_ROWS,
  );

  const offset = Number(searchParams.get("offset") ?? "0");

  if (!Number.isInteger(limit) || !Number.isInteger(offset)) {
    throw new TypeError(`Unexpected window ${searchParams.toString()}`);
  }

  return `LIMIT ${limit} OFFSET ${offset}`;
}

function tableQuery(table: string, searchParams: URLSearchParams) {
  const values: unknown[] = [];
  const where: string[] = [];
  let columns = "*";
  let order = "";

  for (const [key, term] of searchParams) {
    if (key === "limit" || key === "offset") {
      continue;
    }

    if (key === "select") {
      columns = term.split(",").map(ident).join(", ");
    } else if (key === "order") {
      order = `ORDER BY ${term
        .split(",")
        .map((part) => {
          const [column = "", direction = "asc"] = part.split(".");

          if (direction !== "asc" && direction !== "desc") {
            throw new Error(`Unexpected order ${part}`);
          }

          return `${ident(column)} ${direction}`;
        })
        .join(", ")}`;
    } else if (term.startsWith("eq.")) {
      values.push(term.slice(3));
      where.push(`${ident(key)}::text = $${values.length}`);
    } else if (term.startsWith("neq.")) {
      values.push(term.slice(4));
      where.push(`${ident(key)}::text <> $${values.length}`);
    } else if (term.startsWith("in.(") && term.endsWith(")")) {
      values.push(term.slice(4, -1).split(","));
      where.push(`${ident(key)}::text = ANY($${values.length}::text[])`);
    } else {
      throw new Error(`Unexpected filter ${key}=${term}`);
    }
  }

  const filter = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

  return {
    sql: `SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)::text AS body
            FROM (SELECT ${columns} FROM public.${ident(table)} ${filter} ${order} ${windowOf(searchParams)}) AS r`,
    values,
  };
}

function rpcQuery(
  name: string,
  args: z.infer<typeof rpcArgs>,
  searchParams: URLSearchParams,
) {
  const entries = Object.entries(args);

  const named = entries
    .map(([key], index) => `${ident(key)} => $${index + 1}`)
    .join(", ");

  if (
    [...searchParams.keys()].some((key) => key !== "limit" && key !== "offset")
  ) {
    throw new Error(`Unexpected reader query ${searchParams.toString()}`);
  }

  return {
    sql: `SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)::text AS body
            FROM (SELECT * FROM public.${ident(name)}(${named}) ${windowOf(searchParams)}) AS r`,
    values: entries.map(([, value]) => value),
  };
}

function sessionOver(
  db: Client,
  who: Staff,
  afterFirstPostedPage: (() => Promise<void>) | null,
) {
  let interruption = afterFirstPostedPage;
  const reads = { posted: 0 };

  const handler: typeof fetch = async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const route = pathname.slice("/rest/v1/".length);
    const name = route.startsWith("rpc/") ? route.slice(4) : null;

    let query: { sql: string; values: unknown[] };

    if (name !== null && POSTED_READERS.has(name)) {
      query = rpcQuery(
        name,
        await parsePostgrestJsonBody(init, rpcArgs),
        searchParams,
      );
    } else if (name === null && TABLES.has(route)) {
      query = tableQuery(route, searchParams);
    } else {
      throw new Error(`Unexpected request ${route}`);
    }

    const answer = await asCaller(db, who, query.sql, query.values);

    if (!answer.ok) {
      return Response.json(
        { code: answer.code, message: answer.message },
        { status: 400 },
      );
    }

    const body = readText(readRow(answer.rows[0]).body);

    if (name !== null) {
      reads.posted += 1;
      const pending = interruption;
      interruption = null;
      await pending?.();
    }

    return new Response(body, {
      headers: { "content-type": "application/json" },
    });
  };

  return { client: createFakeSupabaseClient(handler), reads };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "FR-03 staff money report against the real posted ledger while gifts are posted and corrected between its page reads",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function postGifts(
      side: Side,
      donor: string,
      count: number,
      firstCents: number,
      dateSql: string,
    ) {
      await role(db, null);
      await db.query(
        `WITH gifts AS (
           INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
             amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
           SELECT $1,gen_random_uuid()::text,'manual',$2,$3,$5::bigint + n * 3,'usd',${dateSql},
             'issuer_tax_id_missing','issuer_tax_id_missing','human'
             FROM generate_series(0,$6::int - 1) AS n RETURNING id, amount
         )
         INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
         SELECT $1,id,$3,'usd',1,$4,amount FROM gifts`,
        [side.tenant, donor, side.entity, side.fund, firstCents, count],
      );
      await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);
    }

    async function ledger(side: Side) {
      await role(db, null);

      const row = readRow(
        (
          await db.query(
            `SELECT coalesce(sum(effective_amount_cents), 0)::text AS cents,
                    count(DISTINCT posted_gift_id) FILTER (WHERE effective_amount_cents > 0)::int AS gifts
               FROM private.posted_gift_current_lines
              WHERE tenant_id = $1`,
            [side.tenant],
          )
        ).rows[0],
      );

      return { cents: Number(readText(row.cents)), gifts: row.gifts };
    }

    async function world() {
      const { A, B } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const donorA = readText((await person(db, A, { donor: true })).donor);
      const donorB = readText((await person(db, B, { donor: true })).donor);
      await postGifts(A, donorA, 2100, 1000, "DATE '2026-01-01' + (n % 90)");
      await postGifts(B, donorB, 1200, 500_000, "DATE '2026-01-01' + (n % 45)");

      return { A, B, finance, donorA };
    }

    async function report(who: Staff, side: Side, after: () => Promise<void>) {
      const session = sessionOver(db, who, after);

      const answer = await buildAdminCrmReport({
        params: {
          filters: { dateFrom: null, dateTo: null, search: null },
          slice: "funds",
        },
        sessionClient: session.client,
        tenantId: side.tenant,
      });

      return { answer, reads: session.reads };
    }

    it("counts every posted line once at the ledger's own total when a gift is posted after the first page", () =>
      inTx(db, async () => {
        const { A, B, finance, donorA } = await world();
        const otherBefore = await ledger(B);

        const { answer, reads } = await report(finance, A, () =>
          postGifts(A, donorA, 1, 777_777, "DATE '2026-06-30'"),
        );

        const own = await ledger(A);

        expect(own.gifts, "the posting landed in the ledger").toBe(2101);
        expect(reads.posted).toBeGreaterThanOrEqual(3);
        expect(
          {
            amountCents: answer.totals.amountCents,
            complete: answer.completeness.complete,
            giftCount: answer.totals.giftCount,
          },
          "a complete report equals SELECT sum(effective_amount_cents) for the organization after the posting",
        ).toEqual({
          amountCents: own.cents,
          complete: true,
          giftCount: own.gifts,
        });
        await expect(
          ledger(B),
          "the other organization is untouched",
        ).resolves.toEqual(otherBefore);
      }));

    it("counts the corrected amount, not the one first read, when a refund corrects a gift already read", () =>
      inTx(db, async () => {
        const { A, finance } = await world();
        const before = await ledger(A);

        const { answer } = await report(finance, A, async () => {
          await role(db, null);

          const refunded = await db.query(
            `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,
               legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
             SELECT l.tenant_id,l.posted_gift_id,l.id,l.legal_entity_id,l.currency,'refund_reversal',-300,
                    gen_random_uuid()::text
               FROM public.posted_gift_lines AS l
               JOIN public.posted_gifts AS g ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
              WHERE l.tenant_id = $1
              ORDER BY g.gift_date DESC, g.id DESC
              LIMIT 1`,
            [A.tenant],
          );

          expect(refunded.rowCount).toBe(1);
        });

        const own = await ledger(A);

        expect(own.cents, "the refund landed in the ledger").toBe(
          before.cents - 300,
        );
        expect(
          {
            amountCents: answer.totals.amountCents,
            complete: answer.completeness.complete,
            giftCount: answer.totals.giftCount,
          },
          "a complete report equals SELECT sum(effective_amount_cents) for the organization after the refund",
        ).toEqual({
          amountCents: own.cents,
          complete: true,
          giftCount: own.gifts,
        });
      }));
  },
);
